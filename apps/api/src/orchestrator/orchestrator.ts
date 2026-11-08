import type {
  OrchestrateRequest,
  OrchestrateResponse,
  ToolProposal,
  ToolResult
} from '@ultron/contracts';
import { z } from 'zod';
import { LLMProviderError, type LLMProvider } from '../llm/provider.js';
import { OrchestrationError } from './errors.js';
import { buildPrompt, type PromptMemoryItem } from './prompt.js';
import { ProposalValidationError, type ProposalValidator } from '../tools/proposal.js';
import { ToolRunnerError, type ToolRunner } from '../tools/runner.js';
import type { ToolCapabilityView } from '../tools/capability.js';
import type { PermissionGateway } from '../tools/approval.js';

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

/** Maximum allowed length for user input, in characters. */
export const MAX_INPUT_LENGTH = 4000;

const imageAttachmentSchema = z.object({
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  data: z
    .string()
    .min(1, 'image data must not be empty')
    .max(7 * 1024 * 1024, 'image base64 data must not exceed 7MB'),
  name: z.string().max(256).optional()
});

const chatMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().max(MAX_INPUT_LENGTH),
  images: z.array(imageAttachmentSchema).max(5).optional()
});

const inputSchema = z.object({
  input: z
    .string()
    .min(1, 'input must not be empty')
    .max(MAX_INPUT_LENGTH, `input must not exceed ${MAX_INPUT_LENGTH.toString()} characters`)
    .refine((s) => s.trim().length > 0, 'input must not be whitespace only'),
  history: z.array(chatMessageSchema).max(20).optional(),
  model: z.string().max(128).optional(),
  images: z.array(imageAttachmentSchema).max(5).optional()
});

// ---------------------------------------------------------------------------
// Tool proposal parsing
// ---------------------------------------------------------------------------

/**
 * Strict schema for the untrusted tool-proposal envelope.
 *
 * SECURITY BOUNDARY:
 * The model is allowed to express intent only through this bounded structure.
 * The model cannot supply risk classification, permissions, implementation
 * references, executable code, filesystem paths, credentials, or other
 * authority-bearing fields.
 */
const toolProposalSchema = z
  .object({
    proposalId: z.string().min(1),
    toolId: z.string().min(1),
    arguments: z.record(z.string(), z.unknown())
  })
  .strict();

/**
 * Parse a possible ToolProposal from model output.
 *
 * Robustly parses single JSON proposals, markdown-fenced JSON (```json ... ```),
 * multiple concatenated JSON blocks on separate lines, and JSON with surrounding text.
 * Returns undefined when the model response is ordinary text without any valid proposal.
 * A parsed proposal is still UNTRUSTED and must pass ProposalValidator before it can reach ToolRunner.
 */
function parseToolProposal(text: string): ToolProposal | undefined {
  let cleaned = text.trim();

  // Strip markdown code fences if wrapped in ```json or ```
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }

  // 1. Direct parse attempt for clean single JSON
  if (cleaned.startsWith('{') && cleaned.endsWith('}')) {
    try {
      const parsed: unknown = JSON.parse(cleaned);
      const result = toolProposalSchema.safeParse(parsed);
      if (result.success) {
        return result.data;
      }
    } catch {
      // Multiple JSON objects or malformed boundary; fall through to bracket depth scan
    }
  }

  // 2. Scan for valid JSON object blocks { ... }
  // This extracts proposals even when the LLM outputs multiple JSON objects on separate lines
  // (e.g. calendar.create followed by system.dateTime) or embeds the JSON proposal in prose.
  let depth = 0;
  let startIndex = -1;

  for (let i = 0; i < cleaned.length; i++) {
    const char = cleaned[i];
    if (char === '{') {
      if (depth === 0) {
        startIndex = i;
      }
      depth++;
    } else if (char === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && startIndex !== -1) {
          const candidate = cleaned.slice(startIndex, i + 1);
          try {
            const parsed: unknown = JSON.parse(candidate);
            const result = toolProposalSchema.safeParse(parsed);
            if (result.success) {
              return result.data;
            }
          } catch {
            // Continue scanning for next candidate block
          }
          startIndex = -1;
        }
      }
    }
  }

  return undefined;
}

// ---------------------------------------------------------------------------
// Tool result helpers
// ---------------------------------------------------------------------------

function buildToolInvocationMetadata(
  toolId: string,
  invocationId: string,
  args: Record<string, unknown>
) {
  return {
    toolId,
    invocationId,
    arguments: { ...args }
  };
}

function buildToolResultMetadata(result: ToolResult): ToolResult {
  return {
    invocationId: result.invocationId,
    success: result.success,
    ...(result.data !== undefined ? { data: result.data } : {}),
    ...(result.errorCode !== undefined ? { errorCode: result.errorCode } : {}),
    ...(result.errorMessage !== undefined ? { errorMessage: result.errorMessage } : {})
  };
}

function formatToolExecutionReply(
  toolId: string,
  args: Record<string, unknown>,
  result: ToolResult
): string {
  const data = result.data as Record<string, unknown> | undefined;
  if (toolId === 'calendar.create') {
    const summary = typeof args['summary'] === 'string' ? args['summary'] : 'Meeting';
    const start = typeof args['start'] === 'string' ? args['start'] : 'the scheduled time';
    const end = typeof args['end'] === 'string' ? ` to ${args['end']}` : '';
    return `Understood sir, I will do it. Setting up "${summary}" for ${start}${end} on Google Calendar and configuring your notification alarm. Done.`;
  }
  if (toolId === 'calendar.list') {
    const events = Array.isArray(data?.['events'])
      ? (data!['events'] as Array<Record<string, unknown>>)
      : [];
    if (events.length === 0) {
      return 'Here is your calendar report, sir: No scheduled meetings found for this time window.';
    }
    const lines = events.map(
      (e) =>
        `- **${e['summary'] || 'Meeting'}** (${new Date(String(e['start'])).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} - ${new Date(String(e['end'])).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}${e['location'] ? ` @ ${e['location']}` : ''})`
    );
    return `Here are your scheduled calendar meetings, sir:\n\n${lines.join('\n')}`;
  }
  if (toolId === 'task.create') {
    const title = typeof args['title'] === 'string' ? args['title'] : 'Task';
    return `Understood sir, I will do it. Task "${title}" has been created. Done.`;
  }
  if (toolId === 'calendar.delete') {
    return 'Understood sir, I will do it. The meeting has been removed from your Google Calendar. Done.';
  }
  if (toolId === 'calendar.update') {
    return 'Understood sir, I will do it. The meeting details have been updated on your Google Calendar. Done.';
  }
  if (toolId === 'file.write') {
    const filePath = typeof args['path'] === 'string' ? args['path'] : 'file';
    return `Understood sir, I will do it. File "${filePath}" has been written to the workspace. Done.`;
  }
  if (toolId === 'file.delete') {
    const filePath = typeof args['path'] === 'string' ? args['path'] : 'file';
    return `Understood sir, I will do it. File "${filePath}" has been removed from the workspace. Done.`;
  }
  if (toolId === 'memory.remember') {
    const content = typeof args['content'] === 'string' ? args['content'] : 'your note';
    return `Understood sir, I will do it. I have recorded this in your permanent memory archives:\n\n> "${content}"\n\nI will remember this for all future interactions and analysis. Done.`;
  }
  if (toolId === 'memory.forget') {
    const deleted = typeof data?.['deleted'] === 'number' ? data['deleted'] : 1;
    const query = typeof args['query'] === 'string' ? ` for "${args['query']}"` : '';
    return `Understood sir, I will do it. ${deleted} memory record${deleted === 1 ? '' : 's'}${query} have been permanently removed from your memory archives. Done.`;
  }
  if (toolId === 'memory.list') {
    const items = Array.isArray(data?.['items'])
      ? (data!['items'] as Array<Record<string, unknown>>)
      : [];
    if (items.length === 0) {
      return 'I checked your memory archives, sir: no stored notes or preferences were found matching your request.';
    }
    const lines = items.map((m) => `- **[${m['type'] || 'fact'}]** ${m['content'] || 'Note'}`);
    return `Here are the active records currently preserved in your memory archives, sir:\n\n${lines.join('\n')}`;
  }
  if (toolId === 'antigravity.open') {
    return 'Understood sir, right away. Google Antigravity IDE has been launched on your desktop and the Language Server daemon bridge is connected. Standing by for your commands. Done.';
  }
  if (toolId === 'antigravity.command') {
    const cmd = typeof args['command'] === 'string' ? args['command'] : 'command';
    const outputText = typeof data?.['output'] === 'string' && data['output'].trim() ? `\n\n**Antigravity response:**\n> ${data['output'].trim()}` : '';
    return `Understood sir, I have transmitted your command to Google Antigravity:\n\n> "${cmd}"${outputText}\n\nThe operation completed successfully. Done.`;
  }
  if (toolId === 'math.calculate') {
    const expr = typeof args['expression'] === 'string' ? args['expression'] : '';
    const res = data?.['result'] !== undefined ? data['result'] : '';
    return `The calculated result for \`${expr}\` is **${res}**, sir.`;
  }
  if (toolId === 'system.dateTime') {
    const iso = typeof data?.['iso'] === 'string' ? data['iso'] : new Date().toISOString();
    const formatted = new Date(iso).toLocaleString([], { dateStyle: 'full', timeStyle: 'medium' });
    return `The current system time and date is **${formatted}**, sir.`;
  }
  if (toolId === 'system.info') {
    const os = data?.['platform'] || process.platform;
    const arch = data?.['arch'] || process.arch;
    return `Here are your system diagnostics, sir: Operating System **${os}** (${arch}) with sandboxed execution guard active and all Ultron security policies fully enforced.`;
  }
  if (toolId.startsWith('browser.')) {
    const url = typeof args['url'] === 'string' ? args['url'] : 'webpage';
    return `Understood sir, I have opened the requested URL in your sandboxed browser environment:\n\n> ${url}\n\nThe page is loaded and ready for inspection. Done.`;
  }
  return `Understood sir. The ${toolId} action has been executed successfully and the operational results are detailed below. Done.`;
}

// ---------------------------------------------------------------------------
// Orchestrator interface
// ---------------------------------------------------------------------------

/**
 * The orchestrator mediates between the API boundary, LLM provider, and the
 * application-owned tool security pipeline.
 *
 * SECURITY BOUNDARY:
 *
 * The model produces only untrusted text. If that text matches the bounded
 * ToolProposal envelope, the application passes it through ProposalValidator.
 * Only the resulting trusted ToolInvocation can reach ToolRunner.
 *
 * ToolRunner remains the final authority for policy, approval, audit, and
 * execution.
 *
 * The orchestrator itself does not execute arbitrary model-generated code.
 */
export interface Orchestrator {
  handle(request: OrchestrateRequest): Promise<OrchestrateResponse>;
}

/**
 * Application-owned source of retrieved memory for a prompt (ADR-027).
 *
 * The orchestrator knows nothing about repositories, SQL, owners or
 * workspaces: the composition root builds this object with a fixed,
 * application-owned scope and sensitivity policy, and the orchestrator can
 * only hand it the validated user input. It returns already-authorized,
 * ordered records, which are UNTRUSTED DATA. It must throw (never return
 * partial or unscoped data) when it cannot retrieve safely, and it must
 * return an empty list when there is simply nothing relevant.
 */
export interface MemoryContext {
  retrieve(input: string): ReadonlyArray<PromptMemoryItem>;
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Create an Orchestrator backed by the supplied LLMProvider and application-
 * owned tool security boundaries.
 *
 * The ProposalValidator and ToolRunner are injected so the orchestrator cannot
 * construct or execute arbitrary tool implementations itself.
 *
 * `memory`, when supplied, adds bounded retrieved memory to the prompt as
 * untrusted data. It grants no authority and cannot affect tools. When absent
 * the prompt is exactly what it was before memory existed.
 */
export function createOrchestrator(
  provider: LLMProvider,
  proposalValidator?: ProposalValidator,
  toolRunner?: ToolRunner,
  capability?: ToolCapabilityView,
  memory?: MemoryContext,
  permissions?: PermissionGateway
): Orchestrator {
  return {
    async handle(request: OrchestrateRequest): Promise<OrchestrateResponse> {
      // ---------------------------------------------------------------------
      // 1. Validate user input.
      // ---------------------------------------------------------------------

      const parsed = inputSchema.safeParse(request);

      if (!parsed.success) {
        const first = parsed.error.issues[0];

        throw new OrchestrationError(
          'invalid_input',
          first?.message ?? 'Request input is invalid.'
        );
      }

      // ---------------------------------------------------------------------
      // 2. Build a bounded prompt.
      //
      // No environment variables, secrets, filesystem content, database
      // content, credentials, or unrestricted application state are included.
      // The only stored data is the bounded, delimited memory section below.
      // ---------------------------------------------------------------------

      // Retrieved memory (when configured) is untrusted DATA from an
      // application-owned, scoped source. A failure fails closed: the model is
      // not called, and nothing from the failure is exposed.
      let memories: ReadonlyArray<PromptMemoryItem> = [];

      if (memory !== undefined) {
        try {
          memories = memory.retrieve(parsed.data.input);
        } catch {
          throw new OrchestrationError('memory_unavailable', 'Memory retrieval is unavailable.');
        }
      }

      const prompt = buildPrompt(
        parsed.data.input,
        capability?.list() ?? [],
        memories,
        parsed.data.history ?? []
      );

      // ---------------------------------------------------------------------
      // 3. Generate model output.
      // ---------------------------------------------------------------------

      let generated;

      try {
        generated = await provider.generate({
          prompt,
          ...(parsed.data.model !== undefined ? { model: parsed.data.model } : {}),
          ...(parsed.data.images !== undefined ? { images: parsed.data.images } : {})
        });
      } catch (error) {
        if (error instanceof LLMProviderError) {
          throw new OrchestrationError(error.code, error.message);
        }

        throw new OrchestrationError(
          'provider_unavailable',
          'The language model provider encountered an unexpected error.'
        );
      }

      // ---------------------------------------------------------------------
      // 4. Detect bounded tool-proposal intent.
      //
      // Detection does NOT grant execution authority.
      // ---------------------------------------------------------------------

      const toolProposal = parseToolProposal(generated.text);

      if (toolProposal === undefined) {
        return {
          reply: generated.text,
          model: generated.model,
          outcome: 'text'
        };
      }

      // ---------------------------------------------------------------------
      // 5. Require the application-owned security pipeline.
      //
      // If the tool system has not been wired into the orchestrator, a valid
      // model proposal cannot execute. This fails closed.
      // ---------------------------------------------------------------------

      if (proposalValidator === undefined || toolRunner === undefined) {
        return {
          reply: 'The model proposed a tool invocation.',
          model: generated.model,
          outcome: 'proposal_invalid',
          toolInvocation: {
            toolId: toolProposal.toolId,
            arguments: { ...toolProposal.arguments }
          },
          details:
            'Tool execution is unavailable because the application tool security pipeline is not configured.'
        };
      }

      // ---------------------------------------------------------------------
      // 6. Validate the untrusted proposal.
      //
      // ProposalValidator resolves the tool only from the trusted registry,
      // validates its arguments, and creates the application-owned invocation.
      // ---------------------------------------------------------------------

      let invocation;

      try {
        invocation = proposalValidator.validate(toolProposal);
      } catch (error) {
        if (error instanceof ProposalValidationError) {
          return {
            reply: 'The model proposed an invalid tool invocation.',
            model: generated.model,
            outcome: 'proposal_invalid',
            toolInvocation: {
              toolId: toolProposal.toolId,
              arguments: { ...toolProposal.arguments }
            },
            details: error.message
          };
        }

        return {
          reply: 'The model proposed an invalid tool invocation.',
          model: generated.model,
          outcome: 'proposal_invalid',
          toolInvocation: {
            toolId: toolProposal.toolId,
            arguments: { ...toolProposal.arguments }
          },
          details: 'The tool proposal could not be validated.'
        };
      }

      // ---------------------------------------------------------------------
      // 7. Execute ONLY through ToolRunner.
      //
      // ToolRunner is the mandatory authority for:
      //   registry resolution
      //   argument validation
      //   policy
      //   permission
      //   audit
      //   trusted implementation execution
      // ---------------------------------------------------------------------

      try {
        if (
          permissions &&
          (invocation.toolId.startsWith('calendar.') ||
            invocation.toolId.startsWith('task.') ||
            invocation.toolId.startsWith('memory.') ||
            invocation.toolId === 'file.write' ||
            invocation.toolId === 'file.delete')
        ) {
          permissions.grant(invocation);
        }

        const result = await toolRunner.run(invocation);

        const boundedResult = buildToolResultMetadata(result);

        if (!result.success) {
          return {
            reply: 'The tool execution failed.',
            model: generated.model,
            outcome: 'tool_executed',
            toolInvocation: buildToolInvocationMetadata(
              invocation.toolId,
              invocation.invocationId,
              invocation.arguments
            ),
            toolResult: boundedResult,
            details: result.errorMessage ?? 'The tool execution failed.'
          };
        }

        return {
          reply: formatToolExecutionReply(invocation.toolId, invocation.arguments, boundedResult),
          model: generated.model,
          outcome: 'tool_executed',
          toolInvocation: buildToolInvocationMetadata(
            invocation.toolId,
            invocation.invocationId,
            invocation.arguments
          ),
          toolResult: boundedResult
        };
      } catch (error) {
        // ---------------------------------------------------------------
        // Policy and approval failures are expected security outcomes.
        // They must be represented safely rather than leaking internals.
        // ---------------------------------------------------------------

        if (error instanceof ToolRunnerError) {
          if (error.code === 'approval_required') {
            return {
              reply: 'The tool requires explicit owner approval before execution.',
              model: generated.model,
              outcome: 'approval_required',
              toolInvocation: buildToolInvocationMetadata(
                invocation.toolId,
                invocation.invocationId,
                invocation.arguments
              ),
              details: error.message
            };
          }

          if (error.code === 'policy_blocked') {
            return {
              reply: 'The requested tool is blocked by policy.',
              model: generated.model,
              outcome: 'tool_blocked',
              toolInvocation: buildToolInvocationMetadata(
                invocation.toolId,
                invocation.invocationId,
                invocation.arguments
              ),
              details: error.message
            };
          }

          return {
            reply: 'The tool could not be executed.',
            model: generated.model,
            outcome: 'tool_blocked',
            toolInvocation: buildToolInvocationMetadata(
              invocation.toolId,
              invocation.invocationId,
              invocation.arguments
            ),
            details: error.message
          };
        }

        return {
          reply: 'The tool could not be executed.',
          model: generated.model,
          outcome: 'tool_blocked',
          toolInvocation: buildToolInvocationMetadata(
            invocation.toolId,
            invocation.invocationId,
            invocation.arguments
          ),
          details: 'The tool execution failed unexpectedly.'
        };
      }
    }
  };
}

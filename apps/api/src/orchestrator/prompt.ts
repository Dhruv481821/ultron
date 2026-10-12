/**
 * Bounded prompt construction for the ULTRON orchestrator.
 *
 * SECURITY BOUNDARY: This module constructs the full text that is sent to the
 * LLM. Only the static system preamble, a safe projection of registered tool
 * capabilities (name, description, JSON input schema - never an
 * implementation reference, module path, credential, or internal state), and
 * the caller-supplied validated input are included. Environment variables,
 * API keys, database contents, filesystem paths, credentials, and internal
 * application state must never be injected here. Prompt construction is
 * deterministic and depends on no runtime state beyond the validated input
 * and the tool list.
 *
 * Describing a tool here does not grant the model any authority. The model's
 * only channel of effect is producing text that MAY be parsed as a
 * ToolProposal by orchestrator.ts - which is itself untrusted input that
 * must still pass ProposalValidator and the full ToolRunner pipeline
 * (policy, approval, capability token, audit) before anything executes.
 */

import type { ToolCapability } from '@ultron/contracts';

const BASE_PREAMBLE =
  'You are ULTRON, a local-first personal AI assistant. Answer the user helpfully and concisely.';

const NO_TOOLS_PREAMBLE =
  `${BASE_PREAMBLE} ` +
  'Do not execute commands, access files, browse the web, or perform any action ' +
  'outside of generating a text response.';

/**
 * Render the tool-aware instruction block describing available tools and
 * the exact proposal envelope format the model must use to invoke one.
 *
 * BLOCKED tools are deliberately excluded from the description: they can
 * never execute regardless of anything the model proposes (PolicyGateway
 * fails closed before any implementation is reached), so advertising them
 * would only waste prompt tokens and invite the model to describe a
 * capability to the user that will always be refused.
 */
function buildToolsPreamble(tools: ReadonlyArray<ToolCapability>): string {
  const usableTools = tools.filter((tool) => tool.riskClassification !== 'BLOCKED');

  if (usableTools.length === 0) {
    return NO_TOOLS_PREAMBLE;
  }

  const toolDescriptions = usableTools
    .map(
      (tool) =>
        `- id: "${tool.id}"\n  description: ${tool.description}\n  inputSchema: ${JSON.stringify(tool.inputSchema)}`
    )
    .join('\n');

  return (
    `${BASE_PREAMBLE}\n\n` +
    'You have access to the following tools. Use one ONLY when it is genuinely ' +
    "necessary to fulfil the user's request; otherwise respond normally in plain text.\n\n" +
    `${toolDescriptions}\n\n` +
    'To invoke a tool, respond with ONLY a single JSON object in exactly this shape, ' +
    'and nothing else - no explanation, no markdown code fence, no extra text before or after it:\n' +
    '{"proposalId": "<a short unique id you invent>", "toolId": "<the exact tool id above>", "arguments": { ... }}\n\n' +
    'The "arguments" object must match the inputSchema for that tool. ' +
    'If no tool is needed, simply answer the user in plain text as normal - do not produce JSON in that case. ' +
    'You cannot execute anything directly; a tool invocation you propose is reviewed by ' +
    'the application and may be blocked or require explicit owner approval before it can run.'
  );
}

/**
 * Build the prompt sent to the LLM for a given validated user input.
 *
 * When `tools` is omitted or empty, the returned prompt is text-only and
 * instructs the model not to attempt any action - this is the original,
 * pre-tool-wiring behaviour, preserved for any caller that does not want
 * tool-aware prompting. When `tools` is supplied, the prompt describes each
 * tool and the required JSON proposal envelope format.
 *
 * The prompt is deterministic for a given (input, tools) pair.
 *
 * @param input - Validated, non-empty user input. The caller is responsible
 *   for ensuring this value has already passed schema validation.
 * @param tools - Safe capability projections of the tools currently
 *   available for the model to propose. Sourced only from the trusted
 *   ToolCapabilityView, never from user input.
 */
export function buildPrompt(input: string, tools: ReadonlyArray<ToolCapability> = []): string {
  const preamble = buildToolsPreamble(tools);
  return `${preamble}\n\nUser: ${input}\n\nAssistant:`;
}
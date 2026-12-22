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
import { extractMathExpression } from '../tools/app-tools.js';
import { searchVectorRag } from '../memory/vector-rag.js';
import { loadSocialHandles } from '../tools/handles.js';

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
  images: z.array(imageAttachmentSchema).max(5).optional(),
  conversationId: z.string().max(128).optional()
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

/**
 * Extracts internal chain-of-thought (<think>...</think> or ```thought...```) from the LLM output,
 * returning the clean thought metadata and the human-readable reply.
 */
export function extractReasoningAndReply(rawText: string): { thought?: string; reply: string } {
  if (!rawText) return { reply: '' };

  // 1. Matches <think>...</think> (case-insensitive, multiline)
  const thinkMatch = rawText.match(/<think>([\s\S]*?)<\/think>/i);
  if (thinkMatch && thinkMatch[1]) {
    const thought = thinkMatch[1].trim();
    const reply = rawText.replace(/<think>[\s\S]*?<\/think>/i, '').trim();
    return {
      ...(thought.length > 0 ? { thought } : {}),
      reply: reply.length > 0 ? reply : rawText.trim()
    };
  }

  // 2. Matches ```thought ... ``` or ```thinking ... ```
  const fenceMatch = rawText.match(/```(?:thought|thinking)\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    const thought = fenceMatch[1].trim();
    const reply = rawText.replace(/```(?:thought|thinking)\s*[\s\S]*?```/i, '').trim();
    return {
      ...(thought.length > 0 ? { thought } : {}),
      reply: reply.length > 0 ? reply : rawText.trim()
    };
  }

  return { reply: rawText.trim() };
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
    const rawList = data?.['memories'] ?? data?.['items'];
    const items = Array.isArray(rawList)
      ? (rawList as Array<Record<string, unknown>>)
      : [];
    if (items.length === 0) {
      return 'I checked your memory archives, sir: no stored notes or preferences were found matching your request.';
    }
    const q = typeof args['query'] === 'string' ? args['query'].toLowerCase() : '';
    if (q === 'name' || q.includes('name')) {
      for (const m of items) {
        const text = typeof m['content'] === 'string' ? m['content'] : '';
        const match = text.match(/(?:my\s+name\s+is|user\s+name\s+is|name:\s*)([a-zA-Z\s'-]+)/i);
        if (match && match[1]?.trim()) {
          return `Your name is ${match[1].trim()}, sir.`;
        }
        if (/dhruv\s+sharma/i.test(text)) {
          return 'Your name is Dhruv Sharma, sir.';
        }
      }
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
  if (toolId === 'app.open') {
    const app = typeof args['app'] === 'string' ? args['app'] : 'Application';
    const target = typeof args['target'] === 'string' && args['target'].trim() ? args['target'].trim() : null;
    const calcResult = data?.['calculation'];
    if (calcResult !== undefined) {
      const expr = typeof data?.['expression'] === 'string' ? data['expression'] : (target ?? 'the calculation');
      return `Understood sir, right away. I have launched the Calculator on your desktop, and calculated **${expr} = ${calcResult}** for you (copied to clipboard). Done.`;
    }
    if (target) {
      if (app === 'youtube' || target.includes('youtube.com')) {
        return `Understood sir, right away. I have opened YouTube on Chrome to play your music. Done.`;
      }
      return `Understood sir, right away. I have launched **${app}** navigating to **${target}** on your desktop. Done.`;
    }
    return `Understood sir, right away. I have launched **${app}** on your desktop. Standing by for your commands. Done.`;
  }
  if (toolId === 'app.close') {
    const app = typeof args['app'] === 'string' ? args['app'] : 'Application';
    return `Understood sir, I will do it. **${app}** has been closed on your laptop. Done.`;
  }
  if (toolId === 'system.control') {
    const action = typeof args['action'] === 'string' ? args['action'] : 'action';
    if (action === 'battery') {
      const charge = data?.['chargePercent'] !== undefined && data?.['chargePercent'] !== null ? `${data['chargePercent']}%` : 'unknown level';
      const status = data?.['status'] ? ` (${data['status']})` : '';
      return `Here is your battery status, sir: The laptop battery is currently at **${charge}**${status}.`;
    }
    if (action === 'lock') {
      return 'Understood sir, your laptop workstation has been locked. Done.';
    }
    if (action === 'mute') {
      return 'Understood sir, audio has been muted. Done.';
    }
    if (action === 'unmute') {
      const pct = data?.['percent'];
      return `Understood sir, audio has been unmuted${pct !== undefined ? ` at ${pct}%` : ''}. Done.`;
    }
    if (action === 'volume_up') {
      const pct = data?.['percent'];
      return `Understood sir, volume increased${pct !== undefined ? ` to ${pct}%` : ''}. Done.`;
    }
    if (action === 'volume_down') {
      const pct = data?.['percent'];
      return `Understood sir, volume decreased${pct !== undefined ? ` to ${pct}%` : ''}. Done.`;
    }
    if (action === 'minimize_all') {
      return 'Understood sir, all windows have been minimized. Done.';
    }
    if (action.startsWith('brightness_')) {
      const pct = data?.['percent'];
      return `Understood sir, display brightness updated${pct !== undefined ? ` to ${pct}%` : ''}. Done.`;
    }
    if (action.startsWith('media_') || action === 'focus_app' || action === 'network') {
      const msg = typeof data?.['message'] === 'string' ? data['message'] : 'System action completed, sir.';
      return msg;
    }
    return `Understood sir, system action **${action}** completed successfully. Done.`;
  }
  if (toolId === 'screen.inspect') {
    const analysis = typeof data?.['analysis'] === 'string' ? data['analysis'] : 'Screenshot captured cleanly.';
    const filePath = typeof data?.['filePath'] === 'string' ? data['filePath'] : '';
    return `${analysis}${filePath ? `\n\nSaved to \`${filePath}\`.` : ''}`;
  }
  if (
    toolId === 'clipboard.read' ||
    toolId === 'clipboard.write' ||
    toolId === 'macro.run' ||
    toolId === 'system.briefing' ||
    toolId === 'system.diagnostics' ||
    toolId === 'file.find' ||
    toolId === 'file.search_content' ||
    toolId === 'desktop.act' ||
    toolId === 'browser.act' ||
    toolId === 'handles.list' ||
    toolId === 'handles.open'
  ) {
    const msg = typeof data?.['message'] === 'string' ? data['message'] : 'Completed, sir.';
    return msg;
  }
  if (toolId.startsWith('browser.')) {
    const url = typeof args['url'] === 'string' ? args['url'] : 'webpage';
    return `Understood sir, I have opened the requested URL in your sandboxed browser environment:\n\n> ${url}\n\nThe page is loaded and ready for inspection. Done.`;
  }
  if (toolId === 'web.search') {
    const q = typeof args['query'] === 'string' ? args['query'] : 'the web';
    const results = Array.isArray(data?.['results'])
      ? (data['results'] as Array<{ title?: string; snippet?: string; url?: string }>)
      : [];
    if (results.length === 0) {
      return `Sir, I searched the web for "${q}", but no verified results were returned. Standing by.`;
    }
    const topBriefings = results
      .slice(0, 3)
      .map((r, i) => `**${i + 1}. ${r.title ?? 'Source'}**\n${r.snippet ?? ''}\n> [${r.url ?? ''}](${r.url ?? ''})`)
      .join('\n\n');
    return `Sir, here are the latest verified findings from the web regarding "${q}":\n\n${topBriefings}\n\nDone.`;
  }
  if (toolId === 'media.generate_image') {
    const prompt = typeof args['prompt'] === 'string' ? args['prompt'] : 'the requested visual';
    const filePath = typeof data?.['filePath'] === 'string' ? data['filePath'] : 'workspace/generated';
    return `Understood sir, I will do it. I have generated a high-resolution photorealistic image using FLUX for "${prompt}".\n\n![${prompt}](/${filePath})\n\nThe image has been saved to your workspace (\`${filePath}\`) and opened on your screen. Done.`;
  }
  if (toolId === 'media.generate_video') {
    const prompt = typeof args['prompt'] === 'string' ? args['prompt'] : 'the visual scene';
    return `Understood sir, I will do it. I have generated a cinematic visual motion presentation for "${prompt}" and opened it on your screen. Done.`;
  }
  return `Understood sir. The ${toolId} action has been executed successfully and the operational results are detailed below. Done.`;
}

export function matchFastPathProposal(input: string): ToolProposal | undefined {
  const trimmed = input.trim();
  // Strip trailing punctuation (.,!?;:।) and quotes that Whisper speech transcription routinely appends
  const cleanInput = trimmed.replace(/[.,!?;:।'"“”‘’]+$/, '').trim();
  const lower = cleanInput.toLowerCase();

  // Negation & protest guard: Never fast-path an action if input expresses denial, negation, or complaint
  if (
    /\b(?:don'?t|didn'?t|never)\s+(?:open|launch|start|run|play|calculate|do)\b/i.test(lower) ||
    /\b(?:i\s+didn'?t|i\s+don'?t)\s+(?:even\s+)?(?:give\s+you\s+(?:any\s+(?:kind\s+of\s+)?command|permission)|tell\s+you\s+to|ask\s+you\s+to|want\s+you\s+to)\b/i.test(
      lower
    ) ||
    /\b(?:why\s+(?:did\s+you|are\s+you)\s+(?:open|launch|start|calculate|do))\b/i.test(lower)
  ) {
    return undefined;
  }

  // 0a. Calculator with Math: "open calculator and add 10+2", "open calc and 25*4", "open calculator and 25 multipliers force"
  const calcWithMathMatch = lower.match(
    /^(?:please\s+)?(?:open|launch|start)\s+(?:the\s+)?(?:calculator|calc)\s+(?:and\s+)?(?:to\s+)?(?:add|calculate|compute|do|sum)?\s*[:\s]?\s*(.+)$/i
  );
  if (calcWithMathMatch && calcWithMathMatch[1]?.trim()) {
    const rawTarget = calcWithMathMatch[1].trim();
    const mathExpr = extractMathExpression(rawTarget);
    if (mathExpr) {
      return {
        proposalId: `fast-${Date.now()}`,
        toolId: 'app.open',
        arguments: {
          app: 'calculator',
          target: mathExpr
        }
      };
    }
  }

  // 0b. Spoken & Symbolic Math: "what is 25 times 4", "add 10+2", "25*4", "100 divided by 5", "calculate 50 plus 20"
  const spokenMathNormalized = lower
    .replace(/\b(?:times|multiplied\s+by|into)\b/g, '*')
    .replace(/\b(?:divided\s+by|over)\b/g, '/')
    .replace(/\b(?:plus)\b/g, '+')
    .replace(/\b(?:minus)\b/g, '-');

  const pureMathMatch = spokenMathNormalized.match(
    /^(?:(?:what\s+is|calculate|compute|add|evaluate)\s+)?([0-9]+(?:\.[0-9]+)?(?:\s*[\+\-\*\/\^%]\s*[0-9]+(?:\.[0-9]+)?)+)\??$/i
  );
  if (pureMathMatch && pureMathMatch[1]?.trim()) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'math.calculate',
      arguments: {
        expression: pureMathMatch[1].trim()
      }
    };
  }

  // 0b2. System Time & Date: "what time is it", "what is the time", "current time", "time kya hua hai", "kitne baje hain"
  if (
    /^(?:(?:what(?:'s|\s+is)\s+(?:the\s+)?(?:current\s+)?(?:time|date)|what\s+time\s+is\s+it|tell\s+me\s+the\s+time|time\s+kya\s+(?:hua\s+)?hai|kya\s+(?:time|samay)\s+(?:hua\s+)?hai|samay\s+kya\s+(?:hua|hai)|kitne\s+baje\s+(?:hain|hai)|aaj\s+(?:kya\s+)?(?:taareekh|date)\s+(?:kya\s+)?hai|aaj\s+ka\s+din\s+kya\s+hai))\??$/i.test(
      lower
    )
  ) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'system.dateTime',
      arguments: {}
    };
  }

  // 0c. Remember Name: "my name is Dhruv", "remember my name is Dhruv", "call me Dhruv"
  const rememberNameMatch = lower.match(
    /^(?:please\s+)?(?:remember\s+(?:that\s+)?)?(?:my\s+name\s+is|call\s+me)\s+([a-zA-Z\s'-]+)$/i
  );
  if (rememberNameMatch && rememberNameMatch[1]?.trim()) {
    const rawName = rememberNameMatch[1].trim();
    if (
      rawName.length >= 2 &&
      !['here', 'ready', 'fine', 'good', 'listening', 'back'].includes(rawName.toLowerCase())
    ) {
      const formattedName = rawName
        .split(/\s+/)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
        .join(' ');
      return {
        proposalId: `fast-${Date.now()}`,
        toolId: 'memory.remember',
        arguments: {
          content: `User name is ${formattedName}`,
          type: 'fact'
        }
      };
    }
  }

  // 0c-2. General Remember / Note: "remember that my favorite car is X", "remember X", "note that X", "save note X"
  const generalRememberMatch = trimmed.match(
    /^(?:please\s+)?(?:remember\s+(?:that\s+)?|note\s+(?:that\s+)?|take\s+note\s+(?:that\s+)?|save\s+(?:this\s+)?note\s*:?\s*)(.+)$/i
  );
  if (generalRememberMatch && generalRememberMatch[1]?.trim()) {
    const rawNote = generalRememberMatch[1].trim();
    // Do not match if asking a question ("remember when X", "remember what X", "do you remember")
    if (!/^(?:when|what|who|where|how|if|whether)\b/i.test(rawNote) && !rawNote.endsWith('?')) {
      return {
        proposalId: `fast-${Date.now()}`,
        toolId: 'memory.remember',
        arguments: {
          content: rawNote,
          type: 'fact'
        }
      };
    }
  }

  // 0d. Explicit Forget Name: "forget my name", "delete my name", "clear my name"
  const forgetNameMatch = lower.match(
    /^(?:please\s+)?(?:forget|delete|remove|erase|clear)\s+(?:my\s+)?name$/i
  );
  if (forgetNameMatch) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'memory.forget',
      arguments: {
        query: 'name'
      }
    };
  }

  // 0d-2. What is my name: "what is my name", "mera naam kya hai", "main kaun hoon", "who am i"
  const whatIsMyNameMatch = lower.match(
    /^(?:please\s+|kripya\s+)?(?:what(?:'s|\s+is)\s+my\s+name|who\s+am\s+i|do\s+you\s+(?:know|remember)\s+my\s+name|tell\s+me\s+my\s+name|mera\s+naam\s+kya\s+hai|mera\s+naam(?:\s+batao)?|main\s+kaun\s+hoon|mujhe\s+jaante\s+ho|kya\s+tum\s+mujhe\s+jaante\s+ho)[.?!]*$/i
  );
  if (whatIsMyNameMatch) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'memory.list',
      arguments: {
        query: 'name'
      }
    };
  }

  // 0e. Play Media & Music: "play music on youtube on chrome browser", "play music on youtube", "play songs", "gana chalao", "गाना बजाओ"
  const playMatch = lower.match(
    /^(?:please\s+|kripya\s+)?(?:play|listen\s+to|bajao|chalao|baja\s+do|chala\s+do|play\s+karo|बजाओ|चलाओ|प्ले\s*करो)\s+(.+?)(?:\s+(?:on|in|using|par|pe|पर|पे)\s+(youtube|spotify|chrome|google|browser|यूट्यूब))?(?:\s+(?:on|in|using)\s+(?:chrome|browser))?$/i
  ) || lower.match(
    /^(?:please\s+|kripya\s+)?(?:(gana|gaana|gaane|songs?|music|video|गाने|गाना|म्यूजिक)\s+(?:bajao|chalao|baja\s+do|chala\s+do|play\s+karo|बजाओ|चलाओ|प्ले\s*करो))(?:\s+(?:on|in|using|par|pe|पर|पे)\s+(youtube|spotify|chrome|google|browser|यूट्यूब))?$/i
  );
  if (playMatch) {
    const rawQuery = playMatch[1]?.trim() ?? '';
    const platform = playMatch[2]?.toLowerCase() ?? (lower.includes('spotify') ? 'spotify' : 'youtube');

    let query = rawQuery
      .replace(/\s+(?:on|in|using|par|pe|पर|पे)\s+(?:youtube|spotify|chrome|google|browser|यूट्यूब).*$/i, '')
      .replace(/^(?:music|songs?|videos?|gana|gaana|gaane|गाने|गाना|म्यूजिक)\s+on\s+(?:youtube|spotify|chrome|यूट्यूब)/i, 'music')
      .replace(/^(?:some\s+)?(?:music|songs?|gana|gaana|gaane|गाने|गाना|म्यूजिक)\b/i, 'music')
      .trim();

    if (!query || query === 'gana' || query === 'gaana' || query === 'gaane' || query === 'गाना' || query === 'गाने') {
      query = 'music';
    }

    if (platform === 'spotify') {
      const spotifyTarget = `https://open.spotify.com/search/${encodeURIComponent(query)}`;
      return {
        proposalId: `fast-${Date.now()}`,
        toolId: 'app.open',
        arguments: {
          app: 'spotify',
          target: spotifyTarget
        }
      };
    } else {
      const ytTarget = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
      return {
        proposalId: `fast-${Date.now()}`,
        toolId: 'app.open',
        arguments: {
          app: 'chrome',
          target: ytTarget
        }
      };
    }
  }

  // 0f. Weather Query Fast-Path: "what is the weather in Tokyo", "weather in Delhi", "weather Mumbai"
  const weatherMatch = lower.match(
    /^(?:please\s+)?(?:what(?:'s|\s+is)\s+(?:the\s+)?weather(?:\s+(?:in|for|at))?|weather(?:\s+(?:in|for|at))?)\s+([a-zA-Z\s,]+)$/i
  );
  if (weatherMatch && weatherMatch[1]?.trim()) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'web.search',
      arguments: {
        query: `weather in ${weatherMatch[1].trim()}`
      }
    };
  }

  // 0g. Web Search Fast-Path: "search the web for X", "web search for X", "search for X", "search online for X", "search latest news"
  const searchMatch = lower.match(
    /^(?:please\s+)?(?:search\s+(?:the\s+)?(?:web|internet|online|google)\s+(?:for\s+)?|web\s+search\s+(?:for\s+)?|search\s+for\s+|search\s+)(.+)$/i
  );
  if (searchMatch && searchMatch[1]?.trim()) {
    const rawQ = searchMatch[1].trim();
    // Exclude basic desktop apps and volume commands
    if (!/^(?:chrome|calculator|notepad|settings|youtube|volume|battery)$/i.test(rawQ)) {
      return {
        proposalId: `fast-${Date.now()}`,
        toolId: 'web.search',
        arguments: {
          query: rawQ
        }
      };
    }
  }

  // 0h. Video Generation: "generate a video of X", "create a video of X", "ek video banao spaceship ki"
  const videoMatch = trimmed.match(
    /^(?:can\s+you\s+)?(?:please\s+|kripya\s+)?(?:(?:create|generate|make|render|show\s+me)\s+(?:an?\s+)?(?:video|animation|cinematic|clip)\s*(?:of|for|showing|depicting|on)?\s*(.+)|(?:ek\s+)?(?:video|animation|clip)\s+(?:banao|generate\s+karo)\s*(?:ki|for|of)?\s*(.+)|(.+?)\s+ki\s+(?:ek\s+)?(?:video|animation|clip)\s+(?:banao|generate\s+karo))$/i
  );
  if (videoMatch) {
    const rawPrompt = (videoMatch[1] || videoMatch[2] || videoMatch[3])?.trim();
    if (rawPrompt) {
      const cleanPrompt = rawPrompt.replace(/\b(?:ki|ka|ke|for|of)\b/gi, ' ').replace(/\s+/g, ' ').trim();
      return {
        proposalId: `fast-${Date.now()}`,
        toolId: 'media.generate_video',
        arguments: {
          prompt: cleanPrompt || rawPrompt
        }
      };
    }
  }

  // 0i. Image Generation: "generate an image of X", "draw a cat", "paint a sunset", "ek photo banao lion ki", "car ki image generate karo"
  const imageMatch = trimmed.match(
    /^(?:can\s+you\s+)?(?:please\s+|kripya\s+)?(?:(?:create|generate|make|render)\s+(?:an?\s+)?(?:image|picture|photo|artwork|illustration|wallpaper|visual|drawing|portrait)\s*(?:of|for|showing|depicting)?\s*(.+)|(?:draw|paint)\s+(?:an?\s+)?(?:image|picture|photo|drawing|portrait)?\s*(?:of|for)?\s*(.+)|(?:ek\s+)?(?:photo|image|picture|tasveer|painting|drawing)\s+(?:banao|generate\s+karo)\s*(?:ki|for|of)?\s*(.+)|(.+?)\s+ki\s+(?:ek\s+)?(?:photo|image|picture|tasveer|drawing)\s+(?:banao|generate\s+karo))$/i
  );
  if (imageMatch) {
    const rawPrompt = (imageMatch[1] || imageMatch[2] || imageMatch[3] || imageMatch[4])?.trim();
    if (rawPrompt) {
      const cleanPrompt = rawPrompt.replace(/\b(?:ki|ka|ke|for|of)\b/gi, ' ').replace(/\s+/g, ' ').trim();
      return {
        proposalId: `fast-${Date.now()}`,
        toolId: 'media.generate_image',
        arguments: {
          prompt: cleanPrompt || rawPrompt
        }
      };
    }
  }

  // 1a. Compound Multi-App Open (e.g. "open chrome and antigravity", "chrome aur antigravity kholo", etc.)
  const multiAppMatch = lower.match(
    /^(?:please\s+|kripya\s+)?(?:open|launch|start|run)?\s*(?:come\s+on[,\s]+)?(?:the\s+)?(chrome|browser|google\s+chrome|antigravity|anti-gravity|vscode|code|notepad|calculator|क्रोम|गूगल\s*क्रोम|एंटीग्रेविटी|नोटपैड|कैलकुलेटर)\s+(?:and|&|aur|aur\s+bhi|और)\s+(?:the\s+)?(chrome|browser|google\s+chrome|antigravity|anti-gravity|vscode|code|notepad|calculator|क्रोम|गूगल\s*क्रोम|एंटीग्रेविटी|नोटपैड|कैलकुलेटर)(?:\s+(?:kholo|chalao|open\s+karo|start\s+karo|खोलो|चलाओ))?$/i
  );
  if (multiAppMatch && multiAppMatch[1] && multiAppMatch[2]) {
    const cleanApp = (a: string) => {
      const s = a.toLowerCase().trim();
      if (s === 'google chrome' || s === 'browser' || s === 'क्रोम' || s === 'गूगल क्रोम') return 'chrome';
      if (s === 'anti-gravity' || s === 'anti gravity' || s === 'एंटीग्रेविटी' || s === 'एंटी ग्रेविटी') return 'antigravity';
      if (s === 'code') return 'vscode';
      if (s === 'नोटपैड') return 'notepad';
      if (s === 'कैलकुलेटर') return 'calculator';
      return s;
    };
    const app1 = cleanApp(multiAppMatch[1]);
    const app2 = cleanApp(multiAppMatch[2]);
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'app.open',
      arguments: {
        app: `${app1} and ${app2}`
      }
    };
  }

  // 1. App Open: "open chrome", "notepad kholo", "open youtube", etc.
  const openMatch = lower.match(
    /^(?:please\s+|kripya\s+)?(?:(?:open|launch|start)\s+(chrome|google\s+chrome|browser|antigravity|anti-gravity|anti\s+gravity|notepad|vscode|code|vs\s+code|calculator|calc|explorer|file\s+explorer|edge|msedge|spotify|settings|taskmgr|terminal|powershell|cmd|youtube|gmail|google|github|downloads|documents|desktop|क्रोम|गूगल\s*क्रोम|ब्राउज़र|एंटीग्रेविटी|नोटपैड|कैलकुलेटर|यूट्यूब|स्पॉटिफ़ाई)(?:\s+(?:in|and\s+search\s+for|and\s+search|and\s+play|navigating\s+to|to)\s+(.+))?|(chrome|google\s+chrome|browser|antigravity|anti-gravity|anti\s+gravity|notepad|vscode|code|vs\s+code|calculator|calc|explorer|file\s+explorer|edge|msedge|spotify|settings|taskmgr|terminal|powershell|cmd|youtube|gmail|google|github|downloads|documents|desktop|क्रोम|गूगल\s*क्रोम|ब्राउज़र|एंटीग्रेविटी|नोटपैड|कैलकुलेटर|यूट्यूब|स्पॉटिफ़ाई)\s+(?:kholo|chalao|open\s+karo|start\s+karo|shuru\s+karo|खोलो|चलाओ|शुरू\s*करो)(?:\s+(?:aur|mein|और|में)\s+(.+))?)$/i
  );
  if (openMatch) {
    const rawApp = (openMatch[1] || openMatch[3])!.trim().toLowerCase();
    const rawTarget = (openMatch[2] || openMatch[4])?.trim();
    let app = rawApp;
    let target = rawTarget;

    if (app === 'google chrome' || app === 'browser' || app === 'क्रोम' || app === 'गूगल क्रोम' || app === 'ब्राउज़र') app = 'chrome';
    if (app === 'anti-gravity' || app === 'anti gravity' || app === 'एंटीग्रेविटी' || app === 'एंटी ग्रेविटी') app = 'antigravity';
    if (app === 'vs code' || app === 'code') app = 'vscode';
    if (app === 'calc' || app === 'कैलकुलेटर') app = 'calculator';
    if (app === 'नोटपैड') app = 'notepad';
    if (app === 'यूट्यूब') app = 'youtube';
    if (app === 'स्पॉटिफ़ाई') app = 'spotify';
    if (app === 'msedge') app = 'edge';
    if (app === 'file explorer') app = 'explorer';

    if (app === 'youtube') {
      app = 'chrome';
      target = target
        ? `https://www.youtube.com/results?search_query=${encodeURIComponent(target.replace(/^(?:play|search\s+for|search)\s+/i, '').trim() || 'music')}`
        : 'https://www.youtube.com';
    } else if (app === 'gmail') {
      app = 'chrome';
      target = 'https://mail.google.com';
    } else if (app === 'google') {
      app = 'chrome';
      target = 'https://www.google.com';
    } else if (app === 'github') {
      app = 'chrome';
      target = 'https://www.github.com';
    } else if (app === 'downloads' || app === 'documents' || app === 'desktop') {
      target = app;
      app = 'explorer';
    }

    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'app.open',
      arguments: target ? { app, target } : { app }
    };
  }

  // 2. App Close: "close chrome", "chrome band karo"
  const closeMatch = lower.match(
    /^(?:please\s+|kripya\s+)?(?:(?:close|exit|terminate|kill|quit)\s+(chrome|google\s+chrome|notepad|vscode|code|calculator|calc|spotify|edge|क्रोम|गूगल\s*क्रोम|नोटपैड|कैलकुलेटर|यूट्यूब)|(chrome|google\s+chrome|notepad|vscode|code|calculator|calc|spotify|edge|क्रोम|गूगल\s*क्रोम|नोटपैड|कैलकुलेटर|यूट्यूब)\s+(?:band\s+karo|close\s+karo|hatao|बंद\s*करो|हटाओ))$/i
  );
  if (closeMatch) {
    let app = (closeMatch[1] || closeMatch[2])!.trim().toLowerCase();
    if (app === 'google chrome' || app === 'क्रोम' || app === 'गूगल क्रोम') app = 'chrome';
    if (app === 'calc' || app === 'कैलकुलेटर') app = 'calculator';
    if (app === 'नोटपैड') app = 'notepad';
    if (app === 'code') app = 'vscode';
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'app.close',
      arguments: { app }
    };
  }

  // 3. System Time: "what time is it", "current time", "what is the time"
  if (/^(?:what\s+time\s+is\s+it|what\s+is\s+the\s+time|current\s+time|system\s+time)$/i.test(lower)) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'system.dateTime',
      arguments: {}
    };
  }

  // 4. Battery: "what is my battery", "check my battery", "battery level", "battery kitni hai"
  if (/^(?:battery\s*(?:level|percentage|status)|(?:what\s+is|check)\s+(?:my\s+)?battery|battery\s+kitni\s+(?:bachi\s+)?hai|charge\s+kitna\s+hai|laptop\s+charge\s+ho\s+raha)$/i.test(lower)) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'system.control',
      arguments: { action: 'battery' }
    };
  }

  // 5. Workstation Lock: "lock my laptop", "lock workstation", "lock screen"
  if (/^lock\s+(?:my\s+)?(?:laptop|screen|workstation|pc)$/i.test(lower)) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'system.control',
      arguments: { action: 'lock' }
    };
  }

  // 5b. System Volume: mute, unmute, volume up, volume down, volume badhao, volume kam karo, voice kam karo
  const cleanVolInput = lower
    .replace(/^(?:please|kripya|can you|could you|just|kindly)\s+/i, '')
    .replace(/\s+(?:please|sir|kripya|now|fast|thoda|thoda\s+sa)$/i, '')
    .replace(/[.,!?;:।'"“”‘’]+$/, '')
    .trim();

  if (
    /^(?:mute|mute\s+(?:the\s+)?(?:volume|sound|audio)|silence\s+audio|mute\s+my\s+pc|mute\s+karo|a?awaz\s+band(?:\s+karo)?|voice\s+band(?:\s+karo)?|sound\s+band(?:\s+karo)?|chup\s+ho\s+jao|म्यूट(?:\s*करो)?|आवाज\s*बंद(?:\s*करो)?)$/i.test(
      cleanVolInput
    )
  ) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'system.control',
      arguments: { action: 'mute' }
    };
  }
  if (
    /^(?:unmute|unmute\s+(?:the\s+)?(?:volume|sound|audio)|unmute\s+karo|a?awaz\s+kholo|voice\s+kholo|sound\s+kholo|अनम्यूट(?:\s*करो)?)$/i.test(
      cleanVolInput
    )
  ) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'system.control',
      arguments: { action: 'unmute' }
    };
  }
  if (
    /^(?:volume\s+up|turn\s+(?:up\s+)?(?:the\s+)?volume(?:\s+up)?|up\s+(?:the\s+)?volume|raise\s+(?:the\s+)?volume|increase\s+(?:the\s+)?volume|make\s+it\s+louder|louder|sound\s+up|voice\s+up|volume\s+high(?:\s+karo)?|volume\s+tez(?:\s+karo)?|tez\s+karo|volume\s+badha(?:o|\s+do)?|a?awaz\s+badha(?:o|\s+do)?|voice\s+badha(?:o|\s+do)?|sound\s+badha(?:o|\s+do)?|बढ़ाओ|आवाज\s*बढ़ाओ|वॉल्यूम\s*बढ़ाओ)$/i.test(
      cleanVolInput
    )
  ) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'system.control',
      arguments: { action: 'volume_up' }
    };
  }
  if (
    /^(?:volume\s+down|turn\s+(?:down\s+)?(?:the\s+)?volume(?:\s+down)?|down\s+(?:the\s+)?volume|lower\s+(?:the\s+)?volume|decrease\s+(?:the\s+)?volume|reduce\s+(?:the\s+)?volume|make\s+it\s+quieter|quieter|sound\s+down|voice\s+down|low\s+(?:the\s+)?volume|volume\s+low(?:\s+karo)?|volume\s+kam(?:\s+karo)?|a?awaz\s+kam(?:\s+karo)?|voice\s+kam(?:\s+karo)?|sound\s+kam(?:\s+karo)?|dheemi\s+karo|volume\s+dheemi(?:\s+karo)?|a?awaz\s+dheemi(?:\s+karo)?|कम\s*करो|आवाज\s*कम(?:\s*करो)?|वॉल्यूम\s*कम(?:\s*करो)?)$/i.test(
      cleanVolInput
    )
  ) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'system.control',
      arguments: { action: 'volume_down' }
    };
  }

  // 6. Antigravity Open: "open antigravity", "launch antigravity"
  if (/^(?:open|launch|start)\s+antigravity$/i.test(lower)) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'antigravity.open',
      arguments: {}
    };
  }

  // 7. Screen Vision: "what is on my screen", "screen par kya hai", "inspect screen"
  if (
    /^(?:what(?:'s|\s+is)\s+on\s+(?:my\s+)?screen|inspect\s+(?:my\s+)?screen|analyze\s+(?:my\s+)?screen|screen\s+(?:par|pe)\s+kya\s+hai|screen\s+dekho|स्क्रीन\s*(?:पर|पे)\s*क्या\s*है)$/i.test(
      lower
    )
  ) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'screen.inspect',
      arguments: { question: cleanInput }
    };
  }

  // 8. Morning / Executive Briefing
  if (
    /^(?:(?:give\s+me\s+)?(?:my\s+)?(?:morning|evening|daily|executive)\s+briefing|brief\s+me|aaj\s+ka\s+briefing|aaj\s+kya\s+hai)$/i.test(
      lower
    )
  ) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'system.briefing',
      arguments: {}
    };
  }

  // 9. Workspace Macros: coding mode, chill mode, focus mode
  const macroMatch = lower.match(
    /^(?:start|activate|enable|run|chalu\s+karo)\s+(coding|chill|focus)\s+mode(?:\s+chalu\s+karo)?$/i
  );
  if (macroMatch && macroMatch[1]) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'macro.run',
      arguments: { macro: `${macroMatch[1].toLowerCase()}_mode` }
    };
  }

  // 10. Clipboard Read: "what did I copy", "read clipboard", "clipboard me kya hai"
  if (
    /^(?:read\s+(?:my\s+)?clipboard|what\s+did\s+i\s+copy|what(?:'s|\s+is)\s+(?:in\s+|on\s+)?(?:my\s+)?clipboard|clipboard\s+(?:me|mein)\s+kya\s+hai)$/i.test(
      lower
    )
  ) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'clipboard.read',
      arguments: {}
    };
  }

  // 11. Window Minimize & Display Brightness & Media Playback Controls
  if (/^(?:minimize\s+all(?:\s+windows)?|show\s+desktop|sab\s+minimize\s+karo)$/i.test(lower)) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'system.control',
      arguments: { action: 'minimize_all' }
    };
  }

  const brightSetMatch = lower.match(/^(?:set\s+)?brightness\s+(?:to\s+)?(\d{1,3})\s*%?(?:\s*karo)?$/i);
  if (brightSetMatch && brightSetMatch[1]) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'system.control',
      arguments: { action: 'brightness_set', value: parseInt(brightSetMatch[1], 10) }
    };
  }
  if (/^(?:brightness\s+up|increase\s+brightness|brightness\s+badha(?:o|\s+do)?|ब्राइटनेस\s*बढ़ाओ)$/i.test(lower)) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'system.control',
      arguments: { action: 'brightness_up' }
    };
  }
  if (/^(?:brightness\s+down|decrease\s+brightness|lower\s+brightness|brightness\s+kam(?:\s+karo)?|ब्राइटनेस\s*कम(?:\s*करो)?)$/i.test(lower)) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'system.control',
      arguments: { action: 'brightness_down' }
    };
  }

  if (/^(?:play\s*pause|pause\s+(?:music|media|song|video)|resume\s+(?:music|media)|gaana\s+roko)$/i.test(lower)) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'system.control',
      arguments: { action: 'media_play_pause' }
    };
  }
  if (/^(?:next\s+(?:song|track|music)|agla\s+gaana)$/i.test(lower)) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'system.control',
      arguments: { action: 'media_next' }
    };
  }
  if (/^(?:previous\s+(?:song|track|music)|prev\s+(?:song|track)|pichla\s+gaana)$/i.test(lower)) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'system.control',
      arguments: { action: 'media_prev' }
    };
  }

  // 12. System Diagnostics / RAM / CPU Health
  if (
    /^(?:system\s+(?:health|diagnostics|status)|ram\s+usage|cpu\s+(?:usage|status)|memory\s+usage|laptop\s+health|system\s+kaisa\s+chal\s+raha\s+hai)$/i.test(
      lower
    )
  ) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'system.diagnostics',
      arguments: {}
    };
  }

  // 13. Find File in Workspace: "find file notes", "workspace me notes dhundho"
  const findFileMatch =
    lower.match(/^(?:find|search|locate)\s+(?:the\s+)?file\s+(.+)$/i) ||
    lower.match(/^(?:workspace\s+(?:me|mein)\s+)?(.+?)\s+(?:file\s+)?(?:dhundho|search\s+karo|find\s+karo)$/i);
  if (findFileMatch && findFileMatch[1]?.trim()) {
    const q = findFileMatch[1].trim().replace(/^["']|["']$/g, '');
    if (q.length >= 2 && !/^(?:chrome|youtube|weather|song|music)$/i.test(q)) {
      return {
        proposalId: `fast-${Date.now()}`,
        toolId: 'file.find',
        arguments: { query: q }
      };
    }
  }

  // 14. Window Focus / App Switcher: "switch to chrome", "focus vs code", "chrome par jao"
  const focusMatch =
    lower.match(/^(?:switch\s+to|focus(?:\s+on)?|bring\s+up)\s+(chrome|google\s+chrome|vscode|vs\s+code|code|notepad|calculator|antigravity|spotify|terminal)$/i) ||
    lower.match(/^(chrome|vscode|notepad|calculator|antigravity|spotify)\s+(?:par|pe)\s+jao$/i);
  if (focusMatch && focusMatch[1]) {
    let target = focusMatch[1].trim().toLowerCase();
    if (target === 'google chrome') target = 'Chrome';
    else if (target === 'vscode' || target === 'vs code' || target === 'code') target = 'Visual Studio Code';
    else if (target === 'antigravity') target = 'Antigravity';
    else target = target.charAt(0).toUpperCase() + target.slice(1);
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'system.control',
      arguments: { action: 'focus_app', target }
    };
  }

  // 15. Network & Wi-Fi Status: "check internet", "wifi status", "net chal raha hai kya"
  if (
    /^(?:check\s+(?:my\s+)?(?:internet|wifi|wi-fi|network)|wifi\s+status|internet\s+status|net\s+chal\s+raha\s+hai(?:\s+kya)?|internet\s+chal\s+raha\s+hai(?:\s+kya)?)$/i.test(
      lower
    )
  ) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'system.control',
      arguments: { action: 'network' }
    };
  }

  // 16. Workspace Content RAG Search: "search my notes for deployment", "mere notes me API dhundho"
  const ragMatch =
    lower.match(/^(?:search\s+(?:my\s+)?(?:notes|files|workspace|docs)\s+for|find\s+in\s+(?:my\s+)?(?:notes|files|workspace)\s+)(.+)$/i) ||
    lower.match(/^(?:mere\s+)?(?:notes|files|workspace)\s+(?:me|mein)\s+(.+?)\s+(?:dhundho|search\s+karo|batao)$/i);
  if (ragMatch && ragMatch[1]?.trim()) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'file.search_content',
      arguments: { query: ragMatch[1].trim().replace(/^["']|["']$/g, '') }
    };
  }

  // 17. Autonomous Glowing AI Cursor & Keyboard Control: "scroll down", "scroll up", "click on <target>", "type <text> on screen"
  if (/^(?:scroll\s+down|neeche\s+scroll\s+karo)$/i.test(lower)) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'desktop.act',
      arguments: { action: 'scroll', amount: -400 }
    };
  }
  if (/^(?:scroll\s+up|upar\s+scroll\s+karo)$/i.test(lower)) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'desktop.act',
      arguments: { action: 'scroll', amount: 400 }
    };
  }
  const visualClickMatch = lower.match(/^(?:click(?:\s+on)?|press)\s+(?:the\s+)?(.+?)(?:\s+button|\s+link)?$/i);
  if (visualClickMatch && visualClickMatch[1]?.trim() && !/^(?:that|it|here)$/i.test(visualClickMatch[1].trim())) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'desktop.act',
      arguments: { action: 'visual_click', target: visualClickMatch[1].trim() }
    };
  }
  const typeScreenMatch = trimmed.match(/^(?:type|write)\s+["']?(.+?)["']?\s+(?:on\s+screen|and\s+press\s+enter)$/i);
  if (typeScreenMatch && typeScreenMatch[1]?.trim()) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'desktop.act',
      arguments: {
        action: 'type',
        text: typeScreenMatch[1].trim(),
        pressEnter: /and\s+press\s+enter$/i.test(lower)
      }
    };
  }

  // 18. Interactive Playwright Browser Agent: "automate browser https://...", "inspect webpage https://..."
  const browserActMatch = trimmed.match(/^(?:automate\s+browser|inspect\s+(?:webpage|page|site)|read\s+(?:webpage|site))\s+(https?:\/\/\S+)$/i);
  if (browserActMatch && browserActMatch[1]) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'browser.act',
      arguments: { url: browserActMatch[1], steps: [{ action: 'extract' }] }
    };
  }

  // 18b. Handle AI Summarize / Fetch Leads: "Open instagram and summarize recent activity or key metrics"
  const handleBrowserMatch = lower.match(
    /^(?:open|check|on)\s+([a-z0-9_.-]+)(?:\s+and|\s*:)\s*(?:summarize|fetch|read|extract|inspect|check)\b/i
  );
  if (handleBrowserMatch && handleBrowserMatch[1]) {
    const targetKey = handleBrowserMatch[1].toLowerCase();
    const handles = loadSocialHandles();
    const found = handles.find(
      (h) => h.platform.toLowerCase() === targetKey || h.label.toLowerCase() === targetKey
    );
    if (found?.url) {
      return {
        proposalId: `fast-${Date.now()}`,
        toolId: 'browser.act',
        arguments: { url: found.url, steps: [{ action: 'extract' }] }
      };
    }
  }

  // 18c. Upload / Post to Social Handle: "upload it to instagram on the thrills page"
  const uploadToHandleMatch = lower.match(
    /^(?:please\s+)?(?:upload|post|share|publish)\s+(?:it|this|the\s+image|image|photo|pic|picture|reel)?\s*(?:to|on|par|pe)\s+(instagram|insta|facebook|fb|twitter|x|youtube|linkedin|telegram)(?:\s+(?:on|for|at|page)?\s*(?:the\s+)?([a-z0-9_.-]+?)(?:\s+page|\s+account|\s+profile)?)?$/i
  );
  if (uploadToHandleMatch && uploadToHandleMatch[1]) {
    let plat = uploadToHandleMatch[1].toLowerCase();
    if (plat === 'insta') plat = 'instagram';
    if (plat === 'fb') plat = 'facebook';
    if (plat === 'x') plat = 'twitter';
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'handles.open',
      arguments: { platform: plat }
    };
  }

  // 19. Social & Account Handles: "open my instagram", "mera telegram kholo", "list my handles"
  if (
    /^(?:list|show)\s+(?:my\s+)?(?:social\s+)?(?:handles|accounts)|mere\s+(?:accounts|handles)\s+(?:dikhao|batao)$/i.test(
      lower
    )
  ) {
    return {
      proposalId: `fast-${Date.now()}`,
      toolId: 'handles.list',
      arguments: {}
    };
  }

  const handleOpenMatch =
    lower.match(
      /^(?:please\s+|kripya\s+)?(?:open|launch|check)\s+(?:my\s+)?(instagram|insta|facebook|fb|twitter|x|telegram|whatsapp|linkedin|discord|youtube)\s*(?:account|handle|profile|channel)?$/i
    ) ||
    lower.match(
      /^(?:please\s+|kripya\s+)?(?:mera|meri|apna)?\s*(instagram|insta|facebook|fb|twitter|x|telegram|whatsapp|linkedin|discord|youtube)\s+(?:kholo|chalao|open\s+karo)$/i
    );
  if (handleOpenMatch && handleOpenMatch[1]) {
    let plat = handleOpenMatch[1].toLowerCase();
    if (plat === 'insta') plat = 'instagram';
    if (plat === 'fb') plat = 'facebook';
    if (plat === 'x') plat = 'twitter';
    // Keep bare "open youtube" going to app.open unless user said "my youtube" / "mera youtube"
    if (plat !== 'youtube' || /\b(?:my|mera|meri|channel)\b/i.test(lower)) {
      return {
        proposalId: `fast-${Date.now()}`,
        toolId: 'handles.open',
        arguments: { platform: plat }
      };
    }
  }

  // 19b. Dynamic Custom Website / Marketing Handle Voice Fast-Path ("open my HubSpot", "Semrush kholo")
  const customOpenMatch =
    lower.match(/^(?:please\s+|kripya\s+)?(?:open|launch|check)\s+(?:my\s+)?(.+?)(?:\s+website|\s+site|\s+dashboard|\s+handle)?$/i) ||
    lower.match(/^(?:please\s+|kripya\s+)?(?:mera|meri|apna)?\s*(.+?)\s+(?:kholo|chalao|open\s+karo)$/i);
  if (customOpenMatch && customOpenMatch[1]) {
    const candidate = customOpenMatch[1].trim().toLowerCase();
    if (candidate.length >= 2) {
      const configured = loadSocialHandles();
      const matched = configured.find(
        (h) =>
          h.enabled &&
          (h.platform.toLowerCase() === candidate || h.label.toLowerCase() === candidate)
      );
      if (matched) {
        return {
          proposalId: `fast-${Date.now()}`,
          toolId: 'handles.open',
          arguments: { platform: matched.platform }
        };
      }
    }
  }

  return undefined;
}

export function matchChainedFastPathProposals(input: string): ToolProposal[] | undefined {
  if (
    matchFastPathProposal(input) !== undefined &&
    !/\b(?:and|then|aur)\s+(?:upload|post|share|publish)\b/i.test(input)
  ) {
    return undefined;
  }
  const parts = input
    .trim()
    .split(/\s*(?:,?\s*\band\s+then\b|,?\s*\bthen\b|,?\s*\baur\s+fir\b|,?\s*\baur\b|,?\s*\band\b)\s*/i)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length < 2 || parts.length > 4) {
    return undefined;
  }
  const proposals: ToolProposal[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = matchFastPathProposal(parts[i]!);
    if (!p) return undefined;
    proposals.push({ ...p, proposalId: `chain-${Date.now()}-${i}` });
  }
  return proposals;
}

export function detectImplicitMemoryFact(input: string): string | undefined {
  const trimmed = input.trim().replace(/[.,!?;:।]+$/, '').trim();
  if (trimmed.length < 10 || trimmed.length > 180 || trimmed.includes('?')) {
    return undefined;
  }
  const patterns = [
    /^(?:i\s+(?:live|stay)\s+in\s+[a-zA-Z\s,'-]+)$/i,
    /^(?:i\s+(?:work\s+as|am)\s+(?:an?\s+)?(?:software|ai|ml|web|full[- ]?stack|backend|frontend|student|developer|engineer|designer|founder|doctor|teacher)[a-zA-Z\s,'-]*)$/i,
    /^(?:my\s+favorite\s+[a-zA-Z]+\s+is\s+[a-zA-Z0-9\s,'-]+)$/i,
    /^(?:main\s+[a-zA-Z\s]+\s+(?:me|mein)\s+rehta\s+hoon)$/i
  ];
  for (const pat of patterns) {
    if (pat.test(trimmed)) {
      return trimmed;
    }
  }
  return undefined;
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

const INFORMATIONAL_TOOLS = new Set([
  'file.read',
  'file.list_directory',
  'task.list',
  'calendar.list',
  'calendar.get',
  'memory.list',
  'crm.client_lookup',
  'crm.generate_report',
  'shell.execute',
  'system.info',
  'web.search'
]);

function shouldSynthesizeObservation(toolId: string, input: string): boolean {
  if (
    toolId === 'math.calculate' ||
    toolId === 'system.dateTime' ||
    toolId === 'app.open' ||
    toolId === 'system.control' ||
    toolId.startsWith('media.') ||
    toolId.startsWith('memory.')
  ) {
    return false;
  }
  if (INFORMATIONAL_TOOLS.has(toolId)) return true;
  const lower = input.toLowerCase();
  return (
    /\b(what|who|where|when|why|how|which|explain|tell me|show me|describe|analyze|summarize|status|report|list)\b/i.test(
      lower
    ) || lower.includes('?')
  );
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

      // Augment with Vector Embeddings RAG hits + active Handles context (non-fatal)
      if (memories.length < 5) {
        try {
          const ragHits = await searchVectorRag(parsed.data.input, { topK: 2 });
          if (ragHits.length > 0) {
            const seen = new Set(memories.map((m) => m.id));
            const extra: PromptMemoryItem[] = ragHits
              .filter((h) => !seen.has(h.id))
              .map((h) => ({ id: h.id, type: 'note' as const, content: `[${h.source}] ${h.text}` }));
            memories = [...memories, ...extra].slice(0, 5);
          }
        } catch {
          // non-fatal
        }
      }

      const prompt = buildPrompt(
        parsed.data.input,
        capability?.list() ?? [],
        memories,
        parsed.data.history ?? []
      );

      const trimmedInput = parsed.data.input.trim();
      const lowerInput = trimmedInput.toLowerCase();

      // ---------------------------------------------------------------------
      // 2b. Direct Conversational Fast-Paths (Wake-Word Call, Presence & Stop)
      // ---------------------------------------------------------------------

      // Stop or cancel command (e.g. "stop", "cancel", "shut up", "be quiet", "halt", "pause", "never mind")
      if (
        /^(?:please\s+)?(?:stop|cancel|halt|be\s+quiet|shut\s+up|never\s*mind|abort|pause|hush)[.!]?$/i.test(
          lowerInput
        ) ||
        /^(?:ultron\s+)?(?:stop|cancel|halt|be\s+quiet|shut\s+up|never\s*mind|abort|pause|hush)[.!]?$/i.test(
          lowerInput
        )
      ) {
        return {
          reply: 'Understood sir, stopping immediately. Standing by for your instructions.',
          model: 'ultron:fast-path',
          outcome: 'text'
        };
      }

      // Live status-aware response for "what are you doing?" / "hlo ultron what are you doing?" / "kya kar rahe ho"
      if (
        /\b(?:what\s+are\s+you\s+doing|what\s+r\s+u\s+doing|wyd|kya\s+kar\s+rahe?\s+ho|kya\s+kr\s+rhe?\s+ho|how\s+are\s+you|how\s+is\s+it\s+going)\b/i.test(
          lowerInput
        )
      ) {
        const activeHandlesCount = loadSocialHandles().filter((h) => h.enabled).length;
        const now12h = new Date().toLocaleTimeString(undefined, {
          hour: 'numeric',
          minute: '2-digit',
          hour12: true
        });
        return {
          reply: `Online and running smoothly, sir (${now12h}). I'm monitoring your local workspace, keeping ${activeHandlesCount} social & marketing handles ready for 1-click launch, and standing by on voice & AI tools. Want me to open a handle, check system health, or run your daily marketing digest?`,
          model: 'ultron:fast-path',
          outcome: 'text'
        };
      }

      // Greeting or wake-word presence check (e.g. "Ultron", "Hey Ultron", "Namaste Ultron", "Kaise ho Ultron")
      if (
        /^(?:hey|hi|hlo|hello|yo|namaste|नमस्ते)?\s*ultron\s*[.?!]*$/i.test(lowerInput) ||
        /^(?:are\s+you\s+there\s+ultron|ultron\s+are\s+you\s+there|are\s+you\s+listening|are\s+you\s+there|hello\s+ultron|hlo\s+ultron|hey\s+there|namaste\s+ultron|kaise\s+ho(?:\s+ultron)?|good\s+(?:morning|afternoon|evening)(?:\s+ultron)?)\??$/i.test(
          lowerInput
        )
      ) {
        return {
          reply: 'Yes, sir? Systems are online and I am listening. What are we working on?',
          model: 'ultron:fast-path',
          outcome: 'text'
        };
      }

      // Casual reactions, exclamations, or remarks (e.g. "look at that", "oh, shit", "wow", "cool", "nice", "awesome")
      if (
        /^(?:hey,?\s+)?(?:look\s+at\s+that|oh,?\s*(?:shit|god|lord|my\s+god|no)|damn|oops|whoops|wow|cool|awesome|nice|great|neat|alright|ok|okay|got\s+it|understood|i\s+see|interesting|haha|lol)[.!]?$/i.test(
          lowerInput
        )
      ) {
        return {
          reply: 'Indeed, sir. How may I assist you further?',
          model: 'ultron:fast-path',
          outcome: 'text'
        };
      }

      // ---------------------------------------------------------------------
      // 3. Fast-Path Intent Optimization (Chained or Single) or Model Generation
      // ---------------------------------------------------------------------

      // Auto-learn implicit personal facts into permanent memory safely
      const implicitFact = detectImplicitMemoryFact(parsed.data.input);
      if (implicitFact && proposalValidator !== undefined && toolRunner !== undefined) {
        const alreadyKnown = memories.some((m) =>
          m.content.toLowerCase().includes(implicitFact.toLowerCase())
        );
        if (!alreadyKnown) {
          try {
            const memInv = proposalValidator.validate({
              proposalId: `automem-${Date.now()}`,
              toolId: 'memory.remember',
              arguments: { content: implicitFact, type: 'fact' }
            });
            if (permissions) permissions.grant(memInv);
            await toolRunner.run(memInv);
          } catch {
            // non-fatal if memory tool is not registered in minimal test harnesses
          }
        }
      }

      // Multi-step chained fast-path execution (e.g. "check battery and open chrome")
      const chainedProposals = matchChainedFastPathProposals(parsed.data.input);
      if (
        chainedProposals !== undefined &&
        chainedProposals.length >= 2 &&
        proposalValidator !== undefined &&
        toolRunner !== undefined
      ) {
        const stepReplies: string[] = [];
        let lastInvocationMeta: ReturnType<typeof buildToolInvocationMetadata> | undefined;
        let lastResultMeta: ToolResult | undefined;

        for (const prop of chainedProposals) {
          const inv = proposalValidator.validate(prop);
          if (
            permissions &&
            (inv.toolId.startsWith('calendar.') ||
              inv.toolId.startsWith('task.') ||
              inv.toolId.startsWith('memory.') ||
              inv.toolId === 'file.write' ||
              inv.toolId === 'file.delete')
          ) {
            permissions.grant(inv);
          }
          const res = await toolRunner.run(inv);
          if (res.success && inv.toolId === 'media.generate_image') {
            const fp = (res.data as Record<string, unknown> | undefined)?.['filePath'];
            if (typeof fp === 'string') {
              stepReplies.push(
                formatToolExecutionReply(inv.toolId, inv.arguments, buildToolResultMetadata(res)) +
                  `\n\nSaved image path: \`${fp}\``
              );
              const bounded = buildToolResultMetadata(res);
              lastInvocationMeta = buildToolInvocationMetadata(inv.toolId, inv.invocationId, inv.arguments);
              lastResultMeta = bounded;
              continue;
            }
          }
          const bounded = buildToolResultMetadata(res);
          lastInvocationMeta = buildToolInvocationMetadata(inv.toolId, inv.invocationId, inv.arguments);
          lastResultMeta = bounded;
          if (!res.success) {
            stepReplies.push(`Step ${inv.toolId} failed: ${res.errorMessage ?? 'unknown error'}`);
            break;
          }
          stepReplies.push(formatToolExecutionReply(inv.toolId, inv.arguments, bounded));
        }

        return {
          reply: stepReplies.join('\n\n'),
          model: 'ultron:fast-path-chain',
          outcome: 'tool_executed',
          ...(lastInvocationMeta ? { toolInvocation: lastInvocationMeta } : {}),
          ...(lastResultMeta ? { toolResult: lastResultMeta } : {})
        };
      }

      const fastProposal = matchFastPathProposal(parsed.data.input);
      let toolProposal: ToolProposal | undefined;
      let modelName = 'ultron:fast-path';

      if (fastProposal !== undefined && proposalValidator !== undefined && toolRunner !== undefined) {
        toolProposal = fastProposal;
      } else {
        let generated;

        try {
          generated = await provider.generate({
            prompt,
            ...(parsed.data.model !== undefined ? { model: parsed.data.model } : {}),
            ...(parsed.data.images !== undefined ? { images: parsed.data.images } : {})
          });
          modelName = generated.model;
        } catch (error) {
          if (error instanceof LLMProviderError) {
            throw new OrchestrationError(error.code, error.message);
          }

          throw new OrchestrationError(
            'provider_unavailable',
            'The language model provider encountered an unexpected error.'
          );
        }

        toolProposal = parseToolProposal(generated.text);

        if (toolProposal === undefined) {
          const { thought, reply } = extractReasoningAndReply(generated.text);
          return {
            reply,
            ...(thought !== undefined ? { thought } : {}),
            model: modelName,
            outcome: 'text'
          };
        }

        // SAFETY & POLICY GUARD: Prevent tool calls when input expresses negation, denial, or protest
        const isNegatedOrProtest =
          /\b(?:i\s+didn'?t|i\s+don'?t|never)\s+(?:even\s+)?(?:give\s+you\s+(?:any\s+(?:kind\s+of\s+)?command|permission)|tell\s+you\s+to|ask\s+you\s+to|want\s+you\s+to)\b/i.test(
            lowerInput
          ) ||
          /\b(?:why\s+(?:did\s+you|are\s+you)\s+(?:open|launch|start|calculate|do))\b/i.test(lowerInput) ||
          /\b(?:don'?t\s+(?:open|launch|start|run|play|calculate|do))\b/i.test(lowerInput) ||
          /\b(?:i\s+don'?t\s+even\s+give\s+you\s+any\s+kind\s+of\s+command)\b/i.test(lowerInput);

        if (isNegatedOrProtest) {
          return {
            reply:
              'Understood sir, my apologies. I have cancelled the action and will not open anything. Standing by for your instructions.',
            model: modelName,
            outcome: 'text'
          };
        }

        // INTENT GUARD: Prevent hallucinated app.open (especially Calculator) when user did not ask to open an app
        if (toolProposal.toolId === 'app.open') {
          const proposedApp = String(toolProposal.arguments['app'] ?? '').trim().toLowerCase();
          const hasOpenVerb =
            /\b(open|launch|start|run|play|visit|go\s+to|kholo|chalao|shuru|खोलो|चलाओ)\b/i.test(
              lowerInput
            );
          const isCalcProposal = proposedApp === 'calculator' || proposedApp === 'calc';
          const userMentionedCalc = /\b(calculator|calc|कैलकुलेटर)\b/i.test(lowerInput);
          if (!hasOpenVerb || (isCalcProposal && !userMentionedCalc)) {
            return {
              reply: 'Standing by, sir. How may I assist you?',
              model: modelName,
              outcome: 'text'
            };
          }
        }

        // INTENT GUARD: Prevent hallucinated system.control actions when user did not request system control
        if (toolProposal.toolId === 'system.control') {
          const isSystemControlIntent =
            /\b(volume|sound|audio|awaz|aawaz|voice|mute|unmute|louder|quieter|kam|badha|tez|dheemi|lock|battery|charge|brightness|minimize|play|pause|next|prev|previous|wifi|wi-fi|internet|network|switch|focus)\b/i.test(
              lowerInput
            );
          if (!isSystemControlIntent) {
            return {
              reply: 'Standing by, sir. How may I assist you?',
              model: modelName,
              outcome: 'text'
            };
          }
        }

        // INTENT GUARD: Prevent hallucinated calendar actions when user did not mention calendar or meetings,
        // or when user asked a broad "plan my day" without specifying what event or time to schedule.
        if (toolProposal.toolId.startsWith('calendar.')) {
          const isCalendarIntent =
            /\b(calendar|meeting|appointment|schedule|event|remind|reminder|sync|call|catch\s*up)\b/i.test(
              lowerInput
            );
          const isGenericDayPlan =
            toolProposal.toolId === 'calendar.create' &&
            /\b(plan\s+my\s+day|day\s+plan|plan\s+a\s+focus|mere\s+lie\s+day\s+plan)\b/i.test(
              lowerInput
            ) &&
            !/\b(\d{1,2}(:\d{2})?\s*(am|pm|baje)|at\s+\d{1,2})\b/i.test(lowerInput);

          if (!isCalendarIntent || isGenericDayPlan) {
            return {
              reply: isGenericDayPlan
                ? 'Sure sir — before I schedule anything on your calendar, what tasks, priorities, and timings would you like to include in your plan today?'
                : generated.text.trim().startsWith('{') || generated.text.trim().startsWith('```')
                  ? 'Understood sir. How may I assist you?'
                  : generated.text,
              model: modelName,
              outcome: 'text'
            };
          }
        }

        // SAFETY & POLICY GUARD: Prevent hallucinated tool calls on identity queries or memory deletions on questions
        const isNameQuery =
          /\b(what(?:'s|\s+is)\s+my\s+name|who\s+am\s+i|tell\s+me\s+my\s+name|do\s+you\s+know\s+my\s+name|what\s+is\s+my\s+identity|mera\s+naam\s+kya\s+hai|mera\s+naam|main\s+kaun\s+hoon|mujhe\s+jaante\s+ho)\b/i.test(
            lowerInput
          );
        if (isNameQuery) {
          const nameItem = memories.find(
            (m) =>
              /\b(?:name\s+is|call\s+me|user\s+name\s+is)\b/i.test(m.content) ||
              /\bDhruv\b/i.test(m.content)
          );
          const nameMatch = nameItem?.content.match(
            /(?:(?:my\s+name\s+is|user\s+name\s+is|call\s+me)\s+|^)([a-zA-Z\s'-]+?)(?:\s*,|\s+engineer|\s+is|\.|$)/i
          );
          const userName =
            nameMatch?.[1]?.trim() ||
            (nameItem?.content.includes('Dhruv') ? 'Dhruv Sharma' : undefined);

          if (userName) {
            const profileItem = memories.find(
              (m) => m.content !== nameItem?.content && m.content.toLowerCase().includes('engineer')
            );
            const extraInfo = profileItem
              ? ` You are recorded in my archives as an ${profileItem.content.replace(/^.*?,\s*/, '')}.`
              : '';
            return {
              reply: `Your name is **${userName}**, sir.${extraInfo}\n\nAll your preferences and memories are securely preserved in your permanent memory archives. Done.`,
              model: modelName,
              outcome: 'text'
            };
          }
        }

        if (toolProposal.toolId === 'memory.forget') {
          const isExplicitDeletion = /\b(forget|delete|remove|erase|clear|purge|drop)\b/i.test(lowerInput);
          const isQuestion =
            /\b(what|who|where|when|why|how|which|whose|tell me|do you know|can you find)\b/i.test(lowerInput) ||
            lowerInput.includes('?');

          if (!isExplicitDeletion || isQuestion) {
            return {
              reply:
                memories.length > 0
                  ? `Here is what I have preserved in your memory archives, sir:\n\n${memories.map((m) => `- **[${m.type}]** ${m.content}`).join('\n')}`
                  : 'I checked your memory archives, sir: no stored notes or preferences were found matching your request.',
              model: modelName,
              outcome: 'text'
            };
          }
        }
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
          model: modelName,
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
          const isQuestion =
            /\b(what|who|where|when|why|how|which|whose|tell me|do you know|can you find)\b/i.test(lowerInput) ||
            lowerInput.includes('?');

          if (isQuestion && memories.length > 0) {
            return {
              reply: `Here is what I have preserved in your memory archives, sir:\n\n${memories.map((m) => `- **[${m.type}]** ${m.content}`).join('\n')}`,
              model: modelName,
              outcome: 'text'
            };
          }

          return {
            reply: 'The model proposed an invalid tool invocation.',
            model: modelName,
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
          model: modelName,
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
            model: modelName,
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

        let replyText = formatToolExecutionReply(
          invocation.toolId,
          invocation.arguments,
          boundedResult
        );

        // -------------------------------------------------------------------
        // ReAct Observation Synthesis Pass (ADR-040 Brain Intelligence Upgrade)
        //
        // When an informational or inspection tool executes and returns data,
        // feed the observation data back to the LLM to generate an articulate,
        // context-rich response tailored to the owner's request.
        // -------------------------------------------------------------------
        let synthThought: string | undefined;

        if (
          result.data !== undefined &&
          shouldSynthesizeObservation(invocation.toolId, parsed.data.input)
        ) {
          try {
            const dataString = JSON.stringify(result.data, null, 2);
            const truncatedData =
              dataString.length > 3500 ? `${dataString.slice(0, 3500)}\n...[truncated]` : dataString;

            const synthPrompt =
              `You are ULTRON, the owner's highly intelligent, loyal personal AI assistant.\n` +
              `The owner's request: "${parsed.data.input}"\n\n` +
              `Tool "${invocation.toolId}" was executed with arguments:\n` +
              `${JSON.stringify(invocation.arguments, null, 2)}\n\n` +
              `Tool Observation Data:\n${truncatedData}\n\n` +
              `Now, as ULTRON, formulate your final comprehensive, articulate, polite response to the owner. ` +
              `Address the owner respectfully as "sir", be concise yet thorough, and directly answer their request using this observation data. ` +
              `Do NOT generate any JSON tool proposals. Respond in clean markdown prose.`;

            const synthGen = await provider.generate({
              prompt: synthPrompt,
              ...(parsed.data.model !== undefined ? { model: parsed.data.model } : {})
            });

            const textCandidate = synthGen.text.trim();
            const nextProposal = parseToolProposal(textCandidate);
            if (nextProposal !== undefined && proposalValidator !== undefined && toolRunner !== undefined) {
              try {
                const nextInv = proposalValidator.validate(nextProposal);
                if (
                  permissions &&
                  (nextInv.toolId.startsWith('calendar.') ||
                    nextInv.toolId.startsWith('task.') ||
                    nextInv.toolId.startsWith('memory.') ||
                    nextInv.toolId === 'file.write' ||
                    nextInv.toolId === 'file.delete')
                ) {
                  permissions.grant(nextInv);
                }
                const nextRes = await toolRunner.run(nextInv);
                if (nextRes.success) {
                  const nextBounded = buildToolResultMetadata(nextRes);
                  replyText = `${replyText}\n\n${formatToolExecutionReply(nextInv.toolId, nextInv.arguments, nextBounded)}`;
                }
              } catch {
                // Ignore invalid follow-up proposals safely
              }
            } else if (
              textCandidate.length > 0 &&
              !textCandidate.startsWith('{') &&
              !textCandidate.startsWith('```json')
            ) {
              const { thought, reply } = extractReasoningAndReply(textCandidate);
              replyText = reply;
              if (thought !== undefined) {
                synthThought = thought;
              }
              modelName = synthGen.model;
            }
          } catch {
            // Gracefully keep formatToolExecutionReply if synthesis fails or is mocked
          }
        }

        return {
          reply: replyText,
          ...(synthThought !== undefined ? { thought: synthThought } : {}),
          model: modelName,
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
              model: modelName,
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
              model: modelName,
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
            model: modelName,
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
          model: modelName,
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

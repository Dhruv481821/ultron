import type { ToolDefinition } from '@ultron/contracts';
import type { ToolImplementation } from './runner.js';

/**
 * system.echo - GREEN simulation tool.
 *
 * This tool exists solely to prove the complete security pipeline end-to-end
 * without any real-world side effect. It has no access to filesystem, shell,
 * network, credentials, or environment variables.
 *
 * Input:  { message: string }
 * Output: { echo: string }
 */
export const ECHO_TOOL_ID = 'system.echo';

export const echoToolDefinition: ToolDefinition = Object.freeze({
  id: ECHO_TOOL_ID,
  name: 'Echo',
  description:
    'Returns the supplied message unchanged. Simulation-only tool with no external side effects.',
  riskClassification: 'GREEN',
  inputSchema: {
    type: 'object',
    properties: {
      message: { type: 'string', description: 'The message to echo back.' }
    },
    required: ['message']
  },
  outputDescription: 'An object containing the echoed message: { echo: string }',
  timeoutMs: 5_000
});

/**
 * The echo tool implementation.
 *
 * Receives only validated arguments. Has no ambient access to any system
 * resource. Returns a bounded, deterministic result.
 */
export const echoToolImplementation: ToolImplementation = async (
  args: Record<string, unknown>
): Promise<Record<string, unknown>> => {
  const message = args['message'];
  if (typeof message !== 'string') {
    throw new Error("echo tool requires a 'message' argument of type string.");
  }
  return { echo: message };
};

/**
 * A fake BLOCKED financial tool definition.
 *
 * This definition exists ONLY to prove that the policy gateway blocks
 * financial-risk tools. It has zero implementation - the policy will
 * prevent execution before any implementation is ever called.
 *
 * Must never be given an implementation. Must never perform any financial
 * operation. Must remain BLOCKED.
 */
export const FINANCE_TRANSFER_TOOL_ID = 'finance.transfer';

export const financeTransferToolDefinition: ToolDefinition = Object.freeze({
  id: FINANCE_TRANSFER_TOOL_ID,
  name: 'Financial Transfer (blocked)',
  description:
    'Simulation-only definition. Represents a financial transfer action that is unconditionally blocked.',
  riskClassification: 'BLOCKED',
  inputSchema: {
    type: 'object',
    properties: {
      amount: { type: 'number' },
      recipient: { type: 'string' }
    },
    required: ['amount', 'recipient']
  },
  outputDescription: 'Never executed. Blocked by policy.',
  timeoutMs: 30_000
});

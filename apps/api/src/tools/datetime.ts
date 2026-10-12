import type { ToolDefinition } from '@ultron/contracts';
import type { ToolImplementation } from './runner.js';

export const DATE_TIME_TOOL_ID = 'system.dateTime';

export function createDateTimeToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: DATE_TIME_TOOL_ID,
    name: 'Current Date and Time',
    description: 'Returns the current date and time.',
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: {},
      required: []
    },
    outputDescription: 'An object with the current time: { iso: string, epochMs: number }',
    timeoutMs: 2_000
  });
}

export const dateTimeToolImplementation: ToolImplementation = async () => {
  const now = new Date();
  return { iso: now.toISOString(), epochMs: now.getTime() };
};

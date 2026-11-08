import type { ToolDefinition } from '@ultron/contracts';
import type { ToolImplementation } from './runner.js';

export const MEMORY_REMEMBER_TOOL_ID = 'memory.remember';
export const MEMORY_FORGET_TOOL_ID = 'memory.forget';
export const MEMORY_LIST_TOOL_ID = 'memory.list';

export type MemoryWriter = (
  content: string,
  type?: string
) => Promise<Record<string, unknown>> | Record<string, unknown>;

export type MemoryRemover = (criteria: {
  id?: string | undefined;
  query?: string | undefined;
}) => Promise<Record<string, unknown>> | Record<string, unknown>;

export type MemoryLister = (criteria: {
  query?: string | undefined;
  type?: string | undefined;
}) => Promise<Record<string, unknown>> | Record<string, unknown>;

export function createMemoryRememberToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: MEMORY_REMEMBER_TOOL_ID,
    name: 'Remember Fact or Preference',
    description:
      'Stores a factual statement, personal preference, or note into local memory for future recall.',
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: {
        content: {
          type: 'string',
          description: 'The exact statement, fact, or preference to remember.'
        },
        type: {
          type: 'string',
          enum: ['fact', 'preference', 'project', 'note', 'task', 'entity'],
          description: 'The classification of this memory. Defaults to "fact".'
        }
      },
      required: ['content']
    },
    outputDescription:
      'Confirmation of the saved memory: { id: string, content: string, type: string, status: "stored" }',
    timeoutMs: 5_000
  });
}

export function createMemoryRememberImplementation(remember: MemoryWriter): ToolImplementation {
  return async (args): Promise<Record<string, unknown>> => {
    const content = args['content'];
    if (typeof content !== 'string' || content.trim().length === 0) {
      throw new Error("memory.remember requires a non-empty 'content' string.");
    }

    const type = typeof args['type'] === 'string' ? args['type'] : 'fact';
    return await remember(content.trim(), type);
  };
}

export function createMemoryForgetToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: MEMORY_FORGET_TOOL_ID,
    name: 'Forget Memory',
    description:
      'Permanently deletes a stored fact, preference, or note from memory by its id or keyword query. ONLY use this when the user explicitly commands to forget, delete, or erase a memory. NEVER use this to answer questions or lookup information.',
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'The unique ID of the memory item to forget.'
        },
        query: {
          type: 'string',
          description: 'Keyword phrase to find and forget memories matching this topic.'
        }
      },
      required: []
    },
    outputDescription:
      'Result of the forget operation: { deleted: number, status: "forgotten" | "not_found" }',
    timeoutMs: 5_000
  });
}

export function createMemoryForgetImplementation(remove: MemoryRemover): ToolImplementation {
  return async (args): Promise<Record<string, unknown>> => {
    const id = typeof args['id'] === 'string' ? args['id'].trim() : undefined;
    const query = typeof args['query'] === 'string' ? args['query'].trim() : undefined;

    if (!id && !query) {
      throw new Error("memory.forget requires either an 'id' or a 'query' string.");
    }

    return await remove({ id, query });
  };
}

export function createMemoryListToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: MEMORY_LIST_TOOL_ID,
    name: 'List Memories',
    description:
      'Lists stored memory records, optionally filtered by keyword query or memory type.',
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Optional keyword or topic filter.'
        },
        type: {
          type: 'string',
          enum: ['fact', 'preference', 'project', 'note', 'task', 'entity'],
          description: 'Optional memory type classification.'
        }
      },
      required: []
    },
    outputDescription:
      'List of active memory records: { count: number, memories: Array<{ id, type, content }> }',
    timeoutMs: 5_000
  });
}

export function createMemoryListImplementation(listMemories: MemoryLister): ToolImplementation {
  return async (args): Promise<Record<string, unknown>> => {
    const query = typeof args['query'] === 'string' ? args['query'].trim() : undefined;
    const type = typeof args['type'] === 'string' ? args['type'].trim() : undefined;

    return await listMemories({ query, type });
  };
}

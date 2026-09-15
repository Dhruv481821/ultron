import type { ToolDefinition } from '@ultron/contracts';

/**
 * The tool registry holds trusted, application-defined tool definitions.
 *
 * SECURITY BOUNDARY: Only application code may register tools. The LLM must
 * never be able to register, modify, or override a tool definition or its risk
 * classification. The registry is treated as trusted application state.
 */
export interface ToolRegistry {
  /** Register a tool definition. Throws if the ID is already registered. */
  register(tool: ToolDefinition): void;
  /** Retrieve a tool by ID. Returns undefined if not found. */
  get(toolId: string): ToolDefinition | undefined;
  /** List all registered tool definitions. */
  list(): ReadonlyArray<ToolDefinition>;
}

/** Error thrown when a duplicate tool ID is registered. */
export class ToolRegistrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolRegistrationError';
  }
}

/** Error thrown when a tool definition fails validation. */
export class InvalidToolDefinitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidToolDefinitionError';
  }
}

function validateDefinition(tool: ToolDefinition): void {
  if (!tool.id || tool.id.trim().length === 0) {
    throw new InvalidToolDefinitionError('Tool definition must have a non-empty id.');
  }
  if (!tool.name || tool.name.trim().length === 0) {
    throw new InvalidToolDefinitionError('Tool definition must have a non-empty name.');
  }
  if (!tool.description || tool.description.trim().length === 0) {
    throw new InvalidToolDefinitionError('Tool definition must have a non-empty description.');
  }
  const valid = ['GREEN', 'YELLOW', 'RED', 'BLOCKED'];
  if (!valid.includes(tool.riskClassification)) {
    throw new InvalidToolDefinitionError(
      `Tool risk classification must be one of ${valid.join(', ')}.`
    );
  }
  if (
    typeof tool.inputSchema !== 'object' ||
    tool.inputSchema === null ||
    Array.isArray(tool.inputSchema)
  ) {
    throw new InvalidToolDefinitionError('Tool inputSchema must be a non-null object.');
  }
}

/**
 * Create an in-memory tool registry.
 *
 * The returned registry is the sole trusted source of tool metadata.
 * No external input (including LLM output) may call register() or alter
 * existing entries.
 */
export function createToolRegistry(): ToolRegistry {
  const store = new Map<string, ToolDefinition>();

  return {
    register(tool: ToolDefinition): void {
      validateDefinition(tool);
      if (store.has(tool.id)) {
        throw new ToolRegistrationError(
          `Tool '${tool.id}' is already registered. Duplicate tool IDs are not allowed.`
        );
      }
      // Freeze the definition so callers cannot mutate risk classification
      // or other fields after registration.
      store.set(tool.id, Object.freeze({ ...tool }));
    },

    get(toolId: string): ToolDefinition | undefined {
      return store.get(toolId);
    },

    list(): ReadonlyArray<ToolDefinition> {
      return Array.from(store.values());
    }
  };
}

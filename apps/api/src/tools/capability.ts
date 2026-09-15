import type { ToolCapability } from '@ultron/contracts';
import type { ToolRegistry } from './registry.js';

/**
 * A read-only projection over the trusted ToolRegistry.
 *
 * SECURITY BOUNDARY: The capability view exposes only safe, public metadata
 * about registered tools. It must never expose implementation functions,
 * module paths, credentials, tokens, environment variables, or any internal
 * application state. The underlying ToolRegistry remains the sole authoritative
 * source; the view is derived and defensive.
 *
 * The LLM may receive capability metadata to understand available tools, but
 * it cannot register tools, modify definitions, alter risk classifications, or
 * inject implementations through this interface.
 */
export interface ToolCapabilityView {
  /**
   * Return a defensive snapshot of all registered tool capabilities.
   *
   * Each ToolCapability is a safe projection of the corresponding
   * ToolDefinition. The returned array is a copy; mutations do not affect
   * the registry.
   */
  list(): ReadonlyArray<ToolCapability>;

  /**
   * Return the capability for a single registered tool by ID.
   *
   * Returns undefined for any unknown tool ID; never fabricates a capability.
   */
  get(toolId: string): ToolCapability | undefined;
}

/**
 * Project a ToolDefinition to a ToolCapability.
 *
 * Only safe, public fields are included. No implementation reference,
 * no module path, no credential, no token, and no internal metadata.
 */
function toCapability(def: {
  id: string;
  name: string;
  description: string;
  riskClassification: import('@ultron/contracts').RiskClassification;
  inputSchema: Record<string, unknown>;
  outputDescription: string;
}): ToolCapability {
  // Return a frozen object so the caller cannot mutate the projected capability.
  return Object.freeze({
    id: def.id,
    name: def.name,
    description: def.description,
    riskClassification: def.riskClassification,
    inputSchema: def.inputSchema,
    outputDescription: def.outputDescription
  });
}

/**
 * Create a capability view backed by the supplied registry.
 *
 * The view is live — it always reads the current state of the registry at the
 * time of each call. Registration of new tools after construction is
 * immediately reflected.
 */
export function createCapabilityView(registry: ToolRegistry): ToolCapabilityView {
  return {
    list(): ReadonlyArray<ToolCapability> {
      return registry.list().map(toCapability);
    },

    get(toolId: string): ToolCapability | undefined {
      const def = registry.get(toolId);
      if (!def) return undefined;
      return toCapability(def);
    }
  };
}

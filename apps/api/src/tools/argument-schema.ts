import type { ToolDefinition } from '@ultron/contracts';

/**
 * Argument validation against a tool's trusted input schema.
 *
 * One implementation shared by ProposalValidator (early, friendly errors) and
 * ToolRunner (authoritative, immediately before policy and execution), so the
 * two cannot drift apart and a ToolInvocation that did not come through the
 * proposal path is checked exactly the same way.
 *
 * This is deliberately a small subset of JSON Schema: required fields, the
 * primitive/array/object `type` of declared properties, and `enum`. Extra,
 * undeclared properties are allowed and treated as data (they never reach
 * policy, risk or capability decisions). Unknown schema `type` tags are
 * ignored: schemas come from trusted application code, not from the model.
 */

/** Largest serialized arguments object any tool invocation may carry. */
export const MAX_TOOL_ARGUMENT_BYTES = 64 * 1024;

export type ArgumentViolation =
  | { code: 'missing_required_argument'; field: string }
  | { code: 'invalid_argument_type'; field: string; expected: string; actual: string }
  | { code: 'invalid_argument_value'; field: string }
  | { code: 'arguments_too_large' }
  | { code: 'arguments_not_serializable' };

function describeType(value: unknown): string {
  if (value === null) {
    return 'null';
  }

  return Array.isArray(value) ? 'array' : typeof value;
}

function matchesType(expected: string, value: unknown): boolean | undefined {
  switch (expected) {
    case 'string':
      return typeof value === 'string';
    case 'boolean':
      return typeof value === 'boolean';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'array':
      return Array.isArray(value);
    case 'object':
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    case 'null':
      return value === null;
    default:
      return undefined; // unknown tag: not enforced
  }
}

export function findArgumentViolation(
  definition: ToolDefinition,
  argumentsValue: Record<string, unknown>
): ArgumentViolation | undefined {
  try {
    const serialized = JSON.stringify(argumentsValue);

    if (typeof serialized !== 'string') {
      return { code: 'arguments_not_serializable' };
    }

    if (Buffer.byteLength(serialized, 'utf8') > MAX_TOOL_ARGUMENT_BYTES) {
      return { code: 'arguments_too_large' };
    }
  } catch {
    return { code: 'arguments_not_serializable' };
  }

  const required = Array.isArray(definition.inputSchema['required'])
    ? definition.inputSchema['required'].filter(
        (field: unknown): field is string => typeof field === 'string'
      )
    : [];

  for (const field of required) {
    // Own properties only: "toString" or "__proto__" must not satisfy a requirement.
    if (!Object.hasOwn(argumentsValue, field)) {
      return { code: 'missing_required_argument', field };
    }
  }

  const properties = definition.inputSchema['properties'];

  if (properties === null || typeof properties !== 'object' || Array.isArray(properties)) {
    return undefined;
  }

  const propertyMap = properties as Record<string, unknown>;

  for (const [key, value] of Object.entries(argumentsValue)) {
    if (!Object.hasOwn(propertyMap, key)) {
      continue;
    }

    const schemaProperty = propertyMap[key];

    if (schemaProperty === null || typeof schemaProperty !== 'object') {
      continue;
    }

    const declared = schemaProperty as Record<string, unknown>;
    const expected = declared['type'];

    if (typeof expected === 'string' && matchesType(expected, value) === false) {
      return {
        code: 'invalid_argument_type',
        field: key,
        expected,
        actual: describeType(value)
      };
    }

    const allowed = declared['enum'];

    if (Array.isArray(allowed) && !allowed.some((candidate) => Object.is(candidate, value))) {
      return { code: 'invalid_argument_value', field: key };
    }
  }

  return undefined;
}

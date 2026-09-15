import { randomUUID } from 'node:crypto';
import type { ProposalValidationErrorCode, ToolInvocation, ToolProposal } from '@ultron/contracts';
import type { ToolRegistry } from './registry.js';

/**
 * Typed error thrown when a ToolProposal fails validation.
 *
 * The message is safe to log; it contains no secrets, no stack traces, and no
 * internal topology. The code identifies the failure category.
 */
export class ProposalValidationError extends Error {
  readonly code: ProposalValidationErrorCode;

  constructor(code: ProposalValidationErrorCode, message: string) {
    super(message);
    this.name = 'ProposalValidationError';
    this.code = code;
  }
}

/**
 * The proposal validator converts an untrusted ToolProposal into a trusted
 * ToolInvocation suitable for the existing ToolRunner pipeline.
 *
 * SECURITY BOUNDARY: This is the controlled bridge between external/LLM intent
 * and application-controlled execution.
 *
 * Guarantees:
 * - The resulting ToolInvocation uses only the trusted tool ID from the registry.
 * - Risk classification is NEVER derived from the proposal; it comes from the
 *   registered ToolDefinition evaluated by the PolicyGateway.
 * - No implementation, function reference, module path, executable code,
 *   credential, token, or permission grant may enter the ToolInvocation.
 * - Unknown tool IDs fail closed.
 * - Missing required arguments fail closed.
 * - The validator never executes the tool or grants approval.
 */
export interface ProposalValidator {
  /**
   * Validate an untrusted ToolProposal and produce a trusted ToolInvocation.
   *
   * Throws ProposalValidationError on any validation failure; never returns a
   * partial or unvalidated result.
   *
   * The caller must then pass the ToolInvocation to the ToolRunner, which will
   * apply policy, approval, and audit checks before execution.
   */
  validate(proposal: ToolProposal): ToolInvocation;
}

/**
 * Create a ProposalValidator backed by the supplied registry.
 *
 * The validator reads the current registry state at validation time, so tools
 * registered after construction are immediately available.
 */
export function createProposalValidator(registry: ToolRegistry): ProposalValidator {
  return {
    validate(proposal: ToolProposal): ToolInvocation {
      // ------------------------------------------------------------------
      // 1. Validate the proposal ID.
      // A missing or empty proposal ID is rejected; it must be a non-empty
      // string. This is the caller's correlation handle, not a trust token.
      // ------------------------------------------------------------------
      if (typeof proposal.proposalId !== 'string' || proposal.proposalId.trim().length === 0) {
        throw new ProposalValidationError(
          'invalid_proposal_id',
          'Proposal ID must be a non-empty string.'
        );
      }

      // ------------------------------------------------------------------
      // 2. Validate the tool ID format.
      // Must be a non-empty string. An empty string cannot match any
      // registered tool, but we fail with a specific code for clarity.
      // ------------------------------------------------------------------
      if (typeof proposal.toolId !== 'string' || proposal.toolId.trim().length === 0) {
        throw new ProposalValidationError('invalid_tool_id', 'Tool ID must be a non-empty string.');
      }

      // ------------------------------------------------------------------
      // 3. Resolve the tool ID against the trusted registry.
      // The proposal's toolId must match a registered ToolDefinition exactly.
      // An unknown ID fails closed; the LLM cannot fabricate a tool.
      // ------------------------------------------------------------------
      const tool = registry.get(proposal.toolId);
      if (!tool) {
        throw new ProposalValidationError(
          'unknown_tool',
          `Tool '${proposal.toolId}' is not registered. Only trusted application-defined tools may be proposed.`
        );
      }

      // ------------------------------------------------------------------
      // 4. Validate required arguments against the registered input schema.
      // Required fields must all be present. We use the trusted schema from
      // the registry, never any schema supplied by the proposal.
      // ------------------------------------------------------------------
      const requiredFields = Array.isArray(tool.inputSchema['required'])
        ? (tool.inputSchema['required'] as string[])
        : [];

      for (const field of requiredFields) {
        if (!(field in proposal.arguments)) {
          throw new ProposalValidationError(
            'missing_required_argument',
            `Required argument '${field}' is missing for tool '${tool.id}'.`
          );
        }
      }

      // ------------------------------------------------------------------
      // 5. Validate argument types against the registered schema properties.
      // We check only the type tag in the schema; full JSON Schema validation
      // is a future hardening step. Arguments that cannot match the expected
      // type are rejected.
      // ------------------------------------------------------------------
      const properties = tool.inputSchema['properties'];
      if (properties !== null && typeof properties === 'object' && !Array.isArray(properties)) {
        const propMap = properties as Record<string, unknown>;
        for (const [key, value] of Object.entries(proposal.arguments)) {
          const schemaProp = propMap[key];
          if (schemaProp !== null && typeof schemaProp === 'object' && !Array.isArray(schemaProp)) {
            const expectedType = (schemaProp as Record<string, unknown>)['type'];
            if (typeof expectedType === 'string') {
              const actualType = typeof value;
              // Map JSON Schema primitive types to JS typeof results.
              const typeMap: Record<string, string> = {
                string: 'string',
                number: 'number',
                boolean: 'boolean',
                integer: 'number',
                object: 'object'
              };
              const expectedJs = typeMap[expectedType];
              if (expectedJs !== undefined && actualType !== expectedJs) {
                throw new ProposalValidationError(
                  'invalid_argument_type',
                  `Argument '${key}' for tool '${tool.id}' must be of type '${expectedType}', got '${actualType}'.`
                );
              }
            }
          }
        }
      }

      // ------------------------------------------------------------------
      // 6. Produce a trusted ToolInvocation.
      //
      // The invocationId is a fresh UUID generated by the application, not
      // the proposal ID. The toolId is taken from the registered definition,
      // not from the proposal string directly, ensuring identity integrity.
      // Arguments are a shallow copy of the proposal's sanitised arguments;
      // no risk classification, implementation, or executable content is
      // included. The ToolRunner will derive risk from the registry on its
      // own path.
      // ------------------------------------------------------------------
      return {
        invocationId: randomUUID(),
        toolId: tool.id, // trusted registry identity, not raw proposal string
        arguments: { ...proposal.arguments }
      };
    }
  };
}

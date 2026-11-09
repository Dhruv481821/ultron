import { randomUUID } from 'node:crypto';
import type { ProposalValidationErrorCode, ToolInvocation, ToolProposal } from '@ultron/contracts';
import { findArgumentViolation } from './argument-schema.js';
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
      // 4-5. Validate required arguments and their types against the trusted
      // registry schema (never a schema supplied by the proposal). The same
      // function is used again by ToolRunner, which is the authoritative check.
      // ------------------------------------------------------------------
      const sanitizedArgs = { ...proposal.arguments };
      if (proposal.toolId === 'memory.remember' && !sanitizedArgs['content']) {
        const val =
          sanitizedArgs['value'] ??
          sanitizedArgs['fact'] ??
          sanitizedArgs['note'] ??
          sanitizedArgs['statement'] ??
          sanitizedArgs['text'] ??
          sanitizedArgs['memory'] ??
          sanitizedArgs['data'] ??
          sanitizedArgs['info'] ??
          sanitizedArgs['details'];
        if (typeof val === 'string' && val.trim()) {
          sanitizedArgs['content'] =
            typeof sanitizedArgs['query'] === 'string' ? `${sanitizedArgs['query']}: ${val}` : val;
        } else if (
          Array.isArray(sanitizedArgs['facts']) ||
          Array.isArray(sanitizedArgs['items']) ||
          Array.isArray(sanitizedArgs['notes']) ||
          Array.isArray(val)
        ) {
          const arr = (sanitizedArgs['facts'] ??
            sanitizedArgs['items'] ??
            sanitizedArgs['notes'] ??
            val) as unknown[];
          const extracted: string[] = [];
          for (const item of arr) {
            if (typeof item === 'string' && item.trim()) {
              extracted.push(item.trim());
            } else if (item && typeof item === 'object') {
              const obj = item as Record<string, unknown>;
              const textVal =
                obj['fact'] ?? obj['content'] ?? obj['text'] ?? obj['note'] ?? obj['value'];
              if (typeof textVal === 'string' && textVal.trim()) {
                extracted.push(textVal.trim());
              } else {
                const entries = Object.entries(obj).map(([k, v]) => `${k}: ${v}`);
                if (entries.length > 0) extracted.push(entries.join(', '));
              }
            }
          }
          if (extracted.length > 0) {
            sanitizedArgs['content'] = extracted.join('; ');
          }
        } else if (sanitizedArgs['facts'] && typeof sanitizedArgs['facts'] === 'object') {
          const entries = Object.entries(sanitizedArgs['facts'] as Record<string, unknown>).map(
            ([k, v]) => `${k}: ${v}`
          );
          if (entries.length > 0) {
            sanitizedArgs['content'] = entries.join('; ');
          }
        }
      } else if (proposal.toolId === 'file.read' && !sanitizedArgs['path']) {
        const p = sanitizedArgs['file'] ?? sanitizedArgs['filepath'] ?? sanitizedArgs['filename'];
        if (typeof p === 'string') sanitizedArgs['path'] = p;
      } else if (proposal.toolId === 'file.write') {
        if (!sanitizedArgs['path']) {
          const p = sanitizedArgs['file'] ?? sanitizedArgs['filepath'] ?? sanitizedArgs['filename'];
          if (typeof p === 'string') sanitizedArgs['path'] = p;
        }
        if (!sanitizedArgs['content']) {
          const c = sanitizedArgs['code'] ?? sanitizedArgs['text'] ?? sanitizedArgs['data'];
          if (typeof c === 'string') sanitizedArgs['content'] = c;
        }
      }

      const violation = findArgumentViolation(tool, sanitizedArgs);

      if (violation !== undefined) {
        switch (violation.code) {
          case 'missing_required_argument':
            throw new ProposalValidationError(
              'missing_required_argument',
              `Required argument '${violation.field}' is missing for tool '${tool.id}'.`
            );
          case 'invalid_argument_type':
            throw new ProposalValidationError(
              'invalid_argument_type',
              `Argument '${violation.field}' for tool '${tool.id}' must be of type '${violation.expected}', got '${violation.actual}'.`
            );
          default:
            throw new ProposalValidationError(
              'invalid_argument_type',
              `Arguments for tool '${tool.id}' are not acceptable.`
            );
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
        arguments: sanitizedArgs
      };
    }
  };
}

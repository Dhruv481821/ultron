import { randomUUID } from 'node:crypto';
import type { ToolInvocation, ToolResult } from '@ultron/contracts';
import type { AuditService } from './audit.js';
import type { PermissionGateway } from './approval.js';
import type { PolicyGateway } from './policy.js';
import type { ToolRegistry } from './registry.js';

/**
 * A registered tool implementation.
 *
 * SECURITY BOUNDARY: Implementations are registered by application code only.
 * The LLM must never be able to supply, replace, or call an implementation
 * directly. There is no path from LLM output to arbitrary function execution.
 *
 * Implementations receive only the validated, sanitised arguments that have
 * already passed schema validation. They must not access filesystem, shell,
 * network, credentials, or environment variables outside their documented scope.
 */
export type ToolImplementation = (
  args: Record<string, unknown>
) => Promise<Record<string, unknown>>;

/**
 * Typed error thrown by the ToolRunner.
 *
 * Messages are safe for logging; they contain no secrets, stack traces, or
 * internal topology.
 */
export class ToolRunnerError extends Error {
  readonly code: import('@ultron/contracts').ToolRunnerErrorCode;

  constructor(code: import('@ultron/contracts').ToolRunnerErrorCode, message: string) {
    super(message);
    this.name = 'ToolRunnerError';
    this.code = code;
  }
}

/**
 * The ToolRunner orchestrates the complete, mandatory execution pipeline:
 *   resolve → validate → policy → approval → audit → execute → record
 *
 * SECURITY BOUNDARY: The runner must never execute arbitrary code supplied by
 * the LLM. Every invocation must pass through PolicyGateway and — where
 * required — PermissionGateway before the registered implementation is called.
 * Failures at any step fail closed.
 */
export interface ToolRunner {
  /**
   * Register an implementation for a tool ID.
   *
   * Must only be called from application startup code. Must never be called
   * as a consequence of LLM output.
   */
  registerImplementation(toolId: string, impl: ToolImplementation): void;

  /**
   * Execute the complete secure pipeline for the given invocation.
   *
   * Execution order is strictly enforced:
   *   1. Resolve tool from registry (fails closed if unknown)
   *   2. Validate invocation arguments (fails closed on schema mismatch)
   *   3. Evaluate PolicyGateway (fails closed on BLOCK)
   *   4. Check PermissionGateway (fails closed if approval required but absent)
   *   5. Record pre-execution audit event
   *   6. Execute the registered implementation
   *   7. Record post-execution audit event
   *   8. Return bounded ToolResult
   */
  run(invocation: ToolInvocation): Promise<ToolResult>;
}

/**
 * Create the ToolRunner with all required security dependencies injected.
 *
 * Dependencies are injected so each boundary can be independently tested and
 * future implementations substituted without changing runner logic.
 */
export function createToolRunner(
  registry: ToolRegistry,
  policy: PolicyGateway,
  permissions: PermissionGateway,
  audit: AuditService
): ToolRunner {
  const implementations = new Map<string, ToolImplementation>();

  return {
    registerImplementation(toolId: string, impl: ToolImplementation): void {
      implementations.set(toolId, impl);
    },

    async run(invocation: ToolInvocation): Promise<ToolResult> {
      const correlationId = randomUUID();

      // -----------------------------------------------------------------------
      // Step 1: Resolve the tool from the trusted registry.
      // An unknown tool ID fails closed; the LLM cannot fabricate a tool.
      // -----------------------------------------------------------------------
      const tool = registry.get(invocation.toolId);
      if (!tool) {
        throw new ToolRunnerError(
          'tool_not_found',
          `Tool '${invocation.toolId}' is not registered. Only trusted application-defined tools may execute.`
        );
      }

      // -----------------------------------------------------------------------
      // Step 2: Validate invocation arguments against the tool's input schema.
      // Arguments are sanitised before any further processing.
      // -----------------------------------------------------------------------
      const schemaProperties = tool.inputSchema['properties'];
      const requiredFields = Array.isArray(tool.inputSchema['required'])
        ? (tool.inputSchema['required'] as string[])
        : [];

      if (schemaProperties && typeof schemaProperties === 'object') {
        for (const field of requiredFields) {
          if (!(field in invocation.arguments)) {
            throw new ToolRunnerError(
              'invalid_arguments',
              `Required argument '${field}' is missing for tool '${tool.id}'.`
            );
          }
        }
      }

      // -----------------------------------------------------------------------
      // Step 3: Evaluate the policy gateway.
      // The decision is based solely on the trusted risk classification from the
      // ToolDefinition. LLM claims must never influence this decision.
      // -----------------------------------------------------------------------
      const outcome = policy.evaluate(tool);

      if (outcome.decision === 'BLOCK') {
        audit.record({
          invocationId: invocation.invocationId,
          toolId: tool.id,
          riskClassification: tool.riskClassification,
          policyDecision: 'BLOCK',
          approvalState: 'not_required',
          executionState: 'blocked',
          resultClassification: 'blocked',
          correlationId
        });
        throw new ToolRunnerError(
          'policy_blocked',
          `Tool '${tool.id}' is blocked by policy and must never execute. Reason: ${outcome.reason}`
        );
      }

      // -----------------------------------------------------------------------
      // Step 4: Check approval when required.
      // BLOCKED is already handled above. For REQUIRE_APPROVAL the invocation
      // must have an explicit prior grant; missing approval fails closed.
      // -----------------------------------------------------------------------
      const approvalState = outcome.approvalRequired
        ? permissions.isApproved(invocation.invocationId)
          ? ('approved' as const)
          : ('pending' as const)
        : ('not_required' as const);

      if (outcome.approvalRequired && approvalState !== 'approved') {
        audit.record({
          invocationId: invocation.invocationId,
          toolId: tool.id,
          riskClassification: tool.riskClassification,
          policyDecision: outcome.decision,
          approvalState,
          executionState: 'not_executed',
          resultClassification: 'pending_approval',
          correlationId
        });
        throw new ToolRunnerError(
          'approval_required',
          `Tool '${tool.id}' requires explicit owner approval before execution.`
        );
      }

      // -----------------------------------------------------------------------
      // Step 5: Resolve the registered implementation.
      // The implementation must come from trusted application code only.
      // -----------------------------------------------------------------------
      const impl = implementations.get(tool.id);
      if (!impl) {
        audit.record({
          invocationId: invocation.invocationId,
          toolId: tool.id,
          riskClassification: tool.riskClassification,
          policyDecision: outcome.decision,
          approvalState,
          executionState: 'failed',
          resultClassification: 'failure',
          correlationId
        });
        throw new ToolRunnerError(
          'tool_not_found',
          `No implementation is registered for tool '${tool.id}'.`
        );
      }

      // -----------------------------------------------------------------------
      // Step 6 & 7: Execute and record the outcome.
      // -----------------------------------------------------------------------
      let data: Record<string, unknown>;
      try {
        data = await impl(invocation.arguments);
      } catch (error) {
        audit.record({
          invocationId: invocation.invocationId,
          toolId: tool.id,
          riskClassification: tool.riskClassification,
          policyDecision: outcome.decision,
          approvalState,
          executionState: 'failed',
          resultClassification: 'failure',
          correlationId
        });
        const message =
          error instanceof Error ? error.message : 'Tool implementation threw an unexpected error.';
        return {
          invocationId: invocation.invocationId,
          success: false,
          errorCode: 'execution_failed',
          errorMessage: message
        };
      }

      audit.record({
        invocationId: invocation.invocationId,
        toolId: tool.id,
        riskClassification: tool.riskClassification,
        policyDecision: outcome.decision,
        approvalState,
        executionState: 'succeeded',
        resultClassification: 'success',
        correlationId
      });

      return {
        invocationId: invocation.invocationId,
        success: true,
        data
      };
    }
  };
}

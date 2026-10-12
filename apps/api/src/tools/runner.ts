import { randomUUID } from 'node:crypto';

import type { ToolDefinition, ToolInvocation, ToolResult } from '@ultron/contracts';

import { fingerprintArguments, type PermissionGateway } from './approval.js';
import type { AuditService } from './audit.js';
import type { CapabilityService } from './capability-token.js';
import type { PendingInvocationRegistrar } from './pending-store.js';
import type { PolicyGateway } from './policy.js';
import type { ToolRegistry } from './registry.js';

/**
 * Context passed to a tool implementation for cooperative cancellation.
 *
 * This is "soft"/cooperative cancellation only: the runner stops WAITING on
 * the implementation's promise once `signal` aborts, and reports a timeout
 * or cancellation outcome - but it cannot forcibly stop a non-cooperative
 * implementation's actual in-flight work, which keeps running in the
 * background until it naturally settles. A true hard-kill requires
 * process/worker-level isolation, which is Phase 2H's job, not this one.
 * Implementations that do real I/O (fetch, fs, child process) should pass
 * this signal through so they CAN cooperate.
 */
export interface ToolExecutionContext {
  signal: AbortSignal;
}

export type ToolImplementation = (
  argumentsValue: Record<string, unknown>,
  context: ToolExecutionContext
) => Promise<Record<string, unknown>>;

/** Applied when a ToolDefinition does not declare its own timeoutMs. */
export const DEFAULT_TOOL_TIMEOUT_MS = 30_000;

export interface RunOptions {
  /** Caller-supplied cancellation, e.g. propagated from an aborted HTTP request. */
  signal?: AbortSignal;
}

export type ToolRunnerErrorCode =
  | 'tool_not_found'
  | 'invalid_arguments'
  | 'policy_blocked'
  | 'approval_required'
  | 'execution_failed'
  | 'capability_required'
  | 'capability_invalid'
  | 'capability_expired'
  | 'capability_revoked'
  | 'capability_consumed'
  | 'capability_scope_mismatch'
  | 'audit_unavailable'
  | 'timeout'
  | 'cancelled';

export class ToolRunnerError extends Error {
  public readonly code: ToolRunnerErrorCode;

  public constructor(code: ToolRunnerErrorCode, message: string) {
    super(message);
    this.name = 'ToolRunnerError';
    this.code = code;
  }
}

/**
 * Fingerprint for audit purposes. Arguments that cannot be serialised (not
 * JSON-safe) yield undefined, which records a version 1 event rather than
 * letting an audit concern abort the security pipeline.
 */
function tryFingerprint(argumentsValue: Record<string, unknown>): string | undefined {
  try {
    return fingerprintArguments(argumentsValue);
  } catch {
    return undefined;
  }
}

function hasRequiredFields(
  definition: ToolDefinition,
  argumentsValue: Record<string, unknown>
): boolean {
  const requiredFields = Array.isArray(definition.inputSchema.required)
    ? definition.inputSchema.required.filter(
        (field: unknown): field is string => typeof field === 'string'
      )
    : [];

  return requiredFields.every((field: string) =>
    Object.prototype.hasOwnProperty.call(argumentsValue, field)
  );
}

function validateArguments(
  definition: ToolDefinition,
  argumentsValue: Record<string, unknown>
): boolean {
  /*
   * The runner only enforces required fields here.
   *
   * Additional argument fields are treated as data. They cannot:
   * - change the trusted tool identity
   * - change the trusted risk classification
   * - grant permissions
   * - provide executable implementations
   *
   * Those security properties are enforced by the application-owned
   * registry, policy gateway, permission service, and implementation map.
   */
  return hasRequiredFields(definition, argumentsValue);
}

export interface ToolRunnerDependencies {
  registry: ToolRegistry;
  policy: PolicyGateway;
  permissions: PermissionGateway;
  capabilityTokens: CapabilityService;
  audit: AuditService;
  /**
   * Where invocations that need an owner decision are recorded (ADR-018).
   * Optional so that a runner built without persistence still refuses
   * unapproved invocations exactly as before; it just cannot offer them for
   * approval.
   */
  pendingInvocations?: PendingInvocationRegistrar;
}

export class ToolRunner {
  private readonly implementations = new Map<string, ToolImplementation>();

  private readonly registry: ToolRegistry;
  private readonly policy: PolicyGateway;
  private readonly permissions: PermissionGateway;
  private readonly capabilityTokens: CapabilityService;
  private readonly audit: AuditService;
  private readonly pendingInvocations: PendingInvocationRegistrar | undefined;

  public constructor(dependencies: ToolRunnerDependencies) {
    this.registry = dependencies.registry;
    this.policy = dependencies.policy;
    this.permissions = dependencies.permissions;
    this.capabilityTokens = dependencies.capabilityTokens;
    this.audit = dependencies.audit;
    this.pendingInvocations = dependencies.pendingInvocations;
  }

  public registerImplementation(toolId: string, implementation: ToolImplementation): void {
    if (!this.registry.get(toolId)) {
      throw new ToolRunnerError('tool_not_found', 'The requested tool does not exist.');
    }

    this.implementations.set(toolId, implementation);
  }

  public async run(invocation: ToolInvocation, options?: RunOptions): Promise<ToolResult> {
    const correlationId = randomUUID();
    // Identifies exactly which arguments this invocation carried (ADR-019).
    const argumentsFingerprint = tryFingerprint(invocation.arguments);
    const definition = this.registry.get(invocation.toolId);

    if (!definition) {
      this.audit.record({
        invocationId: invocation.invocationId,
        toolId: invocation.toolId,
        riskClassification: 'BLOCKED',
        policyDecision: 'BLOCK',
        approvalState: 'not_required',
        executionState: 'blocked',
        resultClassification: 'blocked',
        correlationId,
        argumentsFingerprint
      });

      throw new ToolRunnerError('tool_not_found', 'The requested tool does not exist.');
    }

    if (!validateArguments(definition, invocation.arguments)) {
      this.audit.record({
        invocationId: invocation.invocationId,
        toolId: definition.id,
        riskClassification: definition.riskClassification,
        policyDecision: 'BLOCK',
        approvalState: 'not_required',
        executionState: 'blocked',
        resultClassification: 'failure',
        correlationId,
        argumentsFingerprint
      });

      throw new ToolRunnerError('invalid_arguments', 'The tool arguments are invalid.');
    }

    const policyOutcome = this.policy.evaluate(definition);

    if (policyOutcome.decision === 'BLOCK') {
      this.audit.record({
        invocationId: invocation.invocationId,
        toolId: definition.id,
        riskClassification: definition.riskClassification,
        policyDecision: 'BLOCK',
        approvalState: 'not_required',
        executionState: 'blocked',
        resultClassification: 'blocked',
        correlationId,
        argumentsFingerprint
      });

      throw new ToolRunnerError('policy_blocked', 'The tool execution was blocked by policy.');
    }

    if (policyOutcome.approvalRequired) {
      if (!this.permissions.isApproved(invocation)) {
        /*
         * Record the exact invocation so an owner decision can only ever refer
         * to something the application itself saw (ADR-018). Registration
         * happens before the approval_required refusal is reported, so the
         * invocationId surfaced to the caller always identifies a real row.
         */
        const registration = this.pendingInvocations?.register(invocation);

        if (registration === 'arguments_rejected' || registration === 'queue_full') {
          this.audit.record({
            invocationId: invocation.invocationId,
            toolId: definition.id,
            riskClassification: definition.riskClassification,
            policyDecision: 'REQUIRE_APPROVAL',
            approvalState: 'pending',
            executionState: 'blocked',
            resultClassification: 'failure',
            correlationId,
            argumentsFingerprint
          });

          if (registration === 'arguments_rejected') {
            throw new ToolRunnerError(
              'invalid_arguments',
              'The tool arguments cannot be held for approval.'
            );
          }

          throw new ToolRunnerError(
            'approval_required',
            'Too many invocations are already awaiting approval.'
          );
        }

        this.audit.record({
          invocationId: invocation.invocationId,
          toolId: definition.id,
          riskClassification: definition.riskClassification,
          policyDecision: 'REQUIRE_APPROVAL',
          approvalState: 'pending',
          executionState: 'not_executed',
          resultClassification: 'pending_approval',
          correlationId,
          argumentsFingerprint
        });

        throw new ToolRunnerError(
          'approval_required',
          'Explicit approval is required for this tool.'
        );
      }

      this.permissions.consume(invocation);
    }

    /*
     * Capability authorization (ADR-013) - applies to every invocation that
     * has passed policy (and approval, if required), not only RED/YELLOW
     * tools. This is a distinct, narrower question than approval: "did the
     * owner authorize this invocation" vs "is this specific execution
     * attempt, right now, authorized to actually call the implementation".
     *
     * Mint and consume happen back-to-back in this same synchronous span -
     * see capability-token.ts for why that is what makes single-use
     * enforcement atomic. The token never leaves this function.
     */
    const capabilityToken = this.capabilityTokens.mint(invocation);
    const capabilityResult = this.capabilityTokens.consume(capabilityToken, invocation);

    if (!capabilityResult.ok) {
      const reason = capabilityResult.reason ?? 'capability_invalid';

      this.audit.record({
        invocationId: invocation.invocationId,
        toolId: definition.id,
        riskClassification: definition.riskClassification,
        policyDecision: policyOutcome.decision,
        approvalState: policyOutcome.approvalRequired ? 'approved' : 'not_required',
        executionState: 'blocked',
        resultClassification: 'blocked',
        correlationId,
        argumentsFingerprint
      });

      throw new ToolRunnerError(reason, 'Capability authorization failed.');
    }

    const implementation = this.implementations.get(definition.id);

    if (!implementation) {
      this.audit.record({
        invocationId: invocation.invocationId,
        toolId: definition.id,
        riskClassification: definition.riskClassification,
        policyDecision: policyOutcome.decision,
        approvalState: policyOutcome.approvalRequired ? 'approved' : 'not_required',
        executionState: 'blocked',
        resultClassification: 'failure',
        correlationId,
        argumentsFingerprint
      });

      throw new ToolRunnerError('tool_not_found', 'The requested tool does not exist.');
    }

    if (options?.signal?.aborted) {
      this.audit.record({
        invocationId: invocation.invocationId,
        toolId: definition.id,
        riskClassification: definition.riskClassification,
        policyDecision: policyOutcome.decision,
        approvalState: policyOutcome.approvalRequired ? 'approved' : 'not_required',
        executionState: 'cancelled',
        resultClassification: 'cancelled',
        correlationId,
        argumentsFingerprint
      });

      return {
        invocationId: invocation.invocationId,
        success: false,
        errorCode: 'cancelled',
        errorMessage: 'The tool invocation was cancelled.'
      };
    }

    /*
     * Pre-execution intent (ADR-020). Everything that can stop this
     * invocation (policy, approval, capability, implementation lookup,
     * cancellation) has now passed: from here the implementation WILL be
     * called. The intent is persisted first, so no side effect can occur
     * without a durable record of exactly what was about to run.
     *
     * Fail closed: if the intent cannot be recorded the implementation is
     * never called. The invariant "no execution outcome without a preceding
     * intent" depends on this ordering; do not move this block below the
     * implementation call.
     */
    if (argumentsFingerprint === undefined) {
      // Arguments that cannot be fingerprinted cannot be described in the
      // audit log, so they must not run.
      this.audit.record({
        invocationId: invocation.invocationId,
        toolId: definition.id,
        riskClassification: definition.riskClassification,
        policyDecision: policyOutcome.decision,
        approvalState: policyOutcome.approvalRequired ? 'approved' : 'not_required',
        executionState: 'blocked',
        resultClassification: 'failure',
        correlationId
      });

      throw new ToolRunnerError('invalid_arguments', 'The tool arguments cannot be audited.');
    }

    try {
      this.audit.recordIntent({
        invocationId: invocation.invocationId,
        toolId: definition.id,
        riskClassification: definition.riskClassification,
        policyDecision: policyOutcome.decision,
        approvalState: policyOutcome.approvalRequired ? 'approved' : 'not_required',
        correlationId,
        argumentsFingerprint
      });
    } catch {
      // Best effort only: if the audit trail is unavailable this will usually
      // fail too. Either way the tool is not executed.
      try {
        this.audit.record({
          invocationId: invocation.invocationId,
          toolId: definition.id,
          riskClassification: definition.riskClassification,
          policyDecision: policyOutcome.decision,
          approvalState: policyOutcome.approvalRequired ? 'approved' : 'not_required',
          executionState: 'blocked',
          resultClassification: 'failure',
          correlationId,
          argumentsFingerprint
        });
      } catch {
        // Nothing further can be recorded.
      }

      throw new ToolRunnerError(
        'audit_unavailable',
        'The tool was not executed because the audit trail is unavailable.'
      );
    }

    const timeoutMs = definition.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
    const timeoutController = new AbortController();
    const timer = setTimeout(() => {
      timeoutController.abort();
    }, timeoutMs);

    const combinedSignal = options?.signal
      ? AbortSignal.any([timeoutController.signal, options.signal])
      : timeoutController.signal;

    try {
      const implementationPromise = implementation(invocation.arguments, {
        signal: combinedSignal
      });

      /*
       * If the timeout/cancellation branch wins the race below, this
       * promise is still running in the background (see
       * ToolExecutionContext's docstring - this is cooperative, not
       * hard-kill, cancellation). Attach a silent catch now so a late
       * rejection from the loser doesn't surface as an unhandled promise
       * rejection after run() has already returned a timeout/cancelled
       * ToolResult. The real error, if any, was already reported via that
       * result - this catch exists only to prevent process-level noise.
       */
      implementationPromise.catch(() => undefined);

      const data = await Promise.race([
        implementationPromise,
        new Promise<never>((_resolve, reject) => {
          combinedSignal.addEventListener(
            'abort',
            () => {
              reject(
                timeoutController.signal.aborted
                  ? new ToolRunnerError('timeout', 'The tool execution exceeded its time budget.')
                  : new ToolRunnerError('cancelled', 'The tool invocation was cancelled.')
              );
            },
            { once: true }
          );
        })
      ]);

      const result: ToolResult = {
        invocationId: invocation.invocationId,
        success: true,
        data
      };

      this.audit.record({
        invocationId: invocation.invocationId,
        toolId: definition.id,
        riskClassification: definition.riskClassification,
        policyDecision: policyOutcome.decision,
        approvalState: policyOutcome.approvalRequired ? 'approved' : 'not_required',
        executionState: 'succeeded',
        resultClassification: 'success',
        correlationId,
        argumentsFingerprint
      });

      return result;
    } catch (error) {
      if (error instanceof ToolRunnerError && error.code === 'timeout') {
        this.audit.record({
          invocationId: invocation.invocationId,
          toolId: definition.id,
          riskClassification: definition.riskClassification,
          policyDecision: policyOutcome.decision,
          approvalState: policyOutcome.approvalRequired ? 'approved' : 'not_required',
          executionState: 'timed_out',
          resultClassification: 'timeout',
          correlationId,
          argumentsFingerprint
        });

        return {
          invocationId: invocation.invocationId,
          success: false,
          errorCode: 'timeout',
          errorMessage: 'The tool execution exceeded its time budget.'
        };
      }

      if (error instanceof ToolRunnerError && error.code === 'cancelled') {
        this.audit.record({
          invocationId: invocation.invocationId,
          toolId: definition.id,
          riskClassification: definition.riskClassification,
          policyDecision: policyOutcome.decision,
          approvalState: policyOutcome.approvalRequired ? 'approved' : 'not_required',
          executionState: 'cancelled',
          resultClassification: 'cancelled',
          correlationId,
          argumentsFingerprint
        });

        return {
          invocationId: invocation.invocationId,
          success: false,
          errorCode: 'cancelled',
          errorMessage: 'The tool invocation was cancelled.'
        };
      }

      const result: ToolResult = {
        invocationId: invocation.invocationId,
        success: false,
        errorCode: 'execution_failed',
        errorMessage: 'The tool execution failed.'
      };

      this.audit.record({
        invocationId: invocation.invocationId,
        toolId: definition.id,
        riskClassification: definition.riskClassification,
        policyDecision: policyOutcome.decision,
        approvalState: policyOutcome.approvalRequired ? 'approved' : 'not_required',
        executionState: 'failed',
        resultClassification: 'failure',
        correlationId,
        argumentsFingerprint
      });

      return result;
    } finally {
      clearTimeout(timer);
    }
  }
}

export function createToolRunner(
  registry: ToolRegistry,
  policy: PolicyGateway,
  permissions: PermissionGateway,
  capabilityTokens: CapabilityService,
  audit: AuditService,
  pendingInvocations?: PendingInvocationRegistrar
): ToolRunner {
  return new ToolRunner({
    registry,
    policy,
    permissions,
    capabilityTokens,
    audit,
    // exactOptionalPropertyTypes: only include the key when it is defined.
    ...(pendingInvocations === undefined ? {} : { pendingInvocations })
  });
}

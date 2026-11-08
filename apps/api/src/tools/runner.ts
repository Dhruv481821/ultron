import { randomUUID } from 'node:crypto';

import type { ToolDefinition, ToolInvocation, ToolResult } from '@ultron/contracts';

import { fingerprintArguments, type PermissionGateway } from './approval.js';
import { withTrustedMetadata, type AuditService } from './audit.js';
import type { CapabilityService } from './capability-token.js';
import type { EmergencyStopService } from './emergency-stop.js';
import { findArgumentViolation } from './argument-schema.js';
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
  invocationId?: string | undefined;
}

export type ToolImplementation = (
  argumentsValue: Record<string, unknown>,
  context: ToolExecutionContext
) => Promise<Record<string, unknown>>;

/**
 * Outcome returned by a trusted argument validator (ADR-029 D3 / Phase 5a M1).
 */
export type ArgumentValidationOutcome =
  | { ok: true; canonicalArguments: Record<string, unknown> }
  | { ok: false; reasonCode: string; message: string };

/**
 * A trusted, pure, synchronous, structurally bounded argument validator hook.
 * Runs before policy evaluation and pending registration.
 */
export type ArgumentValidator = (
  rawArguments: Record<string, unknown>
) => ArgumentValidationOutcome;

export const DEFAULT_VALIDATOR_INPUT_SIZE_CAP_BYTES = 4096;
export const VALIDATOR_TRIPWIRE_BUDGET_MS = 50;

/** Applied when a ToolDefinition does not declare its own timeoutMs. */
export const DEFAULT_TOOL_TIMEOUT_MS = 30_000;

export interface RunOptions {
  /** Caller-supplied cancellation, e.g. propagated from an aborted HTTP request. */
  signal?: AbortSignal;
  /**
   * The emergency-stop generation at which this execution was authorised
   * (ADR-024). Passed only by trusted code that authorises before it calls
   * run(), i.e. ApprovalService; when omitted the generation at entry is used.
   * If the generation has changed by the time any check below runs, the
   * authorisation crossed a stop and the run fails closed. Ignored when the
   * runner has no emergency stop.
   */
  authorizationEpoch?: number;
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
  | 'emergency_stopped'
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

/**
 * Authoritative argument check, run on every invocation immediately before
 * policy and execution, whatever path produced it (model proposal, stored
 * approval, direct caller). It repeats - and does not trust - any earlier
 * validation. Uses the same function as ProposalValidator so the two cannot
 * drift. Undeclared extra fields are data: they cannot change tool identity,
 * risk classification, permissions or implementations, which come only from
 * the application-owned registry, policy, permission service and
 * implementation map.
 */
function validateArguments(
  definition: ToolDefinition,
  argumentsValue: Record<string, unknown>
): boolean {
  return findArgumentViolation(definition, argumentsValue) === undefined;
}

/** Upper bound on any tool's own timeoutMs; larger or invalid values are not honoured. */
export const MAX_TOOL_TIMEOUT_MS = 5 * 60 * 1000;

/** Largest serialized result a tool may return to the runner. */
export const MAX_TOOL_RESULT_BYTES = 4 * 1024 * 1024;

/**
 * A tool's declared timeout, bounded. A missing, non-finite, zero or negative
 * value falls back to the default; a huge one is clamped, so no definition
 * can disable the time budget.
 */
export function resolveTimeoutMs(declared: number | undefined): number {
  if (declared === undefined || !Number.isFinite(declared) || declared <= 0) {
    return DEFAULT_TOOL_TIMEOUT_MS;
  }

  return Math.min(Math.floor(declared), MAX_TOOL_TIMEOUT_MS);
}

/** An implementation must return a plain, JSON-serializable, bounded object. */
function assertBoundedResult(value: unknown): asserts value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Tool result is not an object.');
  }

  const serialized = JSON.stringify(value);

  if (
    typeof serialized !== 'string' ||
    Buffer.byteLength(serialized, 'utf8') > MAX_TOOL_RESULT_BYTES
  ) {
    throw new Error('Tool result is not serializable or exceeds the size limit.');
  }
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
  /**
   * Application-wide emergency stop (ADR-024). ToolSystem always supplies it;
   * it is optional only so that a runner assembled directly (tests) behaves
   * as before.
   */
  emergencyStop?: EmergencyStopService;
  /**
   * Trusted pre-approval argument validators (ADR-029 D3 / Phase 5a M1).
   */
  argumentValidators?: Record<string, ArgumentValidator>;
  /**
   * Input size caps for validators in bytes (default 4096 bytes).
   */
  validatorInputSizeCaps?: Record<string, number>;
}

export class ToolRunner {
  private readonly implementations = new Map<string, ToolImplementation>();
  private readonly argumentValidators = new Map<string, ArgumentValidator>();
  private readonly validatorInputSizeCaps = new Map<string, number>();

  private readonly registry: ToolRegistry;
  private readonly policy: PolicyGateway;
  private readonly permissions: PermissionGateway;
  private readonly capabilityTokens: CapabilityService;
  private readonly audit: AuditService;
  private readonly pendingInvocations: PendingInvocationRegistrar | undefined;
  private readonly emergencyStop: EmergencyStopService | undefined;

  public constructor(dependencies: ToolRunnerDependencies) {
    this.registry = dependencies.registry;
    this.policy = dependencies.policy;
    this.permissions = dependencies.permissions;
    this.capabilityTokens = dependencies.capabilityTokens;
    // Every event the runner records carries the runner as actor and the
    // policy version in force (ADR-022), fixed here and not by any caller.
    this.audit = withTrustedMetadata(dependencies.audit, {
      actor: 'tool_runner',
      policyVersion: dependencies.policy.version
    });
    this.pendingInvocations = dependencies.pendingInvocations;
    this.emergencyStop = dependencies.emergencyStop;

    if (dependencies.argumentValidators) {
      for (const [toolId, validator] of Object.entries(dependencies.argumentValidators)) {
        this.argumentValidators.set(toolId, validator);
      }
    }
    if (dependencies.validatorInputSizeCaps) {
      for (const [toolId, cap] of Object.entries(dependencies.validatorInputSizeCaps)) {
        this.validatorInputSizeCaps.set(toolId, cap);
      }
    }
  }

  /**
   * True if the application is stopped, or if `epoch` shows that this
   * execution was authorised before a stop. Fails closed: an unreadable stop
   * state reads as stopped (see EmergencyStopService).
   */
  private stopBoundaryViolated(epoch: number | undefined): boolean {
    const stop = this.emergencyStop;

    if (stop === undefined) {
      return false;
    }

    return (epoch !== undefined && stop.generation !== epoch) || stop.isStopped();
  }

  public registerImplementation(toolId: string, implementation: ToolImplementation): void {
    if (!this.registry.get(toolId)) {
      throw new ToolRunnerError('tool_not_found', 'The requested tool does not exist.');
    }

    this.implementations.set(toolId, implementation);
  }

  public registerArgumentValidator(
    toolId: string,
    validator: ArgumentValidator,
    inputSizeCap?: number
  ): void {
    if (!this.registry.get(toolId)) {
      throw new ToolRunnerError('tool_not_found', 'The requested tool does not exist.');
    }

    this.argumentValidators.set(toolId, validator);
    if (inputSizeCap !== undefined) {
      this.validatorInputSizeCaps.set(toolId, inputSizeCap);
    }
  }

  public async run(invocation: ToolInvocation, options?: RunOptions): Promise<ToolResult> {
    const correlationId = randomUUID();
    // Identifies exactly which arguments this invocation carried (ADR-019).
    let argumentsFingerprint = tryFingerprint(invocation.arguments);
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

    /*
     * Emergency stop (ADR-024), checked before policy, approval or any
     * registration: while stopped nothing new is evaluated, queued or run,
     * GREEN tools included. `epoch` is the generation this run is authorised
     * under; every later check compares against it.
     */
    const epoch = options?.authorizationEpoch ?? this.emergencyStop?.generation;

    if (this.stopBoundaryViolated(epoch)) {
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

      throw new ToolRunnerError('emergency_stopped', 'The emergency stop is active.');
    }

    /*
     * Trusted pre-approval argument validator (Phase 5a M1 - ADR-029 D3).
     * Runs after schema & emergency stop checks and before policy & registration.
     * Enforces input size gating, synchronous structural bounds, execution
     * timing tripwire, canonical argument replacement, and validator idempotence.
     */
    let activeInvocation = invocation;
    const validator = this.argumentValidators.get(definition.id);

    if (validator !== undefined) {
      const sizeCap =
        this.validatorInputSizeCaps.get(definition.id) ?? DEFAULT_VALIDATOR_INPUT_SIZE_CAP_BYTES;
      let argBytes = 0;
      try {
        argBytes = Buffer.byteLength(JSON.stringify(invocation.arguments), 'utf8');
      } catch {
        argBytes = Number.POSITIVE_INFINITY;
      }

      if (argBytes > sizeCap) {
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

        throw new ToolRunnerError(
          'invalid_arguments',
          'The tool arguments exceed the validator input size limit.'
        );
      }

      const startTime = performance.now();
      const validationOutcome = validator(invocation.arguments);
      const elapsedMs = performance.now() - startTime;

      if (elapsedMs > VALIDATOR_TRIPWIRE_BUDGET_MS) {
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

        throw new ToolRunnerError(
          'invalid_arguments',
          'The argument validator exceeded its execution budget.'
        );
      }

      if (!validationOutcome.ok) {
        // Crucial invariant: Denial creates NO pending row and NO approval request!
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

        throw new ToolRunnerError('invalid_arguments', validationOutcome.message);
      }

      const canonicalArguments = Object.freeze({ ...validationOutcome.canonicalArguments });
      const canonicalInvocation: ToolInvocation = {
        invocationId: invocation.invocationId,
        toolId: invocation.toolId,
        arguments: canonicalArguments
      };

      if (!validateArguments(definition, canonicalInvocation.arguments)) {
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

        throw new ToolRunnerError(
          'invalid_arguments',
          'Canonical arguments violate the tool schema.'
        );
      }

      const idempotenceCheck = validator(canonicalInvocation.arguments);
      if (
        !idempotenceCheck.ok ||
        JSON.stringify(idempotenceCheck.canonicalArguments) !==
          JSON.stringify(canonicalInvocation.arguments)
      ) {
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

        throw new ToolRunnerError('invalid_arguments', 'The argument validator is not idempotent.');
      }

      activeInvocation = canonicalInvocation;
      argumentsFingerprint = tryFingerprint(activeInvocation.arguments);
    }

    const policyOutcome = this.policy.evaluate(definition);

    if (policyOutcome.decision === 'BLOCK') {
      this.audit.record({
        invocationId: activeInvocation.invocationId,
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
      if (!this.permissions.isApproved(activeInvocation)) {
        /*
         * Record the exact invocation so an owner decision can only ever refer
         * to something the application itself saw (ADR-018). Registration
         * happens before the approval_required refusal is reported, so the
         * invocationId surfaced to the caller always identifies a real row.
         */
        const registration = this.pendingInvocations?.register(activeInvocation);

        if (registration === 'arguments_rejected' || registration === 'queue_full') {
          this.audit.record({
            invocationId: activeInvocation.invocationId,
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
          invocationId: activeInvocation.invocationId,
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

      this.permissions.consume(activeInvocation);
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
    const capabilityToken = this.capabilityTokens.mint(activeInvocation);
    const capabilityResult = this.capabilityTokens.consume(capabilityToken, activeInvocation);

    if (!capabilityResult.ok) {
      const reason = capabilityResult.reason ?? 'capability_invalid';

      this.audit.record({
        invocationId: activeInvocation.invocationId,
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
        invocationId: activeInvocation.invocationId,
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
        invocationId: activeInvocation.invocationId,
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
        invocationId: activeInvocation.invocationId,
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
    /*
     * Emergency-stop re-check at the intent boundary (ADR-024). Permission and
     * capability have been spent by now; if a stop (or a stop and a clear)
     * happened since this run started, nothing may reach the implementation.
     */
    if (this.stopBoundaryViolated(epoch)) {
      this.audit.record({
        invocationId: activeInvocation.invocationId,
        toolId: definition.id,
        riskClassification: definition.riskClassification,
        policyDecision: policyOutcome.decision,
        approvalState: policyOutcome.approvalRequired ? 'approved' : 'not_required',
        executionState: 'blocked',
        resultClassification: 'blocked',
        correlationId,
        argumentsFingerprint
      });

      throw new ToolRunnerError('emergency_stopped', 'The emergency stop is active.');
    }

    if (argumentsFingerprint === undefined) {
      // Arguments that cannot be fingerprinted cannot be described in the
      // audit log, so they must not run.
      this.audit.record({
        invocationId: activeInvocation.invocationId,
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
        invocationId: activeInvocation.invocationId,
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
          invocationId: activeInvocation.invocationId,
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

    /*
     * Cancelled or stopped between the intent and the call: the tool has not
     * started, so close the intent with a cancelled outcome instead of leaving
     * it unresolved. This is the last check before the implementation; it, the
     * capture of the stop signal below and the call itself share one
     * synchronous span, so a stop cannot slip in between them (ADR-024).
     */
    const stoppedBeforeCall = this.stopBoundaryViolated(epoch);

    if (options?.signal?.aborted || stoppedBeforeCall) {
      this.audit.record({
        invocationId: activeInvocation.invocationId,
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
        invocationId: activeInvocation.invocationId,
        success: false,
        errorCode: stoppedBeforeCall ? 'emergency_stopped' : 'cancelled',
        errorMessage: stoppedBeforeCall
          ? 'The tool invocation was stopped by the emergency stop.'
          : 'The tool invocation was cancelled.'
      };
    }

    const timeoutMs = resolveTimeoutMs(definition.timeoutMs);
    const timeoutController = new AbortController();
    const timer = setTimeout(() => {
      timeoutController.abort();
    }, timeoutMs);

    // Read in the same synchronous span as the check above (ADR-024).
    const stopSignal = this.emergencyStop?.signal;
    const signals = [
      timeoutController.signal,
      ...(options?.signal ? [options.signal] : []),
      ...(stopSignal ? [stopSignal] : [])
    ];
    const combinedSignal =
      signals.length === 1 ? timeoutController.signal : AbortSignal.any(signals);

    let onAbort: (() => void) | undefined;

    try {
      const implementationPromise = Promise.resolve(
        implementation(activeInvocation.arguments, {
          signal: combinedSignal,
          invocationId: activeInvocation.invocationId
        })
      );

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

      const abortError = (): ToolRunnerError =>
        timeoutController.signal.aborted
          ? new ToolRunnerError('timeout', 'The tool execution exceeded its time budget.')
          : stopSignal?.aborted === true
            ? new ToolRunnerError('emergency_stopped', 'The emergency stop is active.')
            : new ToolRunnerError('cancelled', 'The tool invocation was cancelled.');

      const rawData = await Promise.race([
        implementationPromise,
        new Promise<never>((_resolve, reject) => {
          // The signal may already be aborted (e.g. by a synchronous
          // implementation); an 'abort' listener added now would never fire.
          if (combinedSignal.aborted) {
            reject(abortError());

            return;
          }

          onAbort = () => {
            reject(abortError());
          };
          combinedSignal.addEventListener('abort', onAbort, { once: true });
        })
      ]);

      assertBoundedResult(rawData);

      const data = rawData;

      const result: ToolResult = {
        invocationId: activeInvocation.invocationId,
        success: true,
        data
      };

      this.audit.record({
        invocationId: activeInvocation.invocationId,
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
          invocationId: activeInvocation.invocationId,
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
          invocationId: activeInvocation.invocationId,
          success: false,
          errorCode: 'timeout',
          errorMessage: 'The tool execution exceeded its time budget.'
        };
      }

      /*
       * A cooperative implementation may reject on the stop signal before the
       * race's own abort listener runs; that rejection is the stop, not a tool
       * failure. Any other implementation error stays execution_failed.
       */
      const stopped = stopSignal?.aborted === true;

      if (
        (error instanceof ToolRunnerError &&
          (error.code === 'cancelled' || error.code === 'emergency_stopped')) ||
        (stopped && !timeoutController.signal.aborted)
      ) {
        this.audit.record({
          invocationId: activeInvocation.invocationId,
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
          invocationId: activeInvocation.invocationId,
          success: false,
          errorCode: stopped ? 'emergency_stopped' : 'cancelled',
          errorMessage: stopped
            ? 'The tool invocation was stopped by the emergency stop.'
            : 'The tool invocation was cancelled.'
        };
      }

      const result: ToolResult = {
        invocationId: activeInvocation.invocationId,
        success: false,
        errorCode: 'execution_failed',
        errorMessage: 'The tool execution failed.'
      };

      this.audit.record({
        invocationId: activeInvocation.invocationId,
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

      // Do not accumulate listeners on a long-lived caller signal.
      if (onAbort !== undefined) {
        combinedSignal.removeEventListener('abort', onAbort);
      }
    }
  }
}

export function createToolRunner(
  registry: ToolRegistry,
  policy: PolicyGateway,
  permissions: PermissionGateway,
  capabilityTokens: CapabilityService,
  audit: AuditService,
  pendingInvocations?: PendingInvocationRegistrar,
  emergencyStop?: EmergencyStopService
): ToolRunner {
  return new ToolRunner({
    registry,
    policy,
    permissions,
    capabilityTokens,
    audit,
    // exactOptionalPropertyTypes: only include the key when it is defined.
    ...(pendingInvocations === undefined ? {} : { pendingInvocations }),
    ...(emergencyStop === undefined ? {} : { emergencyStop })
  });
}

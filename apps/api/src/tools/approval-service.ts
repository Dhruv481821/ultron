import type {
  ApprovalErrorCode,
  ApprovalResponse,
  PendingInvocationStatus,
  ToolInvocation,
  ToolResult
} from '@ultron/contracts';

import { fingerprintArguments, type PermissionGateway } from './approval.js';
import type { AuditService } from './audit.js';
import type { EmergencyStopService } from './emergency-stop.js';
import {
  PendingStoreIntegrityError,
  type PendingInvocationRecord,
  type PendingInvocationStore
} from './pending-store.js';
import type { PolicyGateway } from './policy.js';
import type { ToolRegistry } from './registry.js';
import { ToolRunnerError, type ToolRunner } from './runner.js';

/**
 * Owner decisions about pending tool invocations (ADR-018).
 *
 * SECURITY MODEL:
 * - The decision names an invocationId. The tool and arguments come ONLY
 *   from the stored row the application wrote; anything the client sends
 *   beyond the id is a consistency check, never a source of truth. A
 *   mismatch is refused and changes nothing.
 * - Policy is re-evaluated against the trusted registry at decision time:
 *   BLOCKED tools can never be approved, whatever a row says.
 * - Execution authority is the store's compare-and-swap claim. Only the
 *   caller whose claim succeeds may run; every duplicate, retry or
 *   concurrent attempt is refused.
 * - Execution goes through the existing ToolRunner (policy, permission,
 *   capability token, audit). This service never calls an implementation.
 * - Emergency stop (ADR-024): while STOPPED nothing is loaded, claimed,
 *   granted or run. The state is checked before the row is loaded, again
 *   immediately before the claim, and again before permission is granted; the
 *   generation read at that last check is handed to the runner so a grant
 *   cannot be spent across a later stop. Rejecting stays possible: it executes
 *   nothing.
 * - Failures are reported with a code and a fixed safe message; no stored
 *   arguments, stack traces or internal detail leave through errors.
 */

const SAFE_MESSAGES: Record<ApprovalErrorCode, string> = {
  unknown_invocation: 'No pending invocation matches that id.',
  invocation_mismatch: 'The request does not match the pending invocation.',
  invocation_expired: 'The pending invocation has expired.',
  invocation_not_pending: 'The invocation is no longer awaiting a decision.',
  tool_blocked: 'This tool is blocked by policy and can never be approved.',
  unknown_tool: 'The pending invocation refers to a tool that is not available.',
  approval_not_required: 'This tool does not require approval and cannot be approved here.',
  integrity_error: 'The pending invocation could not be verified.',
  execution_unavailable: 'The approved invocation could not be started.',
  emergency_stopped: 'The emergency stop is active; no invocation can be approved or executed.'
};

export class ApprovalError extends Error {
  public readonly code: ApprovalErrorCode;
  public readonly status: PendingInvocationStatus | undefined;

  public constructor(code: ApprovalErrorCode, status?: PendingInvocationStatus) {
    super(SAFE_MESSAGES[code]);
    this.name = 'ApprovalError';
    this.code = code;
    this.status = status;
  }
}

/** What a client may send alongside the invocationId. Verified, never trusted. */
export interface ApprovalClaims {
  toolId?: string | undefined;
  arguments?: Record<string, unknown> | undefined;
}

export interface DecisionOptions {
  /** Propagated cancellation, e.g. from an aborted HTTP request. */
  signal?: AbortSignal;
}

export interface ApprovalService {
  /** Approve and execute, exactly once, the stored invocation with this id. */
  approve(
    invocationId: string,
    claims?: ApprovalClaims,
    options?: DecisionOptions
  ): Promise<ApprovalResponse>;

  /** Reject a pending invocation so it can never run. */
  reject(invocationId: string, claims?: ApprovalClaims): ApprovalResponse;

  get(invocationId: string): PendingInvocationRecord | undefined;

  /** Invocations still awaiting a decision, oldest first. */
  list(): PendingInvocationRecord[];

  /** Startup recovery; see PendingInvocationStore.recoverInterrupted. */
  recoverInterruptedOnStartup(): number;
}

export interface ApprovalServiceDependencies {
  store: PendingInvocationStore;
  registry: ToolRegistry;
  policy: PolicyGateway;
  permissions: PermissionGateway;
  audit: AuditService;
  runner: ToolRunner;
  /** Optional only so a service assembled directly (tests) behaves as before. */
  emergencyStop?: EmergencyStopService;
}

export function createApprovalService(dependencies: ApprovalServiceDependencies): ApprovalService {
  const { store, registry, policy, permissions, audit, runner, emergencyStop } = dependencies;

  /** Read the row and run every check that does not change state. */
  function loadAndVerify(invocationId: string, claims: ApprovalClaims): PendingInvocationRecord {
    let record: PendingInvocationRecord | undefined;

    try {
      record = store.get(invocationId);
    } catch (error) {
      if (error instanceof PendingStoreIntegrityError) {
        // An unreadable row can never be approved; take it out of circulation.
        store.abandon(invocationId);
        throw new ApprovalError('integrity_error');
      }

      throw error;
    }

    if (record === undefined) {
      throw new ApprovalError('unknown_invocation');
    }

    if (record.status === 'expired') {
      throw new ApprovalError('invocation_expired', record.status);
    }

    if (record.status !== 'pending') {
      throw new ApprovalError('invocation_not_pending', record.status);
    }

    // The client may state what it believes it is approving; it must be right.
    if (claims.toolId !== undefined && claims.toolId !== record.toolId) {
      throw new ApprovalError('invocation_mismatch');
    }

    if (
      claims.arguments !== undefined &&
      fingerprintArguments(claims.arguments) !== record.argumentsFingerprint
    ) {
      throw new ApprovalError('invocation_mismatch');
    }

    return record;
  }

  return {
    async approve(invocationId, claims = {}, options = {}): Promise<ApprovalResponse> {
      // Before the row is even loaded: a stopped application decides nothing.
      if (emergencyStop?.isStopped() === true) {
        throw new ApprovalError('emergency_stopped');
      }

      const record = loadAndVerify(invocationId, claims);

      // The stored arguments must still hash to the stored fingerprint.
      if (fingerprintArguments(record.arguments) !== record.argumentsFingerprint) {
        store.abandon(record.invocationId);
        throw new ApprovalError('integrity_error');
      }

      // Re-evaluate against the trusted registry and policy, never the row.
      const definition = registry.get(record.toolId);

      if (definition === undefined) {
        store.abandon(record.invocationId);
        throw new ApprovalError('unknown_tool');
      }

      const policyOutcome = policy.evaluate(definition);

      if (policyOutcome.decision === 'BLOCK') {
        store.abandon(record.invocationId);
        throw new ApprovalError('tool_blocked');
      }

      /*
       * Only a tool whose policy asks for approval can be approved. A stored
       * row for any other tool did not come from ToolRunner's approval path,
       * so it is taken out of circulation rather than executed.
       */
      if (!policyOutcome.approvalRequired) {
        store.abandon(record.invocationId);
        throw new ApprovalError('approval_not_required');
      }

      /*
       * The single authorisation point. Of any number of concurrent or
       * repeated approvals for this id, exactly one claim succeeds.
       */
      if (emergencyStop?.isStopped() === true) {
        throw new ApprovalError('emergency_stopped');
      }

      const claim = store.claim(record.invocationId);

      if (!claim.claimed) {
        throw new ApprovalError(
          claim.reason === 'expired' ? 'invocation_expired' : 'invocation_not_pending',
          claim.status
        );
      }

      /*
       * From here the row is 'executing': it can no longer be approved,
       * rejected or expired by anyone else, and a crash leaves it
       * 'interrupted' (never retried) rather than 'pending'.
       */
      const invocation: ToolInvocation = {
        invocationId: record.invocationId,
        toolId: record.toolId,
        arguments: record.arguments
      };

      let toolResult: ToolResult;

      /*
       * Last check before authority is created. The row is already claimed, so
       * if a stop landed in between (for instance written by another process)
       * it is closed as failed rather than returned to 'pending': a claim is
       * never undone. Nothing has been granted or audited as granted yet.
       */
      if (emergencyStop?.isStopped() === true) {
        store.complete(invocation.invocationId, 'failed');

        throw new ApprovalError('emergency_stopped', 'failed');
      }

      // The generation this grant is issued under; the runner rejects it if a
      // stop has happened since.
      const authorizationEpoch = emergencyStop?.generation;

      try {
        audit.recordApproval({
          invocationId: invocation.invocationId,
          toolId: invocation.toolId,
          decision: 'granted',
          argumentsFingerprint: record.argumentsFingerprint
        });
        permissions.grant(invocation);

        toolResult = await runner.run(invocation, {
          ...(options.signal ? { signal: options.signal } : {}),
          ...(authorizationEpoch === undefined ? {} : { authorizationEpoch })
        });
      } catch (error) {
        // The runner refused (policy, capability, missing implementation,
        // emergency stop). The grant is single-use and may be unconsumed:
        // remove it.
        permissions.revoke(invocation);
        store.complete(invocation.invocationId, 'failed');

        if (error instanceof ToolRunnerError && error.code === 'emergency_stopped') {
          throw new ApprovalError('emergency_stopped', 'failed');
        }

        throw new ApprovalError('execution_unavailable', 'failed');
      }

      const finalStatus = toolResult.success ? 'executed' : 'failed';

      store.complete(invocation.invocationId, finalStatus);

      return {
        invocationId: invocation.invocationId,
        toolId: invocation.toolId,
        status: 'granted',
        invocationStatus: finalStatus,
        toolResult
      };
    },

    reject(invocationId, claims = {}): ApprovalResponse {
      const record = loadAndVerify(invocationId, claims);

      if (!store.reject(record.invocationId)) {
        // Lost a race with an approval, a rejection or expiry.
        throw new ApprovalError('invocation_not_pending');
      }

      audit.recordApproval({
        invocationId: record.invocationId,
        toolId: record.toolId,
        decision: 'rejected',
        argumentsFingerprint: record.argumentsFingerprint
      });

      return {
        invocationId: record.invocationId,
        toolId: record.toolId,
        status: 'revoked',
        invocationStatus: 'rejected'
      };
    },

    get: (invocationId) => store.get(invocationId),

    list: () => store.listPending(),

    recoverInterruptedOnStartup: () => store.recoverInterrupted()
  };
}

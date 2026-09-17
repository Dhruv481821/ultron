import { randomUUID } from 'node:crypto';
import type {
  ApprovalAuditEvent,
  ApprovalState,
  ExecutionState,
  PolicyDecision,
  RiskClassification,
  ToolAuditEvent
} from '@ultron/contracts';

/**
 * The audit service records security-relevant events at the tool boundary.
 *
 * SECURITY BOUNDARY: The store is append-only — no update or delete operation
 * is exposed. Audit records must never contain credentials, secrets, raw
 * authorization tokens, or unrestricted prompt content. Every proposed tool
 * action that reaches the policy boundary must produce an audit event
 * regardless of whether execution proceeds.
 *
 * For this milestone the store is in-memory (per ADR-008). The interface is
 * designed to be replaceable with a persistent, tamper-evident implementation.
 */
export interface AuditService {
  /**
   * Append a new audit event for a tool invocation.
   *
   * The returned event contains a generated eventId and timestampUtc.
   * The caller supplies safe, sanitised metadata; secrets must never be passed.
   */
  record(entry: {
    invocationId: string;
    toolId: string;
    riskClassification: RiskClassification;
    policyDecision: PolicyDecision;
    approvalState: ApprovalState;
    executionState: ExecutionState;
    resultClassification: ToolAuditEvent['resultClassification'];
    correlationId: string;
  }): ToolAuditEvent;

  /**
   * Return all recorded audit events in insertion order.
   *
   * The returned array is a snapshot; mutations to it do not affect the store.
   */
  events(): ReadonlyArray<ToolAuditEvent>;

  /**
   * Append a new audit event for an owner's approval decision (grant or
   * revoke) on one exact invocation.
   *
   * The returned event contains a generated eventId and timestampUtc.
   * Kept in a separate store from execution ToolAuditEvents — see
   * ApprovalAuditEvent for why the two are not merged.
   */
  recordApproval(entry: {
    invocationId: string;
    toolId: string;
    decision: 'granted' | 'revoked';
  }): ApprovalAuditEvent;

  /**
   * Return all recorded approval-decision audit events in insertion order.
   *
   * The returned array is a snapshot; mutations to it do not affect the store.
   */
  approvalEvents(): ReadonlyArray<ApprovalAuditEvent>;
}

/**
 * Create an in-memory audit service.
 *
 * The internal store is append-only: the record() method pushes events;
 * no method removes or modifies existing entries.
 */
export function createAuditService(): AuditService {
  const store: ToolAuditEvent[] = [];
  const approvalStore: ApprovalAuditEvent[] = [];

  return {
    record(entry): ToolAuditEvent {
      const event: ToolAuditEvent = {
        eventId: randomUUID(),
        timestampUtc: new Date().toISOString(),
        invocationId: entry.invocationId,
        toolId: entry.toolId,
        riskClassification: entry.riskClassification,
        policyDecision: entry.policyDecision,
        approvalState: entry.approvalState,
        executionState: entry.executionState,
        resultClassification: entry.resultClassification,
        correlationId: entry.correlationId
      };
      store.push(event);
      return event;
    },

    events(): ReadonlyArray<ToolAuditEvent> {
      return [...store];
    },

    recordApproval(entry): ApprovalAuditEvent {
      const event: ApprovalAuditEvent = {
        eventId: randomUUID(),
        timestampUtc: new Date().toISOString(),
        invocationId: entry.invocationId,
        toolId: entry.toolId,
        decision: entry.decision
      };
      approvalStore.push(event);
      return event;
    },

    approvalEvents(): ReadonlyArray<ApprovalAuditEvent> {
      return [...approvalStore];
    }
  };
}
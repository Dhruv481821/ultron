import { createHash, randomUUID } from 'node:crypto';
import type {
  ApprovalAuditEvent,
  ApprovalState,
  AuditChainVerificationResult,
  ExecutionState,
  PolicyDecision,
  RiskClassification,
  ToolAuditEvent
} from '@ultron/contracts';
import { AUDIT_CHAIN_GENESIS_HASH } from '@ultron/contracts';

/**
 * The audit service records security-relevant events at the tool boundary.
 *
 * SECURITY BOUNDARY: The store is append-only � no update or delete operation
 * is exposed. Audit records must never contain credentials, secrets, raw
 * authorization tokens, or unrestricted prompt content. Every proposed tool
 * action that reaches the policy boundary must produce an audit event
 * regardless of whether execution proceeds.
 *
 * TAMPER EVIDENCE (ADR-007): every event is linked into a SHA-256 hash chain
 * � each event's payloadHash covers its own content, and its eventHash
 * covers previousEventHash + payloadHash. verifyEvents()/verifyApprovalEvents()
 * walk the chain and detect a modified, removed, reordered, or inserted
 * event. This is tamper-evidence, not tamper-proofing: it does not protect
 * against an owner with full machine control, and this store is in-memory
 * only for this milestone (per ADR-008) � persistence is deferred.
 *
 * ToolAuditEvent (execution outcomes) and ApprovalAuditEvent (owner approval
 * decisions) are kept in two independent chains, each internally
 * tamper-evident, because they describe different kinds of facts and forcing
 * them into one shape would misrepresent one or the other.
 */
export interface AuditService {
  /**
   * Append a new audit event for a tool invocation.
   *
   * The returned event contains a generated eventId, timestampUtc, and its
   * hash-chain fields. The caller supplies safe, sanitised metadata; secrets
   * must never be passed.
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
   * The returned array is a snapshot; mutations to it do not affect the
   * store. The events themselves are frozen � a mutation attempt on a
   * returned event's fields is rejected (throws in strict mode), and even if
   * it were not, verifyEvents() would detect the resulting payloadHash
   * mismatch.
   */
  events(): ReadonlyArray<ToolAuditEvent>;

  /**
   * Walk the execution audit chain and verify its integrity.
   * See AuditChainVerificationResult for the shape of the result.
   */
  verifyEvents(): AuditChainVerificationResult;

  /**
   * Append a new audit event for an owner's approval decision (grant or
   * revoke) on one exact invocation.
   *
   * Kept in a separate chain from execution ToolAuditEvents � see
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
   * The returned array is a snapshot; mutations to it do not affect the
   * store. The events themselves are frozen, for the same reason as events().
   */
  approvalEvents(): ReadonlyArray<ApprovalAuditEvent>;

  /**
   * Walk the approval-decision audit chain and verify its integrity.
   */
  verifyApprovalEvents(): AuditChainVerificationResult;
}

function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

export function hashToolEventPayload(fields: {
  eventId: string;
  timestampUtc: string;
  invocationId: string;
  toolId: string;
  riskClassification: RiskClassification;
  policyDecision: PolicyDecision;
  approvalState: ApprovalState;
  executionState: ExecutionState;
  resultClassification: ToolAuditEvent['resultClassification'];
  correlationId: string;
}): string {
  return sha256(
    [
      fields.eventId,
      fields.timestampUtc,
      fields.invocationId,
      fields.toolId,
      fields.riskClassification,
      fields.policyDecision,
      fields.approvalState,
      fields.executionState,
      fields.resultClassification,
      fields.correlationId
    ].join('|')
  );
}

export function hashApprovalEventPayload(fields: {
  eventId: string;
  timestampUtc: string;
  invocationId: string;
  toolId: string;
  decision: 'granted' | 'revoked';
}): string {
  return sha256(
    [fields.eventId, fields.timestampUtc, fields.invocationId, fields.toolId, fields.decision].join(
      '|'
    )
  );
}

export function computeEventHash(previousEventHash: string, payloadHash: string): string {
  return sha256(`${previousEventHash}|${payloadHash}`);
}

/**
 * Walk a hash chain and verify every link. Generic over the event shape so
 * the same logic serves both the ToolAuditEvent chain and the
 * ApprovalAuditEvent chain.
 */
function verifyChain<
  T extends { payloadHash: string; previousEventHash: string; eventHash: string }
>(
  events: ReadonlyArray<T>,
  recomputePayloadHash: (event: T) => string
): AuditChainVerificationResult {
  let expectedPreviousHash = AUDIT_CHAIN_GENESIS_HASH;

  for (let index = 0; index < events.length; index++) {
    const event = events[index];

    if (event === undefined) {
      continue;
    }

    if (event.previousEventHash !== expectedPreviousHash) {
      return {
        valid: false,
        brokenAtIndex: index,
        reason: 'previousEventHash does not match the preceding event in the chain'
      };
    }

    const recomputedPayloadHash = recomputePayloadHash(event);

    if (recomputedPayloadHash !== event.payloadHash) {
      return {
        valid: false,
        brokenAtIndex: index,
        reason: 'payloadHash does not match the event content � content was modified'
      };
    }

    const recomputedEventHash = computeEventHash(event.previousEventHash, event.payloadHash);

    if (recomputedEventHash !== event.eventHash) {
      return {
        valid: false,
        brokenAtIndex: index,
        reason: 'eventHash does not match previousEventHash + payloadHash'
      };
    }

    expectedPreviousHash = event.eventHash;
  }

  return { valid: true, brokenAtIndex: null, reason: null };
}

/**
 * Walk a ToolAuditEvent chain and verify its integrity. Exported as a
 * standalone function (not just via AuditService.verifyEvents()) so it can
 * be used to verify an arbitrary sequence � e.g. a persisted/exported log �
 * not only the live in-memory store, and so it is independently testable.
 */
export function verifyToolAuditChain(
  events: ReadonlyArray<ToolAuditEvent>
): AuditChainVerificationResult {
  return verifyChain(events, (event) =>
    hashToolEventPayload({
      eventId: event.eventId,
      timestampUtc: event.timestampUtc,
      invocationId: event.invocationId,
      toolId: event.toolId,
      riskClassification: event.riskClassification,
      policyDecision: event.policyDecision,
      approvalState: event.approvalState,
      executionState: event.executionState,
      resultClassification: event.resultClassification,
      correlationId: event.correlationId
    })
  );
}

/**
 * Walk an ApprovalAuditEvent chain and verify its integrity. See
 * verifyToolAuditChain() for why this is exported standalone.
 */
export function verifyApprovalAuditChain(
  events: ReadonlyArray<ApprovalAuditEvent>
): AuditChainVerificationResult {
  return verifyChain(events, (event) =>
    hashApprovalEventPayload({
      eventId: event.eventId,
      timestampUtc: event.timestampUtc,
      invocationId: event.invocationId,
      toolId: event.toolId,
      decision: event.decision
    })
  );
}

/**
 * Create an in-memory audit service.
 *
 * The internal stores are append-only: record()/recordApproval() push
 * events; no method removes or modifies existing entries. Each event is
 * frozen before being stored.
 */
export function createAuditService(): AuditService {
  const store: ToolAuditEvent[] = [];
  const approvalStore: ApprovalAuditEvent[] = [];

  let previousToolEventHash = AUDIT_CHAIN_GENESIS_HASH;
  let previousApprovalEventHash = AUDIT_CHAIN_GENESIS_HASH;

  return {
    record(entry): ToolAuditEvent {
      const eventId = randomUUID();
      const timestampUtc = new Date().toISOString();

      const payloadHash = hashToolEventPayload({
        eventId,
        timestampUtc,
        invocationId: entry.invocationId,
        toolId: entry.toolId,
        riskClassification: entry.riskClassification,
        policyDecision: entry.policyDecision,
        approvalState: entry.approvalState,
        executionState: entry.executionState,
        resultClassification: entry.resultClassification,
        correlationId: entry.correlationId
      });

      const previousEventHash = previousToolEventHash;
      const eventHash = computeEventHash(previousEventHash, payloadHash);

      const event: ToolAuditEvent = Object.freeze({
        eventId,
        timestampUtc,
        invocationId: entry.invocationId,
        toolId: entry.toolId,
        riskClassification: entry.riskClassification,
        policyDecision: entry.policyDecision,
        approvalState: entry.approvalState,
        executionState: entry.executionState,
        resultClassification: entry.resultClassification,
        correlationId: entry.correlationId,
        payloadHash,
        previousEventHash,
        eventHash
      });

      store.push(event);
      previousToolEventHash = eventHash;
      return event;
    },

    events(): ReadonlyArray<ToolAuditEvent> {
      return [...store];
    },

    verifyEvents(): AuditChainVerificationResult {
      return verifyToolAuditChain(store);
    },

    recordApproval(entry): ApprovalAuditEvent {
      const eventId = randomUUID();
      const timestampUtc = new Date().toISOString();

      const payloadHash = hashApprovalEventPayload({
        eventId,
        timestampUtc,
        invocationId: entry.invocationId,
        toolId: entry.toolId,
        decision: entry.decision
      });

      const previousEventHash = previousApprovalEventHash;
      const eventHash = computeEventHash(previousEventHash, payloadHash);

      const event: ApprovalAuditEvent = Object.freeze({
        eventId,
        timestampUtc,
        invocationId: entry.invocationId,
        toolId: entry.toolId,
        decision: entry.decision,
        payloadHash,
        previousEventHash,
        eventHash
      });

      approvalStore.push(event);
      previousApprovalEventHash = eventHash;
      return event;
    },

    approvalEvents(): ReadonlyArray<ApprovalAuditEvent> {
      return [...approvalStore];
    },

    verifyApprovalEvents(): AuditChainVerificationResult {
      return verifyApprovalAuditChain(approvalStore);
    }
  };
}

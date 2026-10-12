import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  ApprovalAuditEvent,
  ApprovalState,
  AuditChainVerificationResult,
  AuditPayloadVersion,
  ExecutionState,
  PolicyDecision,
  RiskClassification,
  ToolAuditEvent
} from '@ultron/contracts';
import { AUDIT_CHAIN_GENESIS_HASH } from '@ultron/contracts';
import type { AuditService } from './audit.js';
import {
  computeEventHash,
  hashApprovalEventPayload,
  hashToolEventPayload,
  verifyApprovalAuditChain,
  verifyToolAuditChain,
  versionFields,
  withIntentRecording
} from './audit.js';

/**
 * SQLite-backed implementation of AuditService (ADR-008: persistence).
 *
 * Behaviourally identical to createAuditService() (same interface, same
 * hashing, same two independent chains) - the only difference is that rows
 * are written to and read from the tool_audit_events /
 * approval_audit_events tables (see database.ts migration 003-audit)
 * instead of an in-memory array, so the audit log survives a restart.
 *
 * On construction, each chain resumes from the eventHash of its last
 * persisted row (or AUDIT_CHAIN_GENESIS_HASH if the table is empty) - a
 * fresh process must not silently start a new, disconnected chain after
 * existing rows, or verification would report a false break at the
 * restart boundary.
 */

interface ToolAuditEventRow {
  event_id: string;
  timestamp_utc: string;
  invocation_id: string;
  tool_id: string;
  risk_classification: string;
  policy_decision: string;
  approval_state: string;
  execution_state: string;
  result_classification: string;
  correlation_id: string;
  payload_version: number;
  arguments_fingerprint: string | null;
  payload_hash: string;
  previous_event_hash: string;
  event_hash: string;
}

interface ApprovalAuditEventRow {
  event_id: string;
  timestamp_utc: string;
  invocation_id: string;
  tool_id: string;
  decision: string;
  payload_version: number;
  arguments_fingerprint: string | null;
  payload_hash: string;
  previous_event_hash: string;
  event_hash: string;
}

/**
 * Version fields of a stored row. A version 2 row without a fingerprint is
 * corrupt; it is surfaced as version 2 with no fingerprint so verification
 * fails on it instead of quietly treating it as version 1.
 */
function storedVersionFields(row: {
  payload_version: number;
  arguments_fingerprint: string | null;
}): { payloadVersion: AuditPayloadVersion; argumentsFingerprint?: string } {
  const payloadVersion: AuditPayloadVersion = row.payload_version === 2 ? 2 : 1;

  return row.arguments_fingerprint === null
    ? { payloadVersion }
    : { payloadVersion, argumentsFingerprint: row.arguments_fingerprint };
}

function rowToToolAuditEvent(row: ToolAuditEventRow): ToolAuditEvent {
  return Object.freeze({
    eventId: row.event_id,
    timestampUtc: row.timestamp_utc,
    invocationId: row.invocation_id,
    toolId: row.tool_id,
    riskClassification: row.risk_classification as RiskClassification,
    policyDecision: row.policy_decision as PolicyDecision,
    approvalState: row.approval_state as ApprovalState,
    executionState: row.execution_state as ExecutionState,
    resultClassification: row.result_classification as ToolAuditEvent['resultClassification'],
    correlationId: row.correlation_id,
    ...storedVersionFields(row),
    payloadHash: row.payload_hash,
    previousEventHash: row.previous_event_hash,
    eventHash: row.event_hash
  });
}

function rowToApprovalAuditEvent(row: ApprovalAuditEventRow): ApprovalAuditEvent {
  return Object.freeze({
    eventId: row.event_id,
    timestampUtc: row.timestamp_utc,
    invocationId: row.invocation_id,
    toolId: row.tool_id,
    decision: row.decision as ApprovalAuditEvent['decision'],
    ...storedVersionFields(row),
    payloadHash: row.payload_hash,
    previousEventHash: row.previous_event_hash,
    eventHash: row.event_hash
  });
}

export function createSqliteAuditService(database: DatabaseSync): AuditService {
  const insertToolEvent = database.prepare(
    `INSERT INTO tool_audit_events (
       event_id, timestamp_utc, invocation_id, tool_id, risk_classification,
       policy_decision, approval_state, execution_state, result_classification,
       correlation_id, payload_version, arguments_fingerprint,
       payload_hash, previous_event_hash, event_hash
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const selectAllToolEvents = database.prepare(
    `SELECT event_id, timestamp_utc, invocation_id, tool_id, risk_classification,
            policy_decision, approval_state, execution_state, result_classification,
            correlation_id, payload_version, arguments_fingerprint,
            payload_hash, previous_event_hash, event_hash
     FROM tool_audit_events
     ORDER BY id ASC`
  );

  const selectLastToolEventHash = database.prepare(
    `SELECT event_hash FROM tool_audit_events ORDER BY id DESC LIMIT 1`
  );

  const insertApprovalEvent = database.prepare(
    `INSERT INTO approval_audit_events (
       event_id, timestamp_utc, invocation_id, tool_id, decision,
       payload_version, arguments_fingerprint,
       payload_hash, previous_event_hash, event_hash
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const selectAllApprovalEvents = database.prepare(
    `SELECT event_id, timestamp_utc, invocation_id, tool_id, decision,
            payload_version, arguments_fingerprint,
            payload_hash, previous_event_hash, event_hash
     FROM approval_audit_events
     ORDER BY id ASC`
  );

  const selectLastApprovalEventHash = database.prepare(
    `SELECT event_hash FROM approval_audit_events ORDER BY id DESC LIMIT 1`
  );

  const lastToolRow = selectLastToolEventHash.get() as { event_hash: string } | undefined;
  let previousToolEventHash = lastToolRow?.event_hash ?? AUDIT_CHAIN_GENESIS_HASH;

  const lastApprovalRow = selectLastApprovalEventHash.get() as { event_hash: string } | undefined;
  let previousApprovalEventHash = lastApprovalRow?.event_hash ?? AUDIT_CHAIN_GENESIS_HASH;

  return withIntentRecording({
    record(entry): ToolAuditEvent {
      const version = versionFields(entry.argumentsFingerprint);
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
        correlationId: entry.correlationId,
        ...version
      });

      const previousEventHash = previousToolEventHash;
      const eventHash = computeEventHash(previousEventHash, payloadHash);

      insertToolEvent.run(
        eventId,
        timestampUtc,
        entry.invocationId,
        entry.toolId,
        entry.riskClassification,
        entry.policyDecision,
        entry.approvalState,
        entry.executionState,
        entry.resultClassification,
        entry.correlationId,
        version.payloadVersion,
        'argumentsFingerprint' in version ? version.argumentsFingerprint : null,
        payloadHash,
        previousEventHash,
        eventHash
      );

      previousToolEventHash = eventHash;

      return Object.freeze({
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
        ...version,
        payloadHash,
        previousEventHash,
        eventHash
      });
    },

    events(): ReadonlyArray<ToolAuditEvent> {
      const rows = selectAllToolEvents.all() as unknown as ToolAuditEventRow[];
      return rows.map(rowToToolAuditEvent);
    },

    verifyEvents(): AuditChainVerificationResult {
      const rows = selectAllToolEvents.all() as unknown as ToolAuditEventRow[];
      return verifyToolAuditChain(rows.map(rowToToolAuditEvent));
    },

    recordApproval(entry): ApprovalAuditEvent {
      const version = versionFields(entry.argumentsFingerprint);
      const eventId = randomUUID();
      const timestampUtc = new Date().toISOString();

      const payloadHash = hashApprovalEventPayload({
        eventId,
        timestampUtc,
        invocationId: entry.invocationId,
        toolId: entry.toolId,
        decision: entry.decision,
        ...version
      });

      const previousEventHash = previousApprovalEventHash;
      const eventHash = computeEventHash(previousEventHash, payloadHash);

      insertApprovalEvent.run(
        eventId,
        timestampUtc,
        entry.invocationId,
        entry.toolId,
        entry.decision,
        version.payloadVersion,
        'argumentsFingerprint' in version ? version.argumentsFingerprint : null,
        payloadHash,
        previousEventHash,
        eventHash
      );

      previousApprovalEventHash = eventHash;

      return Object.freeze({
        eventId,
        timestampUtc,
        invocationId: entry.invocationId,
        toolId: entry.toolId,
        decision: entry.decision,
        ...version,
        payloadHash,
        previousEventHash,
        eventHash
      });
    },

    approvalEvents(): ReadonlyArray<ApprovalAuditEvent> {
      const rows = selectAllApprovalEvents.all() as unknown as ApprovalAuditEventRow[];
      return rows.map(rowToApprovalAuditEvent);
    },

    verifyApprovalEvents(): AuditChainVerificationResult {
      const rows = selectAllApprovalEvents.all() as unknown as ApprovalAuditEventRow[];
      return verifyApprovalAuditChain(rows.map(rowToApprovalAuditEvent));
    }
  });
}

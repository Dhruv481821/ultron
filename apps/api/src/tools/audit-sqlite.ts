import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  ApprovalAuditEvent,
  ApprovalState,
  AuditActor,
  AuditChainVerificationResult,
  AuditPayloadVersion,
  AuditVerificationCategory,
  ExecutionState,
  PolicyDecision,
  RiskClassification,
  ToolAuditEvent
} from '@ultron/contracts';
import { AUDIT_CHAIN_GENESIS_HASH } from '@ultron/contracts';
import type { AuditKeyMaterial } from '../security/audit-key.js';
import type { AuditService } from './audit.js';
import {
  computeEventHash,
  fingerprintOf,
  hashApprovalEventPayload,
  hashToolEventPayload,
  verifyApprovalAuditChain,
  verifyToolAuditChain,
  versionFields,
  withIntentRecording,
  type VersionFields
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
  actor: string | null;
  target: string | null;
  policy_version: string | null;
  origin: string | null;
  origin_withheld: number | null;
  detail_code: string | null;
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
  actor: string | null;
  target: string | null;
  policy_version: string | null;
  origin: string | null;
  origin_withheld: number | null;
  detail_code: string | null;
  payload_hash: string;
  previous_event_hash: string;
  event_hash: string;
}

/**
 * Version fields of a stored row, exactly as stored. Nothing is normalised:
 * an out-of-range payload_version, a version 2 row without a fingerprint, or
 * metadata on a row whose layout does not cover it is surfaced as it is so
 * that verification fails on it (ADR-023) instead of the row being quietly
 * reinterpreted as something that verifies.
 */
function storedVersionFields(row: {
  payload_version: number;
  arguments_fingerprint: string | null;
  actor: string | null;
  target: string | null;
  policy_version: string | null;
  origin?: string | null;
  origin_withheld?: number | null;
  detail_code?: string | null;
}): {
  payloadVersion: AuditPayloadVersion;
  argumentsFingerprint?: string;
  actor?: AuditActor;
  target?: string;
  policyVersion?: string;
  origin?: string | null;
  originWithheld?: 0 | 1;
  detailCode?: string;
} {
  return {
    payloadVersion: row.payload_version as AuditPayloadVersion,
    ...(row.arguments_fingerprint === null
      ? {}
      : { argumentsFingerprint: row.arguments_fingerprint }),
    ...(row.actor === null ? {} : { actor: row.actor as AuditActor }),
    ...(row.target === null ? {} : { target: row.target }),
    ...(row.policy_version === null ? {} : { policyVersion: row.policy_version }),
    ...(row.payload_version >= 4
      ? {
          origin: row.origin ?? null,
          originWithheld: (row.origin_withheld ?? 0) as 0 | 1,
          ...(row.detail_code === null || row.detail_code === undefined
            ? {}
            : { detailCode: row.detail_code })
        }
      : {})
  };
}

/** The actor, target and policy_version column values for a new event. */
function metadataColumns(version: VersionFields): [string | null, string | null, string | null] {
  return version.payloadVersion === 3 || version.payloadVersion === 4
    ? [version.actor, version.target, version.policyVersion]
    : [null, null, null];
}

/** The origin, origin_withheld and detail_code column values for a new event. */
function v4Columns(version: VersionFields): [string | null, number, string | null] {
  return version.payloadVersion === 4
    ? [version.origin ?? null, version.originWithheld ?? 0, version.detailCode ?? null]
    : [null, 0, null];
}

type Chain = 'tool' | 'approval';

interface ChainAnchorRow {
  event_count: number;
  head_hash: string;
  mac: string | null;
}

/**
 * Authenticate a chain head: HMAC-SHA256 over the chain name, the number of
 * events and the hash of the last event, under the audit key (ADR-022).
 */
function headMac(key: Buffer, chain: Chain, count: number, headHash: string): string {
  return createHmac('sha256', key)
    .update(`ultron-audit-head|v1|${chain}|${count.toString()}|${headHash}`)
    .digest('hex');
}

function macsMatch(expected: string, presented: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(presented, 'utf8');

  return a.length === b.length && timingSafeEqual(a, b);
}

const NESTED_TRANSACTION_ERROR = /within a transaction/i;

/**
 * Run `work` atomically with the database write lock held from the start
 * (BEGIN IMMEDIATE), so the head and last-row reads inside `work` cannot be
 * invalidated by another connection before the head update commits (ADR-023).
 * If the caller already holds a transaction the work runs in a savepoint
 * inside it instead. A lock that cannot be obtained within busy_timeout
 * throws, so the event is not recorded - it is never written unchained.
 */
function inWriteTransaction<T>(database: DatabaseSync, work: () => T): T {
  let nested = false;

  try {
    database.exec('BEGIN IMMEDIATE');
  } catch (error) {
    if (!(error instanceof Error) || !NESTED_TRANSACTION_ERROR.test(error.message)) {
      throw error;
    }

    nested = true;
    database.exec('SAVEPOINT audit_append');
  }

  try {
    const result = work();

    database.exec(nested ? 'RELEASE SAVEPOINT audit_append' : 'COMMIT');

    return result;
  } catch (error) {
    if (nested) {
      database.exec('ROLLBACK TO SAVEPOINT audit_append');
      database.exec('RELEASE SAVEPOINT audit_append');
    } else {
      database.exec('ROLLBACK');
    }

    throw error;
  }
}

/**
 * Run `work` against one consistent snapshot so that events and chain head
 * are read at the same moment even while another connection appends.
 */
function inReadTransaction<T>(database: DatabaseSync, work: () => T): T {
  try {
    database.exec('BEGIN');
  } catch (error) {
    if (error instanceof Error && NESTED_TRANSACTION_ERROR.test(error.message)) {
      return work();
    }

    throw error;
  }

  try {
    return work();
  } finally {
    database.exec('ROLLBACK');
  }
}

/**
 * True if any chain head has ever been sealed with an audit key. Used at
 * startup: a key must never be regenerated for a history that was sealed with
 * another one. False if the table does not exist yet.
 */
export function auditHistoryIsSealed(database: DatabaseSync): boolean {
  try {
    return (
      database
        .prepare('SELECT 1 AS sealed FROM audit_chain_heads WHERE mac IS NOT NULL LIMIT 1')
        .get() !== undefined
    );
  } catch {
    return false;
  }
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

export interface SqliteAuditOptions {
  /**
   * The audit key (ADR-022). With it the chain heads are authenticated: each
   * append checks the current head and updates its HMAC, and verification
   * compares the stored events with it. Without it the service behaves as
   * before ADR-022 (hash chain only); production code always supplies one.
   */
  auditKey?: AuditKeyMaterial | undefined;
}

export function createSqliteAuditService(
  database: DatabaseSync,
  options: SqliteAuditOptions = {}
): AuditService {
  const auditKey = options.auditKey?.key;

  // Wait for a competing writer instead of failing at once (ADR-023).
  database.exec('PRAGMA busy_timeout = 5000');

  const insertToolEvent = database.prepare(
    `INSERT INTO tool_audit_events (
       event_id, timestamp_utc, invocation_id, tool_id, risk_classification,
       policy_decision, approval_state, execution_state, result_classification,
       correlation_id, payload_version, arguments_fingerprint,
       actor, target, policy_version, origin, origin_withheld, detail_code,
       payload_hash, previous_event_hash, event_hash
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const selectAllToolEvents = database.prepare(
    `SELECT event_id, timestamp_utc, invocation_id, tool_id, risk_classification,
            policy_decision, approval_state, execution_state, result_classification,
            correlation_id, payload_version, arguments_fingerprint,
            actor, target, policy_version, origin, origin_withheld, detail_code,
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
       actor, target, policy_version, origin, origin_withheld, detail_code,
       payload_hash, previous_event_hash, event_hash
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const selectAllApprovalEvents = database.prepare(
    `SELECT event_id, timestamp_utc, invocation_id, tool_id, decision,
            payload_version, arguments_fingerprint,
            actor, target, policy_version, origin, origin_withheld, detail_code,
            payload_hash, previous_event_hash, event_hash
     FROM approval_audit_events
     ORDER BY id ASC`
  );

  const selectLastApprovalEventHash = database.prepare(
    `SELECT event_hash FROM approval_audit_events ORDER BY id DESC LIMIT 1`
  );

  // ---- Keyed chain heads (ADR-022). Only prepared when a key is supplied. ----
  const selectAnchor = auditKey
    ? database.prepare('SELECT event_count, head_hash, mac FROM audit_chain_heads WHERE chain = ?')
    : undefined;
  const writeAnchor = auditKey
    ? database.prepare(
        `UPDATE audit_chain_heads
         SET event_count = ?, head_hash = ?, mac = ?, updated_at = ?
         WHERE chain = ?`
      )
    : undefined;

  const readAnchor = (chain: Chain): ChainAnchorRow | undefined =>
    selectAnchor?.get(chain) as ChainAnchorRow | undefined;

  const sealAnchor = (chain: Chain, count: number, headHash: string): void => {
    if (auditKey === undefined || writeAnchor === undefined) {
      return;
    }

    writeAnchor.run(
      count,
      headHash,
      headMac(auditKey, chain, count, headHash),
      new Date().toISOString(),
      chain
    );
  };

  /**
   * Why the stored head cannot be trusted, or undefined if it can: it is
   * missing or malformed, was never authenticated, fails authentication
   * (replaced or modified without the key, or the key changed), or no longer
   * matches the events in the table (events removed, replaced or added
   * outside the application). `count` is checked only when the caller has the
   * full list. Reasons never include key material or stored values.
   */
  const anchorProblem = (
    chain: Chain,
    current: { head: string; count?: number }
  ): { reason: string; category: AuditVerificationCategory } | undefined => {
    if (auditKey === undefined) {
      return undefined;
    }

    const anchor = readAnchor(chain);

    if (anchor === undefined) {
      return { reason: 'the chain head anchor is missing', category: 'head_malformed' };
    }

    const count = anchor.event_count;

    if (
      typeof count !== 'number' ||
      !Number.isSafeInteger(count) ||
      count < 0 ||
      typeof anchor.head_hash !== 'string' ||
      !/^[0-9a-f]{64}$/.test(anchor.head_hash) ||
      (anchor.mac !== null &&
        (typeof anchor.mac !== 'string' || !/^[0-9a-f]{64}$/.test(anchor.mac)))
    ) {
      return { reason: 'the chain head anchor is malformed', category: 'head_malformed' };
    }

    if (anchor.mac === null) {
      return {
        reason: 'the chain head anchor is not authenticated',
        category: 'head_unauthenticated'
      };
    }

    if (!macsMatch(headMac(auditKey, chain, count, anchor.head_hash), anchor.mac)) {
      return {
        reason:
          'the chain head anchor failed authentication (it was replaced or modified, or the audit key changed)',
        category: 'head_unauthenticated'
      };
    }

    if (current.count !== undefined && count !== current.count) {
      return {
        reason:
          'the chain head event count does not match the number of stored events (events were removed or added outside the application)',
        category: 'head_mismatch'
      };
    }

    if (anchor.head_hash !== current.head) {
      return {
        reason:
          'the chain head hash does not match the last stored event (events were removed, replaced or added outside the application)',
        category: 'head_mismatch'
      };
    }

    return undefined;
  };

  const lastHashOf = {
    tool: (): string =>
      (selectLastToolEventHash.get() as { event_hash: string } | undefined)?.event_hash ??
      AUDIT_CHAIN_GENESIS_HASH,
    approval: (): string =>
      (selectLastApprovalEventHash.get() as { event_hash: string } | undefined)?.event_hash ??
      AUDIT_CHAIN_GENESIS_HASH
  };

  /*
   * One-time adoption. The migration seeds each head UNAUTHENTICATED because
   * it has no key. Only in the run that created the key is such a head
   * accepted, and only all-or-nothing: both heads must exist and be
   * unauthenticated and both stored chains must verify, and then both heads
   * are sealed in one transaction. Anything else (a sealed head, a missing or
   * malformed head, a broken chain) seals nothing and is reported by
   * verification; appends are refused. With a pre-existing key an
   * unauthenticated head is tampering and is never adopted.
   */
  if (auditKey !== undefined && options.auditKey?.createdNow === true) {
    inWriteTransaction(database, () => {
      const toolAnchor = readAnchor('tool');
      const approvalAnchor = readAnchor('approval');

      if (
        toolAnchor === undefined ||
        approvalAnchor === undefined ||
        toolAnchor.mac !== null ||
        approvalAnchor.mac !== null
      ) {
        return;
      }

      const toolEvents = (selectAllToolEvents.all() as unknown as ToolAuditEventRow[]).map(
        rowToToolAuditEvent
      );
      const approvalEvents = (
        selectAllApprovalEvents.all() as unknown as ApprovalAuditEventRow[]
      ).map(rowToApprovalAuditEvent);

      if (
        !verifyToolAuditChain(toolEvents).valid ||
        !verifyApprovalAuditChain(approvalEvents).valid
      ) {
        return;
      }

      sealAnchor(
        'tool',
        toolEvents.length,
        toolEvents.at(-1)?.eventHash ?? AUDIT_CHAIN_GENESIS_HASH
      );
      sealAnchor(
        'approval',
        approvalEvents.length,
        approvalEvents.at(-1)?.eventHash ?? AUDIT_CHAIN_GENESIS_HASH
      );
    });
  }

  /**
   * Append one event to a chain, atomically with the head update, under the
   * database write lock (ADR-023). The previous hash is read inside the
   * transaction, so two writers - even on separate connections - are
   * serialised and each links to the other's event; none can read a stale
   * head. With a key it also refuses to write when the current head does not
   * authenticate or does not match the last stored event, so a tampered chain
   * is never silently extended and re-sealed. Without a key the chain is
   * linked to the last stored row but no head is kept.
   */
  function appendEvent<T>(
    chain: Chain,
    write: (previousEventHash: string) => { eventHash: string; value: T }
  ): T {
    return inWriteTransaction(database, () => {
      const lastHash = lastHashOf[chain]();

      if (auditKey === undefined) {
        return write(lastHash).value;
      }

      if (anchorProblem(chain, { head: lastHash }) !== undefined) {
        throw new Error('The audit chain head failed verification; the event was not recorded.');
      }

      const anchor = readAnchor(chain) as ChainAnchorRow;
      const { eventHash, value } = write(lastHash);

      sealAnchor(chain, anchor.event_count + 1, eventHash);

      return value;
    });
  }

  const INTERNAL_FAILURE: AuditChainVerificationResult = Object.freeze({
    valid: false,
    brokenAtIndex: null,
    reason: 'the chain could not be verified',
    category: 'internal_error'
  });

  /**
   * Verify one chain against its stored events and, with a key, its head.
   * Events and head are read in one snapshot. Never throws: an unexpected
   * failure is an invalid result (fail closed).
   */
  const verifyStored = <E extends { eventHash: string }>(
    chain: Chain,
    load: () => E[],
    verify: (events: E[]) => AuditChainVerificationResult
  ): AuditChainVerificationResult => {
    try {
      return inReadTransaction(database, () => {
        const events = load();
        const result = verify(events);

        if (!result.valid) {
          return result;
        }

        const problem = anchorProblem(chain, {
          head: events.at(-1)?.eventHash ?? AUDIT_CHAIN_GENESIS_HASH,
          count: events.length
        });

        return problem === undefined
          ? result
          : {
              valid: false,
              brokenAtIndex: null,
              reason: problem.reason,
              category: problem.category
            };
      });
    } catch {
      return INTERNAL_FAILURE;
    }
  };

  return withIntentRecording({
    record(entry): ToolAuditEvent {
      const version = versionFields(entry.argumentsFingerprint, entry.metadata, {
        origin: entry.origin,
        originWithheld: entry.originWithheld,
        detailCode: entry.detailCode
      });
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

      return appendEvent('tool', (previousEventHash) => {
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
          fingerprintOf(version),
          ...metadataColumns(version),
          ...v4Columns(version),
          payloadHash,
          previousEventHash,
          eventHash
        );

        const value: ToolAuditEvent = Object.freeze({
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

        return { eventHash, value };
      });
    },

    events(): ReadonlyArray<ToolAuditEvent> {
      const rows = selectAllToolEvents.all() as unknown as ToolAuditEventRow[];
      return rows.map(rowToToolAuditEvent);
    },

    verifyEvents(): AuditChainVerificationResult {
      return verifyStored(
        'tool',
        () =>
          (selectAllToolEvents.all() as unknown as ToolAuditEventRow[]).map(rowToToolAuditEvent),
        verifyToolAuditChain
      );
    },

    recordApproval(entry): ApprovalAuditEvent {
      const version = versionFields(entry.argumentsFingerprint, entry.metadata, {
        origin: entry.origin,
        originWithheld: entry.originWithheld,
        detailCode: entry.detailCode
      });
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

      return appendEvent('approval', (previousEventHash) => {
        const eventHash = computeEventHash(previousEventHash, payloadHash);

        insertApprovalEvent.run(
          eventId,
          timestampUtc,
          entry.invocationId,
          entry.toolId,
          entry.decision,
          version.payloadVersion,
          fingerprintOf(version),
          ...metadataColumns(version),
          ...v4Columns(version),
          payloadHash,
          previousEventHash,
          eventHash
        );

        const value: ApprovalAuditEvent = Object.freeze({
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

        return { eventHash, value };
      });
    },

    approvalEvents(): ReadonlyArray<ApprovalAuditEvent> {
      const rows = selectAllApprovalEvents.all() as unknown as ApprovalAuditEventRow[];
      return rows.map(rowToApprovalAuditEvent);
    },

    verifyApprovalEvents(): AuditChainVerificationResult {
      return verifyStored(
        'approval',
        () =>
          (selectAllApprovalEvents.all() as unknown as ApprovalAuditEventRow[]).map(
            rowToApprovalAuditEvent
          ),
        verifyApprovalAuditChain
      );
    }
  });
}

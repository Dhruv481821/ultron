import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  ApprovalAuditEvent,
  ApprovalState,
  AuditActor,
  AuditChainVerificationResult,
  AuditPayloadVersion,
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
  payload_hash: string;
  previous_event_hash: string;
  event_hash: string;
}

/**
 * Version fields of a stored row. A version 2 row without a fingerprint is
 * corrupt; it is surfaced as version 2 with no fingerprint so verification
 * fails on it instead of quietly treating it as version 1. Actor, target and
 * policy version are only meaningful for version 3 rows; on any other row the
 * columns are ignored (they are not covered by that layout's hash).
 */
function storedVersionFields(row: {
  payload_version: number;
  arguments_fingerprint: string | null;
  actor: string | null;
  target: string | null;
  policy_version: string | null;
}): {
  payloadVersion: AuditPayloadVersion;
  argumentsFingerprint?: string;
  actor?: AuditActor;
  target?: string;
  policyVersion?: string;
} {
  const payloadVersion: AuditPayloadVersion =
    row.payload_version === 3 ? 3 : row.payload_version === 2 ? 2 : 1;
  const hasMetadata = payloadVersion === 3;

  return {
    payloadVersion,
    ...(row.arguments_fingerprint === null
      ? {}
      : { argumentsFingerprint: row.arguments_fingerprint }),
    ...(hasMetadata && row.actor !== null ? { actor: row.actor as AuditActor } : {}),
    ...(hasMetadata && row.target !== null ? { target: row.target } : {}),
    ...(hasMetadata && row.policy_version !== null ? { policyVersion: row.policy_version } : {})
  };
}

/** The actor, target and policy_version column values for a new event. */
function metadataColumns(version: VersionFields): [string | null, string | null, string | null] {
  return version.payloadVersion === 3
    ? [version.actor, version.target, version.policyVersion]
    : [null, null, null];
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

/**
 * Run `work` atomically, as a savepoint so it also nests inside a caller's
 * transaction. An event insert and its chain head update either both happen
 * or neither does.
 */
function inSavepoint<T>(database: DatabaseSync, work: () => T): T {
  database.exec('SAVEPOINT audit_append');

  try {
    const result = work();

    database.exec('RELEASE SAVEPOINT audit_append');

    return result;
  } catch (error) {
    database.exec('ROLLBACK TO SAVEPOINT audit_append');
    database.exec('RELEASE SAVEPOINT audit_append');
    throw error;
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

  const insertToolEvent = database.prepare(
    `INSERT INTO tool_audit_events (
       event_id, timestamp_utc, invocation_id, tool_id, risk_classification,
       policy_decision, approval_state, execution_state, result_classification,
       correlation_id, payload_version, arguments_fingerprint,
       actor, target, policy_version,
       payload_hash, previous_event_hash, event_hash
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const selectAllToolEvents = database.prepare(
    `SELECT event_id, timestamp_utc, invocation_id, tool_id, risk_classification,
            policy_decision, approval_state, execution_state, result_classification,
            correlation_id, payload_version, arguments_fingerprint,
            actor, target, policy_version,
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
       actor, target, policy_version,
       payload_hash, previous_event_hash, event_hash
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const selectAllApprovalEvents = database.prepare(
    `SELECT event_id, timestamp_utc, invocation_id, tool_id, decision,
            payload_version, arguments_fingerprint,
            actor, target, policy_version,
            payload_hash, previous_event_hash, event_hash
     FROM approval_audit_events
     ORDER BY id ASC`
  );

  const selectLastApprovalEventHash = database.prepare(
    `SELECT event_hash FROM approval_audit_events ORDER BY id DESC LIMIT 1`
  );

  const lastToolRow = selectLastToolEventHash.get() as { event_hash: string } | undefined;
  const previousToolEventHash = lastToolRow?.event_hash ?? AUDIT_CHAIN_GENESIS_HASH;

  const lastApprovalRow = selectLastApprovalEventHash.get() as { event_hash: string } | undefined;
  const previousApprovalEventHash = lastApprovalRow?.event_hash ?? AUDIT_CHAIN_GENESIS_HASH;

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
   * missing, was never authenticated, fails authentication (replaced or
   * modified without the key, or the key changed), or no longer matches the
   * events in the table (events removed, replaced or added outside the
   * application). `count` is checked only when the caller has the full list.
   */
  const anchorProblem = (
    chain: Chain,
    current: { head: string; count?: number }
  ): string | undefined => {
    if (auditKey === undefined) {
      return undefined;
    }

    const anchor = readAnchor(chain);

    if (anchor === undefined) {
      return 'the chain head anchor is missing';
    }

    if (anchor.mac === null) {
      return 'the chain head anchor is not authenticated';
    }

    const count = Number(anchor.event_count);

    if (!macsMatch(headMac(auditKey, chain, count, anchor.head_hash), anchor.mac)) {
      return 'the chain head anchor failed authentication (it was replaced or modified, or the audit key changed)';
    }

    if (
      anchor.head_hash !== current.head ||
      (current.count !== undefined && count !== current.count)
    ) {
      return 'the chain head anchor does not match the stored events (events were removed, replaced or added outside the application)';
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
   * accepted: the stored chain must verify, and its head is then sealed.
   * With a pre-existing key an unauthenticated head is tampering, so it is
   * left as it is and reported by verification (appends are refused).
   */
  if (auditKey !== undefined && options.auditKey?.createdNow === true) {
    const adopt = (
      chain: Chain,
      events: ReadonlyArray<{ eventHash: string }>,
      chainIsValid: boolean
    ): void => {
      const anchor = readAnchor(chain);

      if (anchor !== undefined && anchor.mac === null && chainIsValid) {
        sealAnchor(chain, events.length, events.at(-1)?.eventHash ?? AUDIT_CHAIN_GENESIS_HASH);
      }
    };

    const toolEvents = (selectAllToolEvents.all() as unknown as ToolAuditEventRow[]).map(
      rowToToolAuditEvent
    );
    const approvalEvents = (
      selectAllApprovalEvents.all() as unknown as ApprovalAuditEventRow[]
    ).map(rowToApprovalAuditEvent);

    adopt('tool', toolEvents, verifyToolAuditChain(toolEvents).valid);
    adopt('approval', approvalEvents, verifyApprovalAuditChain(approvalEvents).valid);
  }

  const memoryHead = { tool: previousToolEventHash, approval: previousApprovalEventHash };

  /**
   * Append one event to a chain. With a key this is atomic with the head
   * update and refuses to write when the current head does not authenticate
   * or does not match the last stored event, so a tampered chain is never
   * silently extended and re-sealed. Without a key it only tracks the last
   * hash in memory, as before ADR-022.
   */
  function appendEvent<T>(
    chain: Chain,
    write: (previousEventHash: string) => { eventHash: string; value: T }
  ): T {
    if (auditKey === undefined) {
      const { eventHash, value } = write(memoryHead[chain]);

      memoryHead[chain] = eventHash;

      return value;
    }

    return inSavepoint(database, () => {
      const problem = anchorProblem(chain, { head: lastHashOf[chain]() });

      if (problem !== undefined) {
        throw new Error('The audit chain head failed verification; the event was not recorded.');
      }

      const anchor = readAnchor(chain) as ChainAnchorRow;
      const { eventHash, value } = write(anchor.head_hash);

      sealAnchor(chain, Number(anchor.event_count) + 1, eventHash);

      return value;
    });
  }

  const verifyWithAnchor = (
    chain: Chain,
    result: AuditChainVerificationResult,
    events: ReadonlyArray<{ eventHash: string }>
  ): AuditChainVerificationResult => {
    if (!result.valid) {
      return result;
    }

    const problem = anchorProblem(chain, {
      head: events.at(-1)?.eventHash ?? AUDIT_CHAIN_GENESIS_HASH,
      count: events.length
    });

    return problem === undefined ? result : { valid: false, brokenAtIndex: null, reason: problem };
  };

  return withIntentRecording({
    record(entry): ToolAuditEvent {
      const version = versionFields(entry.argumentsFingerprint, entry.metadata);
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
      const rows = selectAllToolEvents.all() as unknown as ToolAuditEventRow[];
      const events = rows.map(rowToToolAuditEvent);

      return verifyWithAnchor('tool', verifyToolAuditChain(events), events);
    },

    recordApproval(entry): ApprovalAuditEvent {
      const version = versionFields(entry.argumentsFingerprint, entry.metadata);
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
      const rows = selectAllApprovalEvents.all() as unknown as ApprovalAuditEventRow[];
      const events = rows.map(rowToApprovalAuditEvent);

      return verifyWithAnchor('approval', verifyApprovalAuditChain(events), events);
    }
  });
}

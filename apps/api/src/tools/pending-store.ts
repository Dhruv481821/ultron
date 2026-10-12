import type { DatabaseSync } from 'node:sqlite';
import type { PendingInvocationStatus, ToolInvocation } from '@ultron/contracts';
import { fingerprintArguments } from './approval.js';

/**
 * Persistent store of tool invocations awaiting an owner decision (ADR-018).
 *
 * SECURITY MODEL:
 * - The application, not the client, owns the invocation. ToolRunner
 *   registers the exact invocation here when it requires approval; an
 *   approval can only refer to a row that exists.
 * - Every status change is a single `UPDATE ... WHERE status = <expected>`
 *   statement whose affected-row count is checked. That compare-and-swap is
 *   the one place that authorises execution: of any number of duplicate,
 *   retried or concurrent attempts (in this process or another), exactly one
 *   statement changes the row, so execution is at most once.
 * - Expiry is evaluated inside the same statements, so an expired row can
 *   never be claimed even at the boundary.
 *
 * LIMITS: arguments are bounded and the number of simultaneously pending
 * rows is bounded, so a misbehaving model cannot grow this table without
 * limit.
 *
 * The store never executes anything and never grants permission.
 */

/** Largest serialized arguments object that will be stored for approval. */
export const MAX_PENDING_ARGUMENT_BYTES = 16 * 1024;

/** Most invocations that may wait for a decision at once. */
export const MAX_PENDING_INVOCATIONS = 100;

/** Default time a pending invocation may wait for an owner decision. */
export const DEFAULT_APPROVAL_TTL_MS = 5 * 60 * 1000;

export interface PendingInvocationRecord {
  invocationId: string;
  toolId: string;
  arguments: Record<string, unknown>;
  argumentsFingerprint: string;
  status: PendingInvocationStatus;
  createdAtMs: number;
  expiresAtMs: number;
  decidedAtMs: number | null;
  completedAtMs: number | null;
}

export type RegisterResult = 'created' | 'exists' | 'queue_full' | 'arguments_rejected';

export type ClaimResult =
  | { claimed: true }
  | {
      claimed: false;
      reason: 'not_found' | 'expired' | 'not_pending';
      status?: PendingInvocationStatus;
    };

/** The slice of the store that ToolRunner is allowed to use. */
export interface PendingInvocationRegistrar {
  register(invocation: ToolInvocation): RegisterResult;
}

export interface PendingInvocationStore extends PendingInvocationRegistrar {
  /** Look up one invocation (expiring stale rows first). Throws on a corrupt row. */
  get(invocationId: string): PendingInvocationRecord | undefined;

  /** All invocations still waiting for a decision, oldest first. */
  listPending(): PendingInvocationRecord[];

  /** Atomically move pending -> executing. Succeeds for exactly one caller. */
  claim(invocationId: string): ClaimResult;

  /** Move pending -> rejected. Returns false if it was no longer pending. */
  reject(invocationId: string): boolean;

  /** Move pending -> failed without executing (e.g. integrity failure). */
  abandon(invocationId: string): boolean;

  /** Move executing -> a terminal status. Returns false if it was not executing. */
  complete(invocationId: string, status: 'executed' | 'failed' | 'interrupted'): boolean;

  /** Move every stale pending row to expired. Returns how many changed. */
  expireStale(): number;

  /**
   * Startup recovery: rows still 'executing' belong to a process that died
   * mid-execution. Their outcome is unknown; they become 'interrupted' and
   * are never retried. Assumes a single running API process.
   */
  recoverInterrupted(): number;
}

/** A stored row could not be trusted (unparseable arguments). Safe message only. */
export class PendingStoreIntegrityError extends Error {
  constructor() {
    super('A stored pending invocation could not be read.');
    this.name = 'PendingStoreIntegrityError';
  }
}

interface PendingRow {
  invocation_id: string;
  tool_id: string;
  arguments_json: string;
  arguments_fingerprint: string;
  status: string;
  created_at_ms: number;
  expires_at_ms: number;
  decided_at_ms: number | null;
  completed_at_ms: number | null;
}

export interface PendingInvocationStoreOptions {
  ttlMs?: number;
  /** Clock in epoch milliseconds; injectable for deterministic expiry tests. */
  now?: () => number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rowToRecord(row: PendingRow): PendingInvocationRecord {
  let parsed: unknown;

  try {
    parsed = JSON.parse(row.arguments_json);
  } catch {
    throw new PendingStoreIntegrityError();
  }

  if (!isPlainObject(parsed)) {
    throw new PendingStoreIntegrityError();
  }

  return {
    invocationId: row.invocation_id,
    toolId: row.tool_id,
    arguments: parsed,
    argumentsFingerprint: row.arguments_fingerprint,
    status: row.status as PendingInvocationStatus,
    createdAtMs: row.created_at_ms,
    expiresAtMs: row.expires_at_ms,
    decidedAtMs: row.decided_at_ms,
    completedAtMs: row.completed_at_ms
  };
}

/**
 * Serialize arguments to the canonical stored form. The fingerprint is
 * computed from the value read back from that exact JSON, so what is stored,
 * what is fingerprinted and what will later be executed are the same thing.
 */
function serializeArguments(
  argumentsValue: Record<string, unknown>
): { json: string; fingerprint: string } | undefined {
  try {
    const json = JSON.stringify(argumentsValue);

    if (typeof json !== 'string' || Buffer.byteLength(json, 'utf8') > MAX_PENDING_ARGUMENT_BYTES) {
      return undefined;
    }

    const roundTripped: unknown = JSON.parse(json);

    if (!isPlainObject(roundTripped)) {
      return undefined;
    }

    return { json, fingerprint: fingerprintArguments(roundTripped) };
  } catch {
    // Circular structures, BigInt and other non-JSON values cannot be stored.
    return undefined;
  }
}

/**
 * Create the store over a database that already has the pending_invocations
 * table (migration 004-pending-invocations).
 */
export function createPendingInvocationStore(
  database: DatabaseSync,
  options: PendingInvocationStoreOptions = {}
): PendingInvocationStore {
  const ttlMs = options.ttlMs ?? DEFAULT_APPROVAL_TTL_MS;
  const now = options.now ?? Date.now;

  const columns = `invocation_id, tool_id, arguments_json, arguments_fingerprint, status,
                   created_at_ms, expires_at_ms, decided_at_ms, completed_at_ms`;

  const selectOne = database.prepare(
    `SELECT ${columns} FROM pending_invocations WHERE invocation_id = ?`
  );
  const selectPending = database.prepare(
    `SELECT ${columns} FROM pending_invocations
     WHERE status = 'pending' ORDER BY created_at_ms ASC, rowid ASC`
  );
  const countPending = database.prepare(
    `SELECT COUNT(*) AS total FROM pending_invocations WHERE status = 'pending'`
  );
  const insertOne = database.prepare(
    `INSERT OR IGNORE INTO pending_invocations (
       invocation_id, tool_id, arguments_json, arguments_fingerprint, status,
       created_at_ms, expires_at_ms
     ) VALUES (?, ?, ?, ?, 'pending', ?, ?)`
  );
  const expireStmt = database.prepare(
    `UPDATE pending_invocations SET status = 'expired'
     WHERE status = 'pending' AND expires_at_ms <= ?`
  );
  const claimStmt = database.prepare(
    `UPDATE pending_invocations SET status = 'executing', decided_at_ms = ?
     WHERE invocation_id = ? AND status = 'pending' AND expires_at_ms > ?`
  );
  const rejectStmt = database.prepare(
    `UPDATE pending_invocations SET status = 'rejected', decided_at_ms = ?
     WHERE invocation_id = ? AND status = 'pending' AND expires_at_ms > ?`
  );
  const abandonStmt = database.prepare(
    `UPDATE pending_invocations SET status = 'failed', completed_at_ms = ?
     WHERE invocation_id = ? AND status = 'pending'`
  );
  const completeStmt = database.prepare(
    `UPDATE pending_invocations SET status = ?, completed_at_ms = ?
     WHERE invocation_id = ? AND status = 'executing'`
  );
  const recoverStmt = database.prepare(
    `UPDATE pending_invocations SET status = 'interrupted', completed_at_ms = ?
     WHERE status = 'executing'`
  );

  function expireStale(): number {
    return Number(expireStmt.run(now()).changes);
  }

  return {
    register(invocation): RegisterResult {
      const serialized = serializeArguments(invocation.arguments);

      if (serialized === undefined) {
        return 'arguments_rejected';
      }

      expireStale();

      if (selectOne.get(invocation.invocationId) !== undefined) {
        // Never overwrite a stored invocation: the first registration wins.
        return 'exists';
      }

      const pending = countPending.get() as { total: number | bigint } | undefined;

      if (Number(pending?.total ?? 0) >= MAX_PENDING_INVOCATIONS) {
        return 'queue_full';
      }

      const createdAtMs = now();
      const inserted = insertOne.run(
        invocation.invocationId,
        invocation.toolId,
        serialized.json,
        serialized.fingerprint,
        createdAtMs,
        createdAtMs + ttlMs
      );

      return Number(inserted.changes) === 1 ? 'created' : 'exists';
    },

    get(invocationId): PendingInvocationRecord | undefined {
      expireStale();

      const row = selectOne.get(invocationId) as unknown as PendingRow | undefined;

      return row === undefined ? undefined : rowToRecord(row);
    },

    listPending(): PendingInvocationRecord[] {
      expireStale();

      const rows = selectPending.all() as unknown as PendingRow[];

      return rows.map(rowToRecord);
    },

    claim(invocationId): ClaimResult {
      const currentMs = now();
      const result = claimStmt.run(currentMs, invocationId, currentMs);

      if (Number(result.changes) === 1) {
        return { claimed: true };
      }

      // The claim did not happen; work out why, for an accurate refusal.
      expireStale();

      const row = selectOne.get(invocationId) as unknown as PendingRow | undefined;

      if (row === undefined) {
        return { claimed: false, reason: 'not_found' };
      }

      const status = row.status as PendingInvocationStatus;

      return {
        claimed: false,
        reason: status === 'expired' ? 'expired' : 'not_pending',
        status
      };
    },

    reject(invocationId): boolean {
      const currentMs = now();

      return Number(rejectStmt.run(currentMs, invocationId, currentMs).changes) === 1;
    },

    abandon(invocationId): boolean {
      return Number(abandonStmt.run(now(), invocationId).changes) === 1;
    },

    complete(invocationId, status): boolean {
      return Number(completeStmt.run(status, now(), invocationId).changes) === 1;
    },

    expireStale,

    recoverInterrupted(): number {
      return Number(recoverStmt.run(now()).changes);
    }
  };
}

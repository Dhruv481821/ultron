import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface DatabaseConnection {
  close(): void;
  isOpen(): boolean;
  db: DatabaseSync;
}

interface Migration {
  id: string;
  sql: string;
}

// The foundation migration must be applied first: it creates the
// schema_migrations table that all subsequent migrations depend on.
const foundationMigration: Migration = {
  id: '001-foundation',
  sql: `
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `
};

/*
 * Pending tool invocations awaiting an owner decision (ADR-018).
 *
 * Exported so the in-memory fallback used by createToolSystem() when no
 * database is supplied applies exactly the same schema as migration 004.
 *
 * status is constrained to the lifecycle in ADR-018. The single-statement
 * compare-and-swap (UPDATE ... WHERE status = 'pending') on this column is
 * what makes execution at-most-once. Times are epoch milliseconds so expiry
 * comparisons are exact integer comparisons.
 */
export const PENDING_INVOCATIONS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS pending_invocations (
    invocation_id TEXT PRIMARY KEY NOT NULL,
    tool_id TEXT NOT NULL,
    arguments_json TEXT NOT NULL,
    arguments_fingerprint TEXT NOT NULL,
    status TEXT NOT NULL
      CHECK (status IN ('pending', 'executing', 'executed', 'failed', 'interrupted', 'rejected', 'expired')),
    created_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    decided_at_ms INTEGER,
    completed_at_ms INTEGER
  );

  CREATE INDEX IF NOT EXISTS idx_pending_invocations_status
    ON pending_invocations (status, expires_at_ms);
`;

// Migrations applied after the foundation, in order.
const subsequentMigrations: ReadonlyArray<Migration> = [
  {
    id: '002-tasks',
    sql: `
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'in_progress', 'completed', 'cancelled')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `
  },
  {
    /*
     * Persistent, append-only, hash-chain audit log (ADR-007).
     *
     * id is an autoincrementing integer primary key used purely to fix the
     * chain's insertion order deterministically - it is not exposed on the
     * domain type, and no row is ever updated or deleted.
     *
     * Two independent chains, matching AuditService: tool_audit_events for
     * execution outcomes, approval_audit_events for owner approval
     * decisions. See docs/DECISIONS.md ADR-007/ADR-008 and
     * docs/SECURITY_ARCHITECTURE.md for the tamper-evidence model.
     */
    id: '003-audit',
    sql: `
      CREATE TABLE IF NOT EXISTS tool_audit_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE,
        timestamp_utc TEXT NOT NULL,
        invocation_id TEXT NOT NULL,
        tool_id TEXT NOT NULL,
        risk_classification TEXT NOT NULL,
        policy_decision TEXT NOT NULL,
        approval_state TEXT NOT NULL,
        execution_state TEXT NOT NULL,
        result_classification TEXT NOT NULL,
        correlation_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        previous_event_hash TEXT NOT NULL,
        event_hash TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS approval_audit_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE,
        timestamp_utc TEXT NOT NULL,
        invocation_id TEXT NOT NULL,
        tool_id TEXT NOT NULL,
        decision TEXT NOT NULL CHECK (decision IN ('granted', 'revoked')),
        payload_hash TEXT NOT NULL,
        previous_event_hash TEXT NOT NULL,
        event_hash TEXT NOT NULL
      );
    `
  },
  {
    id: '004-pending-invocations',
    sql: PENDING_INVOCATIONS_SCHEMA_SQL
  }
];

export function openDatabase(databasePath: string): DatabaseConnection {
  if (databasePath !== ':memory:') {
    mkdirSync(dirname(databasePath), { recursive: true });
  }

  const database = new DatabaseSync(databasePath);

  // Apply the foundation migration unconditionally — it creates the
  // schema_migrations table itself, so it must run before any INSERT.
  database.exec(foundationMigration.sql);
  database
    .prepare('INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES (?, ?)')
    .run(foundationMigration.id, new Date().toISOString());

  // Apply all subsequent migrations that have not already been recorded.
  for (const migration of subsequentMigrations) {
    const already = database
      .prepare('SELECT id FROM schema_migrations WHERE id = ?')
      .get(migration.id);
    if (!already) {
      database.exec(migration.sql);
      database
        .prepare('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)')
        .run(migration.id, new Date().toISOString());
    }
  }

  return {
    close: () => database.close(),
    isOpen: () => database.isOpen,
    db: database
  };
}

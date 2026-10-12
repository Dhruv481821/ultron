import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface DatabaseConnection {
  close(): void;
  isOpen(): boolean;
  db: DatabaseSync;
}

interface Migration {
  id: string;
  /** Plain SQL applied as-is. Exactly one of sql / run is set. */
  sql?: string;
  /** Programmatic migration that must verify its own result; may throw to abort. */
  run?: (database: DatabaseSync) => void;
  /**
   * Tables whose rows must be backed up (file databases only) before this
   * migration is applied, if any of them contain data.
   */
  backupTables?: ReadonlyArray<string>;
}

// The foundation migration must be applied first: it creates the
// schema_migrations table that all subsequent migrations depend on.
const foundationMigration: Migration & { sql: string } = {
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

const AUDIT_TOOL_COLUMNS = `id, event_id, timestamp_utc, invocation_id, tool_id,
  risk_classification, policy_decision, approval_state, execution_state,
  result_classification, correlation_id, payload_hash, previous_event_hash, event_hash`;

const AUDIT_APPROVAL_COLUMNS = `id, event_id, timestamp_utc, invocation_id, tool_id, decision,
  payload_hash, previous_event_hash, event_hash`;

function snapshot(database: DatabaseSync, table: string, columns: string): string {
  return JSON.stringify(database.prepare(`SELECT ${columns} FROM ${table} ORDER BY id`).all());
}

/*
 * Audit payload versioning (ADR-019). Additive for tool_audit_events; a table
 * rebuild for approval_audit_events because SQLite cannot alter a CHECK
 * constraint and 'rejected' must become a valid decision.
 *
 * Compatibility rules enforced here, not just documented:
 * - existing rows are copied column-for-column and become payload_version 1,
 *   whose hash layout is unchanged, so every existing hash stays valid;
 * - no hash is recomputed and no row is reordered (ids are preserved);
 * - after the change the pre-existing columns of every row are compared with
 *   a snapshot taken before it, and any difference throws, which rolls the
 *   whole migration back (it runs in a transaction).
 */
function migrateAuditToV2(database: DatabaseSync): void {
  const toolBefore = snapshot(database, 'tool_audit_events', AUDIT_TOOL_COLUMNS);
  const approvalBefore = snapshot(database, 'approval_audit_events', AUDIT_APPROVAL_COLUMNS);

  database.exec(`
    ALTER TABLE tool_audit_events
      ADD COLUMN payload_version INTEGER NOT NULL DEFAULT 1 CHECK (payload_version IN (1, 2));
    ALTER TABLE tool_audit_events ADD COLUMN arguments_fingerprint TEXT;

    CREATE TABLE approval_audit_events_v2 (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      timestamp_utc TEXT NOT NULL,
      invocation_id TEXT NOT NULL,
      tool_id TEXT NOT NULL,
      decision TEXT NOT NULL CHECK (decision IN ('granted', 'revoked', 'rejected')),
      payload_version INTEGER NOT NULL DEFAULT 1 CHECK (payload_version IN (1, 2)),
      arguments_fingerprint TEXT,
      payload_hash TEXT NOT NULL,
      previous_event_hash TEXT NOT NULL,
      event_hash TEXT NOT NULL
    );

    INSERT INTO approval_audit_events_v2 (
      id, event_id, timestamp_utc, invocation_id, tool_id, decision,
      payload_version, arguments_fingerprint, payload_hash, previous_event_hash, event_hash
    )
    SELECT id, event_id, timestamp_utc, invocation_id, tool_id, decision,
           1, NULL, payload_hash, previous_event_hash, event_hash
    FROM approval_audit_events ORDER BY id;

    DROP TABLE approval_audit_events;
    ALTER TABLE approval_audit_events_v2 RENAME TO approval_audit_events;
  `);

  if (
    snapshot(database, 'tool_audit_events', AUDIT_TOOL_COLUMNS) !== toolBefore ||
    snapshot(database, 'approval_audit_events', AUDIT_APPROVAL_COLUMNS) !== approvalBefore
  ) {
    throw new Error(
      'Audit migration 005-audit-fingerprint changed existing audit rows; it has been rolled back.'
    );
  }
}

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
  },
  {
    id: '005-audit-fingerprint',
    run: migrateAuditToV2,
    backupTables: ['tool_audit_events', 'approval_audit_events']
  }
];

function hasRows(database: DatabaseSync, table: string): boolean {
  return database.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get() !== undefined;
}

/**
 * Copy the database next to itself before a migration that touches data.
 * Never overwrites an existing backup, and failing to back up aborts startup:
 * a migration of audit history must not run without a way back.
 */
function backupBeforeMigration(
  database: DatabaseSync,
  databasePath: string,
  migration: Migration
): void {
  if (databasePath === ':memory:' || migration.backupTables === undefined) {
    return;
  }

  if (!migration.backupTables.some((table) => hasRows(database, table))) {
    return;
  }

  const backupPath = `${databasePath}.pre-${migration.id.slice(0, 3)}.bak`;

  if (existsSync(backupPath)) {
    return;
  }

  database.exec(`VACUUM INTO '${backupPath.replaceAll("'", "''")}'`);
}

function applyMigration(database: DatabaseSync, databasePath: string, migration: Migration): void {
  backupBeforeMigration(database, databasePath, migration);

  // One transaction per migration, so a failure (including a verification
  // failure inside run()) leaves the database exactly as it was.
  database.exec('BEGIN IMMEDIATE');

  try {
    if (migration.run !== undefined) {
      migration.run(database);
    } else if (migration.sql !== undefined) {
      database.exec(migration.sql);
    }

    database
      .prepare('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)')
      .run(migration.id, new Date().toISOString());
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

/**
 * Apply every migration not yet recorded, each in its own transaction.
 * Exported separately from openDatabase() so tests can drive it against a
 * connection they keep, and inspect the database after a failed migration.
 */
export function applyMigrations(database: DatabaseSync, databasePath: string): void {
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
      applyMigration(database, databasePath, migration);
    }
  }
}

export function openDatabase(databasePath: string): DatabaseConnection {
  if (databasePath !== ':memory:') {
    mkdirSync(dirname(databasePath), { recursive: true });
  }

  const database = new DatabaseSync(databasePath);

  try {
    applyMigrations(database, databasePath);
  } catch (error) {
    // Do not leak an open handle (and its file lock) when startup is aborted.
    database.close();
    throw error;
  }

  return {
    close: () => database.close(),
    isOpen: () => database.isOpen,
    db: database
  };
}

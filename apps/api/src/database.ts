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

/**
 * Emergency stop (ADR-024): a single authoritative application-wide row.
 * `id` is pinned to 1 so there can only ever be one state; `state` admits only
 * the two known values. The row is seeded RUNNING on a fresh database. A
 * missing or malformed row is read as STOPPED by the service (fail closed).
 * Separate from pending_invocations and from the audit chain tables.
 */
export const EMERGENCY_STOP_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS emergency_stop_state (
    id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
    state TEXT NOT NULL CHECK (state IN ('running', 'stopped')),
    changed_at_ms INTEGER NOT NULL CHECK (changed_at_ms >= 0),
    version INTEGER NOT NULL CHECK (version >= 0)
  );

  INSERT OR IGNORE INTO emergency_stop_state (id, state, changed_at_ms, version)
  VALUES (1, 'running', 0, 0);
`;

/**
 * Canonical memory (ADR-025). Owner and workspace keys are part of the first
 * schema; no row exists without them and every repository query filters on
 * both. `content_fingerprint` is an implementation-integrity column (exact
 * duplicate detection), not part of the MemoryItem contract. Expired rows are
 * kept (cleanup is deferred) and superseded rows are kept (correction
 * history). The foreign key stops a correction from pointing at nothing.
 * Indexes: scope + pinned/recency ordering (listing, type and expiry filters
 * run inside that scope prefix), scope + fingerprint (duplicates), and
 * supersedes_id (correction chains).
 */
export const MEMORY_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS memory_items (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
    owner_id TEXT NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 64),
    workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 64),
    type TEXT NOT NULL
      CHECK (type IN ('fact', 'preference', 'project', 'task', 'entity', 'event', 'note')),
    content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 2000),
    content_fingerprint TEXT NOT NULL CHECK (length(content_fingerprint) = 64),
    source_kind TEXT NOT NULL CHECK (source_kind IN ('user', 'application', 'task', 'import')),
    source_reference TEXT CHECK (source_reference IS NULL OR length(source_reference) BETWEEN 1 AND 128),
    confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
    sensitivity TEXT NOT NULL CHECK (sensitivity IN ('normal', 'sensitive')),
    access_scope TEXT NOT NULL CHECK (access_scope IN ('owner', 'workspace')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT,
    supersedes_id TEXT REFERENCES memory_items (id),
    pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
    CHECK (supersedes_id IS NULL OR supersedes_id <> id)
  );

  CREATE INDEX IF NOT EXISTS idx_memory_items_scope_order
    ON memory_items (owner_id, workspace_id, pinned DESC, updated_at DESC);

  CREATE INDEX IF NOT EXISTS idx_memory_items_scope_fingerprint
    ON memory_items (owner_id, workspace_id, content_fingerprint);

  CREATE INDEX IF NOT EXISTS idx_memory_items_supersedes
    ON memory_items (supersedes_id);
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

/*
 * Append-only protection for audit data (ADR-022). The triggers reject every
 * UPDATE and DELETE on the two event tables, and every DELETE on the chain
 * head table, so no ordinary SQL issued by the application (or by a mistaken
 * script) can alter or remove audit history. They are a guard against
 * accidents and application bugs; someone with write access to the database
 * file can still drop them, which is why the chain heads are also keyed.
 *
 * Exported so tests that must simulate tampering can remove them explicitly.
 */
export const AUDIT_APPEND_ONLY_TRIGGERS: ReadonlyArray<string> = [
  'tool_audit_events_no_update',
  'tool_audit_events_no_delete',
  'approval_audit_events_no_update',
  'approval_audit_events_no_delete',
  'audit_chain_heads_no_delete'
];

const AUDIT_APPEND_ONLY_TRIGGERS_SQL = `
  CREATE TRIGGER IF NOT EXISTS tool_audit_events_no_update
    BEFORE UPDATE ON tool_audit_events
    BEGIN SELECT RAISE(ABORT, 'audit events are append-only'); END;
  CREATE TRIGGER IF NOT EXISTS tool_audit_events_no_delete
    BEFORE DELETE ON tool_audit_events
    BEGIN SELECT RAISE(ABORT, 'audit events are append-only'); END;
  CREATE TRIGGER IF NOT EXISTS approval_audit_events_no_update
    BEFORE UPDATE ON approval_audit_events
    BEGIN SELECT RAISE(ABORT, 'audit events are append-only'); END;
  CREATE TRIGGER IF NOT EXISTS approval_audit_events_no_delete
    BEFORE DELETE ON approval_audit_events
    BEGIN SELECT RAISE(ABORT, 'audit events are append-only'); END;
  CREATE TRIGGER IF NOT EXISTS audit_chain_heads_no_delete
    BEFORE DELETE ON audit_chain_heads
    BEGIN SELECT RAISE(ABORT, 'audit chain heads cannot be deleted'); END;
`;

const AUDIT_TOOL_COLUMNS_V2 = `${AUDIT_TOOL_COLUMNS}, payload_version, arguments_fingerprint`;
const AUDIT_APPROVAL_COLUMNS_V2 = `${AUDIT_APPROVAL_COLUMNS}, payload_version, arguments_fingerprint`;

const AUDIT_ACTOR_CHECK = `actor IS NULL OR actor IN ('tool_runner', 'approval_service', 'startup_reconciliation')`;
const AUDIT_V3_CHECK = `payload_version < 3 OR (actor IS NOT NULL AND target IS NOT NULL AND policy_version IS NOT NULL)`;

/*
 * Audit metadata and chain heads (ADR-022). A table rebuild, as in 005,
 * because payload_version's CHECK must admit 3 and SQLite cannot alter it.
 * Existing rows are copied column-for-column (payload version, fingerprint and
 * hashes unchanged; actor, target and policy_version NULL), the same
 * before/after snapshot guard as 005 rolls everything back on any difference,
 * and no hash is recomputed.
 *
 * audit_chain_heads is seeded from the existing rows with an UNSEALED head
 * (mac NULL): the migration has no key. The audit service seals it on the
 * first start that generates the audit key, after verifying the chain.
 */
function migrateAuditToV3(database: DatabaseSync): void {
  const toolBefore = snapshot(database, 'tool_audit_events', AUDIT_TOOL_COLUMNS_V2);
  const approvalBefore = snapshot(database, 'approval_audit_events', AUDIT_APPROVAL_COLUMNS_V2);

  database.exec(`
    CREATE TABLE tool_audit_events_v3 (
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
      payload_version INTEGER NOT NULL DEFAULT 1 CHECK (payload_version IN (1, 2, 3)),
      arguments_fingerprint TEXT,
      actor TEXT CHECK (${AUDIT_ACTOR_CHECK}),
      target TEXT,
      policy_version TEXT,
      payload_hash TEXT NOT NULL,
      previous_event_hash TEXT NOT NULL,
      event_hash TEXT NOT NULL,
      CHECK (${AUDIT_V3_CHECK})
    );

    INSERT INTO tool_audit_events_v3 (
      id, event_id, timestamp_utc, invocation_id, tool_id, risk_classification,
      policy_decision, approval_state, execution_state, result_classification,
      correlation_id, payload_version, arguments_fingerprint,
      payload_hash, previous_event_hash, event_hash
    )
    SELECT id, event_id, timestamp_utc, invocation_id, tool_id, risk_classification,
           policy_decision, approval_state, execution_state, result_classification,
           correlation_id, payload_version, arguments_fingerprint,
           payload_hash, previous_event_hash, event_hash
    FROM tool_audit_events ORDER BY id;

    DROP TABLE tool_audit_events;
    ALTER TABLE tool_audit_events_v3 RENAME TO tool_audit_events;

    CREATE TABLE approval_audit_events_v3 (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      timestamp_utc TEXT NOT NULL,
      invocation_id TEXT NOT NULL,
      tool_id TEXT NOT NULL,
      decision TEXT NOT NULL CHECK (decision IN ('granted', 'revoked', 'rejected')),
      payload_version INTEGER NOT NULL DEFAULT 1 CHECK (payload_version IN (1, 2, 3)),
      arguments_fingerprint TEXT,
      actor TEXT CHECK (${AUDIT_ACTOR_CHECK}),
      target TEXT,
      policy_version TEXT,
      payload_hash TEXT NOT NULL,
      previous_event_hash TEXT NOT NULL,
      event_hash TEXT NOT NULL,
      CHECK (${AUDIT_V3_CHECK})
    );

    INSERT INTO approval_audit_events_v3 (
      id, event_id, timestamp_utc, invocation_id, tool_id, decision,
      payload_version, arguments_fingerprint, payload_hash, previous_event_hash, event_hash
    )
    SELECT id, event_id, timestamp_utc, invocation_id, tool_id, decision,
           payload_version, arguments_fingerprint, payload_hash, previous_event_hash, event_hash
    FROM approval_audit_events ORDER BY id;

    DROP TABLE approval_audit_events;
    ALTER TABLE approval_audit_events_v3 RENAME TO approval_audit_events;

    CREATE TABLE audit_chain_heads (
      chain TEXT PRIMARY KEY NOT NULL CHECK (chain IN ('tool', 'approval')),
      event_count INTEGER NOT NULL CHECK (event_count >= 0),
      head_hash TEXT NOT NULL,
      mac TEXT,
      updated_at TEXT NOT NULL
    );
  `);

  const seed = database.prepare(
    `INSERT INTO audit_chain_heads (chain, event_count, head_hash, mac, updated_at)
     VALUES (?, ?, ?, NULL, ?)`
  );
  const now = new Date().toISOString();
  const genesis = '0'.repeat(64);

  for (const [chain, table] of [
    ['tool', 'tool_audit_events'],
    ['approval', 'approval_audit_events']
  ] as const) {
    const count = database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
    const last = database
      .prepare(`SELECT event_hash FROM ${table} ORDER BY id DESC LIMIT 1`)
      .get() as { event_hash: string } | undefined;

    seed.run(chain, Number(count.n), last?.event_hash ?? genesis, now);
  }

  database.exec(AUDIT_APPEND_ONLY_TRIGGERS_SQL);

  if (
    snapshot(database, 'tool_audit_events', AUDIT_TOOL_COLUMNS_V2) !== toolBefore ||
    snapshot(database, 'approval_audit_events', AUDIT_APPROVAL_COLUMNS_V2) !== approvalBefore
  ) {
    throw new Error(
      'Audit migration 006-audit-metadata changed existing audit rows; it has been rolled back.'
    );
  }
}

const AUDIT_TOOL_COLUMNS_V3 = `${AUDIT_TOOL_COLUMNS_V2}, actor, target, policy_version`;
const AUDIT_APPROVAL_COLUMNS_V3 = `${AUDIT_APPROVAL_COLUMNS_V2}, actor, target, policy_version`;

const AUDIT_ACTOR_CHECK_V4 = `actor IS NULL OR actor IN ('tool_runner', 'approval_service', 'startup_reconciliation', 'browser_supervisor')`;
const AUDIT_V4_CHECK = `payload_version < 4 OR (actor IS NOT NULL AND target IS NOT NULL AND policy_version IS NOT NULL AND origin_withheld IN (0, 1) AND (origin_withheld = 0 OR origin IS NULL))`;

/**
 * Migration 009-audit-v4 (ADR-029 Phase 5a M3): Safe origin, originWithheld, detailCode,
 * and browser_supervisor actor. Table rebuild preserving v1-v3 history exactly.
 */
function migrateAuditToV4(database: DatabaseSync): void {
  const toolBefore = snapshot(database, 'tool_audit_events', AUDIT_TOOL_COLUMNS_V3);
  const approvalBefore = snapshot(database, 'approval_audit_events', AUDIT_APPROVAL_COLUMNS_V3);

  database.exec(`
    CREATE TABLE tool_audit_events_v4 (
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
      payload_version INTEGER NOT NULL DEFAULT 1 CHECK (payload_version IN (1, 2, 3, 4)),
      arguments_fingerprint TEXT,
      actor TEXT CHECK (${AUDIT_ACTOR_CHECK_V4}),
      target TEXT,
      policy_version TEXT,
      origin TEXT,
      origin_withheld INTEGER DEFAULT 0 CHECK (origin_withheld IN (0, 1)),
      detail_code TEXT,
      payload_hash TEXT NOT NULL,
      previous_event_hash TEXT NOT NULL,
      event_hash TEXT NOT NULL,
      CHECK (${AUDIT_V4_CHECK})
    );

    INSERT INTO tool_audit_events_v4 (
      id, event_id, timestamp_utc, invocation_id, tool_id, risk_classification,
      policy_decision, approval_state, execution_state, result_classification,
      correlation_id, payload_version, arguments_fingerprint,
      actor, target, policy_version, origin, origin_withheld, detail_code,
      payload_hash, previous_event_hash, event_hash
    )
    SELECT id, event_id, timestamp_utc, invocation_id, tool_id, risk_classification,
           policy_decision, approval_state, execution_state, result_classification,
           correlation_id, payload_version, arguments_fingerprint,
           actor, target, policy_version, NULL, 0, NULL,
           payload_hash, previous_event_hash, event_hash
    FROM tool_audit_events ORDER BY id;

    DROP TABLE tool_audit_events;
    ALTER TABLE tool_audit_events_v4 RENAME TO tool_audit_events;

    CREATE TABLE approval_audit_events_v4 (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      timestamp_utc TEXT NOT NULL,
      invocation_id TEXT NOT NULL,
      tool_id TEXT NOT NULL,
      decision TEXT NOT NULL CHECK (decision IN ('granted', 'revoked', 'rejected')),
      payload_version INTEGER NOT NULL DEFAULT 1 CHECK (payload_version IN (1, 2, 3, 4)),
      arguments_fingerprint TEXT,
      actor TEXT CHECK (${AUDIT_ACTOR_CHECK_V4}),
      target TEXT,
      policy_version TEXT,
      origin TEXT,
      origin_withheld INTEGER DEFAULT 0 CHECK (origin_withheld IN (0, 1)),
      detail_code TEXT,
      payload_hash TEXT NOT NULL,
      previous_event_hash TEXT NOT NULL,
      event_hash TEXT NOT NULL,
      CHECK (${AUDIT_V4_CHECK})
    );

    INSERT INTO approval_audit_events_v4 (
      id, event_id, timestamp_utc, invocation_id, tool_id, decision,
      payload_version, arguments_fingerprint,
      actor, target, policy_version, origin, origin_withheld, detail_code,
      payload_hash, previous_event_hash, event_hash
    )
    SELECT id, event_id, timestamp_utc, invocation_id, tool_id, decision,
           payload_version, arguments_fingerprint,
           actor, target, policy_version, NULL, 0, NULL,
           payload_hash, previous_event_hash, event_hash
    FROM approval_audit_events ORDER BY id;

    DROP TABLE approval_audit_events;
    ALTER TABLE approval_audit_events_v4 RENAME TO approval_audit_events;
  `);

  database.exec(AUDIT_APPEND_ONLY_TRIGGERS_SQL);

  if (
    snapshot(database, 'tool_audit_events', AUDIT_TOOL_COLUMNS_V3) !== toolBefore ||
    snapshot(database, 'approval_audit_events', AUDIT_APPROVAL_COLUMNS_V3) !== approvalBefore
  ) {
    throw new Error(
      'Audit migration 009-audit-v4 changed existing audit rows; it has been rolled back.'
    );
  }
}

const BROWSER_SUPERVISOR_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS browser_supervisor_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    state TEXT NOT NULL CHECK (state IN ('READY', 'POISONED')),
    poison_reason TEXT,
    poisoned_at TEXT,
    updated_at TEXT NOT NULL
  );

  INSERT OR IGNORE INTO browser_supervisor_state (id, state, poison_reason, poisoned_at, updated_at)
  VALUES (1, 'READY', NULL, NULL, CURRENT_TIMESTAMP);

  CREATE TABLE IF NOT EXISTS browser_admissions (
    session_id TEXT PRIMARY KEY NOT NULL,
    invocation_id TEXT NOT NULL,
    admitted_at_ms INTEGER NOT NULL,
    released_at_ms INTEGER,
    status TEXT NOT NULL CHECK (status IN ('active', 'released', 'abandoned'))
  );

  CREATE INDEX IF NOT EXISTS idx_browser_admissions_active
    ON browser_admissions (status, admitted_at_ms);
`;

export const SCHEDULED_ROUTINES_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS scheduled_routines (
    id TEXT PRIMARY KEY NOT NULL,
    routine_id TEXT NOT NULL,
    name TEXT NOT NULL,
    schedule_cron TEXT NOT NULL,
    parameters_json TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    last_run_at TEXT,
    next_run_at TEXT,
    last_run_status TEXT CHECK (last_run_status IS NULL OR last_run_status IN ('completed', 'paused_for_approval', 'failed')),
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_scheduled_routines_next_run
    ON scheduled_routines (enabled, next_run_at);
`;

export const CONTENT_DRAFTS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS content_drafts (
    id TEXT PRIMARY KEY NOT NULL,
    title TEXT NOT NULL,
    target_platform TEXT NOT NULL CHECK (target_platform IN ('github_release', 'github_issue', 'webhook', 'social_digest')),
    content TEXT NOT NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL CHECK (status IN ('draft', 'previewed', 'published')),
    published_at TEXT,
    published_url TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_content_drafts_status
    ON content_drafts (status, created_at DESC);
`;

export const CLIENT_CRM_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS clients (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    company TEXT NOT NULL,
    stage TEXT NOT NULL CHECK (stage IN ('lead', 'active', 'on_hold', 'archived')),
    primary_email TEXT NOT NULL,
    phone TEXT,
    notes TEXT,
    tags_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_clients_stage_company
    ON clients (stage, company);

  CREATE TABLE IF NOT EXISTS client_interactions (
    id TEXT PRIMARY KEY NOT NULL,
    client_id TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('call', 'meeting', 'email', 'note')),
    summary TEXT NOT NULL,
    follow_up_date TEXT,
    recorded_at TEXT NOT NULL,
    FOREIGN KEY (client_id) REFERENCES clients (id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_client_interactions_client
    ON client_interactions (client_id, recorded_at DESC);
`;

export const CHAT_HISTORY_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS chat_messages (
    id TEXT PRIMARY KEY NOT NULL,
    conversation_id TEXT NOT NULL,
    sender TEXT NOT NULL CHECK (sender IN ('user', 'assistant')),
    timestamp TEXT NOT NULL,
    text TEXT NOT NULL,
    response_json TEXT,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_chat_messages_conversation
    ON chat_messages (conversation_id, created_at ASC);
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
  },
  {
    id: '005-audit-fingerprint',
    run: migrateAuditToV2,
    backupTables: ['tool_audit_events', 'approval_audit_events']
  },
  {
    id: '006-audit-metadata',
    run: migrateAuditToV3,
    backupTables: ['tool_audit_events', 'approval_audit_events']
  },
  {
    id: '007-emergency-stop',
    sql: EMERGENCY_STOP_SCHEMA_SQL
  },
  {
    id: '008-memory-foundation',
    sql: MEMORY_SCHEMA_SQL
  },
  {
    id: '009-audit-v4',
    run: migrateAuditToV4,
    backupTables: ['tool_audit_events', 'approval_audit_events']
  },
  {
    id: '010-browser-supervisor',
    sql: BROWSER_SUPERVISOR_SCHEMA_SQL
  },
  {
    id: '011-scheduled-routines',
    sql: SCHEDULED_ROUTINES_SCHEMA_SQL
  },
  {
    id: '012-content-drafts',
    sql: CONTENT_DRAFTS_SCHEMA_SQL
  },
  {
    id: '013-client-crm',
    sql: CLIENT_CRM_SCHEMA_SQL
  },
  {
    id: '014-chat-history',
    sql: CHAT_HISTORY_SCHEMA_SQL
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

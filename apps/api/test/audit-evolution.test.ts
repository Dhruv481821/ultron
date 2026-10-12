import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AUDIT_CHAIN_GENESIS_HASH, type ToolAuditEvent } from '@ultron/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations, openDatabase } from '../src/database.js';
import { fingerprintArguments } from '../src/tools/approval.js';
import {
  computeEventHash,
  createAuditService,
  hashApprovalEventPayload,
  hashToolEventPayload,
  verifyToolAuditChain
} from '../src/tools/audit.js';
import { createSqliteAuditService } from '../src/tools/audit-sqlite.js';
import { createToolSystem } from '../src/tools/index.js';
import { removeAppendOnlyTriggers } from './helpers/audit.js';

/*
 * Audit evolution (ADR-019): payload versioning, the arguments fingerprint,
 * the 'rejected' decision, and migration 005 over a chain written by the
 * pre-005 code. History must stay verifiable and must never be rewritten.
 */

// The database schema exactly as migration 003 created it (pre-005).
const LEGACY_AUDIT_SCHEMA = `
  CREATE TABLE schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL);
  CREATE TABLE tool_audit_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE,
    timestamp_utc TEXT NOT NULL, invocation_id TEXT NOT NULL, tool_id TEXT NOT NULL,
    risk_classification TEXT NOT NULL, policy_decision TEXT NOT NULL,
    approval_state TEXT NOT NULL, execution_state TEXT NOT NULL,
    result_classification TEXT NOT NULL, correlation_id TEXT NOT NULL,
    payload_hash TEXT NOT NULL, previous_event_hash TEXT NOT NULL, event_hash TEXT NOT NULL
  );
  CREATE TABLE approval_audit_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE,
    timestamp_utc TEXT NOT NULL, invocation_id TEXT NOT NULL, tool_id TEXT NOT NULL,
    decision TEXT NOT NULL CHECK (decision IN ('granted', 'revoked')),
    payload_hash TEXT NOT NULL, previous_event_hash TEXT NOT NULL, event_hash TEXT NOT NULL
  );
`;

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Seed a legacy database the way the pre-005 code wrote it (version 1 layout). */
function seedLegacyDatabase(path: string, toolCount: number, approvalCount: number): string[] {
  const db = new DatabaseSync(path);

  db.exec(LEGACY_AUDIT_SCHEMA);
  db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run('001-foundation', 'x');
  db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run('003-audit', 'x');

  const hashes: string[] = [];
  let previous = AUDIT_CHAIN_GENESIS_HASH;

  for (let i = 0; i < toolCount; i += 1) {
    const fields = {
      eventId: `00000000-0000-4000-8000-${i.toString().padStart(12, '0')}`,
      timestampUtc: `2026-01-01T00:00:0${i.toString()}.000Z`,
      invocationId: `inv-${i.toString()}`,
      toolId: 'system.echo',
      riskClassification: 'GREEN' as const,
      policyDecision: 'ALLOW' as const,
      approvalState: 'not_required' as const,
      executionState: 'succeeded' as const,
      resultClassification: 'success' as const,
      correlationId: `corr-${i.toString()}`
    };
    const payloadHash = hashToolEventPayload(fields);
    const eventHash = computeEventHash(previous, payloadHash);

    db.prepare(
      `INSERT INTO tool_audit_events (event_id, timestamp_utc, invocation_id, tool_id,
         risk_classification, policy_decision, approval_state, execution_state,
         result_classification, correlation_id, payload_hash, previous_event_hash, event_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      fields.eventId,
      fields.timestampUtc,
      fields.invocationId,
      fields.toolId,
      fields.riskClassification,
      fields.policyDecision,
      fields.approvalState,
      fields.executionState,
      fields.resultClassification,
      fields.correlationId,
      payloadHash,
      previous,
      eventHash
    );
    previous = eventHash;
    hashes.push(eventHash);
  }

  let previousApproval = AUDIT_CHAIN_GENESIS_HASH;

  for (let i = 0; i < approvalCount; i += 1) {
    const fields = {
      eventId: `00000000-0000-4000-8000-${(100 + i).toString().padStart(12, '0')}`,
      timestampUtc: `2026-01-01T00:01:0${i.toString()}.000Z`,
      invocationId: `inv-${i.toString()}`,
      toolId: 'file.read',
      decision: i % 2 === 0 ? ('granted' as const) : ('revoked' as const)
    };
    const payloadHash = hashApprovalEventPayload(fields);
    const eventHash = computeEventHash(previousApproval, payloadHash);

    db.prepare(
      `INSERT INTO approval_audit_events (event_id, timestamp_utc, invocation_id, tool_id,
         decision, payload_hash, previous_event_hash, event_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      fields.eventId,
      fields.timestampUtc,
      fields.invocationId,
      fields.toolId,
      fields.decision,
      payloadHash,
      previousApproval,
      eventHash
    );
    previousApproval = eventHash;
  }

  db.close();

  return hashes;
}

describe('payload versioning', () => {
  it('pins the version 1 layout: it is exactly the original ten-field join', () => {
    const fields = {
      eventId: 'e',
      timestampUtc: 't',
      invocationId: 'i',
      toolId: 'x',
      riskClassification: 'GREEN' as const,
      policyDecision: 'ALLOW' as const,
      approvalState: 'not_required' as const,
      executionState: 'succeeded' as const,
      resultClassification: 'success' as const,
      correlationId: 'c'
    };

    expect(hashToolEventPayload(fields)).toBe(
      sha256('e|t|i|x|GREEN|ALLOW|not_required|succeeded|success|c')
    );
    expect(hashToolEventPayload({ ...fields, payloadVersion: 1 })).toBe(
      hashToolEventPayload(fields)
    );
    expect(
      hashApprovalEventPayload({
        eventId: 'e',
        timestampUtc: 't',
        invocationId: 'i',
        toolId: 'x',
        decision: 'granted'
      })
    ).toBe(sha256('e|t|i|x|granted'));
  });

  it('a version 2 payload never hashes equal to a version 1 payload', () => {
    const fields = {
      eventId: 'e',
      timestampUtc: 't',
      invocationId: 'i',
      toolId: 'x',
      riskClassification: 'GREEN' as const,
      policyDecision: 'ALLOW' as const,
      approvalState: 'not_required' as const,
      executionState: 'succeeded' as const,
      resultClassification: 'success' as const,
      correlationId: 'c'
    };

    expect(
      hashToolEventPayload({ ...fields, payloadVersion: 2, argumentsFingerprint: 'f' })
    ).not.toBe(hashToolEventPayload(fields));
  });

  it('records version 2 with the fingerprint when one is given, version 1 otherwise', () => {
    const audit = createAuditService();
    const base = {
      invocationId: 'i',
      toolId: 'system.echo',
      riskClassification: 'GREEN' as const,
      policyDecision: 'ALLOW' as const,
      approvalState: 'not_required' as const,
      executionState: 'succeeded' as const,
      resultClassification: 'success' as const,
      correlationId: 'c'
    };

    const v2 = audit.record({ ...base, argumentsFingerprint: 'abc' });
    const v1 = audit.record(base);

    expect(v2).toMatchObject({ payloadVersion: 2, argumentsFingerprint: 'abc' });
    expect(v1.payloadVersion).toBe(1);
    expect(v1.argumentsFingerprint).toBeUndefined();
    expect(audit.verifyEvents().valid).toBe(true);
  });

  it('the runner records the fingerprint of the exact arguments it ran', async () => {
    const ts = createToolSystem();
    const args = { message: 'hello' };

    await ts.runner.run({ invocationId: 'i', toolId: 'system.echo', arguments: args });

    const events = ts.audit.events();

    expect(events.length).toBeGreaterThan(0);

    for (const event of events) {
      expect(event.payloadVersion).toBe(3);
      expect(event.argumentsFingerprint).toBe(fingerprintArguments(args));
    }
  });
});

describe('tamper detection across payload versions', () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = openDatabase(':memory:').db;
  });

  function twoEvents() {
    const audit = createSqliteAuditService(db);
    const base = {
      invocationId: 'i',
      toolId: 'system.echo',
      riskClassification: 'GREEN' as const,
      policyDecision: 'ALLOW' as const,
      approvalState: 'not_required' as const,
      executionState: 'succeeded' as const,
      resultClassification: 'success' as const,
      correlationId: 'c'
    };

    audit.record({ ...base, argumentsFingerprint: 'fp-1' });
    audit.record({ ...base, argumentsFingerprint: 'fp-2' });

    return audit;
  }

  it('detects an altered fingerprint and reports the version of the broken event', () => {
    const audit = twoEvents();

    removeAppendOnlyTriggers(db);

    db.prepare("UPDATE tool_audit_events SET arguments_fingerprint = 'forged' WHERE id = 1").run();

    expect(audit.verifyEvents()).toMatchObject({
      valid: false,
      brokenAtIndex: 0,
      brokenAtPayloadVersion: 2
    });
  });

  it('detects a downgrade: relabelling a v2 event as v1 and dropping its fingerprint', () => {
    const audit = twoEvents();

    removeAppendOnlyTriggers(db);

    db.prepare(
      'UPDATE tool_audit_events SET payload_version = 1, arguments_fingerprint = NULL WHERE id = 1'
    ).run();

    expect(audit.verifyEvents()).toMatchObject({ valid: false, brokenAtIndex: 0 });
  });

  it('detects an upgrade: relabelling a v1 event as v2 with an invented fingerprint', () => {
    const audit = createSqliteAuditService(db);

    audit.record({
      invocationId: 'i',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c'
    });

    removeAppendOnlyTriggers(db);

    db.prepare(
      "UPDATE tool_audit_events SET payload_version = 2, arguments_fingerprint = 'invented' WHERE id = 1"
    ).run();

    expect(audit.verifyEvents().valid).toBe(false);
  });

  it('detects a version 2 row whose fingerprint was removed', () => {
    const audit = twoEvents();

    removeAppendOnlyTriggers(db);

    db.prepare('UPDATE tool_audit_events SET arguments_fingerprint = NULL WHERE id = 2').run();

    expect(audit.verifyEvents()).toMatchObject({ valid: false, brokenAtIndex: 1 });
  });

  it('the standalone verifier treats an event without a version as version 1', () => {
    const audit = createAuditService();
    const event = audit.record({
      invocationId: 'i',
      toolId: 't',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c'
    });
    const legacyShape: Record<string, unknown> = { ...event };
    delete legacyShape['payloadVersion'];

    expect(verifyToolAuditChain([legacyShape as unknown as ToolAuditEvent])).toEqual({
      valid: true,
      brokenAtIndex: null,
      reason: null
    });
  });

  it('records and returns the rejected decision with its fingerprint', () => {
    const audit = createSqliteAuditService(db);

    audit.recordApproval({
      invocationId: 'i',
      toolId: 'file.read',
      decision: 'rejected',
      argumentsFingerprint: 'fp'
    });

    expect(audit.approvalEvents()[0]).toMatchObject({
      decision: 'rejected',
      payloadVersion: 2,
      argumentsFingerprint: 'fp'
    });
    expect(audit.verifyApprovalEvents().valid).toBe(true);
  });
});

describe('migration 005-audit-fingerprint over a legacy chain', () => {
  let dir: string;
  let path: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ultron-mig-'));
    path = join(dir, 'ultron.sqlite');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps every legacy row byte-for-byte and the chain verifies', () => {
    const toolHashes = seedLegacyDatabase(path, 3, 2);

    const connection = openDatabase(path);
    const audit = createSqliteAuditService(connection.db);

    expect(audit.events().map((e) => e.eventHash)).toEqual(toolHashes);
    expect(audit.events().every((e) => e.payloadVersion === 1)).toBe(true);
    expect(audit.verifyEvents()).toEqual({ valid: true, brokenAtIndex: null, reason: null });
    expect(audit.verifyApprovalEvents()).toEqual({
      valid: true,
      brokenAtIndex: null,
      reason: null
    });
    connection.close();
  });

  it('extends a legacy chain with version 2 events without breaking it', () => {
    const toolHashes = seedLegacyDatabase(path, 2, 1);
    const connection = openDatabase(path);
    const audit = createSqliteAuditService(connection.db);

    const added = audit.record({
      invocationId: 'new',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c',
      argumentsFingerprint: 'fp'
    });

    expect(added.previousEventHash).toBe(toolHashes[toolHashes.length - 1]);
    expect(audit.verifyEvents().valid).toBe(true);
    connection.close();

    // And it keeps verifying after a restart (chain resumes from the last row).
    const reopened = openDatabase(path);

    expect(createSqliteAuditService(reopened.db).verifyEvents().valid).toBe(true);
    reopened.close();
  });

  it('detects tampering with legacy history after migration', () => {
    seedLegacyDatabase(path, 3, 0);
    const connection = openDatabase(path);

    removeAppendOnlyTriggers(connection.db);
    connection.db.prepare("UPDATE tool_audit_events SET tool_id = 'evil' WHERE id = 2").run();

    expect(createSqliteAuditService(connection.db).verifyEvents()).toMatchObject({
      valid: false,
      brokenAtIndex: 1,
      brokenAtPayloadVersion: 1
    });
    connection.close();
  });

  it('writes a backup before migrating data, and never overwrites it', () => {
    seedLegacyDatabase(path, 2, 1);

    openDatabase(path).close();

    const backup = `${path}.pre-005.bak`;

    expect(existsSync(backup)).toBe(true);

    const copy = new DatabaseSync(backup, { readOnly: true });
    const count = copy.prepare('SELECT COUNT(*) AS n FROM tool_audit_events').get() as {
      n: number;
    };
    const columns = copy.prepare('PRAGMA table_info(tool_audit_events)').all() as {
      name: string;
    }[];

    expect(count.n).toBe(2);
    // The backup is the PRE-migration database.
    expect(columns.map((c) => c.name)).not.toContain('payload_version');
    copy.close();
  });

  it('does not write a backup for a fresh install with no audit data', () => {
    openDatabase(path).close();

    expect(existsSync(`${path}.pre-005.bak`)).toBe(false);
  });

  it('rolls the whole migration back if it fails, leaving the old schema intact', () => {
    seedLegacyDatabase(path, 2, 1);

    // A leftover table with the rebuild's temporary name makes the rebuild
    // fail AFTER the ADD COLUMN statements have already succeeded.
    const connection = new DatabaseSync(path);

    connection.exec('CREATE TABLE approval_audit_events_v2 (x INTEGER)');

    expect(() => applyMigrations(connection, path)).toThrow();

    // Inspect through the SAME connection: an unrolled-back transaction would
    // still be visible here (a second connection would hide it).
    const columns = connection.prepare('PRAGMA table_info(tool_audit_events)').all() as {
      name: string;
    }[];

    expect(columns.map((c) => c.name)).not.toContain('payload_version');
    expect(
      connection.prepare("SELECT id FROM schema_migrations WHERE id LIKE '005%'").all()
    ).toEqual([]);
    // The connection is usable for a new transaction (nothing left open).
    expect(() => {
      connection.exec('BEGIN IMMEDIATE');
      connection.exec('ROLLBACK');
    }).not.toThrow();
    connection.close();
  });

  it('closes its handle when startup migration fails', () => {
    seedLegacyDatabase(path, 1, 0);

    const sabotage = new DatabaseSync(path);

    sabotage.exec('CREATE TABLE approval_audit_events_v2 (x INTEGER)');
    sabotage.close();

    expect(() => openDatabase(path)).toThrow();
    // Not locked: another connection can write immediately.
    const other = new DatabaseSync(path);

    expect(() => other.exec('CREATE TABLE probe (x INTEGER)')).not.toThrow();
    other.close();
  });

  it('is idempotent: opening an already-migrated database changes nothing', () => {
    seedLegacyDatabase(path, 2, 1);
    openDatabase(path).close();

    const connection = openDatabase(path);

    expect(createSqliteAuditService(connection.db).verifyEvents().valid).toBe(true);
    connection.close();
  });

  it('the migrated approval table accepts rejected and still refuses other decisions', () => {
    seedLegacyDatabase(path, 0, 1);
    const connection = openDatabase(path);
    const audit = createSqliteAuditService(connection.db);

    expect(() =>
      audit.recordApproval({ invocationId: 'i', toolId: 'file.read', decision: 'rejected' })
    ).not.toThrow();
    expect(() =>
      connection.db
        .prepare(
          `INSERT INTO approval_audit_events (event_id, timestamp_utc, invocation_id, tool_id,
             decision, payload_hash, previous_event_hash, event_hash)
           VALUES ('z','t','i','x','bogus','h','p','e')`
        )
        .run()
    ).toThrow();
    connection.close();
  });
});

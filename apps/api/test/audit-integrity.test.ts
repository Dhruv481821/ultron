import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ToolAuditEvent } from '@ultron/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { UltronApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDatabase, type DatabaseConnection } from '../src/database.js';
import {
  AuditKeyStorageError,
  loadOrCreateAuditKey,
  type AuditKeyMaterial
} from '../src/security/audit-key.js';
import { fingerprintArguments } from '../src/tools/approval.js';
import {
  findMalformedApprovalEvent,
  findMalformedToolEvent,
  verifyApprovalAuditChain,
  verifyToolAuditChain,
  versionFields,
  withTrustedMetadata
} from '../src/tools/audit.js';
import { auditHistoryIsSealed, createSqliteAuditService } from '../src/tools/audit-sqlite.js';
import { POLICY_VERSION } from '../src/tools/policy.js';
import { removeAppendOnlyTriggers } from './helpers/audit.js';
import { buildAuthedApp } from './helpers/auth.js';

/*
 * Audit verification and integrity edge cases (ADR-023): chain continuity,
 * head/event consistency, malformed rows, concurrent writers, key
 * initialisation and the verification endpoint.
 */

const GENESIS = '0'.repeat(64);

const entry = (correlationId: string) => ({
  invocationId: `inv-${correlationId}`,
  toolId: 'system.echo',
  riskClassification: 'GREEN' as const,
  policyDecision: 'ALLOW' as const,
  approvalState: 'not_required' as const,
  executionState: 'succeeded' as const,
  resultClassification: 'success' as const,
  correlationId,
  argumentsFingerprint: fingerprintArguments({ message: 'x' })
});

const newKey = (createdNow = true): AuditKeyMaterial => ({ key: randomBytes(32), createdNow });

type SqliteAudit = ReturnType<typeof createSqliteAuditService>;

/** Records through the same trusted decorator the runner uses, so rows are version 3. */
function seed(audit: SqliteAudit, tools = 4, approvals = 3): void {
  const trusted = withTrustedMetadata(audit, {
    actor: 'tool_runner',
    policyVersion: POLICY_VERSION
  });

  for (let i = 0; i < tools; i += 1) {
    trusted.record(entry(`c${i.toString()}`));
  }

  for (let i = 0; i < approvals; i += 1) {
    trusted.recordApproval({
      invocationId: `a${i.toString()}`,
      toolId: 'file.read',
      decision: i % 2 === 0 ? 'granted' : 'revoked',
      argumentsFingerprint: fingerprintArguments({ path: 'x' })
    });
  }
}

/** The head MAC as the application computes it, for forging heads with the real key. */
function mac(key: AuditKeyMaterial, chain: string, count: number, head: string): string {
  return createHmac('sha256', key.key)
    .update(`ultron-audit-head|v1|${chain}|${count.toString()}|${head}`)
    .digest('hex');
}

function copyRows(from: DatabaseSync, to: DatabaseSync, table: string): void {
  for (const row of from.prepare(`SELECT * FROM ${table} ORDER BY id`).all()) {
    const columns = { ...(row as Record<string, string | number | null>) };
    delete columns.id;
    const names = Object.keys(columns);

    to.prepare(
      `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`
    ).run(...Object.values(columns));
  }
}

describe('audit chain continuity and head consistency', () => {
  let connection: DatabaseConnection;
  let key: AuditKeyMaterial;
  let audit: SqliteAudit;

  beforeEach(() => {
    connection = openDatabase(':memory:');
    key = newKey();
    audit = createSqliteAuditService(connection.db, { auditKey: key });
    seed(audit);
    removeAppendOnlyTriggers(connection.db);
  });

  afterEach(() => {
    connection.close();
  });

  it('accepts the untouched chains', () => {
    expect(audit.verifyEvents()).toEqual({ valid: true, brokenAtIndex: null, reason: null });
    expect(audit.verifyApprovalEvents()).toEqual({
      valid: true,
      brokenAtIndex: null,
      reason: null
    });
  });

  it('detects an event missing from the middle', () => {
    connection.db.exec('DELETE FROM tool_audit_events WHERE id = 2');

    expect(audit.verifyEvents()).toMatchObject({ valid: false, category: 'chain_broken' });
  });

  it('detects reordered events', () => {
    connection.db.exec('UPDATE tool_audit_events SET id = id + 100 WHERE id = 1');

    expect(audit.verifyEvents()).toMatchObject({ valid: false, brokenAtIndex: 0 });
  });

  it('detects a duplicated event', () => {
    const events = audit.events();
    const duplicated = [...events.slice(0, 2), events[1] as ToolAuditEvent];

    expect(verifyToolAuditChain(duplicated).valid).toBe(false);
  });

  it('detects a modified payload', () => {
    connection.db.exec("UPDATE tool_audit_events SET tool_id = 'file.read' WHERE id = 3");

    expect(audit.verifyEvents()).toMatchObject({ valid: false, brokenAtIndex: 2 });
    expect(audit.verifyEvents().reason).toMatch(/payloadHash/);
  });

  it('detects a modified event hash', () => {
    connection.db.exec(
      `UPDATE tool_audit_events SET event_hash = '${'a'.repeat(64)}' WHERE id = 3`
    );

    expect(audit.verifyEvents().valid).toBe(false);
  });

  it('detects a modified previous event hash', () => {
    connection.db.exec(
      `UPDATE tool_audit_events SET previous_event_hash = '${'a'.repeat(64)}' WHERE id = 3`
    );

    expect(audit.verifyEvents().reason).toMatch(/previousEventHash/);
  });

  it('detects a modified approval event as well', () => {
    connection.db.exec("UPDATE approval_audit_events SET decision = 'rejected' WHERE id = 1");

    expect(audit.verifyApprovalEvents().valid).toBe(false);
    expect(audit.verifyEvents().valid).toBe(true);
  });

  it('a valid chain with an incorrect event_count is not valid', () => {
    connection.db.exec("UPDATE audit_chain_heads SET event_count = 99 WHERE chain = 'tool'");

    expect(audit.verifyEvents()).toMatchObject({ valid: false, category: 'head_unauthenticated' });
  });

  it('a valid chain with an incorrect head_hash is not valid', () => {
    connection.db.exec(`UPDATE audit_chain_heads SET head_hash = '${'b'.repeat(64)}'`);

    expect(audit.verifyEvents().valid).toBe(false);
    expect(audit.verifyApprovalEvents().valid).toBe(false);
  });

  it('a valid chain with an incorrect head MAC is not valid', () => {
    connection.db.exec(
      `UPDATE audit_chain_heads SET mac = '${'c'.repeat(64)}' WHERE chain = 'tool'`
    );

    expect(audit.verifyEvents()).toMatchObject({ valid: false, category: 'head_unauthenticated' });
  });

  it('a correctly sealed head with the wrong count is a head mismatch', () => {
    const hash = audit.events().at(-1)?.eventHash ?? GENESIS;

    connection.db
      .prepare("UPDATE audit_chain_heads SET event_count = 7, mac = ? WHERE chain = 'tool'")
      .run(mac(key, 'tool', 7, hash));

    expect(audit.verifyEvents()).toMatchObject({ valid: false, category: 'head_mismatch' });
    expect(audit.verifyEvents().reason).toMatch(/event count/);
  });

  it('a correctly sealed head for an earlier event is a head mismatch', () => {
    const earlier = audit.events()[1]?.eventHash ?? GENESIS;

    connection.db
      .prepare("UPDATE audit_chain_heads SET head_hash = ?, mac = ? WHERE chain = 'tool'")
      .run(earlier, mac(key, 'tool', 4, earlier));

    expect(audit.verifyEvents()).toMatchObject({ valid: false, category: 'head_mismatch' });
    expect(audit.verifyEvents().reason).toMatch(/head hash/);
  });

  it('a valid head with a modified event chain is not valid', () => {
    connection.db.exec("UPDATE tool_audit_events SET correlation_id = 'changed' WHERE id = 4");

    expect(audit.verifyEvents().valid).toBe(false);
  });

  it('detects a chain reset to zero, even with a head forged under another key', () => {
    connection.db.exec('DELETE FROM tool_audit_events');
    connection.db
      .prepare(
        "UPDATE audit_chain_heads SET event_count = 0, head_hash = ?, mac = ? WHERE chain = 'tool'"
      )
      .run(GENESIS, mac(newKey(), 'tool', 0, GENESIS));

    expect(audit.verifyEvents().valid).toBe(false);
  });

  it('detects a chain replaced by another internally valid chain', () => {
    const otherConnection = openDatabase(':memory:');
    const otherKey = newKey();
    const other = createSqliteAuditService(otherConnection.db, { auditKey: otherKey });

    seed(other, 4, 3);
    expect(other.verifyEvents().valid).toBe(true);

    // Events replaced, head left alone.
    connection.db.exec('DELETE FROM tool_audit_events');
    copyRows(otherConnection.db, connection.db, 'tool_audit_events');

    expect(audit.verifyEvents()).toMatchObject({ valid: false, category: 'head_mismatch' });

    // Events and head both copied: the head does not authenticate under this key.
    const head = otherConnection.db
      .prepare("SELECT event_count, head_hash, mac FROM audit_chain_heads WHERE chain = 'tool'")
      .get() as { event_count: number; head_hash: string; mac: string };

    connection.db
      .prepare(
        "UPDATE audit_chain_heads SET event_count = ?, head_hash = ?, mac = ? WHERE chain = 'tool'"
      )
      .run(head.event_count, head.head_hash, head.mac);

    expect(audit.verifyEvents()).toMatchObject({ valid: false, category: 'head_unauthenticated' });
    otherConnection.close();
  });
});

describe('malformed audit rows fail closed', () => {
  let connection: DatabaseConnection;
  let audit: SqliteAudit;

  beforeEach(() => {
    connection = openDatabase(':memory:');
    audit = createSqliteAuditService(connection.db, { auditKey: newKey() });
    seed(audit);
    removeAppendOnlyTriggers(connection.db);
    // Lets a test store values the schema would refuse, as a tamperer with file access could.
    connection.db.exec('PRAGMA ignore_check_constraints = ON');
  });

  afterEach(() => {
    connection.close();
  });

  it.each([
    ['event_id', "'not-a-uuid'", 'eventId'],
    ['timestamp_utc', "'yesterday'", 'timestampUtc'],
    ['timestamp_utc', "'2026-13-45T99:99:99.000Z'", 'timestampUtc'],
    ['payload_hash', "'abc'", 'payloadHash'],
    ['previous_event_hash', `'${'G'.repeat(64)}'`, 'previousEventHash'],
    ['event_hash', "'abc'", 'eventHash'],
    ['payload_version', '9', 'payloadVersion'],
    ['payload_version', '2', 'metadata'],
    ['actor', "'model'", 'actor'],
    ['actor', 'NULL', 'actor'],
    ['target', "'tool:../../etc'", 'target'],
    ['policy_version', "'bad version!'", 'policyVersion'],
    ['policy_version', 'NULL', 'policyVersion'],
    ['risk_classification', "'PURPLE'", 'riskClassification'],
    ['correlation_id', "''", 'correlationId']
  ])('reports a structured failure for %s = %s', (column, value, field) => {
    connection.db.exec(`UPDATE tool_audit_events SET ${column} = ${value} WHERE id = 4`);

    const result = audit.verifyEvents();

    expect(result).toMatchObject({ valid: false, brokenAtIndex: 3, category: 'malformed_row' });
    expect(result.reason).toContain(field);
  });

  it('reports a malformed approval row without throwing', () => {
    connection.db.exec("UPDATE approval_audit_events SET decision = 'maybe' WHERE id = 1");

    expect(audit.verifyApprovalEvents()).toMatchObject({ valid: false, category: 'malformed_row' });
  });

  it('does not echo the stored value in the reason', () => {
    connection.db.exec("UPDATE tool_audit_events SET actor = 'SECRET-VALUE' WHERE id = 4");

    expect(JSON.stringify(audit.verifyEvents())).not.toContain('SECRET-VALUE');
  });

  it('metadata on a row whose layout does not cover it is rejected', () => {
    audit.record(entry('plain'));
    connection.db.exec("UPDATE tool_audit_events SET actor = 'tool_runner' WHERE id = 5");

    expect(audit.verifyEvents()).toMatchObject({ valid: false, category: 'malformed_row' });
  });

  it('never throws, whatever a row contains', () => {
    connection.db.exec(
      "UPDATE tool_audit_events SET timestamp_utc = 12345, tool_id = x'00ff' WHERE id = 2"
    );

    expect(() => audit.verifyEvents()).not.toThrow();
    expect(audit.verifyEvents().valid).toBe(false);
  });

  it.each([
    ['event_count', "'many'"],
    ['event_count', '-1'],
    ['event_count', '1.5'],
    ['head_hash', "'short'"],
    ['mac', "'not-hex'"]
  ])('a malformed head (%s = %s) is reported as head_malformed', (column, value) => {
    connection.db.exec(`UPDATE audit_chain_heads SET ${column} = ${value} WHERE chain = 'tool'`);

    expect(audit.verifyEvents()).toMatchObject({ valid: false, category: 'head_malformed' });
    expect(() => audit.record(entry('after'))).toThrow(/head failed verification/);
  });

  it('standalone validators flag impossible values by field name', () => {
    const [valid] = audit.events() as [ToolAuditEvent];

    expect(findMalformedToolEvent(valid)).toBeUndefined();
    expect(findMalformedToolEvent({ ...valid, payloadVersion: 9 as never })).toBe('payloadVersion');
    expect(findMalformedToolEvent({ ...valid, actor: 'user' as never })).toBe('actor');
    expect(findMalformedToolEvent({ ...valid, eventHash: 'x' })).toBe('eventHash');
    expect(findMalformedToolEvent({ ...valid, payloadVersion: 1 })).toBeDefined();

    const [approval] = audit.approvalEvents();

    expect(findMalformedApprovalEvent(approval as never)).toBeUndefined();
    expect(verifyApprovalAuditChain([{ ...approval, eventId: 'x' } as never]).category).toBe(
      'malformed_row'
    );
    expect(verifyToolAuditChain([null as never]).valid).toBe(false);
  });
});

describe('trusted metadata cannot be injected', () => {
  it('versionFields refuses metadata that the trusted decorator did not issue', () => {
    const forged = { actor: 'tool_runner' as const, target: 'tool:x', policyVersion: 'policy-1' };

    expect(() => versionFields('fp', forged)).toThrow();
    expect(() => versionFields('fp', Object.freeze({ ...forged }))).toThrow();
  });

  it('the SQLite store refuses forged metadata on a record call', () => {
    const connection = openDatabase(':memory:');
    const audit = createSqliteAuditService(connection.db, { auditKey: newKey() });

    expect(() =>
      audit.record({
        ...entry('forged'),
        metadata: { actor: 'approval_service', target: 'tool:system.echo', policyVersion: 'p' }
      })
    ).toThrow();
    expect(audit.events()).toHaveLength(0);
    connection.close();
  });

  it('metadata is part of the hash: changing actor or policy version breaks verification', () => {
    const connection = openDatabase(':memory:');
    const audit = createSqliteAuditService(connection.db, { auditKey: newKey() });

    seed(audit, 2, 1);
    removeAppendOnlyTriggers(connection.db);
    connection.db.exec("UPDATE tool_audit_events SET actor = 'approval_service' WHERE id = 2");
    expect(audit.verifyEvents()).toMatchObject({ valid: false, brokenAtIndex: 1 });

    connection.db.exec("UPDATE tool_audit_events SET actor = 'tool_runner' WHERE id = 2");
    expect(audit.verifyEvents().valid).toBe(true);

    connection.db.exec("UPDATE tool_audit_events SET policy_version = 'policy-9' WHERE id = 1");
    expect(audit.verifyEvents()).toMatchObject({ valid: false, brokenAtIndex: 0 });
    connection.close();
  });
});

describe('concurrent audit writers', () => {
  let dir: string;
  let path: string;
  let first: DatabaseConnection;
  let second: DatabaseConnection;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ultron-audit-conc-'));
    path = join(dir, 'ultron.db');
    first = openDatabase(path);
    second = openDatabase(path);
  });

  afterEach(() => {
    first.close();
    second.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('two connections appending alternately keep one linear chain and a valid head', () => {
    const key = newKey();
    const a = createSqliteAuditService(first.db, { auditKey: key });
    const b = createSqliteAuditService(second.db, {
      auditKey: { key: key.key, createdNow: false }
    });

    for (let i = 0; i < 10; i += 1) {
      a.record(entry(`a${i.toString()}`));
      b.record(entry(`b${i.toString()}`));
      b.recordApproval({
        invocationId: `i${i.toString()}`,
        toolId: 'file.read',
        decision: 'granted'
      });
      a.recordApproval({
        invocationId: `j${i.toString()}`,
        toolId: 'file.read',
        decision: 'revoked'
      });
    }

    for (const service of [a, b]) {
      expect(service.events()).toHaveLength(20);
      expect(service.approvalEvents()).toHaveLength(20);
      expect(service.verifyEvents()).toEqual({ valid: true, brokenAtIndex: null, reason: null });
      expect(service.verifyApprovalEvents().valid).toBe(true);
    }

    const links = a.events().map((event) => event.previousEventHash);

    expect(new Set(links).size).toBe(20);
  });

  it('a writer that cannot take the write lock records nothing instead of an unchained event', () => {
    const key = newKey();
    const a = createSqliteAuditService(first.db, { auditKey: key });
    const b = createSqliteAuditService(second.db, {
      auditKey: { key: key.key, createdNow: false }
    });

    first.db.exec('BEGIN IMMEDIATE');

    try {
      // The store sets a 5 s busy timeout; lower it so the test does not wait.
      second.db.exec('PRAGMA busy_timeout = 0');
      expect(() => b.record(entry('blocked'))).toThrow();
    } finally {
      first.db.exec('ROLLBACK');
    }

    expect(a.events()).toHaveLength(0);
    b.record(entry('after'));
    expect(a.verifyEvents().valid).toBe(true);
  });

  it('an append inside a caller transaction is rolled back with it, head included', () => {
    const audit = createSqliteAuditService(first.db, { auditKey: newKey() });

    audit.record(entry('kept'));
    first.db.exec('BEGIN');
    audit.record(entry('rolled-back'));
    first.db.exec('ROLLBACK');

    expect(audit.events()).toHaveLength(1);
    expect(audit.verifyEvents().valid).toBe(true);
  });

  it('a failed append leaves neither an event nor a moved head', () => {
    const audit = createSqliteAuditService(first.db, { auditKey: newKey() });

    audit.record(entry('one'));
    removeAppendOnlyTriggers(first.db);
    first.db.exec(
      "CREATE TRIGGER fail_insert BEFORE INSERT ON tool_audit_events BEGIN SELECT RAISE(ABORT, 'boom'); END"
    );

    expect(() => audit.record(entry('two'))).toThrow();

    first.db.exec('DROP TRIGGER fail_insert');
    expect(audit.events()).toHaveLength(1);
    expect(audit.verifyEvents().valid).toBe(true);
  });
});

describe('initialisation and recovery', () => {
  let connection: DatabaseConnection;

  beforeEach(() => {
    connection = openDatabase(':memory:');
  });

  afterEach(() => {
    connection.close();
  });

  const heads = () =>
    connection.db.prepare('SELECT chain, mac FROM audit_chain_heads ORDER BY chain').all() as {
      chain: string;
      mac: string | null;
    }[];

  it('seals both empty heads on first initialisation with a new key', () => {
    const audit = createSqliteAuditService(connection.db, { auditKey: newKey(true) });

    expect(heads().every((head) => head.mac !== null)).toBe(true);
    expect(audit.verifyEvents().valid).toBe(true);
    expect(audit.verifyApprovalEvents().valid).toBe(true);
  });

  it('an existing key does not adopt an unsealed empty history', () => {
    const audit = createSqliteAuditService(connection.db, { auditKey: newKey(false) });

    expect(audit.verifyEvents()).toMatchObject({ valid: false, category: 'head_unauthenticated' });
    expect(() => audit.record(entry('c'))).toThrow();
  });

  it('adoption is all-or-nothing: a broken approval chain leaves both heads unsealed', () => {
    const keyless = createSqliteAuditService(connection.db);

    keyless.record(entry('c1'));
    keyless.recordApproval({ invocationId: 'i', toolId: 'file.read', decision: 'granted' });
    removeAppendOnlyTriggers(connection.db);
    connection.db.exec("UPDATE approval_audit_events SET tool_id = 'evil'");

    const adopting = createSqliteAuditService(connection.db, { auditKey: newKey(true) });

    expect(heads().every((head) => head.mac === null)).toBe(true);
    expect(adopting.verifyEvents().valid).toBe(false);
    expect(adopting.verifyApprovalEvents().valid).toBe(false);
  });

  it('a partially sealed state is never adopted', () => {
    const first = createSqliteAuditService(connection.db, { auditKey: newKey(true) });

    first.record(entry('c1'));
    removeAppendOnlyTriggers(connection.db);
    connection.db.exec("UPDATE audit_chain_heads SET mac = NULL WHERE chain = 'approval'");

    const second = createSqliteAuditService(connection.db, { auditKey: newKey(true) });

    expect(second.verifyEvents().valid).toBe(false);
    expect(second.verifyApprovalEvents().valid).toBe(false);
  });

  it('a replaced key never verifies an existing sealed history', () => {
    const original = createSqliteAuditService(connection.db, { auditKey: newKey(true) });

    original.record(entry('c1'));

    const replaced = createSqliteAuditService(connection.db, { auditKey: newKey(true) });

    expect(replaced.verifyEvents()).toMatchObject({
      valid: false,
      category: 'head_unauthenticated'
    });
    expect(() => replaced.record(entry('c2'))).toThrow();
    expect(original.verifyEvents().valid).toBe(true);
  });

  it('a missing head row is reported and refuses appends', () => {
    const audit = createSqliteAuditService(connection.db, { auditKey: newKey(true) });

    removeAppendOnlyTriggers(connection.db);
    connection.db.exec('DELETE FROM audit_chain_heads');

    expect(audit.verifyEvents()).toMatchObject({ valid: false, category: 'head_malformed' });
    expect(() => audit.record(entry('c'))).toThrow();
  });

  it('auditHistoryIsSealed reports whether any head was ever sealed', () => {
    expect(auditHistoryIsSealed(connection.db)).toBe(false);

    createSqliteAuditService(connection.db, { auditKey: newKey(false) });
    expect(auditHistoryIsSealed(connection.db)).toBe(false);

    createSqliteAuditService(connection.db, { auditKey: newKey(true) });
    expect(auditHistoryIsSealed(connection.db)).toBe(true);
  });

  it('auditHistoryIsSealed is false when the table does not exist', () => {
    const bare = new DatabaseSync(':memory:');

    expect(auditHistoryIsSealed(bare)).toBe(false);
    bare.close();
  });
});

describe('audit key file and verification endpoint', () => {
  let dir: string;
  let ultron: UltronApp | undefined;

  const config = () =>
    loadConfig({
      ULTRON_DATABASE_PATH: join(dir, 'ultron.db'),
      ULTRON_LOG_LEVEL: 'fatal',
      ULTRON_WORKSPACE_DIR: dir
    });
  const keyPath = () => join(dir, 'ultron.db.audit-key');

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ultron-audit-api-'));
  });

  afterEach(async () => {
    await ultron?.close();
    ultron = undefined;
    rmSync(dir, { recursive: true, force: true });
  });

  async function startAndStop(): Promise<void> {
    const running = buildAuthedApp(config());

    await running.app.inject({ method: 'GET', url: '/v1/audit/verify' });
    await running.close();
  }

  function tamperDatabase(sql: string): void {
    const direct = openDatabase(join(dir, 'ultron.db'));

    removeAppendOnlyTriggers(direct.db);
    direct.db.exec(sql);
    direct.close();
  }

  it('does not create a key for a sealed history whose key file is gone', async () => {
    await startAndStop();
    expect(existsSync(keyPath())).toBe(true);

    rmSync(keyPath());

    expect(() => buildAuthedApp(config())).toThrow(AuditKeyStorageError);
    expect(existsSync(keyPath())).toBe(false);
  });

  it('loadOrCreateAuditKey refuses to create a key when creation is disallowed', () => {
    const path = join(dir, 'k');

    expect(() => loadOrCreateAuditKey(path, { allowCreate: false })).toThrow(AuditKeyStorageError);
    expect(existsSync(path)).toBe(false);
  });

  it('reports a valid chain as valid', async () => {
    ultron = buildAuthedApp(config());

    const response = await ultron.app.inject({ method: 'GET', url: '/v1/audit/verify' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      events: { valid: true, brokenAtIndex: null, reason: null },
      approvalEvents: { valid: true, brokenAtIndex: null, reason: null }
    });
  });

  it('reports tampering, a mismatched head and a replaced key as invalid, without secrets', async () => {
    await startAndStop();

    tamperDatabase("UPDATE audit_chain_heads SET event_count = 5 WHERE chain = 'tool'");
    ultron = buildAuthedApp(config());

    const tampered = await ultron.app.inject({ method: 'GET', url: '/v1/audit/verify' });

    expect(tampered.statusCode).toBe(200);
    expect(tampered.json().events).toMatchObject({
      valid: false,
      category: 'head_unauthenticated'
    });
    expect(tampered.body).not.toContain(readFileSync(keyPath(), 'utf8').trim());

    await ultron.close();
    ultron = undefined;

    writeFileSync(keyPath(), `${randomBytes(32).toString('base64url')}\n`);
    ultron = buildAuthedApp(config());

    const replaced = await ultron.app.inject({ method: 'GET', url: '/v1/audit/verify' });

    expect(replaced.json().events.valid).toBe(false);
    expect(replaced.json().approvalEvents.valid).toBe(false);
  });

  it('a malformed row yields a structured failure and the API keeps serving', async () => {
    await startAndStop();

    const direct = openDatabase(join(dir, 'ultron.db'));

    seed(createSqliteAuditService(direct.db, { auditKey: loadOrCreateAuditKey(keyPath()) }));
    direct.close();

    tamperDatabase(
      "PRAGMA ignore_check_constraints = ON; UPDATE tool_audit_events SET event_id = 'bad' WHERE id = 2"
    );
    ultron = buildAuthedApp(config());

    const response = await ultron.app.inject({ method: 'GET', url: '/v1/audit/verify' });
    const status = await ultron.app.inject({ method: 'GET', url: '/v1/status' });

    expect(response.statusCode).toBe(200);
    expect(response.json().events).toMatchObject({
      valid: false,
      brokenAtIndex: 1,
      category: 'malformed_row'
    });
    expect(response.json().approvalEvents.valid).toBe(true);
    expect(status.statusCode).toBe(200);
  });
});

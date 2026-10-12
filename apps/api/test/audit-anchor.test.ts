import { randomBytes } from 'node:crypto';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type DatabaseConnection } from '../src/database.js';
import {
  AuditKeyStorageError,
  loadOrCreateAuditKey,
  type AuditKeyMaterial
} from '../src/security/audit-key.js';
import { fingerprintArguments } from '../src/tools/approval.js';
import {
  createAuditService,
  hashToolEventPayload,
  reconcileUnresolvedIntents,
  toolTarget,
  versionFields,
  withTrustedMetadata
} from '../src/tools/audit.js';
import { createSqliteAuditService } from '../src/tools/audit-sqlite.js';
import { createToolSystem } from '../src/tools/index.js';
import { POLICY_VERSION } from '../src/tools/policy.js';
import { removeAppendOnlyTriggers } from './helpers/audit.js';

/*
 * Audit hardening (ADR-022): trusted actor/target/policy-version metadata
 * (payload v3), append-only triggers, and the keyed chain head.
 */

const entry = (correlationId: string, toolId = 'system.echo') => ({
  invocationId: `inv-${correlationId}`,
  toolId,
  riskClassification: 'GREEN' as const,
  policyDecision: 'ALLOW' as const,
  approvalState: 'not_required' as const,
  executionState: 'succeeded' as const,
  resultClassification: 'success' as const,
  correlationId,
  argumentsFingerprint: fingerprintArguments({ message: 'x' })
});

const newKey = (createdNow = true): AuditKeyMaterial => ({ key: randomBytes(32), createdNow });

describe('trusted audit metadata (payload v3)', () => {
  it('the runner stamps its events with actor, target and policy version', async () => {
    const ts = createToolSystem();
    const args = { message: 'hello' };

    await ts.runner.run({ invocationId: 'i', toolId: 'system.echo', arguments: args });

    const events = ts.audit.events();

    expect(events.length).toBe(2);

    for (const event of events) {
      expect(event).toMatchObject({
        payloadVersion: 3,
        actor: 'tool_runner',
        target: 'tool:system.echo',
        policyVersion: POLICY_VERSION,
        argumentsFingerprint: fingerprintArguments(args)
      });
    }

    expect(events[0]?.correlationId).toBe(events[1]?.correlationId);
    expect(ts.audit.verifyEvents().valid).toBe(true);
  });

  it('approval decisions are stamped with the approval service as actor', async () => {
    const ts = createToolSystem();

    await expect(
      ts.runner.run({ invocationId: 'a-1', toolId: 'file.read', arguments: { path: 'x.txt' } })
    ).rejects.toMatchObject({ code: 'approval_required' });

    ts.approvals.reject('a-1');

    expect(ts.audit.approvalEvents()[0]).toMatchObject({
      decision: 'rejected',
      payloadVersion: 3,
      actor: 'approval_service',
      target: 'tool:file.read',
      policyVersion: POLICY_VERSION
    });
    expect(ts.audit.verifyApprovalEvents().valid).toBe(true);
  });

  it('metadata passed by a caller is overwritten, never trusted', () => {
    const audit = withTrustedMetadata(createAuditService(), {
      actor: 'tool_runner',
      policyVersion: POLICY_VERSION
    });

    const recorded = audit.record({
      ...entry('c1'),
      metadata: { actor: 'startup_reconciliation', target: 'tool:forged', policyVersion: 'forged' }
    });

    expect(recorded).toMatchObject({
      actor: 'tool_runner',
      target: 'tool:system.echo',
      policyVersion: POLICY_VERSION
    });
  });

  it('a tool id that is not a plain identifier never becomes part of the target', () => {
    expect(toolTarget('file.read')).toBe('tool:file.read');
    expect(toolTarget('x"; DROP TABLE y;--')).toBe('tool:<invalid>');
    expect(toolTarget('a'.repeat(129))).toBe('tool:<invalid>');
    expect(toolTarget('')).toBe('tool:<invalid>');
  });

  it('rejects an actor outside the closed set and over-long metadata', () => {
    const base = { actor: 'tool_runner' as const, target: 'tool:x', policyVersion: 'p' };

    expect(() => versionFields('fp', { ...base, actor: 'model' as never })).toThrow();
    expect(() => versionFields('fp', { ...base, target: 'x'.repeat(201) })).toThrow();
    expect(() => versionFields('fp', { ...base, policyVersion: '' })).toThrow();
    expect(versionFields('fp', base)).toMatchObject({ payloadVersion: 3 });
  });

  it('the payload hash covers actor, target and policy version', () => {
    const fields = {
      eventId: 'e',
      timestampUtc: 't',
      invocationId: 'i',
      toolId: 'system.echo',
      riskClassification: 'GREEN' as const,
      policyDecision: 'ALLOW' as const,
      approvalState: 'not_required' as const,
      executionState: 'succeeded' as const,
      resultClassification: 'success' as const,
      correlationId: 'c',
      payloadVersion: 3 as const,
      argumentsFingerprint: 'fp',
      actor: 'tool_runner' as const,
      target: 'tool:system.echo',
      policyVersion: 'policy-1'
    };
    const original = hashToolEventPayload(fields);

    expect(hashToolEventPayload({ ...fields, actor: 'approval_service' })).not.toBe(original);
    expect(hashToolEventPayload({ ...fields, target: 'tool:file.read' })).not.toBe(original);
    expect(hashToolEventPayload({ ...fields, policyVersion: 'policy-2' })).not.toBe(original);
    expect(hashToolEventPayload({ ...fields, payloadVersion: 2 })).not.toBe(original);
  });

  it('startup reconciliation records the reconciler as actor and keeps target and policy version', () => {
    const audit = createAuditService();
    const stamped = withTrustedMetadata(audit, {
      actor: 'tool_runner',
      policyVersion: POLICY_VERSION
    });

    stamped.recordIntent({
      invocationId: 'i',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      correlationId: 'c1',
      argumentsFingerprint: 'fp'
    });

    expect(reconcileUnresolvedIntents(audit)).toBe(1);
    expect(audit.events()[1]).toMatchObject({
      executionState: 'interrupted',
      payloadVersion: 3,
      actor: 'startup_reconciliation',
      target: 'tool:system.echo',
      policyVersion: POLICY_VERSION,
      correlationId: 'c1'
    });
  });
});

describe('append-only triggers and keyed chain heads', () => {
  let connection: DatabaseConnection;

  beforeEach(() => {
    connection = openDatabase(':memory:');
  });

  afterEach(() => {
    connection.close();
  });

  const keyed = (key = newKey()) => ({
    key,
    audit: createSqliteAuditService(connection.db, { auditKey: key })
  });

  const seed = (audit: ReturnType<typeof createSqliteAuditService>) => {
    audit.record(entry('c1'));
    audit.record(entry('c2'));
    audit.recordApproval({ invocationId: 'i', toolId: 'file.read', decision: 'granted' });
  };

  it.each([
    'UPDATE tool_audit_events SET tool_id = 8',
    'DELETE FROM tool_audit_events',
    'UPDATE approval_audit_events SET tool_id = 8',
    'DELETE FROM approval_audit_events',
    'DELETE FROM audit_chain_heads'
  ])('rejects %s', (statement) => {
    const { audit } = keyed();

    seed(audit);

    expect(() => connection.db.exec(statement)).toThrow(/append-only|cannot be deleted/);
  });

  it('appending and verifying keep working after normal operations', () => {
    const { audit } = keyed();

    seed(audit);
    seed(audit);

    expect(audit.verifyEvents()).toEqual({ valid: true, brokenAtIndex: null, reason: null });
    expect(audit.verifyApprovalEvents().valid).toBe(true);
  });

  it('detects a truncated chain (the last event removed)', () => {
    const { audit } = keyed();

    seed(audit);
    removeAppendOnlyTriggers(connection.db);
    connection.db.exec('DELETE FROM tool_audit_events WHERE id = 2');

    const result = audit.verifyEvents();

    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/does not match the stored events/);
  });

  it('detects a replaced chain head', () => {
    const { audit } = keyed();

    seed(audit);
    connection.db.exec(`UPDATE audit_chain_heads SET head_hash = '${'a'.repeat(64)}'`);

    expect(audit.verifyEvents().reason).toMatch(/failed authentication/);
    expect(audit.verifyApprovalEvents().reason).toMatch(/failed authentication/);
  });

  it('detects a head forged with a different key, and a chain reset to empty', () => {
    const { audit } = keyed();

    seed(audit);
    removeAppendOnlyTriggers(connection.db);
    connection.db.exec('DELETE FROM tool_audit_events');
    connection.db.exec(
      `UPDATE audit_chain_heads SET event_count = 0, head_hash = '${'0'.repeat(64)}', mac = NULL WHERE chain = 'tool'`
    );

    expect(audit.verifyEvents().valid).toBe(false);

    const attacker = createSqliteAuditService(connection.db, { auditKey: newKey(false) });

    expect(attacker.verifyEvents().valid).toBe(false);
  });

  it('detects a missing head', () => {
    const { audit } = keyed();

    seed(audit);
    removeAppendOnlyTriggers(connection.db);
    connection.db.exec("DELETE FROM audit_chain_heads WHERE chain = 'tool'");

    expect(audit.verifyEvents().reason).toMatch(/missing/);
  });

  it('refuses to append to a chain whose head does not verify, instead of re-sealing it', () => {
    const { audit } = keyed();

    seed(audit);
    removeAppendOnlyTriggers(connection.db);
    connection.db.exec('DELETE FROM tool_audit_events WHERE id = 2');

    expect(() => audit.record(entry('c3'))).toThrow(/head failed verification/);
    expect(audit.verifyEvents().valid).toBe(false);
  });

  it('a different key does not verify an existing chain', () => {
    const { audit } = keyed();

    seed(audit);

    const other = createSqliteAuditService(connection.db, { auditKey: newKey(false) });

    expect(other.verifyEvents().valid).toBe(false);
    expect(audit.verifyEvents().valid).toBe(true);
  });

  it('adopts an existing unkeyed chain only in the run that creates the key', () => {
    const keyless = createSqliteAuditService(connection.db);

    keyless.record(entry('c1'));
    keyless.record(entry('c2'));

    // An existing key must not adopt: the unauthenticated head is suspect.
    const existingKey = createSqliteAuditService(connection.db, { auditKey: newKey(false) });

    expect(existingKey.verifyEvents().reason).toMatch(/not authenticated/);
    expect(() => existingKey.record(entry('c3'))).toThrow();

    // A newly created key adopts a chain that verifies.
    const adopting = createSqliteAuditService(connection.db, { auditKey: newKey(true) });

    expect(adopting.verifyEvents().valid).toBe(true);

    adopting.record(entry('c3'));

    expect(adopting.verifyEvents().valid).toBe(true);
  });

  it('does not adopt a chain that is already broken', () => {
    const keyless = createSqliteAuditService(connection.db);

    keyless.record(entry('c1'));
    removeAppendOnlyTriggers(connection.db);
    connection.db.exec("UPDATE tool_audit_events SET tool_id = 'evil'");

    const adopting = createSqliteAuditService(connection.db, { auditKey: newKey(true) });

    expect(adopting.verifyEvents().valid).toBe(false);
    expect(() => adopting.record(entry('c2'))).toThrow();
  });

  it('never stores or returns the key', () => {
    const { key, audit } = keyed();

    seed(audit);

    const dump = JSON.stringify({
      events: audit.events(),
      approvals: audit.approvalEvents(),
      heads: connection.db.prepare('SELECT * FROM audit_chain_heads').all(),
      rows: connection.db.prepare('SELECT * FROM tool_audit_events').all()
    });

    expect(dump).not.toContain(key.key.toString('hex'));
    expect(dump).not.toContain(key.key.toString('base64url'));
    expect(dump).not.toContain(key.key.toString('base64'));
  });
});

describe('audit key file', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ultron-audit-key-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('creates a 32-byte key once and reloads the same key', () => {
    const path = join(dir, 'nested', 'audit-key');
    const first = loadOrCreateAuditKey(path);
    const second = loadOrCreateAuditKey(path);

    expect(first.createdNow).toBe(true);
    expect(first.key.length).toBe(32);
    expect(second.createdNow).toBe(false);
    expect(second.key.equals(first.key)).toBe(true);
  });

  it('rejects a malformed key file without echoing its content', () => {
    const path = join(dir, 'audit-key');
    let message = '';

    writeFileSync(path, 'SECRET-NOT-A-KEY');

    try {
      loadOrCreateAuditKey(path);
    } catch (error) {
      expect(error).toBeInstanceOf(AuditKeyStorageError);
      message = (error as Error).message;
    }

    expect(message).not.toBe('');
    expect(message).not.toContain('SECRET-NOT-A-KEY');
  });

  it.skipIf(process.platform === 'win32')('rejects a symlinked key path', () => {
    const target = join(dir, 'real');

    writeFileSync(target, `${randomBytes(32).toString('base64url')}\n`);
    symlinkSync(target, join(dir, 'audit-key'));

    expect(() => loadOrCreateAuditKey(join(dir, 'audit-key'))).toThrow(AuditKeyStorageError);
  });

  it.skipIf(process.platform === 'win32')('creates the file owner-only', () => {
    const path = join(dir, 'audit-key');

    loadOrCreateAuditKey(path);

    expect(readFileSync(path, 'utf8')).toMatch(/^[A-Za-z0-9_-]{43}\n$/);
    expect(statSync(path).mode & 0o077).toBe(0);
  });

  it('fails closed on Windows when the ACL cannot be restricted', () => {
    expect(() =>
      loadOrCreateAuditKey(join(dir, 'audit-key'), {
        platform: 'win32',
        restrictWindowsPermissions: () => false
      })
    ).toThrow(AuditKeyStorageError);
  });
});

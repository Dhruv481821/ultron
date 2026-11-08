import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, type DatabaseConnection } from '../src/database.js';
import { createSqliteAuditService } from '../src/tools/audit-sqlite.js';
import { loadOrCreateAuditKey } from '../src/security/audit-key.js';
import { verifyAuditChains } from '../src/security/audit-verifier.js';

describe('verify-audit CLI (ADR-007, ADR-022, ADR-023)', () => {
  let tempDirs: string[] = [];
  let openConnections: DatabaseConnection[] = [];

  afterEach(() => {
    for (const connection of openConnections) {
      if (connection.isOpen()) {
        connection.close();
      }
    }
    openConnections = [];

    for (const dir of tempDirs) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Ignore file lock errors during teardown on Windows
      }
    }
    tempDirs = [];
  });

  function createTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'ultron-audit-cli-'));
    tempDirs.push(dir);
    return dir;
  }

  function openTempDb(dbPath: string): DatabaseConnection {
    const conn = openDatabase(dbPath);
    openConnections.push(conn);
    return conn;
  }

  it('fails gracefully when the database file does not exist', () => {
    const dir = createTempDir();
    const missingDb = join(dir, 'non-existent.sqlite');
    const missingKey = join(dir, 'audit-key');

    const result = verifyAuditChains(missingDb, missingKey, { silent: true });
    expect(result.valid).toBe(false);
    expect(result.dbExists).toBe(false);
  });

  it('verifies a valid database with intact tool and approval events', () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'valid.sqlite');
    const keyPath = join(dir, 'audit-key');

    const auditKey = loadOrCreateAuditKey(keyPath, { allowCreate: true });

    const connection = openTempDb(dbPath);
    const auditService = createSqliteAuditService(connection.db, { auditKey });

    auditService.record({
      invocationId: 'inv-cli-1',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c-1'
    });

    auditService.recordApproval({
      invocationId: 'inv-cli-2',
      toolId: 'file.write',
      decision: 'granted',
      reason: 'Approved by owner'
    });

    connection.close();

    const result = verifyAuditChains(dbPath, keyPath, { silent: true });
    expect(result.valid).toBe(true);
    expect(result.dbExists).toBe(true);
    expect(result.toolEventsCount).toBe(1);
    expect(result.toolEventsValid).toBe(true);
    expect(result.approvalEventsCount).toBe(1);
    expect(result.approvalEventsValid).toBe(true);
  });

  it('detects tampering when tool audit event fields are modified', () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'tampered-tool.sqlite');
    const keyPath = join(dir, 'audit-key');

    const auditKey = loadOrCreateAuditKey(keyPath, { allowCreate: true });

    const connection = openTempDb(dbPath);
    const auditService = createSqliteAuditService(connection.db, { auditKey });

    auditService.record({
      invocationId: 'inv-valid-1',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c-valid-1'
    });

    auditService.record({
      invocationId: 'inv-valid-2',
      toolId: 'system.info',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c-valid-2'
    });

    // Drop update trigger to simulate direct malicious disk write
    connection.db.exec('DROP TRIGGER IF EXISTS tool_audit_events_no_update;');

    // Tamper with tool_id directly in SQLite
    connection.db
      .prepare(
        `UPDATE tool_audit_events SET tool_id = 'malicious.tampered' WHERE invocation_id = 'inv-valid-1'`
      )
      .run();

    connection.close();

    const result = verifyAuditChains(dbPath, keyPath, { silent: true });
    expect(result.valid).toBe(false);
    expect(result.toolEventsValid).toBe(false);
    expect(result.toolEventsReason).toMatch(/does not match|content was modified/i);
  });

  it('detects tampering when approval audit event fields are modified', () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'tampered-approval.sqlite');
    const keyPath = join(dir, 'audit-key');

    const auditKey = loadOrCreateAuditKey(keyPath, { allowCreate: true });

    const connection = openTempDb(dbPath);
    const auditService = createSqliteAuditService(connection.db, { auditKey });

    auditService.recordApproval({
      invocationId: 'inv-appr-1',
      toolId: 'shell.execute',
      decision: 'revoked',
      reason: 'Dangerous operation denied'
    });

    // Drop update trigger to simulate direct malicious disk write
    connection.db.exec('DROP TRIGGER IF EXISTS approval_audit_events_no_update;');

    // Tamper with decision directly in SQLite: 'revoked' -> 'granted'
    connection.db
      .prepare(
        `UPDATE approval_audit_events SET decision = 'granted' WHERE invocation_id = 'inv-appr-1'`
      )
      .run();

    connection.close();

    const result = verifyAuditChains(dbPath, keyPath, { silent: true });
    expect(result.valid).toBe(false);
    expect(result.approvalEventsValid).toBe(false);
    expect(result.approvalEventsReason).toMatch(/does not match|content was modified/i);
  });
});

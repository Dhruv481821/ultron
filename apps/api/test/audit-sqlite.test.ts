import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, type DatabaseConnection } from '../src/database.js';
import { createToolSystem } from '../src/tools/index.js';
import { createSqliteAuditService } from '../src/tools/audit-sqlite.js';

describe('createSqliteAuditService - persists to SQLite (ADR-008)', () => {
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
      rmSync(dir, { recursive: true, force: true });
    }
    tempDirs = [];
  });

  function openTempDatabase(): DatabaseConnection {
    const dir = mkdtempSync(join(tmpdir(), 'ultron-audit-'));
    tempDirs.push(dir);
    const connection = openDatabase(join(dir, 'test.db'));
    openConnections.push(connection);
    return connection;
  }

  it('records a tool audit event and returns it with hash-chain fields populated', () => {
    const connection = openTempDatabase();
    const audit = createSqliteAuditService(connection.db);

    const event = audit.record({
      invocationId: 'inv-1',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c1'
    });

    expect(event.eventId).toBeTruthy();
    expect(event.timestampUtc).toBeTruthy();
    expect(event.payloadHash).toBeTruthy();
    expect(event.eventHash).toBeTruthy();
  });

  it('events() reads persisted tool audit events back from the database', () => {
    const connection = openTempDatabase();
    const audit = createSqliteAuditService(connection.db);

    audit.record({
      invocationId: 'inv-1',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c1'
    });

    audit.record({
      invocationId: 'inv-2',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c2'
    });

    expect(audit.events()).toHaveLength(2);
  });

  it('verifyEvents() reports valid for a persisted, untampered chain', () => {
    const connection = openTempDatabase();
    const audit = createSqliteAuditService(connection.db);

    for (let i = 0; i < 3; i++) {
      audit.record({
        invocationId: `inv-${i.toString()}`,
        toolId: 'system.echo',
        riskClassification: 'GREEN',
        policyDecision: 'ALLOW',
        approvalState: 'not_required',
        executionState: 'succeeded',
        resultClassification: 'success',
        correlationId: `c${i.toString()}`
      });
    }

    expect(audit.verifyEvents()).toEqual({ valid: true, brokenAtIndex: null, reason: null });
  });

  it('the tool-event chain survives a full close and reopen of the same database file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ultron-audit-restart-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'restart.db');

    const firstConnection = openDatabase(dbPath);
    const firstAudit = createSqliteAuditService(firstConnection.db);

    const firstEvent = firstAudit.record({
      invocationId: 'inv-1',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c1'
    });

    // Simulate a full process restart: close this connection entirely
    // before opening a fresh one against the same file.
    firstConnection.close();

    const secondConnection = openDatabase(dbPath);
    openConnections.push(secondConnection);
    const secondAudit = createSqliteAuditService(secondConnection.db);

    const secondEvent = secondAudit.record({
      invocationId: 'inv-2',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c2'
    });

    /*
     * The critical correctness property: the post-restart write must chain
     * onto the pre-restart write's eventHash, not reset to genesis. If this
     * were wrong, verifyEvents() would falsely report a break at the
     * restart boundary even though nothing was tampered with.
     */
    expect(secondEvent.previousEventHash).toBe(firstEvent.eventHash);
    expect(secondAudit.events()).toHaveLength(2);
    expect(secondAudit.verifyEvents()).toEqual({ valid: true, brokenAtIndex: null, reason: null });
  });

  it('the approval-event chain also survives a full close and reopen', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ultron-audit-restart-approval-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'restart.db');

    const firstConnection = openDatabase(dbPath);
    const firstAudit = createSqliteAuditService(firstConnection.db);

    const firstEvent = firstAudit.recordApproval({
      invocationId: 'inv-1',
      toolId: 'system.echo',
      decision: 'granted'
    });

    firstConnection.close();

    const secondConnection = openDatabase(dbPath);
    openConnections.push(secondConnection);
    const secondAudit = createSqliteAuditService(secondConnection.db);

    const secondEvent = secondAudit.recordApproval({
      invocationId: 'inv-1',
      toolId: 'system.echo',
      decision: 'revoked'
    });

    expect(secondEvent.previousEventHash).toBe(firstEvent.eventHash);
    expect(secondAudit.approvalEvents()).toHaveLength(2);
    expect(secondAudit.verifyApprovalEvents().valid).toBe(true);
  });

  it('createToolSystem(database) uses the persistent audit service', () => {
    const connection = openTempDatabase();
    const toolSystem = createToolSystem(connection.db);

    toolSystem.audit.record({
      invocationId: 'inv-1',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c1'
    });

    // Reading it back through a second, independent SQLite-backed audit
    // service against the same connection proves the event actually landed
    // in the database rather than only in an in-memory array.
    const independentReader = createSqliteAuditService(connection.db);
    expect(independentReader.events()).toHaveLength(1);
  });

  it('createToolSystem() without a database still uses the in-memory audit service', () => {
    const toolSystem = createToolSystem();

    toolSystem.audit.record({
      invocationId: 'inv-1',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c1'
    });

    expect(toolSystem.audit.events()).toHaveLength(1);
  });
});

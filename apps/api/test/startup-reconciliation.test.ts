import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/database.js';
import { loadConfig } from '../src/config.js';
import {
  checkIntentPairing,
  createAuditService,
  reconcileUnresolvedIntents
} from '../src/tools/audit.js';
import { createSqliteAuditService } from '../src/tools/audit-sqlite.js';
import { createToolSystem } from '../src/tools/index.js';
import { fingerprintArguments } from '../src/tools/approval.js';
import { buildAuthedApp } from './helpers/auth.js';

/*
 * Startup intent reconciliation (ADR-021): an intent with no outcome after a
 * crash or restart is closed with an `interrupted` event; nothing is retried.
 */

const entry = (correlationId: string, invocationId = `inv-${correlationId}`) => ({
  invocationId,
  toolId: 'system.echo',
  riskClassification: 'GREEN' as const,
  policyDecision: 'ALLOW' as const,
  approvalState: 'not_required' as const,
  correlationId,
  argumentsFingerprint: fingerprintArguments({ message: 'x' })
});

describe('reconcileUnresolvedIntents', () => {
  it('closes an unresolved intent with an interrupted event that copies the intent', () => {
    const audit = createAuditService();
    const intent = audit.recordIntent(entry('c1'));

    expect(reconcileUnresolvedIntents(audit)).toBe(1);

    const events = audit.events();

    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({
      executionState: 'interrupted',
      resultClassification: 'interrupted',
      correlationId: 'c1',
      invocationId: intent.invocationId,
      toolId: intent.toolId,
      argumentsFingerprint: intent.argumentsFingerprint,
      payloadVersion: 2
    });
    expect(checkIntentPairing(events).unresolvedIntents).toEqual([]);
    expect(audit.verifyEvents().valid).toBe(true);
  });

  it('is idempotent', () => {
    const audit = createAuditService();

    audit.recordIntent(entry('c1'));

    expect(reconcileUnresolvedIntents(audit)).toBe(1);
    expect(reconcileUnresolvedIntents(audit)).toBe(0);
    expect(audit.events()).toHaveLength(2);
  });

  it('leaves resolved intents alone and only closes the unresolved one', () => {
    const audit = createAuditService();

    audit.recordIntent(entry('done'));
    audit.record({
      ...entry('done'),
      executionState: 'succeeded',
      resultClassification: 'success'
    });
    audit.recordIntent(entry('lost'));

    expect(reconcileUnresolvedIntents(audit)).toBe(1);
    expect(audit.events().map((e) => e.executionState)).toEqual([
      'intended',
      'succeeded',
      'intended',
      'interrupted'
    ]);
  });

  it('does nothing on an empty log', () => {
    expect(reconcileUnresolvedIntents(createAuditService())).toBe(0);
  });

  it('flags an interrupted event that has no intent', () => {
    const audit = createAuditService();
    const orphan = audit.recordIntent(entry('c1'));
    const other = { ...orphan, correlationId: 'never-intended' };

    audit.recordInterruption(other);

    expect(checkIntentPairing(audit.events()).outcomesWithoutIntent).toHaveLength(1);
  });

  it('a cancelled event after an intent resolves it', () => {
    const audit = createAuditService();

    audit.recordIntent(entry('c1'));
    audit.record({
      ...entry('c1'),
      executionState: 'cancelled',
      resultClassification: 'cancelled'
    });

    expect(checkIntentPairing(audit.events()).unresolvedIntents).toEqual([]);
    expect(reconcileUnresolvedIntents(audit)).toBe(0);
  });
});

describe('across a real restart', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ultron-reconcile-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('closes an intent persisted by a previous process and keeps the chain valid', () => {
    const path = join(dir, 'ultron.sqlite');
    const first = openDatabase(path);

    createSqliteAuditService(first.db).recordIntent(entry('crashed'));
    first.close();

    const second = openDatabase(path);
    const audit = createSqliteAuditService(second.db);

    expect(checkIntentPairing(audit.events()).unresolvedIntents).toHaveLength(1);
    expect(reconcileUnresolvedIntents(audit)).toBe(1);
    second.close();

    const third = openDatabase(path);
    const reloaded = createSqliteAuditService(third.db);

    expect(reloaded.events().map((e) => e.executionState)).toEqual(['intended', 'interrupted']);
    expect(reloaded.verifyEvents().valid).toBe(true);
    expect(checkIntentPairing(reloaded.events())).toMatchObject({
      unresolvedIntents: [],
      outcomesWithoutIntent: [],
      mismatchedOutcomes: []
    });
    expect(reconcileUnresolvedIntents(reloaded)).toBe(0);
    third.close();
  });

  it('buildApp reconciles on startup and also marks an executing invocation interrupted', async () => {
    const path = join(dir, 'ultron.sqlite');
    const workspace = join(dir, 'ws');
    const first = openDatabase(path);
    const system = createToolSystem(first.db, workspace);

    system.audit.recordIntent(entry('crashed'));
    expect(
      system.pendingInvocations.register({
        invocationId: 'exec-1',
        toolId: 'file.read',
        arguments: { path: 'a.txt' }
      })
    ).toBe('created');
    expect(system.pendingInvocations.claim('exec-1')).toEqual({ claimed: true });
    first.close();

    const ultron = buildAuthedApp(
      loadConfig({
        ULTRON_DATABASE_PATH: path,
        ULTRON_LOG_LEVEL: 'fatal',
        ULTRON_WORKSPACE_DIR: workspace
      })
    );

    try {
      const response = await ultron.app.inject({ method: 'GET', url: '/v1/audit/events' });
      const states = (response.json().events as Array<{ executionState: string }>).map(
        (e) => e.executionState
      );

      expect(states).toEqual(['intended', 'interrupted']);

      const verify = await ultron.app.inject({ method: 'GET', url: '/v1/audit/verify' });

      expect(verify.json().events.valid).toBe(true);
      expect(JSON.stringify(response.json())).not.toContain('a.txt');
    } finally {
      await ultron.close();
    }

    const check = openDatabase(path);

    try {
      const row = check.db
        .prepare('SELECT status FROM pending_invocations WHERE invocation_id = ?')
        .get('exec-1') as { status: string };

      expect(row.status).toBe('interrupted');
    } finally {
      check.close();
    }
  });
});

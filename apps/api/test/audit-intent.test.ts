import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolDefinition, ToolInvocation } from '@ultron/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type DatabaseConnection } from '../src/database.js';
import { fingerprintArguments } from '../src/tools/approval.js';
import { createApprovalService } from '../src/tools/approval-service.js';
import { checkIntentPairing, createAuditService, type AuditService } from '../src/tools/audit.js';
import { createSqliteAuditService } from '../src/tools/audit-sqlite.js';
import { createToolSystem, ToolRunnerError } from '../src/tools/index.js';
import { createToolRunner } from '../src/tools/runner.js';
import { removeAppendOnlyTriggers } from './helpers/audit.js';

/*
 * Pre-execution intent (ADR-020): the intent is persisted before the tool
 * implementation is called, a failure to persist it stops execution, and
 * "no execution outcome without a preceding intent" holds.
 */

function tool(
  id: string,
  riskClassification: ToolDefinition['riskClassification'],
  timeoutMs?: number
) {
  return {
    id,
    name: id,
    description: 'test tool',
    riskClassification,
    inputSchema: { type: 'object', properties: {}, required: [] },
    outputDescription: 'test',
    ...(timeoutMs === undefined ? {} : { timeoutMs })
  } as ToolDefinition;
}

const inv = (
  toolId: string,
  args: Record<string, unknown> = { a: 1 },
  id = `inv-${toolId}`
): ToolInvocation => ({
  invocationId: id,
  toolId,
  arguments: args
});

const states = (audit: AuditService) => audit.events().map((e) => e.executionState);

describe('intent is written before the implementation runs', () => {
  it('the intent is already in the log when the implementation is called', async () => {
    const ts = createToolSystem();
    let seenAtExecution: string[] = [];
    let called = 0;

    ts.registry.register(tool('t.green', 'GREEN'));
    ts.runner.registerImplementation('t.green', async () => {
      called += 1;
      seenAtExecution = states(ts.audit);

      return { ok: true };
    });

    await ts.runner.run(inv('t.green', { a: 1 }));

    expect(called).toBe(1);
    expect(seenAtExecution).toEqual(['intended']);
    expect(states(ts.audit)).toEqual(['intended', 'succeeded']);
  });

  it('the intent carries the argument fingerprint, shares the correlation id, and holds no raw arguments', async () => {
    const ts = createToolSystem();
    const args = { message: 'SECRET-VALUE-123' };

    await ts.runner.run(inv('system.echo', args));

    const [intent, outcome] = ts.audit.events();

    expect(intent).toMatchObject({
      executionState: 'intended',
      resultClassification: 'pending_execution',
      payloadVersion: 3,
      argumentsFingerprint: fingerprintArguments(args),
      policyDecision: 'ALLOW',
      approvalState: 'not_required'
    });
    expect(outcome?.correlationId).toBe(intent?.correlationId);
    expect(outcome?.argumentsFingerprint).toBe(intent?.argumentsFingerprint);
    expect(JSON.stringify(ts.audit.events())).not.toContain('SECRET-VALUE-123');
  });

  it('a second, independent connection already sees the persisted intent while the tool runs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ultron-intent-'));
    const path = join(dir, 'ultron.sqlite');
    const writer = openDatabase(path);
    const reader = openDatabase(path);

    try {
      const ts = createToolSystem(writer.db);
      let seen: string[] = [];

      ts.registry.register(tool('t.green', 'GREEN'));
      ts.runner.registerImplementation('t.green', async () => {
        seen = states(createSqliteAuditService(reader.db));

        return {};
      });

      await ts.runner.run(inv('t.green'));

      expect(seen).toEqual(['intended']);
    } finally {
      writer.close();
      reader.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('records the approved state for an approved invocation, after the approval event', async () => {
    const ts = createToolSystem();

    ts.registry.register(tool('t.yellow', 'YELLOW'));
    ts.runner.registerImplementation('t.yellow', async () => ({ done: true }));

    await expect(ts.runner.run(inv('t.yellow'))).rejects.toMatchObject({
      code: 'approval_required'
    });
    expect(states(ts.audit)).toEqual(['not_executed']); // pending only, no intent yet

    await ts.approvals.approve('inv-t.yellow');

    expect(ts.audit.approvalEvents().map((e) => e.decision)).toEqual(['granted']);
    expect(states(ts.audit)).toEqual(['not_executed', 'intended', 'succeeded']);
    expect(ts.audit.events()[1]?.approvalState).toBe('approved');
  });
});

describe('failures leave a coherent history', () => {
  it('a throwing implementation leaves intent then failed', async () => {
    const ts = createToolSystem();

    ts.registry.register(tool('t.boom', 'GREEN'));
    ts.runner.registerImplementation('t.boom', async () => {
      throw new Error('boom');
    });

    const result = await ts.runner.run(inv('t.boom'));

    expect(result.success).toBe(false);
    expect(states(ts.audit)).toEqual(['intended', 'failed']);
  });

  it('a timeout leaves intent then timed_out', async () => {
    const ts = createToolSystem();

    ts.registry.register(tool('t.slow', 'GREEN', 20));
    ts.runner.registerImplementation('t.slow', () => new Promise(() => undefined));

    const result = await ts.runner.run(inv('t.slow'));

    expect(result.errorCode).toBe('timeout');
    expect(states(ts.audit)).toEqual(['intended', 'timed_out']);
  });

  it('cancellation after the tool started leaves intent then cancelled', async () => {
    const ts = createToolSystem();
    const controller = new AbortController();

    ts.registry.register(tool('t.wait', 'GREEN'));
    ts.runner.registerImplementation('t.wait', () => new Promise(() => undefined));

    const pending = ts.runner.run(inv('t.wait'), { signal: controller.signal });

    controller.abort();

    expect((await pending).errorCode).toBe('cancelled');
    expect(states(ts.audit)).toEqual(['intended', 'cancelled']);
  });

  it('cancellation before the tool started records no intent, because nothing ran', async () => {
    const ts = createToolSystem();
    let called = false;

    ts.registry.register(tool('t.never', 'GREEN'));
    ts.runner.registerImplementation('t.never', async () => {
      called = true;

      return {};
    });

    const controller = new AbortController();

    controller.abort();

    expect((await ts.runner.run(inv('t.never'), { signal: controller.signal })).errorCode).toBe(
      'cancelled'
    );
    expect(called).toBe(false);
    expect(states(ts.audit)).toEqual(['cancelled']);
  });

  it('a rejected approval produces no intent and never runs the tool', async () => {
    const ts = createToolSystem();
    let called = false;

    ts.registry.register(tool('t.yellow', 'YELLOW'));
    ts.runner.registerImplementation('t.yellow', async () => {
      called = true;

      return {};
    });

    await expect(ts.runner.run(inv('t.yellow'))).rejects.toMatchObject({
      code: 'approval_required'
    });
    ts.approvals.reject('inv-t.yellow');

    expect(called).toBe(false);
    expect(states(ts.audit)).not.toContain('intended');
    expect(ts.audit.approvalEvents().map((e) => e.decision)).toEqual(['rejected']);
  });

  it('policy-blocked and approval-pending invocations produce no intent', async () => {
    const ts = createToolSystem();

    await expect(
      ts.runner.run(inv('finance.transfer', { amount: 1, recipient: 'x' }))
    ).rejects.toMatchObject({ code: 'policy_blocked' });

    ts.registry.register(tool('t.red', 'RED'));
    ts.runner.registerImplementation('t.red', async () => ({}));
    await expect(ts.runner.run(inv('t.red'))).rejects.toMatchObject({ code: 'approval_required' });

    expect(states(ts.audit)).not.toContain('intended');
  });
});

describe('fail closed when the intent cannot be persisted', () => {
  function failingAudit(real: AuditService): AuditService {
    return {
      ...real,
      recordIntent: () => {
        throw new Error('disk full');
      }
    };
  }

  it('does not call the implementation and throws audit_unavailable', async () => {
    const ts = createToolSystem();
    const runner = createToolRunner(
      ts.registry,
      ts.policy,
      ts.permissions,
      ts.capabilityTokens,
      failingAudit(ts.audit)
    );
    let called = false;

    ts.registry.register(tool('t.green', 'GREEN'));
    runner.registerImplementation('t.green', async () => {
      called = true;

      return {};
    });

    await expect(runner.run(inv('t.green'))).rejects.toSatisfy(
      (error: unknown) => error instanceof ToolRunnerError && error.code === 'audit_unavailable'
    );
    expect(called).toBe(false);
    expect(states(ts.audit)).not.toContain('succeeded');
  });

  it('a real SQLite write failure also stops execution', async () => {
    const connection = openDatabase(':memory:');
    const ts = createToolSystem(connection.db);
    let called = false;

    ts.registry.register(tool('t.green', 'GREEN'));
    ts.runner.registerImplementation('t.green', async () => {
      called = true;

      return {};
    });

    connection.db.exec('DROP TABLE tool_audit_events');

    await expect(ts.runner.run(inv('t.green'))).rejects.toMatchObject({
      code: 'audit_unavailable'
    });
    expect(called).toBe(false);
    connection.close();
  });

  it('an approved invocation whose intent fails is not executed and is marked failed', async () => {
    const ts = createToolSystem();
    const audit = failingAudit(ts.audit);
    const runner = createToolRunner(
      ts.registry,
      ts.policy,
      ts.permissions,
      ts.capabilityTokens,
      audit,
      ts.pendingInvocations
    );
    const approvals = createApprovalService({
      store: ts.pendingInvocations,
      registry: ts.registry,
      policy: ts.policy,
      permissions: ts.permissions,
      audit,
      runner
    });
    let called = false;

    ts.registry.register(tool('t.yellow', 'YELLOW'));
    runner.registerImplementation('t.yellow', async () => {
      called = true;

      return {};
    });

    await expect(runner.run(inv('t.yellow'))).rejects.toMatchObject({ code: 'approval_required' });
    await expect(approvals.approve('inv-t.yellow')).rejects.toMatchObject({
      code: 'execution_unavailable'
    });

    expect(called).toBe(false);
    expect(ts.pendingInvocations.get('inv-t.yellow')?.status).toBe('failed');
    expect(ts.permissions.isApproved(inv('t.yellow'))).toBe(false);
  });

  it('arguments that cannot be fingerprinted are refused rather than run unaudited', async () => {
    const ts = createToolSystem();
    let called = false;

    ts.registry.register(tool('t.green', 'GREEN'));
    ts.runner.registerImplementation('t.green', async () => {
      called = true;

      return {};
    });

    await expect(ts.runner.run(inv('t.green', { n: BigInt(1) }))).rejects.toBeInstanceOf(Error);
    expect(called).toBe(false);
    expect(states(ts.audit)).not.toContain('intended');
  });
});

describe('chain integrity and persistence', () => {
  let dir: string;
  let path: string;
  let connection: DatabaseConnection;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ultron-intent-'));
    path = join(dir, 'ultron.sqlite');
    connection = openDatabase(path);
  });

  afterEach(() => {
    connection.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function runOnce() {
    const ts = createToolSystem(connection.db);

    await ts.runner.run(inv('system.echo', { message: 'hi' }));

    return ts;
  }

  it('the chain verifies and the pairing is clean', async () => {
    const ts = await runOnce();

    expect(ts.audit.verifyEvents()).toEqual({ valid: true, brokenAtIndex: null, reason: null });
    expect(checkIntentPairing(ts.audit.events())).toMatchObject({
      unresolvedIntents: [],
      outcomesWithoutIntent: [],
      mismatchedOutcomes: [],
      duplicateIntents: []
    });
  });

  it('survives a restart: the intent is still there and the chain still verifies', async () => {
    await runOnce();
    connection.close();

    connection = openDatabase(path);

    const reopened = createSqliteAuditService(connection.db);

    expect(states(reopened)).toEqual(['intended', 'succeeded']);
    expect(reopened.verifyEvents().valid).toBe(true);

    // The chain resumes from the persisted head, so new events extend it.
    await createToolSystem(connection.db).runner.run(
      inv('system.echo', { message: 'again' }, 'two')
    );

    expect(states(reopened)).toEqual(['intended', 'succeeded', 'intended', 'succeeded']);
    expect(reopened.verifyEvents().valid).toBe(true);
  });

  it.each([
    [
      'changing the fingerprint',
      "UPDATE tool_audit_events SET arguments_fingerprint = 'forged' WHERE id = 1"
    ],
    [
      'relabelling the intent as an outcome',
      "UPDATE tool_audit_events SET execution_state = 'succeeded' WHERE id = 1"
    ],
    ['changing the tool', "UPDATE tool_audit_events SET tool_id = 'file.read' WHERE id = 1"],
    [
      'downgrading it to version 1',
      'UPDATE tool_audit_events SET payload_version = 1, arguments_fingerprint = NULL WHERE id = 1'
    ]
  ])('detects tampering with the intent event by %s', async (_label, statement) => {
    const ts = await runOnce();

    removeAppendOnlyTriggers(connection.db);
    connection.db.exec(statement);

    expect(ts.audit.verifyEvents()).toMatchObject({ valid: false, brokenAtIndex: 0 });
  });

  it('detects the intent being deleted from the chain', async () => {
    const ts = await runOnce();

    removeAppendOnlyTriggers(connection.db);
    connection.db.exec('DELETE FROM tool_audit_events WHERE id = 1');

    expect(ts.audit.verifyEvents().valid).toBe(false);
  });

  it('a mixed chain of legacy v1, v2 and intent events verifies', () => {
    const audit = createAuditService();
    const base = {
      invocationId: 'i',
      toolId: 'system.echo',
      riskClassification: 'GREEN' as const,
      policyDecision: 'ALLOW' as const,
      approvalState: 'not_required' as const,
      correlationId: 'c'
    };

    audit.record({
      ...base,
      correlationId: 'old',
      executionState: 'succeeded',
      resultClassification: 'success'
    });
    audit.recordIntent({ ...base, argumentsFingerprint: 'fp' });
    audit.record({
      ...base,
      executionState: 'succeeded',
      resultClassification: 'success',
      argumentsFingerprint: 'fp'
    });

    expect(audit.verifyEvents().valid).toBe(true);
    expect(checkIntentPairing(audit.events())).toMatchObject({
      legacyOutcomesExempted: 1,
      outcomesWithoutIntent: [],
      unresolvedIntents: []
    });
  });
});

describe('intent pairing detection', () => {
  const base = {
    invocationId: 'i',
    toolId: 'system.echo',
    riskClassification: 'GREEN' as const,
    policyDecision: 'ALLOW' as const,
    approvalState: 'not_required' as const
  };
  const outcome = (correlationId: string, fp?: string, invocationId = 'i') =>
    ({
      ...base,
      invocationId,
      correlationId,
      executionState: 'succeeded',
      resultClassification: 'success',
      argumentsFingerprint: fp
    }) as const;

  it('reports an intent with no outcome as unresolved', () => {
    const audit = createAuditService();

    audit.recordIntent({ ...base, correlationId: 'c1', argumentsFingerprint: 'fp' });

    expect(checkIntentPairing(audit.events()).unresolvedIntents).toHaveLength(1);
  });

  it('reports an outcome with no intent once intents exist', () => {
    const audit = createAuditService();

    audit.recordIntent({ ...base, correlationId: 'c1', argumentsFingerprint: 'fp' });
    audit.record(outcome('c1', 'fp'));
    audit.record(outcome('c2', 'fp'));

    expect(checkIntentPairing(audit.events()).outcomesWithoutIntent).toHaveLength(1);
  });

  it('reports an outcome whose fingerprint or invocation differs from its intent', () => {
    const audit = createAuditService();

    audit.recordIntent({ ...base, correlationId: 'c1', argumentsFingerprint: 'fp' });
    audit.record(outcome('c1', 'other'));
    audit.recordIntent({ ...base, correlationId: 'c2', argumentsFingerprint: 'fp' });
    audit.record(outcome('c2', 'fp', 'different-invocation'));

    expect(checkIntentPairing(audit.events()).mismatchedOutcomes).toHaveLength(2);
  });

  it('reports a second intent for the same correlation id', () => {
    const audit = createAuditService();

    audit.recordIntent({ ...base, correlationId: 'c1', argumentsFingerprint: 'fp' });
    audit.recordIntent({ ...base, correlationId: 'c1', argumentsFingerprint: 'fp' });

    expect(checkIntentPairing(audit.events()).duplicateIntents).toHaveLength(1);
  });
});

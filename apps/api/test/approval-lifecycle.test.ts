import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolInvocation } from '@ultron/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type DatabaseConnection } from '../src/database.js';
import { fingerprintArguments } from '../src/tools/approval.js';
import { ApprovalError, createToolSystem } from '../src/tools/index.js';

/*
 * Service-level regression tests for the persistent approval lifecycle
 * (ADR-018): exactly-once execution, tamper resistance, expiry, restart.
 */

const READ: ToolInvocation = {
  invocationId: 'inv-1',
  toolId: 'file.read',
  arguments: { path: 'note.txt' }
};

async function errorCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApprovalError) {
      return error.code;
    }

    throw error;
  }

  return 'no_error';
}

describe('approval lifecycle', () => {
  let workspace: string;
  let connection: DatabaseConnection;
  const clock = { now: 5_000_000 };

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), 'ultron-life-'));
    writeFileSync(join(workspace, 'note.txt'), 'hello');
    connection = openDatabase(':memory:');
    clock.now = 5_000_000;
  });

  afterEach(() => {
    connection.close();
    rmSync(workspace, { recursive: true, force: true });
  });

  function system() {
    return createToolSystem(connection.db, workspace, {
      approvalTtlMs: 60_000,
      now: () => clock.now
    });
  }

  async function requestApproval(ts: ReturnType<typeof system>, invocation = READ) {
    await expect(ts.runner.run(invocation)).rejects.toMatchObject({ code: 'approval_required' });
  }

  it('a YELLOW invocation is stored when approval is required, not executed', async () => {
    const ts = system();

    await requestApproval(ts);

    expect(ts.approvals.get('inv-1')).toMatchObject({ status: 'pending', toolId: 'file.read' });
  });

  it('re-running the same unapproved invocation does not create a second row or run it', async () => {
    const ts = system();

    await requestApproval(ts);
    await requestApproval(ts);

    expect(ts.approvals.list()).toHaveLength(1);
  });

  it('approve executes exactly once through the runner and records executed', async () => {
    const ts = system();

    await requestApproval(ts);

    const response = await ts.approvals.approve('inv-1');

    expect(response.invocationStatus).toBe('executed');
    expect(response.toolResult?.data).toEqual({ content: 'hello' });
    expect(await errorCode(ts.approvals.approve('inv-1'))).toBe('invocation_not_pending');
  });

  it('concurrent approvals run the implementation once', async () => {
    const ts = system();

    await requestApproval(ts);

    const outcomes = await Promise.allSettled(
      Array.from({ length: 8 }, () => ts.approvals.approve('inv-1'))
    );

    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);

    const succeeded = ts.audit.events().filter((e) => e.executionState === 'succeeded');

    expect(succeeded).toHaveLength(1);
  });

  it('refuses unknown, mismatched-tool and mismatched-argument approvals without side effects', async () => {
    const ts = system();

    await requestApproval(ts);

    expect(await errorCode(ts.approvals.approve('ghost'))).toBe('unknown_invocation');
    expect(await errorCode(ts.approvals.approve('inv-1', { toolId: 'system.echo' }))).toBe(
      'invocation_mismatch'
    );
    expect(
      await errorCode(ts.approvals.approve('inv-1', { arguments: { path: 'other.txt' } }))
    ).toBe('invocation_mismatch');
    expect(ts.approvals.get('inv-1')?.status).toBe('pending');
    expect(ts.audit.approvalEvents()).toHaveLength(0);
  });

  it('accepts matching claims regardless of argument key order', async () => {
    const ts = system();
    const invocation = { ...READ, invocationId: 'inv-2', arguments: { path: 'note.txt', x: 1 } };

    await requestApproval(ts, invocation);

    const response = await ts.approvals.approve('inv-2', {
      toolId: 'file.read',
      arguments: { x: 1, path: 'note.txt' }
    });

    expect(response.invocationStatus).toBe('executed');
  });

  it('an expired invocation cannot be approved or rejected', async () => {
    const ts = system();

    await requestApproval(ts);
    clock.now += 60_000;

    expect(await errorCode(ts.approvals.approve('inv-1'))).toBe('invocation_expired');
    expect(() => ts.approvals.reject('inv-1')).toThrow(ApprovalError);
    expect(ts.approvals.get('inv-1')?.status).toBe('expired');
    expect(ts.audit.events().filter((e) => e.executionState === 'succeeded')).toHaveLength(0);
  });

  it('a rejected invocation cannot later be approved', async () => {
    const ts = system();

    await requestApproval(ts);

    expect(ts.approvals.reject('inv-1').invocationStatus).toBe('rejected');
    expect(await errorCode(ts.approvals.approve('inv-1'))).toBe('invocation_not_pending');
    expect(ts.audit.approvalEvents().map((e) => e.decision)).toEqual(['rejected']);
  });

  it('survives a restart: a pending invocation can be approved by a new tool system', async () => {
    const before = system();

    await requestApproval(before);

    const after = system();

    expect(after.approvals.list()).toHaveLength(1);
    expect((await after.approvals.approve('inv-1')).invocationStatus).toBe('executed');
  });

  it('an invocation executing at crash time becomes interrupted and is never re-run', async () => {
    const before = system();

    await requestApproval(before);
    before.pendingInvocations.claim('inv-1'); // process dies here

    const after = system();

    expect(after.approvals.recoverInterruptedOnStartup()).toBe(1);
    expect(after.approvals.get('inv-1')?.status).toBe('interrupted');
    expect(await errorCode(after.approvals.approve('inv-1'))).toBe('invocation_not_pending');
  });

  it('a tampered stored argument set is refused and abandoned, never executed', async () => {
    const ts = system();

    await requestApproval(ts);
    connection.db
      .prepare("UPDATE pending_invocations SET arguments_json = ? WHERE invocation_id = 'inv-1'")
      .run(JSON.stringify({ path: 'secret.txt' }));

    expect(await errorCode(ts.approvals.approve('inv-1'))).toBe('integrity_error');
    expect(ts.approvals.get('inv-1')?.status).toBe('failed');
    expect(ts.audit.events().filter((e) => e.executionState === 'succeeded')).toHaveLength(0);
  });

  it('a stored row for finance.transfer can never be approved', async () => {
    const ts = system();
    const now = clock.now;

    connection.db
      .prepare(
        `INSERT INTO pending_invocations (invocation_id, tool_id, arguments_json, arguments_fingerprint,
           status, created_at_ms, expires_at_ms) VALUES (?, ?, ?, ?, 'pending', ?, ?)`
      )
      .run('fin-1', 'finance.transfer', '{}', fingerprintArguments({}), now, now + 60_000);

    expect(await errorCode(ts.approvals.approve('fin-1'))).toBe('tool_blocked');
    expect(ts.approvals.get('fin-1')?.status).toBe('failed');
  });

  it('a failed run is recorded as failed and leaves no reusable grant', async () => {
    const ts = system();
    const missing = { ...READ, invocationId: 'inv-3', arguments: { path: 'missing.txt' } };

    await requestApproval(ts, missing);

    const response = await ts.approvals.approve('inv-3');

    expect(response.invocationStatus).toBe('failed');
    expect(response.toolResult?.success).toBe(false);
    expect(ts.permissions.isApproved(missing)).toBe(false);
    expect(await errorCode(ts.approvals.approve('inv-3'))).toBe('invocation_not_pending');
  });

  it('does not store invocations whose arguments are too large to hold', async () => {
    const ts = system();
    const huge = { ...READ, invocationId: 'inv-big', arguments: { path: 'x'.repeat(20_000) } };

    await expect(ts.runner.run(huge)).rejects.toMatchObject({ code: 'invalid_arguments' });
    expect(ts.approvals.get('inv-big')).toBeUndefined();
  });

  it('finance.transfer is blocked by the runner and never stored', async () => {
    const ts = system();

    await expect(
      ts.runner.run({
        invocationId: 'f',
        toolId: 'finance.transfer',
        arguments: { amount: 1, recipient: 'x' }
      })
    ).rejects.toMatchObject({ code: 'policy_blocked' });
    expect(ts.approvals.list()).toEqual([]);
  });

  it('GREEN tools still run without any approval', async () => {
    const ts = system();
    const result = await ts.runner.run({
      invocationId: 'g',
      toolId: 'system.echo',
      arguments: { message: 'hi' }
    });

    expect(result.success).toBe(true);
    expect(ts.approvals.list()).toEqual([]);
  });
});

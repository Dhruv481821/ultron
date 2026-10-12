import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolInvocation } from '@ultron/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type DatabaseConnection } from '../src/database.js';
import { ApprovalError, createToolSystem } from '../src/tools/index.js';
import { createEmergencyStopService } from '../src/tools/emergency-stop.js';
import { createToolRunner, ToolRunnerError } from '../src/tools/runner.js';

/*
 * Emergency stop (ADR-024): persistent state, fail-closed reads, the
 * generation boundary, and enforcement in the runner and approval service.
 */

const ECHO: ToolInvocation = {
  invocationId: 'echo-1',
  toolId: 'system.echo',
  arguments: { message: 'hi' }
};
const READ: ToolInvocation = {
  invocationId: 'read-1',
  toolId: 'file.read',
  arguments: { path: 'note.txt' }
};

async function runnerCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ToolRunnerError) {
      return error.code;
    }

    throw error;
  }

  return 'no_error';
}

describe('EmergencyStopService state', () => {
  let connection: DatabaseConnection;

  beforeEach(() => {
    connection = openDatabase(':memory:');
  });

  afterEach(() => {
    connection.close();
  });

  it('is RUNNING on a fresh database', () => {
    expect(createEmergencyStopService(connection.db).isStopped()).toBe(false);
  });

  it('stop() persists STOPPED and clear() persists RUNNING', () => {
    const stop = createEmergencyStopService(connection.db, { now: () => 1234 });

    expect(stop.stop()).toMatchObject({ kind: 'stop', previouslyStopped: false, atMs: 1234 });
    expect(stop.isStopped()).toBe(true);
    expect(createEmergencyStopService(connection.db).isStopped()).toBe(true);

    expect(stop.clear()).toMatchObject({ kind: 'clear', previouslyStopped: true });
    expect(stop.isStopped()).toBe(false);
    expect(createEmergencyStopService(connection.db).isStopped()).toBe(false);
  });

  it('stop() and clear() are idempotent and keep a single state row', () => {
    const stop = createEmergencyStopService(connection.db);

    stop.stop();
    stop.stop();
    stop.clear();
    stop.clear();

    const rows = connection.db.prepare('SELECT * FROM emergency_stop_state').all();

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 1, state: 'running', version: 4 });
  });

  it('the schema admits only one row and two states', () => {
    expect(() =>
      connection.db.exec(
        "INSERT INTO emergency_stop_state (id, state, changed_at_ms, version) VALUES (2, 'running', 0, 0)"
      )
    ).toThrow();
    expect(() => connection.db.exec("UPDATE emergency_stop_state SET state = 'paused'")).toThrow();
  });

  it('fails closed when the row is missing, malformed or unreadable', () => {
    const stop = createEmergencyStopService(connection.db);

    connection.db.exec('PRAGMA ignore_check_constraints = ON');
    connection.db.exec("UPDATE emergency_stop_state SET state = 'bogus'");
    expect(stop.isStopped()).toBe(true);

    connection.db.exec("UPDATE emergency_stop_state SET state = 'running', version = -3");
    expect(stop.isStopped()).toBe(true);

    connection.db.exec('DELETE FROM emergency_stop_state');
    expect(stop.isStopped()).toBe(true);

    connection.db.exec('DROP TABLE emergency_stop_state');
    expect(stop.isStopped()).toBe(true);
  });

  it('clear() recovers a missing row to RUNNING explicitly', () => {
    const stop = createEmergencyStopService(connection.db);

    connection.db.exec('DELETE FROM emergency_stop_state');
    expect(stop.isStopped()).toBe(true);

    stop.clear();
    expect(stop.isStopped()).toBe(false);
  });

  it('the generation is monotonic and the signal is aborted by stop()', () => {
    const stop = createEmergencyStopService(connection.db);
    const first = stop.signal;

    expect(stop.generation).toBe(0);
    expect(first.aborted).toBe(false);

    stop.stop();
    expect(stop.generation).toBe(1);
    expect(first.aborted).toBe(true);

    stop.clear();
    expect(stop.generation).toBe(1);
    expect(stop.signal.aborted).toBe(false);
    expect(stop.signal).not.toBe(first);

    stop.stop();
    expect(stop.generation).toBe(2);
  });

  it('a stop that cannot be persisted still stops this process, until a clear is persisted', () => {
    const stop = createEmergencyStopService(connection.db);
    const signal = stop.signal;

    connection.db.exec(
      "CREATE TRIGGER fail_write BEFORE UPDATE ON emergency_stop_state BEGIN SELECT RAISE(ABORT, 'no'); END"
    );

    expect(() => stop.stop()).toThrow();
    expect(signal.aborted).toBe(true);
    expect(stop.generation).toBe(1);
    expect(stop.isStopped()).toBe(true);

    connection.db.exec('DROP TRIGGER fail_write');
    stop.clear();
    expect(stop.isStopped()).toBe(false);
  });

  it('announces transitions and isolates failing listeners', () => {
    const stop = createEmergencyStopService(connection.db);
    const seen: string[] = [];

    stop.onTransition(() => {
      throw new Error('observer failure');
    });
    const unsubscribe = stop.onTransition((transition) => seen.push(transition.kind));

    expect(() => stop.stop()).not.toThrow();
    expect(stop.isStopped()).toBe(true);
    stop.clear();
    unsubscribe();
    stop.stop();

    expect(seen).toEqual(['stop', 'clear']);
  });
});

describe('emergency stop enforcement', () => {
  let workspace: string;
  let connection: DatabaseConnection;

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), 'ultron-stop-'));
    writeFileSync(join(workspace, 'note.txt'), 'hello');
    connection = openDatabase(':memory:');
  });

  afterEach(() => {
    connection.close();
    rmSync(workspace, { recursive: true, force: true });
  });

  const system = () => createToolSystem(connection.db, workspace);

  it('behaves as before while RUNNING', async () => {
    const ts = system();

    await expect(ts.runner.run(ECHO)).resolves.toMatchObject({ success: true });
  });

  it('denies a GREEN tool while STOPPED without calling the implementation', async () => {
    const ts = system();
    const implementation = vi.fn(async () => ({ ok: true }));

    ts.runner.registerImplementation('system.echo', implementation);
    ts.emergencyStop.stop();

    expect(await runnerCode(ts.runner.run(ECHO))).toBe('emergency_stopped');
    expect(implementation).not.toHaveBeenCalled();
    expect(ts.audit.events().at(-1)).toMatchObject({
      executionState: 'blocked',
      resultClassification: 'blocked'
    });

    ts.emergencyStop.clear();
    await expect(ts.runner.run({ ...ECHO, invocationId: 'echo-2' })).resolves.toMatchObject({
      success: true
    });
  });

  it('does not queue a new approval while STOPPED', async () => {
    const ts = system();

    ts.emergencyStop.stop();

    expect(await runnerCode(ts.runner.run(READ))).toBe('emergency_stopped');
    expect(ts.approvals.list()).toHaveLength(0);
  });

  it('does not claim or execute a pending approval while STOPPED', async () => {
    const ts = system();

    expect(await runnerCode(ts.runner.run(READ))).toBe('approval_required');
    ts.emergencyStop.stop();

    await expect(ts.approvals.approve('read-1')).rejects.toMatchObject({
      code: 'emergency_stopped'
    });
    expect(ts.approvals.get('read-1')?.status).toBe('pending');

    // Rejecting executes nothing and stays possible.
    expect(ts.approvals.reject('read-1')).toMatchObject({ invocationStatus: 'rejected' });
  });

  it('a pending approval can be approved once the stop is cleared', async () => {
    const ts = system();

    await runnerCode(ts.runner.run(READ));
    ts.emergencyStop.stop();
    await expect(ts.approvals.approve('read-1')).rejects.toBeInstanceOf(ApprovalError);

    ts.emergencyStop.clear();

    await expect(ts.approvals.approve('read-1')).resolves.toMatchObject({
      invocationStatus: 'executed'
    });
  });

  it('a stop after the claim closes the row as failed and grants nothing', async () => {
    const ts = system();

    await runnerCode(ts.runner.run(READ));

    const claim = ts.pendingInvocations.claim.bind(ts.pendingInvocations);

    vi.spyOn(ts.pendingInvocations, 'claim').mockImplementation((id) => {
      const result = claim(id);

      ts.emergencyStop.stop();

      return result;
    });

    await expect(ts.approvals.approve('read-1')).rejects.toMatchObject({
      code: 'emergency_stopped',
      status: 'failed'
    });
    expect(ts.approvals.get('read-1')?.status).toBe('failed');
    expect(ts.permissions.isApproved(READ)).toBe(false);
    expect(ts.audit.approvalEvents().some((event) => event.decision === 'granted')).toBe(false);
  });

  it('an approval granted before a stop cannot be spent after stop and clear', async () => {
    const ts = system();
    const epoch = ts.emergencyStop.generation;

    ts.permissions.grant(READ);
    ts.emergencyStop.stop();
    ts.emergencyStop.clear();

    expect(await runnerCode(ts.runner.run(READ, { authorizationEpoch: epoch }))).toBe(
      'emergency_stopped'
    );
  });

  it('a run whose generation changes mid-way fails closed at the intent boundary', async () => {
    const ts = system();
    const implementation = vi.fn(async () => ({ ok: true }));
    const stopDuringIntent = {
      ...ts.audit,
      recordIntent: (entry: Parameters<typeof ts.audit.recordIntent>[0]) => {
        const intent = ts.audit.recordIntent(entry);

        ts.emergencyStop.stop();

        return intent;
      }
    };
    const runner = createToolRunner(
      ts.registry,
      ts.policy,
      ts.permissions,
      ts.capabilityTokens,
      stopDuringIntent,
      ts.pendingInvocations,
      ts.emergencyStop
    );

    runner.registerImplementation('system.echo', implementation);

    await expect(runner.run(ECHO)).resolves.toMatchObject({
      success: false,
      errorCode: 'emergency_stopped'
    });
    expect(implementation).not.toHaveBeenCalled();
    expect(ts.audit.events().map((event) => event.executionState)).toEqual([
      'intended',
      'cancelled'
    ]);
  });

  it('aborts a running cooperative tool when stopped', async () => {
    const ts = system();

    ts.runner.registerImplementation(
      'system.echo',
      (_args, context) =>
        new Promise<Record<string, unknown>>((_resolve, reject) => {
          context.signal.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        })
    );

    const running = ts.runner.run(ECHO);

    ts.emergencyStop.stop();

    await expect(running).resolves.toMatchObject({
      success: false,
      errorCode: 'emergency_stopped'
    });
    expect(ts.audit.events().at(-1)).toMatchObject({ executionState: 'cancelled' });
  });

  it('STOPPED survives a restart and is not cleared on startup', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ultron-stop-db-'));
    const path = join(dir, 'ultron.db');

    try {
      const first = openDatabase(path);

      createToolSystem(first.db, workspace).emergencyStop.stop();
      first.close();

      const second = openDatabase(path);
      const restarted = createToolSystem(second.db, workspace);

      expect(restarted.emergencyStop.isStopped()).toBe(true);
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a stopped system with an unreadable state denies execution', async () => {
    const ts = system();

    connection.db.exec('DROP TABLE emergency_stop_state');

    expect(await runnerCode(ts.runner.run(ECHO))).toBe('emergency_stopped');
  });
});

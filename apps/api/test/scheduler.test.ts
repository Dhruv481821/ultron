import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/database.js';
import { createToolSystem } from '../src/tools/index.js';
import { PlanExecutionEngine } from '../src/orchestrator/planner.js';
import { RoutineManager } from '../src/orchestrator/routines.js';
import { RoutineScheduler } from '../src/orchestrator/scheduler.js';
import { MockEmailProvider } from '../src/tools/email.js';
import { MockCalendarProvider } from '../src/tools/calendar.js';

describe('Phase 12: Proactive Scheduled Routines & Automation Engine (ADR-035)', () => {
  function setup() {
    const connection = openDatabase(':memory:');
    const toolSystem = createToolSystem(connection.db, process.cwd(), {
      emailProvider: new MockEmailProvider(),
      calendarProvider: new MockCalendarProvider()
    });
    const planEngine = new PlanExecutionEngine(toolSystem);
    const routineManager = new RoutineManager();
    const scheduler = new RoutineScheduler(
      connection.db,
      routineManager,
      planEngine,
      toolSystem.emergencyStop
    );
    return { connection, toolSystem, planEngine, routineManager, scheduler };
  }

  it('creates, lists, updates, and deletes scheduled routines', () => {
    const { scheduler } = setup();

    const created = scheduler.create({
      routineId: 'routine-workspace-healthcheck',
      name: 'Hourly Health Audit',
      scheduleCron: 'every 60m',
      parameters: {}
    });

    expect(created.id).toMatch(/^sched-/);
    expect(created.name).toBe('Hourly Health Audit');
    expect(created.enabled).toBe(true);
    expect(created.nextRunAt).toBeDefined();

    const list = scheduler.list();
    expect(list).toHaveLength(1);
    expect(list[0]?.id).toBe(created.id);

    const updated = scheduler.update(created.id, {
      enabled: false,
      scheduleCron: 'every 120m'
    });
    expect(updated?.enabled).toBe(false);
    expect(updated?.scheduleCron).toBe('every 120m');

    const deleted = scheduler.delete(created.id);
    expect(deleted).toBe(true);
    expect(scheduler.list()).toHaveLength(0);
  });

  it('computes next run time properly for intervals and daily crons', () => {
    const { scheduler } = setup();
    const baseDate = new Date('2026-11-04T12:00:00.000Z');

    // 15 minutes interval
    const in15m = new Date(scheduler.computeNextRunAt('every 15m', baseDate));
    expect(in15m.getTime()).toBe(baseDate.getTime() + 15 * 60 * 1000);

    // 2 hours interval
    const in2h = new Date(scheduler.computeNextRunAt('every 2h', baseDate));
    expect(in2h.getTime()).toBe(baseDate.getTime() + 2 * 60 * 60 * 1000);

    // Cron "30 14 * * *" (14:30 UTC today)
    const cronToday = new Date(scheduler.computeNextRunAt('30 14 * * *', baseDate));
    expect(cronToday.toISOString()).toBe('2026-11-04T14:30:00.000Z');

    // Cron "0 8 * * *" (08:00 UTC tomorrow because 12:00 has already passed)
    const cronTomorrow = new Date(scheduler.computeNextRunAt('0 8 * * *', baseDate));
    expect(cronTomorrow.toISOString()).toBe(
      '2026-11-04T08:00:00.000Z' < baseDate.toISOString()
        ? '2026-11-05T08:00:00.000Z'
        : '2026-11-04T08:00:00.000Z'
    );
  });

  it('executes scheduled healthcheck routine and updates last run record', async () => {
    const { scheduler } = setup();

    const created = scheduler.create({
      routineId: 'routine-workspace-healthcheck',
      scheduleCron: 'every 30m'
    });

    const report = await scheduler.executeScheduledRoutine(created.id);
    expect(report.status).toBe('completed');
    expect(report.steps).toHaveLength(3);

    const updated = scheduler.get(created.id);
    expect(updated?.lastRunAt).toBeDefined();
    expect(updated?.lastRunStatus).toBe('completed');
  });

  it('pauses scheduled routine when steps encounter YELLOW policy gates', async () => {
    const { scheduler } = setup();

    // Morning briefing routine has calendar.list which is YELLOW
    const created = scheduler.create({
      routineId: 'routine-morning-briefing',
      scheduleCron: '0 8 * * *'
    });

    const report = await scheduler.executeScheduledRoutine(created.id);
    expect(report.status).toBe('paused_for_approval');

    const updated = scheduler.get(created.id);
    expect(updated?.lastRunStatus).toBe('paused_for_approval');
  });

  it('fails closed when emergency stop is active', async () => {
    const { scheduler, toolSystem } = setup();

    const created = scheduler.create({
      routineId: 'routine-workspace-healthcheck',
      scheduleCron: 'every 10m'
    });

    // Engage emergency stop
    toolSystem.emergencyStop.stop();

    await expect(scheduler.executeScheduledRoutine(created.id)).rejects.toThrow(
      /Emergency stop is active/i
    );

    // tick() also ignores schedules when stopped
    const dispatched = await scheduler.tick();
    expect(dispatched).toBe(0);
  });

  it('tick() executes due schedules and advances nextRunAt', async () => {
    const { scheduler, connection } = setup();

    const created = scheduler.create({
      routineId: 'routine-workspace-healthcheck',
      scheduleCron: 'every 60m'
    });

    // Artificially backdate next_run_at to past
    const pastTime = new Date(Date.now() - 60_000).toISOString();
    connection.db
      .prepare('UPDATE scheduled_routines SET next_run_at = ? WHERE id = ?')
      .run(pastTime, created.id);

    const count = await scheduler.tick();
    expect(count).toBe(1);

    const afterTick = scheduler.get(created.id);
    expect(afterTick?.lastRunStatus).toBe('completed');
    expect(new Date(afterTick!.nextRunAt!).getTime()).toBeGreaterThan(Date.now());
  });
});

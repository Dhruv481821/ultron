import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  CreateScheduledRoutineRequest,
  PlanExecutionReportV1,
  ScheduledRoutineV1,
  UpdateScheduledRoutineRequest
} from '@ultron/contracts';
import type { EmergencyStopService } from '../tools/emergency-stop.js';
import type { PlanExecutionEngine } from './planner.js';
import type { RoutineManager } from './routines.js';

interface ScheduledRoutineRow {
  id: string;
  routine_id: string;
  name: string;
  schedule_cron: string;
  parameters_json: string;
  enabled: number;
  last_run_at: string | null;
  next_run_at: string | null;
  last_run_status: 'completed' | 'paused_for_approval' | 'failed' | null;
  created_at: string;
}

export class RoutineScheduler {
  private timer: NodeJS.Timeout | null = null;
  private isTicking = false;

  constructor(
    private readonly db: DatabaseSync,
    private readonly routineManager: RoutineManager,
    private readonly planEngine: PlanExecutionEngine,
    private readonly emergencyStopService?: EmergencyStopService
  ) {}

  public list(): ScheduledRoutineV1[] {
    const rows = this.db
      .prepare('SELECT * FROM scheduled_routines ORDER BY created_at DESC')
      .all() as unknown as ScheduledRoutineRow[];
    return rows.map((r) => this.mapRow(r));
  }

  public get(id: string): ScheduledRoutineV1 | null {
    const row = this.db
      .prepare('SELECT * FROM scheduled_routines WHERE id = ?')
      .get(id) as unknown as ScheduledRoutineRow | undefined;
    return row ? this.mapRow(row) : null;
  }

  public create(req: CreateScheduledRoutineRequest): ScheduledRoutineV1 {
    const routine = this.routineManager.get(req.routineId);
    if (!routine) {
      throw new Error(`Routine '${req.routineId}' does not exist.`);
    }

    const id = `sched-${randomUUID()}`;
    const name = req.name?.trim() || `${routine.name} (Scheduled)`;
    const scheduleCron = req.scheduleCron.trim();
    const parameters = req.parameters ?? {};
    const enabled = req.enabled !== false ? 1 : 0;
    const now = new Date();
    const createdAt = now.toISOString();
    const nextRunAt = this.computeNextRunAt(scheduleCron, now);

    this.db
      .prepare(
        `
        INSERT INTO scheduled_routines (
          id, routine_id, name, schedule_cron, parameters_json,
          enabled, last_run_at, next_run_at, last_run_status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?)
      `
      )
      .run(
        id,
        req.routineId,
        name,
        scheduleCron,
        JSON.stringify(parameters),
        enabled,
        nextRunAt,
        createdAt
      );

    return {
      id,
      routineId: req.routineId,
      name,
      scheduleCron,
      parameters,
      enabled: enabled === 1,
      lastRunAt: null,
      nextRunAt,
      lastRunStatus: null,
      createdAt
    };
  }

  public update(id: string, req: UpdateScheduledRoutineRequest): ScheduledRoutineV1 | null {
    const existing = this.get(id);
    if (!existing) return null;

    const name = req.name !== undefined ? req.name.trim() : existing.name;
    const scheduleCron =
      req.scheduleCron !== undefined ? req.scheduleCron.trim() : existing.scheduleCron;
    const parameters = req.parameters !== undefined ? req.parameters : existing.parameters;
    const enabled = req.enabled !== undefined ? (req.enabled ? 1 : 0) : existing.enabled ? 1 : 0;
    const nextRunAt = this.computeNextRunAt(scheduleCron, new Date());

    this.db
      .prepare(
        `
        UPDATE scheduled_routines
        SET name = ?, schedule_cron = ?, parameters_json = ?, enabled = ?, next_run_at = ?
        WHERE id = ?
      `
      )
      .run(name, scheduleCron, JSON.stringify(parameters), enabled, nextRunAt, id);

    return this.get(id);
  }

  public delete(id: string): boolean {
    const result = this.db.prepare('DELETE FROM scheduled_routines WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  public computeNextRunAt(scheduleCron: string, fromDate = new Date()): string {
    const fromTime = fromDate.getTime();
    const trimmed = scheduleCron.trim().toLowerCase();

    // 1. Check interval format: "every Xm" / "every Xh" / "every Xd"
    const intervalMatch =
      /^every\s+(\d+)\s*(m|min|minute|minutes|h|hr|hour|hours|d|day|days)?$/i.exec(trimmed);
    if (intervalMatch) {
      const amount = parseInt(intervalMatch[1] || '60', 10);
      const unit = (intervalMatch[2] || 'm').toLowerCase();
      let millis = amount * 60 * 1000;
      if (unit.startsWith('h')) millis = amount * 60 * 60 * 1000;
      if (unit.startsWith('d')) millis = amount * 24 * 60 * 60 * 1000;
      return new Date(fromTime + Math.max(10_000, millis)).toISOString();
    }

    // 2. Simple standard cron: "minute hour * * *"
    const cronParts = trimmed.split(/\s+/);
    if (cronParts.length === 5 && !isNaN(Number(cronParts[0])) && !isNaN(Number(cronParts[1]))) {
      const targetMin = parseInt(cronParts[0]!, 10);
      const targetHour = parseInt(cronParts[1]!, 10);
      const nextDate = new Date(fromDate);
      nextDate.setUTCMinutes(targetMin, 0, 0);
      nextDate.setUTCHours(targetHour);
      if (nextDate.getTime() <= fromTime) {
        nextDate.setUTCDate(nextDate.getUTCDate() + 1);
      }
      return nextDate.toISOString();
    }

    // Default fallback: 1 hour from now
    return new Date(fromTime + 3600_000).toISOString();
  }

  public async executeScheduledRoutine(id: string): Promise<PlanExecutionReportV1> {
    const item = this.get(id);
    if (!item) {
      throw new Error(`Scheduled routine '${id}' not found.`);
    }

    if (this.emergencyStopService) {
      if (this.emergencyStopService.isStopped()) {
        throw new Error('Scheduled routine dispatch prohibited: Emergency stop is active.');
      }
    }

    const now = new Date();
    const nextRunAt = this.computeNextRunAt(item.scheduleCron, now);

    try {
      const report = await this.routineManager.executeRoutine(
        item.routineId,
        item.parameters,
        this.planEngine
      );

      this.db
        .prepare(
          `
          UPDATE scheduled_routines
          SET last_run_at = ?, last_run_status = ?, next_run_at = ?
          WHERE id = ?
        `
        )
        .run(now.toISOString(), report.status, nextRunAt, id);

      return report;
    } catch (err) {
      this.db
        .prepare(
          `
          UPDATE scheduled_routines
          SET last_run_at = ?, last_run_status = 'failed', next_run_at = ?
          WHERE id = ?
        `
        )
        .run(now.toISOString(), nextRunAt, id);
      throw err;
    }
  }

  public async tick(): Promise<number> {
    if (this.isTicking) return 0;
    this.isTicking = true;

    try {
      if (this.emergencyStopService) {
        if (this.emergencyStopService.isStopped()) return 0;
      }

      const nowIso = new Date().toISOString();
      const dueRows = this.db
        .prepare(
          `
          SELECT * FROM scheduled_routines
          WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?
        `
        )
        .all(nowIso) as unknown as ScheduledRoutineRow[];

      let count = 0;
      for (const row of dueRows) {
        try {
          await this.executeScheduledRoutine(row.id);
          count++;
        } catch {
          // Failure is recorded on row, continue to next
        }
      }
      return count;
    } finally {
      this.isTicking = false;
    }
  }

  public start(intervalMs = 15_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, intervalMs);
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private mapRow(r: ScheduledRoutineRow): ScheduledRoutineV1 {
    let parameters: Record<string, string> = {};
    try {
      parameters = JSON.parse(r.parameters_json);
    } catch {
      parameters = {};
    }

    return {
      id: r.id,
      routineId: r.routine_id,
      name: r.name,
      scheduleCron: r.schedule_cron,
      parameters,
      enabled: r.enabled === 1,
      lastRunAt: r.last_run_at,
      nextRunAt: r.next_run_at,
      lastRunStatus: r.last_run_status,
      createdAt: r.created_at
    };
  }
}

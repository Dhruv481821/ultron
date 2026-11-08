import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { UntrustedWebContentV1 } from '@ultron/contracts';
import type { AuditService } from '../tools/audit.js';
import type { BrowserIpcRequest } from './protocol.js';
import { decodeResponseFrame, encodeRequestFrame } from './protocol.js';
import type { DockerExecutor } from './executor.js';

export const MAX_CONCURRENT_SESSIONS = 5; // D7, OP-5
export const MAX_INVOCATIONS_PER_HOUR = 100; // D7, OP-5
export const DEFAULT_RENDER_TIMEOUT_MS = 8_000; // 8s render budget (OP-2)

export type BrowserSupervisorState = 'READY' | 'POISONED' | 'UNAVAILABLE';

export interface AdmissionSuccess {
  admitted: true;
  sessionId: string;
}

export interface AdmissionRefusal {
  admitted: false;
  code: 'browser_poisoned' | 'capacity' | 'rate_limited' | 'admission_unavailable';
  message: string;
}

export type AdmissionResult = AdmissionSuccess | AdmissionRefusal;

export interface RenderOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface RenderSuccess {
  ok: true;
  envelope: UntrustedWebContentV1;
}

export interface RenderFailure {
  ok: false;
  code:
    | 'timed_out'
    | 'cancelled'
    | 'execution_failed'
    | 'ipc_failure'
    | 'browser_poisoned'
    | 'render_failed';
  message: string;
}

export type RenderOutcome = RenderSuccess | RenderFailure;

export interface BrowserSupervisorDependencies {
  database: DatabaseSync;
  docker: DockerExecutor;
  audit?: AuditService | undefined;
  imageTag?: string | undefined;
}

/**
 * BrowserSupervisor (Phase 5b Milestone M6, ADR-029).
 *
 * Implements:
 * - Persistent POISONED state across restarts in SQLite (OP-3).
 * - Atomic admission tracking with 5 concurrent slots & 100/hr rate limit (OP-5).
 * - Narrow IPC framing over stdin/stdout with 8s deadline & hard kill (OP-2).
 * - Automatic startup reconciliation sweeping orphaned containers (OP-11).
 * - Operator-only poison clearing with audit durability.
 */
export class BrowserSupervisor {
  private readonly db: DatabaseSync;
  private readonly docker: DockerExecutor;
  private readonly audit?: AuditService | undefined;
  private readonly imageTag: string;

  constructor(deps: BrowserSupervisorDependencies) {
    this.db = deps.database;
    this.docker = deps.docker;
    this.audit = deps.audit;
    this.imageTag = deps.imageTag ?? 'ultron-browser-renderer:latest';
  }

  /**
   * Reads persistent supervisor state from SQLite.
   */
  getState(): BrowserSupervisorState {
    const row = this.db.prepare('SELECT state FROM browser_supervisor_state WHERE id = 1').get() as
      { state: string } | undefined;

    return (row?.state as BrowserSupervisorState) ?? 'READY';
  }

  isPoisoned(): boolean {
    return this.getState() === 'POISONED';
  }

  /**
   * Sets supervisor state to persistent POISONED mode.
   */
  setPoisoned(reason: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE browser_supervisor_state
         SET state = 'POISONED', poison_reason = ?, poisoned_at = ?, updated_at = ?
         WHERE id = 1`
      )
      .run(reason, now, now);

    this.audit?.record({
      invocationId: 'supervisor',
      toolId: 'browser.supervisor',
      riskClassification: 'BLOCKED',
      policyDecision: 'BLOCK',
      approvalState: 'not_required',
      executionState: 'blocked',
      resultClassification: 'blocked',
      correlationId: `poison-${now}`,
      origin: null,
      originWithheld: 0,
      detailCode: 'poisoned'
    });
  }

  /**
   * Atomic Admission Check & Slot Allocation (D7, OP-5).
   * Enforces 5 active concurrent sessions and 100 invocations per rolling 60 minutes.
   */
  async admit(invocationId: string, nowMs = Date.now()): Promise<AdmissionResult> {
    if (this.isPoisoned()) {
      return {
        admitted: false,
        code: 'browser_poisoned',
        message: 'Supervisor is in persistent POISONED state; admissions refused.'
      };
    }

    // Check daemon availability
    const available = await this.docker.isAvailable();
    if (!available) {
      return {
        admitted: false,
        code: 'admission_unavailable',
        message: 'Sandbox container environment is unavailable.'
      };
    }

    // 1. Clock skew check (fail-closed if clock moved backwards)
    const clockRow = this.db
      .prepare('SELECT MAX(admitted_at_ms) AS max_admitted FROM browser_admissions')
      .get() as { max_admitted: number | null } | undefined;

    if (clockRow?.max_admitted && nowMs < clockRow.max_admitted - 1000) {
      return {
        admitted: false,
        code: 'admission_unavailable',
        message: 'System clock moving backwards detected; admission refused.'
      };
    }

    // 2. Active concurrency slot check (max 5)
    const activeRow = this.db
      .prepare("SELECT COUNT(*) AS active_count FROM browser_admissions WHERE status = 'active'")
      .get() as { active_count: number } | undefined;

    if ((activeRow?.active_count ?? 0) >= MAX_CONCURRENT_SESSIONS) {
      return {
        admitted: false,
        code: 'capacity',
        message: `Maximum concurrent sessions limit (${MAX_CONCURRENT_SESSIONS}) reached.`
      };
    }

    // 3. Rolling 60-minute rate limit check (max 100)
    const oneHourAgo = nowMs - 60 * 60 * 1000;
    const rollingRow = this.db
      .prepare('SELECT COUNT(*) AS hourly_count FROM browser_admissions WHERE admitted_at_ms >= ?')
      .get(oneHourAgo) as { hourly_count: number } | undefined;

    if ((rollingRow?.hourly_count ?? 0) >= MAX_INVOCATIONS_PER_HOUR) {
      return {
        admitted: false,
        code: 'rate_limited',
        message: `Maximum hourly invocations limit (${MAX_INVOCATIONS_PER_HOUR}/hr) reached.`
      };
    }

    // 4. Reserve admission slot
    const sessionId = randomUUID();
    this.db
      .prepare(
        `INSERT INTO browser_admissions (session_id, invocation_id, admitted_at_ms, status)
         VALUES (?, ?, ?, 'active')`
      )
      .run(sessionId, invocationId, nowMs);

    return { admitted: true, sessionId };
  }

  /**
   * Release session slot after confirmed container termination.
   */
  releaseSlot(sessionId: string, status: 'released' | 'abandoned' = 'released'): void {
    const nowMs = Date.now();
    this.db
      .prepare(
        `UPDATE browser_admissions
         SET status = ?, released_at_ms = ?
         WHERE session_id = ?`
      )
      .run(status, nowMs, sessionId);
  }

  /**
   * Spawns sandboxed renderer container and manages the stdin/stdout IPC framing lifecycle.
   */
  async render(
    sessionId: string,
    request: BrowserIpcRequest,
    options: RenderOptions = {}
  ): Promise<RenderOutcome> {
    if (this.isPoisoned()) {
      this.releaseSlot(sessionId, 'abandoned');
      return {
        ok: false,
        code: 'browser_poisoned',
        message: 'Supervisor is POISONED; execution refused.'
      };
    }

    const timeoutMs = options.timeoutMs ?? DEFAULT_RENDER_TIMEOUT_MS;
    const containerName = `ultron-browser-${sessionId}`;

    let stdinFrame: Buffer;
    try {
      stdinFrame = encodeRequestFrame(request);
    } catch (err: any) {
      this.releaseSlot(sessionId, 'abandoned');
      return {
        ok: false,
        code: 'render_failed',
        message: `Failed to encode request frame: ${err.message}`
      };
    }

    const runResult = await this.docker.run({
      sessionId,
      imageTag: this.imageTag,
      stdinData: stdinFrame,
      timeoutMs,
      signal: options.signal
    });

    // 1. Handle Timeout
    if (runResult.timedOut) {
      const killed = await this.docker.kill(containerName);
      if (!killed) {
        this.setPoisoned(`Failed to confirm container kill on timeout: ${containerName}`);
      }
      this.releaseSlot(sessionId, 'abandoned');
      return { ok: false, code: 'timed_out', message: 'Container rendering timed out (8s).' };
    }

    // 2. Handle Cancellation / Abort
    if (runResult.killed || options.signal?.aborted) {
      const killed = await this.docker.kill(containerName);
      if (!killed) {
        this.setPoisoned(`Failed to confirm container kill on abort: ${containerName}`);
      }
      this.releaseSlot(sessionId, 'abandoned');
      return { ok: false, code: 'cancelled', message: 'Container rendering was cancelled.' };
    }

    // 3. Handle Process Crash / Non-zero Exit Code
    if (runResult.exitCode !== 0) {
      this.releaseSlot(sessionId, 'abandoned');
      return {
        ok: false,
        code: 'execution_failed',
        message: `Container exited with code ${runResult.exitCode}: ${runResult.stderr}`
      };
    }

    // 4. Decode Response Frame (enforces 128 KiB limit and schema validation)
    try {
      const envelope = decodeResponseFrame(runResult.stdout);
      this.releaseSlot(sessionId, 'released');
      return { ok: true, envelope };
    } catch (err: any) {
      // IPC frame failure escalates to POISONED (OP-3, Section 12)
      await this.docker.kill(containerName);
      this.setPoisoned(`IPC protocol violation from container: ${err.message}`);
      this.releaseSlot(sessionId, 'abandoned');
      return {
        ok: false,
        code: 'ipc_failure',
        message: `Container IPC failure: ${err.message}`
      };
    }
  }

  /**
   * Startup Reconciliation (Section 12.1, OP-11).
   * Sweeps orphaned ultron.browser containers and abandons unreleased sessions.
   */
  async reconcileStartup(): Promise<{ orphansFound: number; poisoned: boolean }> {
    const running = await this.docker.listContainers('ultron.browser=1');

    if (running.length > 0) {
      for (const container of running) {
        await this.docker.kill(container.name || container.id);
      }

      this.setPoisoned(`Found ${running.length} orphaned browser containers on startup.`);

      this.audit?.record({
        invocationId: 'startup-reconciler',
        toolId: 'browser.supervisor',
        riskClassification: 'BLOCKED',
        policyDecision: 'BLOCK',
        approvalState: 'not_required',
        executionState: 'interrupted',
        resultClassification: 'interrupted',
        correlationId: `orphan-${Date.now()}`,
        origin: null,
        originWithheld: 0,
        detailCode: 'orphan_found'
      });

      return { orphansFound: running.length, poisoned: true };
    }

    // Mark previous active sessions as abandoned
    this.db
      .prepare("UPDATE browser_admissions SET status = 'abandoned' WHERE status = 'active'")
      .run();

    return { orphansFound: 0, poisoned: this.isPoisoned() };
  }

  /**
   * Trusted-Operator Poison Clearing (OP-3).
   * Confirms zero active containers before lifting persistent POISONED state.
   */
  async clearPoison(operatorNote: string): Promise<{ success: boolean; message: string }> {
    const running = await this.docker.listContainers('ultron.browser=1');
    if (running.length > 0) {
      return {
        success: false,
        message: `Cannot clear poison: ${running.length} containers still active.`
      };
    }

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE browser_supervisor_state
         SET state = 'READY', poison_reason = NULL, poisoned_at = NULL, updated_at = ?
         WHERE id = 1`
      )
      .run(now);

    this.audit?.record({
      invocationId: 'operator',
      toolId: 'browser.supervisor',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: `clear-${now}`,
      origin: null,
      originWithheld: 0,
      detailCode: 'poison_cleared'
    });

    return {
      success: true,
      message: `Supervisor poison state cleared by operator. Note: ${operatorNote}`
    };
  }
}

import type { DatabaseSync } from 'node:sqlite';

/**
 * Emergency stop (ADR-024): one persistent, application-wide STOPPED/RUNNING
 * state that gates every tool execution.
 *
 * SECURITY MODEL:
 * - The state lives in its own table (emergency_stop_state), never in
 *   pending_invocations or the audit chain tables. A fresh database is
 *   RUNNING. STOPPED survives a restart and is never cleared automatically;
 *   only clear() persists RUNNING.
 * - Fail closed: if the state cannot be read, the row is missing, or its
 *   contents are malformed, isStopped() is true.
 * - `generation` is a monotonic in-process epoch bumped by every stop().
 *   Anything that authorised an execution at generation N is void once the
 *   generation is not N, so an approval granted before a stop cannot be
 *   spent after it, even if the stop was cleared again in between.
 * - stop() aborts `signal`, which the runner combines with its own timeout and
 *   caller signals. This is COOPERATIVE cancellation only: a tool
 *   implementation that ignores its AbortSignal keeps running (see
 *   ToolExecutionContext). A stop observed only through the database (another
 *   process wrote it) blocks new executions but cannot abort ones already
 *   running in this process.
 * - Transitions are announced to listeners so a later change can record
 *   stop/clear in the audit trail. Nothing is written to the audit chain here:
 *   the existing tool/approval event contracts cannot represent these events.
 */

export type EmergencyStopTransitionKind = 'stop' | 'clear';

/** Announced after a stop() or clear() has been persisted. Carries no secrets. */
export interface EmergencyStopTransition {
  kind: EmergencyStopTransitionKind;
  /** Whether the persisted state was STOPPED immediately before this call. */
  previouslyStopped: boolean;
  /** The in-process generation after this transition. */
  generation: number;
  /** Epoch milliseconds at which the transition was persisted. */
  atMs: number;
}

export interface EmergencyStopService {
  /** The persisted state; true on any doubt (unreadable, missing, malformed). */
  isStopped(): boolean;

  /** Persist STOPPED, bump the generation and abort the current signal. Idempotent. */
  stop(): EmergencyStopTransition;

  /** Persist RUNNING and start a fresh signal. Idempotent. */
  clear(): EmergencyStopTransition;

  /** Monotonic in-process epoch; changes on every stop(). */
  readonly generation: number;

  /** Aborted by stop(); replaced by clear(). Read it at the moment it is used. */
  readonly signal: AbortSignal;

  /**
   * Observe transitions (integration point for later audit events). A
   * listener that throws is isolated and can never prevent or undo a stop.
   * Returns an unsubscribe function.
   */
  onTransition(listener: (transition: EmergencyStopTransition) => void): () => void;
}

export interface EmergencyStopOptions {
  /** Clock override (epoch ms) for deterministic tests. */
  now?: () => number;
}

interface StateRow {
  state: unknown;
  version: unknown;
}

export function createEmergencyStopService(
  database: DatabaseSync,
  options: EmergencyStopOptions = {}
): EmergencyStopService {
  const now = options.now ?? Date.now;

  const selectState = database.prepare(
    'SELECT state, version FROM emergency_stop_state WHERE id = 1'
  );
  const writeState = database.prepare(
    `INSERT INTO emergency_stop_state (id, state, changed_at_ms, version)
     VALUES (1, ?, ?, 1)
     ON CONFLICT (id) DO UPDATE SET
       state = excluded.state,
       changed_at_ms = excluded.changed_at_ms,
       version = emergency_stop_state.version + 1`
  );

  let generation = 0;
  let controller = new AbortController();
  /*
   * Set when a stop() could not be persisted. The process then behaves as
   * stopped until a clear() is persisted, so a failing database can never
   * turn "stop" into a silent no-op.
   */
  let persistenceFailureLatch = false;
  const listeners = new Set<(transition: EmergencyStopTransition) => void>();

  /** 'stopped' | 'running', or undefined if the stored state is not trustworthy. */
  function readPersisted(): 'stopped' | 'running' | undefined {
    try {
      const row = selectState.get() as StateRow | undefined;

      if (
        row === undefined ||
        (row.state !== 'running' && row.state !== 'stopped') ||
        typeof row.version !== 'number' ||
        !Number.isSafeInteger(row.version) ||
        row.version < 0
      ) {
        return undefined;
      }

      return row.state;
    } catch {
      return undefined;
    }
  }

  function isStopped(): boolean {
    return persistenceFailureLatch || readPersisted() !== 'running';
  }

  function announce(transition: EmergencyStopTransition): void {
    for (const listener of listeners) {
      try {
        listener(transition);
      } catch {
        // A failing observer must never affect the stop state.
      }
    }
  }

  return {
    isStopped,

    stop(): EmergencyStopTransition {
      const previouslyStopped = isStopped();
      const atMs = now();

      try {
        writeState.run('stopped', atMs);
      } catch (error) {
        persistenceFailureLatch = true;
        throw error;
      } finally {
        // Whatever happened to the database, stop what is running now.
        generation += 1;
        controller.abort();
      }

      const transition: EmergencyStopTransition = {
        kind: 'stop',
        previouslyStopped,
        generation,
        atMs
      };

      announce(transition);

      return transition;
    },

    clear(): EmergencyStopTransition {
      const previouslyStopped = isStopped();
      const atMs = now();

      writeState.run('running', atMs);
      persistenceFailureLatch = false;

      if (controller.signal.aborted) {
        controller = new AbortController();
      }

      const transition: EmergencyStopTransition = {
        kind: 'clear',
        previouslyStopped,
        generation,
        atMs
      };

      announce(transition);

      return transition;
    },

    get generation(): number {
      return generation;
    },

    get signal(): AbortSignal {
      return controller.signal;
    },

    onTransition(listener): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    }
  };
}

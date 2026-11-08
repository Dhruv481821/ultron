import type { BrowserSupervisor } from './supervisor.js';
import type { DockerExecutor } from './executor.js';

export interface BrowserStartupCheckResult {
  ok: boolean;
  code?:
    | 'docker_unavailable'
    | 'supervisor_poisoned'
    | 'orphaned_containers_detected'
    | 'self_check_failed';
  reason?: string;
}

export interface BrowserStartupCheckDependencies {
  supervisor: BrowserSupervisor;
  docker: DockerExecutor;
}

/**
 * Runs fail-closed startup self-checks for the containerized browser capability (Milestone M10, ADR-029).
 *
 * Checks:
 * 1. Docker availability: verifies daemon is reachable and responding.
 * 2. SQLite poison state: ensures supervisor is not in persistent POISONED state.
 * 3. Orphan reconciliation: sweeps any orphaned containers leftover from previous unclean shutdowns.
 *
 * If any check fails, the capability fails closed (unregistered).
 */
export async function runBrowserStartupSelfChecks(
  deps: BrowserStartupCheckDependencies
): Promise<BrowserStartupCheckResult> {
  // 1. Verify Docker daemon reachability
  let dockerReady = false;
  try {
    dockerReady = await deps.docker.isAvailable();
  } catch {
    dockerReady = false;
  }

  if (!dockerReady) {
    return {
      ok: false,
      code: 'docker_unavailable',
      reason: 'Docker daemon is not reachable or not running.'
    };
  }

  // 2. Verify supervisor persistent state is not POISONED
  if (deps.supervisor.isPoisoned()) {
    return {
      ok: false,
      code: 'supervisor_poisoned',
      reason: 'Browser supervisor is in persistent POISONED state from a prior security incident.'
    };
  }

  // 3. Sweep orphaned containers from prior process lifetime
  try {
    const reconciliation = await deps.supervisor.reconcileStartup();
    if (reconciliation.orphansFound > 0 || reconciliation.poisoned) {
      return {
        ok: false,
        code: 'orphaned_containers_detected',
        reason: `Reconciliation found ${reconciliation.orphansFound} orphaned container(s); supervisor poisoned.`
      };
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      code: 'self_check_failed',
      reason: `Startup reconciliation failed unexpectedly: ${message}`
    };
  }

  return { ok: true };
}

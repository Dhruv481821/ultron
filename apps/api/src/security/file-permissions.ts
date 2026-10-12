import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

/**
 * Windows user-only file permissions for the API token file (ADR-017).
 *
 * POSIX hardening (mode 0600) is done directly in api-token.ts. On Windows the
 * `mode` argument of fs calls has no effect, so access is restricted with the
 * system `icacls` tool: inheritance is removed and only the current user's SID
 * is granted access.
 *
 * SECURITY NOTES:
 * - Commands run through execFileSync with a fixed argument vector and no
 *   shell, so the file path can never be interpreted as shell syntax.
 * - The tools are resolved from %SystemRoot%\System32, not from PATH, so a
 *   planted executable earlier on PATH is not run.
 * - The SID is extracted with a strict pattern; nothing else from command
 *   output is ever passed to a command.
 * - VERIFICATION STATUS: exercised in tests only through an injected command
 *   runner. It has not been run on a real Windows machine and must be
 *   verified there (see ADR-017 consequences).
 */

/** Runs a system executable with a fixed argument vector and returns its stdout. */
export type CommandRunner = (executable: string, args: ReadonlyArray<string>) => string;

const SID_PATTERN = /S-1-\d+(?:-\d+){1,15}/;

function systemTool(name: string): string {
  const systemRoot = process.env['SystemRoot'] ?? 'C:\\Windows';

  return join(systemRoot, 'System32', `${name}.exe`);
}

const defaultRunner: CommandRunner = (executable, args) =>
  execFileSync(executable, [...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10_000,
    stdio: ['ignore', 'pipe', 'pipe']
  });

/**
 * Restrict a file so that only the current Windows user can access it.
 * Returns true when the ACL was applied, false when it could not be (the
 * caller decides how to surface that; this function never throws).
 */
export function restrictFileToCurrentUserWindows(
  path: string,
  run: CommandRunner = defaultRunner
): boolean {
  try {
    const identity = run(systemTool('whoami'), ['/user', '/fo', 'csv', '/nh']);
    const sid = SID_PATTERN.exec(identity)?.[0];

    if (sid === undefined) {
      return false;
    }

    run(systemTool('icacls'), [path, '/inheritance:r', '/grant:r', `*${sid}:F`]);

    return true;
  } catch {
    return false;
  }
}

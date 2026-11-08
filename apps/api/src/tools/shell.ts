import { spawn } from 'node:child_process';
import type { ToolDefinition } from '@ultron/contracts';
import type { ToolImplementation } from './runner.js';
import { resolveWorkspacePath } from './filesystem.js';

export const SHELL_EXECUTE_TOOL_ID = 'shell.execute';

export const PROHIBITED_COMMAND_PATTERNS = [
  /rm\s+(-[a-zA-Z]*r[a-zA-Z]*f|--recursive\s+--force)\s+(\/|[a-zA-Z]:\\|\*)/i,
  /\bmkfs\b/i,
  /\bformat\s+[a-zA-Z]:/i,
  /\bdd\s+if=/i,
  /:?\(\)\s*\{\s*:\|:&\s*\};:/,
  /\b(shutdown|reboot|poweroff|halt)\b/i,
  /\b(sudo|su|runas)\b/i,
  /\bchmod\s+(-[a-zA-Z]*R\s+)?777\s+\//i
];

const MAX_STREAM_BYTES = 64 * 1024; // 64 KiB

export function isProhibitedCommand(command: string, args: string[] = []): boolean {
  const fullCommand = [command, ...args].join(' ');
  return PROHIBITED_COMMAND_PATTERNS.some((pattern) => pattern.test(fullCommand));
}

export function createShellExecuteToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: SHELL_EXECUTE_TOOL_ID,
    name: 'Shell Execute',
    description:
      'Execute a bounded command within the confined workspace directory. Strictly RED (requires exact owner approval).',
    riskClassification: 'RED',
    inputSchema: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: 'Executable name or command binary to run (e.g., "git", "node", "npm").'
        },
        args: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of arguments to pass to the executable.'
        },
        cwd: {
          type: 'string',
          description:
            'Relative path within the workspace directory to use as the working directory.'
        }
      },
      required: ['command']
    },
    outputDescription:
      'Execution outcome including exitCode, bounded stdout, bounded stderr, and duration.',
    timeoutMs: 30_000
  });
}

export function createShellExecuteImplementation(workspaceDir: string): ToolImplementation {
  return async (args, context): Promise<Record<string, unknown>> => {
    const command = args['command'];
    if (typeof command !== 'string' || command.trim().length === 0) {
      throw new Error("shell.execute requires a non-empty 'command' string argument.");
    }

    const rawArgs = Array.isArray(args['args']) ? (args['args'] as string[]) : [];
    if (!rawArgs.every((a) => typeof a === 'string')) {
      throw new Error("shell.execute 'args' must be an array of strings.");
    }

    if (isProhibitedCommand(command, rawArgs)) {
      throw new Error(
        `Command '${command}' is strictly BLOCKED by security policy due to high-risk destructive patterns.`
      );
    }

    // Resolve and confine working directory
    const userCwd = typeof args['cwd'] === 'string' ? args['cwd'] : '';
    const resolvedCwd = resolveWorkspacePath(workspaceDir, userCwd || '.');

    const startMs = Date.now();
    let stdoutBuffer = '';
    let stderrBuffer = '';

    return new Promise<Record<string, unknown>>((resolvePromise, rejectPromise) => {
      let child: ReturnType<typeof spawn>;

      try {
        child = spawn(command, rawArgs, {
          cwd: resolvedCwd,
          shell: false, // Prevents shell injection
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe']
        });
      } catch (err) {
        return rejectPromise(
          new Error(
            `Failed to spawn command '${command}': ${err instanceof Error ? err.message : String(err)}`
          )
        );
      }

      // Handle cooperative cancellation from caller / emergency stop
      if (context.signal) {
        if (context.signal.aborted) {
          child.kill('SIGKILL');
          return resolvePromise({
            exitCode: null,
            stdout: '',
            stderr: 'Execution aborted before completion.',
            timedOut: false,
            durationMs: 0
          });
        }
        context.signal.addEventListener('abort', () => {
          child.kill('SIGKILL');
        });
      }

      child.stdout?.on('data', (chunk: Buffer) => {
        if (stdoutBuffer.length < MAX_STREAM_BYTES) {
          stdoutBuffer += chunk.toString('utf8').slice(0, MAX_STREAM_BYTES - stdoutBuffer.length);
        }
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderrBuffer.length < MAX_STREAM_BYTES) {
          stderrBuffer += chunk.toString('utf8').slice(0, MAX_STREAM_BYTES - stderrBuffer.length);
        }
      });

      child.on('error', (err) => {
        resolvePromise({
          exitCode: -1,
          stdout: stdoutBuffer,
          stderr: `Execution error: ${err.message}`,
          timedOut: false,
          durationMs: Date.now() - startMs
        });
      });

      child.on('close', (code) => {
        resolvePromise({
          exitCode: code,
          stdout: stdoutBuffer,
          stderr: stderrBuffer,
          timedOut: context?.signal?.aborted ?? false,
          durationMs: Date.now() - startMs
        });
      });
    });
  };
}

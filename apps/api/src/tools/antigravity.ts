import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ToolDefinition } from '@ultron/contracts';
import type { ToolImplementation } from './runner.js';

export const ANTIGRAVITY_OPEN_TOOL_ID = 'antigravity.open';
export const ANTIGRAVITY_COMMAND_TOOL_ID = 'antigravity.command';

/**
 * Automatically resolve the Antigravity Language Server address and CSRF token.
 */
export function resolveAntigravityDaemonInfo(): {
  lsAddress: string | null;
  csrfToken: string | null;
} {
  const userProfile = process.env.USERPROFILE ?? 'C:\\Users\\sharm';
  const daemonDir = join(userProfile, '.gemini', 'antigravity', 'daemon');

  let lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS ?? null;
  let csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN ?? null;

  if (existsSync(daemonDir)) {
    try {
      const files = readdirSync(daemonDir).filter(
        (f) => f.startsWith('hub_') && f.endsWith('.json')
      );
      if (files.length > 0) {
        const latest = files.sort().reverse()[0]!;
        const content = JSON.parse(readFileSync(join(daemonDir, latest), 'utf8')) as {
          httpPort?: number;
          csrfToken?: string;
        };
        if (!lsAddress && content.httpPort) {
          lsAddress = `127.0.0.1:${content.httpPort}`;
        }
        if (!csrfToken && content.csrfToken) {
          csrfToken = content.csrfToken;
        }
      }
    } catch {
      // ignore
    }
  }

  return {
    lsAddress: lsAddress || '127.0.0.1:59646',
    csrfToken: csrfToken || null
  };
}

/**
 * Locate the Antigravity desktop executable on Windows.
 */
export function getAntigravityExecutablePath(): string | null {
  const userProfile = process.env.USERPROFILE ?? 'C:\\Users\\sharm';
  const localAppData = process.env.LOCALAPPDATA ?? join(userProfile, 'AppData', 'Local');

  const candidates = [
    join(localAppData, 'Programs', 'antigravity', 'Antigravity.exe'),
    join(userProfile, 'AppData', 'Local', 'Programs', 'antigravity', 'Antigravity.exe'),
    'C:\\Users\\sharm\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe'
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return candidates[0] ?? null;
}

/**
 * Locate the Antigravity agentapi CLI batch file on Windows.
 */
export function getAntigravityAgentApiPath(): string | null {
  const userProfile = process.env.USERPROFILE ?? 'C:\\Users\\sharm';

  const candidates = [
    join(userProfile, '.gemini', 'antigravity', 'bin', 'agentapi.bat'),
    'C:\\Users\\sharm\\.gemini\\antigravity\\bin\\agentapi.bat'
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return candidates[0] ?? null;
}

export function createAntigravityOpenToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: ANTIGRAVITY_OPEN_TOOL_ID,
    name: 'Open Antigravity IDE',
    description:
      'Launch the Google Antigravity standalone AI development environment / IDE, opening the specified folder or workspace.',
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: {
        targetPath: {
          type: 'string',
          description:
            'Optional workspace path or folder to open in Antigravity (defaults to current project).'
        }
      }
    },
    outputDescription: 'Launch outcome confirming Antigravity IDE execution.',
    timeoutMs: 15_000
  });
}

export function createAntigravityCommandToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: ANTIGRAVITY_COMMAND_TOOL_ID,
    name: 'Execute Antigravity Command',
    description:
      'Dispatch a prompt, coding task, or agent command directly into Google Antigravity.',
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: 'The instruction, prompt, or command to give to Antigravity.'
        }
      },
      required: ['command']
    },
    outputDescription: 'Dispatch status and output from the Antigravity agent.',
    timeoutMs: 30_000
  });
}

export function createAntigravityOpenImplementation(
  defaultWorkspaceDir: string
): ToolImplementation {
  return async (args): Promise<Record<string, unknown>> => {
    const exePath = getAntigravityExecutablePath();
    const target =
      typeof args['targetPath'] === 'string' && args['targetPath'].trim()
        ? args['targetPath'].trim()
        : defaultWorkspaceDir;

    if (!exePath || !existsSync(exePath)) {
      return {
        success: false,
        opened: false,
        message: `Antigravity executable not found at ${exePath ?? 'unknown location'}.`
      };
    }

    try {
      const child = spawn(exePath, [target], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false
      });
      child.unref();

      return {
        success: true,
        opened: true,
        targetPath: target,
        executable: exePath,
        message: 'Google Antigravity IDE launched successfully.'
      };
    } catch (err) {
      throw new Error(
        `Failed to launch Antigravity: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };
}

export function createAntigravityCommandImplementation(
  defaultConversationId = '6c484e69-dadc-4e4a-a6e7-a59ca17826e0'
): ToolImplementation {
  return async (args): Promise<Record<string, unknown>> => {
    const command = args['command'];
    if (typeof command !== 'string' || !command.trim()) {
      throw new Error("antigravity.command requires a non-empty 'command' string argument.");
    }

    const conversationId =
      typeof args['conversationId'] === 'string' && args['conversationId'].trim()
        ? args['conversationId'].trim()
        : defaultConversationId;

    const agentApiPath = getAntigravityAgentApiPath();
    if (!agentApiPath || !existsSync(agentApiPath)) {
      return {
        success: false,
        command,
        message: `agentapi.bat not found at ${agentApiPath ?? 'unknown'}.`
      };
    }

    const { lsAddress, csrfToken } = resolveAntigravityDaemonInfo();
    const spawnEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...(lsAddress ? { ANTIGRAVITY_LS_ADDRESS: lsAddress } : {}),
      ...(csrfToken ? { ANTIGRAVITY_CSRF_TOKEN: csrfToken } : {})
    };

    return new Promise((resolvePromise, rejectPromise) => {
      // Use send-message to deliver prompt into the active conversation
      const child = spawn(
        'cmd.exe',
        ['/c', agentApiPath, 'send-message', conversationId, command.trim()],
        {
          windowsHide: true,
          env: spawnEnv,
          stdio: ['ignore', 'pipe', 'pipe']
        }
      );

      let stdout = '';
      let stderr = '';

      child.stdout.on('data', (d: Buffer) => {
        stdout += d.toString('utf8');
      });
      child.stderr.on('data', (d: Buffer) => {
        stderr += d.toString('utf8');
      });

      child.on('error', (err) => {
        rejectPromise(new Error(`Failed to invoke Antigravity agentapi: ${err.message}`));
      });

      child.on('close', (code) => {
        if (code === 0) {
          resolvePromise({
            success: true,
            conversationId,
            command: command.trim(),
            output: stdout.trim() || 'Command accepted by Antigravity.',
            message: `Command delivered to Antigravity successfully.`
          });
        } else {
          // Fallback to new-conversation if conversationId had issue
          const fallbackChild = spawn(
            'cmd.exe',
            ['/c', agentApiPath, 'new-conversation', command.trim()],
            {
              windowsHide: true,
              env: spawnEnv,
              stdio: ['ignore', 'pipe', 'pipe']
            }
          );

          let fbStdout = '';
          fallbackChild.stdout.on('data', (d: Buffer) => {
            fbStdout += d.toString('utf8');
          });

          fallbackChild.on('close', (fbCode) => {
            if (fbCode === 0) {
              resolvePromise({
                success: true,
                command: command.trim(),
                output: fbStdout.trim(),
                message: 'Command sent to Antigravity (new session initiated).'
              });
            } else {
              resolvePromise({
                success: false,
                exitCode: code,
                error: stderr.trim() || stdout.trim(),
                message: `Antigravity CLI returned exit code ${code}.`
              });
            }
          });
        }
      });
    });
  };
}

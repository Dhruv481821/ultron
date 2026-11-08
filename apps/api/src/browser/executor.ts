import { spawn } from 'node:child_process';

export interface ContainerRunParams {
  sessionId: string;
  imageTag: string;
  stdinData: Buffer;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
}

export interface ContainerRunResult {
  exitCode: number | null;
  stdout: Buffer;
  stderr: string;
  timedOut: boolean;
  killed: boolean;
}

export interface ContainerSummary {
  id: string;
  name: string;
  labels: Record<string, string>;
}

export interface DockerExecutor {
  run(params: ContainerRunParams): Promise<ContainerRunResult>;
  kill(containerNameOrId: string): Promise<boolean>;
  listContainers(filterLabel: string): Promise<ContainerSummary[]>;
  isAvailable(): Promise<boolean>;
}

/**
 * FakeDockerExecutor:
 * In-memory deterministic mock for tests without needing Docker Desktop / WSL2 running.
 */
export class FakeDockerExecutor implements DockerExecutor {
  public runningContainers = new Set<string>();
  public simulatedRunOutcome: ((params: ContainerRunParams) => Promise<ContainerRunResult>) | null =
    null;
  public killSuccess = true;
  public available = true;

  async isAvailable(): Promise<boolean> {
    return this.available;
  }

  async run(params: ContainerRunParams): Promise<ContainerRunResult> {
    const containerName = `ultron-browser-${params.sessionId}`;
    this.runningContainers.add(containerName);

    try {
      if (this.simulatedRunOutcome) {
        return await this.simulatedRunOutcome(params);
      }

      return {
        exitCode: 0,
        stdout: Buffer.alloc(0),
        stderr: '',
        timedOut: false,
        killed: false
      };
    } finally {
      this.runningContainers.delete(containerName);
    }
  }

  async kill(containerNameOrId: string): Promise<boolean> {
    if (!this.killSuccess) {
      return false;
    }
    this.runningContainers.delete(containerNameOrId);
    return true;
  }

  async listContainers(_filterLabel: string): Promise<ContainerSummary[]> {
    return Array.from(this.runningContainers).map((name) => ({
      id: name,
      name,
      labels: { 'ultron.browser': '1' }
    }));
  }
}

/**
 * Builds the hardened Docker CLI argument list enforcing all 14 Section 15 containment properties:
 * --network none, --cap-drop ALL, no-new-privileges, read-only rootfs, unprivileged user 10001,
 * no mounts, no host devices, no environment variables, bounded tmpfs and pids limit.
 */
export function buildDockerRunArgs(sessionId: string, imageTag: string): string[] {
  const containerName = `ultron-browser-${sessionId}`;

  return [
    'run',
    '--name',
    containerName,
    '--network',
    'none',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--read-only',
    '--user',
    '10001:10001',
    '--tmpfs',
    '/tmp:noexec,nosuid,nodev,size=64m',
    '--shm-size',
    '64m',
    '--cpus',
    '1',
    '--memory',
    '512m',
    '--pids-limit',
    '128',
    '--log-driver',
    'none',
    '--rm',
    '-i',
    '--label',
    'ultron.browser=1',
    '--label',
    `ultron.session=${sessionId}`,
    imageTag
  ];
}

/**
 * CliDockerExecutor:
 * Production container runner spawning Docker CLI with strict containment flags (OP-7, Section 9.1).
 */
export class CliDockerExecutor implements DockerExecutor {
  async isAvailable(): Promise<boolean> {
    return new Promise((resolve) => {
      const proc = spawn('docker', ['info', '--format', '{{.ServerVersion}}'], {
        stdio: ['ignore', 'ignore', 'ignore']
      });
      proc.on('error', () => resolve(false));
      proc.on('close', (code) => resolve(code === 0));
    });
  }

  async run(params: ContainerRunParams): Promise<ContainerRunResult> {
    const containerName = `ultron-browser-${params.sessionId}`;
    const dockerArgs = buildDockerRunArgs(params.sessionId, params.imageTag);

    return new Promise((resolve) => {
      const child = spawn('docker', dockerArgs, {
        stdio: ['pipe', 'pipe', 'pipe']
      });

      const stdoutChunks: Buffer[] = [];
      let stderrText = '';
      let timedOut = false;
      let killed = false;

      let timer: NodeJS.Timeout | null = null;
      if (params.timeoutMs > 0) {
        timer = setTimeout(() => {
          timedOut = true;
          this.kill(containerName).finally(() => {
            child.kill('SIGKILL');
          });
        }, params.timeoutMs);
      }

      const onAbort = () => {
        killed = true;
        this.kill(containerName).finally(() => {
          child.kill('SIGKILL');
        });
      };

      params.signal?.addEventListener('abort', onAbort);

      child.stdout?.on('data', (chunk) => {
        stdoutChunks.push(Buffer.from(chunk));
      });

      child.stderr?.on('data', (chunk) => {
        stderrText += chunk.toString('utf8');
      });

      child.on('error', () => {
        if (timer) clearTimeout(timer);
        params.signal?.removeEventListener('abort', onAbort);
        resolve({
          exitCode: 1,
          stdout: Buffer.concat(stdoutChunks),
          stderr: stderrText,
          timedOut,
          killed
        });
      });

      child.on('close', (code) => {
        if (timer) clearTimeout(timer);
        params.signal?.removeEventListener('abort', onAbort);
        resolve({
          exitCode: code,
          stdout: Buffer.concat(stdoutChunks),
          stderr: stderrText,
          timedOut,
          killed
        });
      });

      // Deliver request frame over stdin and close
      child.stdin?.write(params.stdinData);
      child.stdin?.end();
    });
  }

  async kill(containerNameOrId: string): Promise<boolean> {
    return new Promise((resolve) => {
      const proc = spawn('docker', ['kill', containerNameOrId], {
        stdio: ['ignore', 'ignore', 'ignore']
      });
      proc.on('error', () => resolve(false));
      proc.on('close', (code) => resolve(code === 0));
    });
  }

  async listContainers(filterLabel: string): Promise<ContainerSummary[]> {
    return new Promise((resolve) => {
      const proc = spawn(
        'docker',
        ['ps', '-a', '--filter', `label=${filterLabel}`, '--format', '{{.ID}}\t{{.Names}}'],
        { stdio: ['ignore', 'pipe', 'ignore'] }
      );

      let output = '';
      proc.stdout?.on('data', (chunk) => {
        output += chunk.toString('utf8');
      });

      proc.on('error', () => resolve([]));
      proc.on('close', () => {
        const lines = output.trim().split('\n').filter(Boolean);
        const summaries: ContainerSummary[] = lines.map((line) => {
          const [id = '', name = ''] = line.split('\t');
          return { id, name, labels: { [filterLabel]: '1' } };
        });
        resolve(summaries);
      });
    });
  }
}

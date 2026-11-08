import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ToolInvocation } from '@ultron/contracts';
import { calculatorToolImplementation } from '../src/tools/calculator.js';
import { dateTimeToolImplementation } from '../src/tools/datetime.js';
import {
  createFileReadImplementation,
  createListDirectoryImplementation,
  resolveWorkspacePath
} from '../src/tools/filesystem.js';
import { createToolSystem } from '../src/tools/index.js';
import { systemInfoToolImplementation } from '../src/tools/sysinfo.js';

function makeInvocation(toolId: string, args: Record<string, unknown> = {}): ToolInvocation {
  return { invocationId: randomUUID(), toolId, arguments: args };
}

// ---------------------------------------------------------------------------
// resolveWorkspacePath - the security-critical path boundary (ADR-016)
// ---------------------------------------------------------------------------

describe('resolveWorkspacePath', () => {
  /*
   * A relative-looking POSIX segment, deliberately NOT an OS-absolute path
   * literal (no leading "/workspace/root" hardcoded), so this test is
   * correct on both POSIX and Windows: path.resolve() resolves "workspace
   * root" against the current working directory's drive on Windows and
   * against "/" on POSIX, and every assertion below compares against that
   * SAME resolved value rather than against a hardcoded OS-specific string.
   */
  const root = resolvePath('ultron-test-workspace-root');

  it('resolves a simple relative path inside the root', () => {
    const result = resolveWorkspacePath(root, 'notes.txt');
    expect(result.startsWith(root)).toBe(true);
    expect(result.endsWith('notes.txt')).toBe(true);
  });

  it('resolves the root itself with "."', () => {
    const result = resolveWorkspacePath(root, '.');
    expect(result).toBe(root);
  });

  it('resolves a nested relative path inside the root', () => {
    const result = resolveWorkspacePath(root, 'sub/dir/file.txt');
    expect(result.startsWith(root)).toBe(true);
  });

  it('rejects a simple ".." traversal attempt', () => {
    expect(() => resolveWorkspacePath(root, '../secret.txt')).toThrow(
      /escapes the configured workspace/
    );
  });

  it('rejects a deeply nested ".." traversal attempt', () => {
    expect(() => resolveWorkspacePath(root, 'a/b/../../../../../etc/passwd')).toThrow(
      /escapes the configured workspace/
    );
  });

  it('rejects an absolute path pointing outside the root', () => {
    expect(() => resolveWorkspacePath(root, resolvePath('/etc/passwd'))).toThrow(
      /escapes the configured workspace/
    );
  });

  it('rejects a path that merely shares a string prefix with the root but is a sibling directory', () => {
    // A sibling directory named "<root>-evil" starts with the same string
    // prefix as root but is NOT inside it - a naive `startsWith(root)`
    // check (without the separator) would wrongly allow this.
    expect(() => resolveWorkspacePath(root, '../ultron-test-workspace-root-evil/file.txt')).toThrow(
      /escapes the configured workspace/
    );
  });

  it('rejects a null byte in the path', () => {
    expect(() => resolveWorkspacePath(root, 'file.txt\0.jpg')).toThrow(/null bytes/);
  });

  it('rejects an empty path', () => {
    expect(() => resolveWorkspacePath(root, '')).toThrow(/non-empty string/);
  });
});

// ---------------------------------------------------------------------------
// file.read / file.listDirectory - using a real temp directory
// ---------------------------------------------------------------------------

describe('file.read and file.listDirectory implementations', () => {
  let tempDir: string | undefined;

  afterEach(() => {
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  function makeWorkspace(): string {
    tempDir = mkdtempSync(join(tmpdir(), 'ultron-workspace-'));
    return tempDir;
  }

  it('file.read returns the exact contents of a file inside the workspace', async () => {
    const workspace = makeWorkspace();
    writeFileSync(join(workspace, 'hello.txt'), 'hello world');

    const implementation = createFileReadImplementation(workspace);
    const result = await implementation(
      { path: 'hello.txt' },
      { signal: new AbortController().signal }
    );

    expect(result['content']).toBe('hello world');
  });

  it('file.read rejects a path traversal attempt at the implementation level', async () => {
    const workspace = makeWorkspace();
    const implementation = createFileReadImplementation(workspace);

    await expect(
      implementation({ path: '../outside.txt' }, { signal: new AbortController().signal })
    ).rejects.toThrow(/escapes the configured workspace/);
  });

  it('file.read rejects reading a directory', async () => {
    const workspace = makeWorkspace();
    mkdirSync(join(workspace, 'a-directory'));

    const implementation = createFileReadImplementation(workspace);

    await expect(
      implementation({ path: 'a-directory' }, { signal: new AbortController().signal })
    ).rejects.toThrow(/not a file/);
  });

  it('file.read rejects a file over the size cap', async () => {
    const workspace = makeWorkspace();
    const oversized = Buffer.alloc(1_000_001, 'x');
    writeFileSync(join(workspace, 'big.txt'), oversized);

    const implementation = createFileReadImplementation(workspace);

    await expect(
      implementation({ path: 'big.txt' }, { signal: new AbortController().signal })
    ).rejects.toThrow(/maximum readable size/);
  });

  it('file.listDirectory lists files and subdirectories with correct types', async () => {
    const workspace = makeWorkspace();
    writeFileSync(join(workspace, 'file-a.txt'), 'a');
    mkdirSync(join(workspace, 'subdir'));

    const implementation = createListDirectoryImplementation(workspace);
    const result = await implementation({}, { signal: new AbortController().signal });

    const entries = result['entries'] as { name: string; type: string }[];
    const byName = Object.fromEntries(entries.map((e) => [e.name, e.type]));

    expect(byName['file-a.txt']).toBe('file');
    expect(byName['subdir']).toBe('directory');
  });

  it('file.listDirectory rejects a path traversal attempt', async () => {
    const workspace = makeWorkspace();
    const implementation = createListDirectoryImplementation(workspace);

    await expect(
      implementation({ path: '..' }, { signal: new AbortController().signal })
    ).rejects.toThrow(/escapes the configured workspace/);
  });
});

// ---------------------------------------------------------------------------
// math.calculate - safe expression evaluation, no eval()
// ---------------------------------------------------------------------------

describe('math.calculate implementation', () => {
  async function calc(expression: string): Promise<number> {
    const result = await calculatorToolImplementation(
      { expression },
      { signal: new AbortController().signal }
    );
    return result['result'] as number;
  }

  it('evaluates simple addition', async () => {
    expect(await calc('2 + 3')).toBe(5);
  });

  it('respects operator precedence', async () => {
    expect(await calc('2 + 3 * 4')).toBe(14);
  });

  it('respects parentheses', async () => {
    expect(await calc('(2 + 3) * 4')).toBe(20);
  });

  it('handles unary minus', async () => {
    expect(await calc('-5 + 10')).toBe(5);
  });

  it('handles decimals', async () => {
    expect(await calc('1.5 + 2.5')).toBe(4);
  });

  it('handles exponentiation, right-associatively', async () => {
    expect(await calc('2 ^ 3 ^ 2')).toBe(512); // 2^(3^2) = 2^9, not (2^3)^2
  });

  it('handles modulo', async () => {
    expect(await calc('10 % 3')).toBe(1);
  });

  it('rejects division by zero', async () => {
    await expect(calc('1 / 0')).rejects.toThrow(/Division by zero/);
  });

  it('rejects an expression containing identifiers (no code-execution surface)', async () => {
    await expect(calc('process.exit()')).rejects.toThrow();
  });

  it('rejects an expression attempting to reference globals', async () => {
    await expect(calc('require("fs")')).rejects.toThrow();
  });

  it('rejects a malformed expression', async () => {
    await expect(calc('2 +')).rejects.toThrow();
    await expect(calc('(2 + 3')).rejects.toThrow();
  });

  it('rejects an expression exceeding the max length', async () => {
    const long = '1+'.repeat(150) + '1';
    await expect(calc(long)).rejects.toThrow(/maximum length/);
  });

  it('rejects a non-string expression argument', async () => {
    await expect(
      calculatorToolImplementation({ expression: 12345 }, { signal: new AbortController().signal })
    ).rejects.toThrow(/argument of type string/);
  });
});

// ---------------------------------------------------------------------------
// system.dateTime / system.info
// ---------------------------------------------------------------------------

describe('system.dateTime implementation', () => {
  it('returns a valid ISO timestamp close to now', async () => {
    const before = Date.now();
    const result = await dateTimeToolImplementation({}, { signal: new AbortController().signal });
    const after = Date.now();

    const epochMs = result['epochMs'] as number;
    expect(epochMs).toBeGreaterThanOrEqual(before);
    expect(epochMs).toBeLessThanOrEqual(after);
    expect(() => new Date(result['iso'] as string)).not.toThrow();
  });
});

describe('system.info implementation', () => {
  it('returns the expected safe fields', async () => {
    const result = await systemInfoToolImplementation({}, { signal: new AbortController().signal });

    expect(typeof result['platform']).toBe('string');
    expect(typeof result['arch']).toBe('string');
    expect(typeof result['cpuCount']).toBe('number');
    expect(typeof result['totalMemoryBytes']).toBe('number');
    expect(typeof result['freeMemoryBytes']).toBe('number');
    expect(typeof result['nodeVersion']).toBe('string');
  });

  it('never returns identifying or sensitive fields', async () => {
    const result = await systemInfoToolImplementation({}, { signal: new AbortController().signal });

    const keys = Object.keys(result).map((k) => k.toLowerCase());

    for (const forbidden of ['hostname', 'username', 'user', 'home', 'env', 'network', 'mac']) {
      expect(keys.some((k) => k.includes(forbidden))).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// Integration - registered risk classifications and end-to-end execution
// ---------------------------------------------------------------------------

describe('real tools - registration and risk classification (ADR-016)', () => {
  let tempDir: string | undefined;

  afterEach(() => {
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  function makeWorkspaceToolSystem() {
    tempDir = mkdtempSync(join(tmpdir(), 'ultron-workspace-'));
    writeFileSync(join(tempDir, 'sample.txt'), 'sample content');
    return { workspace: tempDir, toolSystem: createToolSystem(undefined, tempDir) };
  }

  it('file.read is registered as YELLOW and requires approval before executing', async () => {
    const { toolSystem } = makeWorkspaceToolSystem();

    const invocation = makeInvocation('file.read', { path: 'sample.txt' });

    await expect(toolSystem.runner.run(invocation)).rejects.toMatchObject({
      code: 'approval_required'
    });

    toolSystem.permissions.grant(invocation);
    const result = await toolSystem.runner.run(invocation);

    expect(result.success).toBe(true);
    expect(result.data?.['content']).toBe('sample content');
  });

  it('file.listDirectory is registered as GREEN and executes without approval', async () => {
    const { toolSystem } = makeWorkspaceToolSystem();

    const invocation = makeInvocation('file.listDirectory', {});
    const result = await toolSystem.runner.run(invocation);

    expect(result.success).toBe(true);
  });

  it('math.calculate is registered as GREEN and executes without approval', async () => {
    const { toolSystem } = makeWorkspaceToolSystem();

    const invocation = makeInvocation('math.calculate', { expression: '2 + 2' });
    const result = await toolSystem.runner.run(invocation);

    expect(result.success).toBe(true);
    expect(result.data?.['result']).toBe(4);
  });

  it('system.dateTime is registered as GREEN and executes without approval', async () => {
    const { toolSystem } = makeWorkspaceToolSystem();

    const result = await toolSystem.runner.run(makeInvocation('system.dateTime', {}));

    expect(result.success).toBe(true);
  });

  it('system.info is registered as GREEN and executes without approval', async () => {
    const { toolSystem } = makeWorkspaceToolSystem();

    const result = await toolSystem.runner.run(makeInvocation('system.info', {}));

    expect(result.success).toBe(true);
  });

  it('a path-traversal attempt through the full runner pipeline still fails closed, even after approval', async () => {
    const { toolSystem } = makeWorkspaceToolSystem();

    const invocation = makeInvocation('file.read', { path: '../../etc/passwd' });
    toolSystem.permissions.grant(invocation);

    const result = await toolSystem.runner.run(invocation);

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe('execution_failed');
  });

  it('all real tools are visible via the capability view with correct risk classifications', () => {
    const { toolSystem } = makeWorkspaceToolSystem();

    expect(toolSystem.capability.get('file.read')?.riskClassification).toBe('YELLOW');
    expect(toolSystem.capability.get('file.write')?.riskClassification).toBe('YELLOW');
    expect(toolSystem.capability.get('file.delete')?.riskClassification).toBe('YELLOW');
    expect(toolSystem.capability.get('file.listDirectory')?.riskClassification).toBe('GREEN');
    expect(toolSystem.capability.get('math.calculate')?.riskClassification).toBe('GREEN');
    expect(toolSystem.capability.get('system.dateTime')?.riskClassification).toBe('GREEN');
    expect(toolSystem.capability.get('system.info')?.riskClassification).toBe('GREEN');
  });

  it('file.write creates a file after approval and rejects escape attempts', async () => {
    const { toolSystem } = makeWorkspaceToolSystem();

    const invocation = makeInvocation('file.write', {
      path: 'sub/hello.txt',
      content: 'hello from tool runner'
    });
    toolSystem.permissions.grant(invocation);

    const result = await toolSystem.runner.run(invocation);
    expect(result.success).toBe(true);
    expect(result.data?.['bytesWritten']).toBe(22);

    // Escape attempt fails
    const escapeInv = makeInvocation('file.write', { path: '../escape.txt', content: 'bad' });
    toolSystem.permissions.grant(escapeInv);
    const escapeResult = await toolSystem.runner.run(escapeInv);
    expect(escapeResult.success).toBe(false);
  });

  it('file.delete deletes a file after approval and rejects escape attempts', async () => {
    const { toolSystem } = makeWorkspaceToolSystem();

    // First write a file
    const writeInv = makeInvocation('file.write', { path: 'to_delete.txt', content: 'delete me' });
    toolSystem.permissions.grant(writeInv);
    await toolSystem.runner.run(writeInv);

    // Now delete it
    const deleteInv = makeInvocation('file.delete', { path: 'to_delete.txt' });
    toolSystem.permissions.grant(deleteInv);
    const deleteResult = await toolSystem.runner.run(deleteInv);
    expect(deleteResult.success).toBe(true);

    // Attempting to delete escaped path fails
    const escapeInv = makeInvocation('file.delete', { path: '../../outside.txt' });
    toolSystem.permissions.grant(escapeInv);
    const escapeResult = await toolSystem.runner.run(escapeInv);
    expect(escapeResult.success).toBe(false);
  });
});

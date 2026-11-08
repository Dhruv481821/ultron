import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  assertSafeWindowsPath,
  createFileReadImplementation,
  createListDirectoryImplementation,
  openConfinedFile,
  resolveRealWorkspacePath
} from '../src/tools/filesystem.js';

/*
 * Regression tests for workspace confinement (ADR-019): symlink escapes,
 * Windows path forms, and hard-link refusal.
 *
 * Symlink tests are skipped on Windows runners without symlink privilege and
 * were NOT run against real Windows/NTFS junctions in this milestone.
 */

const ctx = { signal: new AbortController().signal };

describe('workspace confinement', () => {
  let base: string;
  let workspace: string;
  let outside: string;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'ultron-confine-'));
    workspace = join(base, 'workspace');
    outside = join(base, 'outside');
    mkdirSync(workspace);
    mkdirSync(outside);
    writeFileSync(join(workspace, 'ok.txt'), 'inside');
    writeFileSync(join(outside, 'secret.txt'), 'TOP SECRET');
    mkdirSync(join(workspace, 'sub'));
    writeFileSync(join(workspace, 'sub', 'nested.txt'), 'nested');
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  const read = (path: string) => createFileReadImplementation(workspace)({ path }, ctx);
  const list = (path: string) => createListDirectoryImplementation(workspace)({ path }, ctx);

  it('still reads ordinary files inside the workspace', async () => {
    await expect(read('ok.txt')).resolves.toEqual({ content: 'inside' });
    await expect(read('sub/nested.txt')).resolves.toEqual({ content: 'nested' });
  });

  it('refuses lexical escapes', async () => {
    await expect(read('../outside/secret.txt')).rejects.toThrow(/escapes/);
  });

  it('refuses a file symlink that points outside the workspace', async () => {
    symlinkSync(join(outside, 'secret.txt'), join(workspace, 'link.txt'));

    await expect(read('link.txt')).rejects.toThrow(/escapes/);
  });

  it('refuses a directory symlink that points outside, for read and list', async () => {
    symlinkSync(outside, join(workspace, 'dirlink'), 'dir');

    await expect(read('dirlink/secret.txt')).rejects.toThrow(/escapes/);
    await expect(list('dirlink')).rejects.toThrow(/escapes/);
  });

  /*
   * Windows junctions need no special privilege to create, unlike directory
   * symlinks, so this is the case most likely to run on a stock Windows
   * machine. The outside file EXISTS: with a missing file, realpath fails
   * with ENOENT before the containment comparison runs, which proves nothing
   * about the confinement check itself.
   */
  it('refuses a junction to an outside directory that contains the requested file', async () => {
    symlinkSync(outside, join(workspace, 'junction'), 'junction');

    await expect(read('junction/secret.txt')).rejects.toThrow(/escapes/);
    await expect(list('junction')).rejects.toThrow(/escapes/);
  });

  it('refuses a chain of symlinks that eventually leaves the workspace', async () => {
    symlinkSync(join(outside, 'secret.txt'), join(outside, 'hop.txt'));
    symlinkSync(join(outside, 'hop.txt'), join(workspace, 'chain.txt'));

    await expect(read('chain.txt')).rejects.toThrow(/escapes/);
  });

  it('allows a symlink whose real target stays inside the workspace', async () => {
    symlinkSync(join(workspace, 'ok.txt'), join(workspace, 'alias.txt'));

    await expect(read('alias.txt')).resolves.toEqual({ content: 'inside' });
  });

  it('refuses a sibling directory that merely shares the workspace name prefix', async () => {
    const sibling = join(base, 'workspace-evil');

    mkdirSync(sibling);
    writeFileSync(join(sibling, 'x.txt'), 'x');
    symlinkSync(sibling, join(workspace, 'sib'), 'dir');

    await expect(read('sib/x.txt')).rejects.toThrow(/escapes/);
  });

  it('does not confuse a file whose name starts with two dots with an escape', async () => {
    writeFileSync(join(workspace, '..dots.txt'), 'dots');

    await expect(read('..dots.txt')).resolves.toEqual({ content: 'dots' });
  });

  it('fails closed for a missing path or a dangling symlink', async () => {
    symlinkSync(join(outside, 'nope.txt'), join(workspace, 'dangling.txt'));

    await expect(read('missing.txt')).rejects.toThrow();
    await expect(read('dangling.txt')).rejects.toThrow();
  });

  it('works when the workspace root itself is reached through a symlink', async () => {
    const aliasRoot = join(base, 'ws-alias');

    symlinkSync(workspace, aliasRoot, 'dir');

    await expect(createFileReadImplementation(aliasRoot)({ path: 'ok.txt' }, ctx)).resolves.toEqual(
      { content: 'inside' }
    );
  });

  /*
   * A hard link is the one escape realpath cannot see. openConfinedFile refuses
   * any file with a link count above one (ADR-019, amended by ADR-021).
   */
  it('refuses a hard link to an outside file created inside the workspace', async () => {
    linkSync(join(outside, 'secret.txt'), join(workspace, 'hard.txt'));

    await expect(read('hard.txt')).rejects.toThrow(/hard links/);
  });

  it('refuses a path longer than the limit', async () => {
    await expect(read('a'.repeat(1025))).rejects.toThrow(/too long/);
  });

  it('refuses a file that was swapped for an outside symlink after it was opened', async () => {
    writeFileSync(join(workspace, 'swap.txt'), 'inside');

    await expect(
      openConfinedFile(workspace, 'swap.txt', {
        afterOpen: async () => {
          rmSync(join(workspace, 'swap.txt'));
          symlinkSync(join(outside, 'secret.txt'), join(workspace, 'swap.txt'));
          await Promise.resolve();
        }
      })
    ).rejects.toThrow(/escapes|changed/);
  });

  it('refuses a file that was replaced by a different file after it was opened', async () => {
    writeFileSync(join(workspace, 'swap2.txt'), 'one');

    await expect(
      openConfinedFile(workspace, 'swap2.txt', {
        afterOpen: async () => {
          rmSync(join(workspace, 'swap2.txt'));
          writeFileSync(join(workspace, 'swap2.txt'), 'two');
          await Promise.resolve();
        }
      })
    ).rejects.toThrow(/changed/);
  });

  it('refuses a file larger than the read limit', async () => {
    writeFileSync(join(workspace, 'big.txt'), Buffer.alloc(1_000_001, 97));

    await expect(read('big.txt')).rejects.toThrow(/maximum readable size/);
  });

  it('exposes the real path used for I/O', async () => {
    const real = await resolveRealWorkspacePath(workspace, 'ok.txt');

    expect(real.endsWith('ok.txt')).toBe(true);
  });
});

describe('Windows path guards (pure; not run against a real NTFS volume)', () => {
  it.each([
    'file.txt:hidden',
    'file.txt::$DATA',
    'dir\\file.txt:stream',
    '\\\\server\\share\\x',
    '//server/share/x',
    '\\\\?\\C:\\x',
    '\\\\.\\PhysicalDrive0',
    'CON',
    'nul.txt',
    'sub\\COM1',
    'lpt9.log',
    'trailingdot.',
    'trailingspace ',
    'sub/bad. /x'
  ])('rejects %j', (path) => {
    expect(() => assertSafeWindowsPath(path)).toThrow();
  });

  it.each(['ok.txt', 'sub/dir/file.txt', 'C:\\workspace\\ok.txt', 'console.log', 'a.b.c', '..\\x'])(
    'accepts %j (containment for ".." is checked separately)',
    (path) => {
      expect(() => assertSafeWindowsPath(path)).not.toThrow();
    }
  );

  it('applies the guards only when the platform is win32', async () => {
    const base = mkdtempSync(join(tmpdir(), 'ultron-win-'));

    try {
      writeFileSync(join(base, 'a:b'), 'x'); // legal on POSIX

      await expect(resolveRealWorkspacePath(base, 'a:b', 'linux')).resolves.toContain('a:b');
      await expect(resolveRealWorkspacePath(base, 'a:b', 'win32')).rejects.toThrow(
        /Alternate data streams/
      );
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

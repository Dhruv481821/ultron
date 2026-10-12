import { open, readdir, realpath, stat } from 'node:fs/promises';
import { posix, relative, win32 } from 'node:path';
import type { ToolDefinition } from '@ultron/contracts';
import type { ToolImplementation } from './runner.js';

/**
 * file.read and file.listDirectory (ADR-016).
 *
 * SECURITY BOUNDARY: both tools can only ever resolve a path that stays
 * within the single configured workspace root (ULTRON_WORKSPACE_DIR).
 * Both go through the same resolution functions below - there is no
 * second, inconsistent path-handling code path.
 *
 * Confinement is two-stage (ADR-019):
 *   1. resolveWorkspacePath() - lexical check, no filesystem access.
 *   2. resolveRealWorkspacePath() - fs.realpath() of both the workspace root
 *      and the target, then a containment check on the REAL paths. This
 *      defeats symlinks and Windows junctions that point outside the
 *      workspace. Both tools use it.
 *
 * KNOWN LIMITATIONS, documented not hidden:
 * - Time-of-check/time-of-use: between realpath() and open() an attacker who
 *   can write inside the workspace could swap a path component for a link.
 *   Closing this needs handle-based, no-follow opens, which Node does not
 *   expose portably; true isolation is Phase 2H. Treat the workspace as
 *   trusted-write-only.
 * - Hard links to files outside the workspace are not detectable by path
 *   and are not blocked.
 * - The Windows-specific guards (alternate data streams, reserved device
 *   names, UNC/device prefixes) are unit-tested as pure functions but have
 *   NOT been exercised against a real NTFS volume.
 */

export const FILE_READ_TOOL_ID = 'file.read';
export const FILE_LIST_DIRECTORY_TOOL_ID = 'file.listDirectory';

const MAX_FILE_READ_BYTES = 1_000_000;

/**
 * Resolve a caller-supplied relative path against the trusted workspace
 * root, throwing if the result would fall outside it.
 *
 * The platform argument controls the lexical path semantics. This matters
 * for tests that simulate another platform and prevents the host OS path
 * implementation from changing the security decision.
 *
 * This is an allowlist check (the resolved path must stay within the
 * workspace root), not a denylist of ".." substrings.
 */
export function resolveWorkspacePath(
  workspaceRoot: string,
  requestedPath: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (typeof requestedPath !== 'string' || requestedPath.length === 0) {
    throw new Error('path must be a non-empty string.');
  }

  if (requestedPath.includes('\0')) {
    throw new Error('path must not contain null bytes.');
  }

  const pathModule = platform === 'win32' ? win32 : posix;
  const resolvedRoot = pathModule.resolve(workspaceRoot);
  const resolvedTarget = pathModule.resolve(resolvedRoot, requestedPath);
  const pathSeparator = platform === 'win32' ? win32.sep : posix.sep;

  const isWithinRoot =
    resolvedTarget === resolvedRoot ||
    resolvedTarget.startsWith(resolvedRoot + pathSeparator);

  if (!isWithinRoot) {
    throw new Error('path escapes the configured workspace directory.');
  }

  return resolvedTarget;
}

export function createFileReadToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: FILE_READ_TOOL_ID,
    name: 'Read File',
    description:
      'Reads a UTF-8 text file within the configured local workspace directory. Cannot read anything outside that directory.',
    /*
     * YELLOW, not GREEN: this reads whatever file the caller names within
     * the workspace, not a specific file the owner pre-selected (GREEN's
     * own definition is "owner-selected non-sensitive record"). The
     * workspace scope narrows *where*, not *which file* - that distinction
     * is exactly what YELLOW's "preconfigured narrow scope" is for. See
     * ADR-016.
     */
    riskClassification: 'YELLOW',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Path to the file, relative to the workspace root.'
        }
      },
      required: ['path']
    },
    outputDescription: 'An object containing the file contents: { content: string }',
    timeoutMs: 5_000
  });
}

const WINDOWS_RESERVED_NAMES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/**
 * Windows-only rejection of path forms that bypass ordinary containment:
 * NTFS alternate data streams (`file.txt:stream`), reserved device names
 * (`CON`, `NUL`, `COM1`...), trailing dots/spaces (silently stripped by
 * Win32, so they alias another name) and `\\?\` / UNC / device prefixes.
 * Pure (no filesystem access), so it can be tested on any OS.
 */
export function assertSafeWindowsPath(requestedPath: string): void {
  if (/^[\\/]{2}/.test(requestedPath)) {
    throw new Error('UNC and device paths are not allowed.');
  }

  // A drive prefix (C:\...) is legitimate only as the first two characters.
  const withoutDrive = /^[A-Za-z]:[\\/]/.test(requestedPath)
    ? requestedPath.slice(2)
    : requestedPath;

  if (withoutDrive.includes(':')) {
    throw new Error('Alternate data streams are not allowed.');
  }

  for (const segment of withoutDrive.split(/[\\/]+/)) {
    if (segment === '' || segment === '.' || segment === '..') {
      continue;
    }

    if (WINDOWS_RESERVED_NAMES.test(segment)) {
      throw new Error('Reserved device names are not allowed.');
    }

    if (/[. ]$/.test(segment)) {
      throw new Error('Path segments must not end in a dot or space.');
    }
  }
}

/** `windows` selects case-insensitive comparison and cross-drive detection. */
function isWithin(root: string, target: string, windows: boolean): boolean {
  const normalise = (value: string): string => (windows ? value.toLowerCase() : value);
  const rel = relative(normalise(root), normalise(target));

  return (
    rel === '' ||
    (rel !== '..' &&
      !rel.startsWith(`..${windows ? win32.sep : posix.sep}`) &&
      !(windows && /^[A-Za-z]:/.test(rel)) &&
      !rel.startsWith(windows ? win32.sep : posix.sep))
  );
}

/**
 * Resolve a caller-supplied path to a REAL path inside the workspace.
 *
 * Runs the lexical check, the Windows guards (on win32), then resolves
 * symlinks/junctions with fs.realpath() on both root and target and requires
 * the real target to stay inside the real root. The target must exist.
 * Returns the real path, which callers must use for the actual I/O.
 */
export async function resolveRealWorkspacePath(
  workspaceRoot: string,
  requestedPath: string,
  platform: NodeJS.Platform = process.platform
): Promise<string> {
  if (platform === 'win32' && typeof requestedPath === 'string') {
    assertSafeWindowsPath(requestedPath);
  }

  const lexical = resolveWorkspacePath(workspaceRoot, requestedPath, platform);

  // The filesystem APIs operate using the host OS. When a different
  // platform is explicitly supplied, lexical path semantics are being
  // tested independently from the host filesystem.
  if (platform !== process.platform) {
    return lexical;
  }

  const realRoot = await realpath(
    platform === 'win32' ? win32.resolve(workspaceRoot) : posix.resolve(workspaceRoot)
  );

  const realTarget = await realpath(lexical);

  if (!isWithin(realRoot, realTarget, platform === 'win32')) {
    throw new Error('path escapes the configured workspace directory.');
  }

  return realTarget;
}

export function createFileReadImplementation(workspaceRoot: string): ToolImplementation {
  return async (args): Promise<Record<string, unknown>> => {
    const requestedPath = args['path'];

    if (typeof requestedPath !== 'string') {
      throw new Error("file.read requires a 'path' argument of type string.");
    }

    const absolutePath = await resolveRealWorkspacePath(workspaceRoot, requestedPath);

    // Stat and read through one handle so the size check applies to the
    // file actually read, not to a path that could change in between.
    const handle = await open(absolutePath, 'r');

    try {
      const fileStat = await handle.stat();

      if (!fileStat.isFile()) {
        throw new Error('The requested path is not a file.');
      }

      if (fileStat.size > MAX_FILE_READ_BYTES) {
        throw new Error(
          `File exceeds the maximum readable size of ${MAX_FILE_READ_BYTES.toString()} bytes.`
        );
      }

      const content = await handle.readFile({ encoding: 'utf-8' });

      return { content };
    } finally {
      await handle.close();
    }
  };
}

export function createListDirectoryToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: FILE_LIST_DIRECTORY_TOOL_ID,
    name: 'List Directory',
    description:
      'Lists entries (name and type) in a directory within the configured local workspace directory.',
    /*
     * GREEN: exposes only entry names and file/directory type, not file
     * contents - meaningfully lower sensitivity than file.read.
     */
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description:
            'Path relative to the workspace root. Defaults to the workspace root itself.'
        }
      },
      required: []
    },
    outputDescription:
      'An object containing directory entries: { entries: { name: string, type: "file" | "directory" }[] }',
    timeoutMs: 5_000
  });
}

export function createListDirectoryImplementation(workspaceRoot: string): ToolImplementation {
  return async (args): Promise<Record<string, unknown>> => {
    const requestedPathRaw = args['path'];
    const requestedPath = typeof requestedPathRaw === 'string' ? requestedPathRaw : '.';

    const absolutePath = await resolveRealWorkspacePath(workspaceRoot, requestedPath);
    const dirStat = await stat(absolutePath);

    if (!dirStat.isDirectory()) {
      throw new Error('The requested path is not a directory.');
    }

    const dirEntries = await readdir(absolutePath, { withFileTypes: true });
    const entries = dirEntries.map((entry) => ({
      name: entry.name,
      type: entry.isDirectory() ? 'directory' : 'file'
    }));

    return { entries };
  };
}
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, readFileSync, writeFileSync, type Stats } from 'node:fs';
import { dirname } from 'node:path';
import { restrictFileToCurrentUserWindows } from './file-permissions.js';

/**
 * Per-install API token (ADR-017).
 *
 * The token is the credential that identifies the local owner to the API.
 * It is 32 random bytes, base64url encoded, created once and stored in a
 * file readable only by the current OS user.
 *
 * SECURITY: error messages in this module never contain the token or any
 * part of a token file's content.
 */

export const API_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** Safe-to-display failure while reading or creating the token file. */
export class ApiTokenStorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApiTokenStorageError';
  }
}

export function generateApiToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * Compare a presented credential with the expected token. Both values are
 * hashed first so the comparison runs over equal-length buffers; neither the
 * length nor the content of the expected token can leak through timing.
 */
export function tokensMatch(expected: string, presented: string): boolean {
  const expectedDigest = createHash('sha256').update(expected).digest();
  const presentedDigest = createHash('sha256').update(presented).digest();

  return timingSafeEqual(expectedDigest, presentedDigest);
}

export interface TokenStorageDependencies {
  platform?: NodeJS.Platform;
  /** Windows ACL hardening; injectable so it can be tested on any platform. */
  restrictWindowsPermissions?: (path: string) => boolean;
  generate?: () => string;
}

export interface LoadedApiToken {
  token: string;
  created: boolean;
  /** False when owner-only permissions could not be confirmed (Windows only; POSIX fails closed). */
  permissionsRestricted: boolean;
}

function lstatOrUndefined(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }

    throw new ApiTokenStorageError('The API token file could not be inspected.');
  }
}

function ensureOwnerOnlyPosix(path: string): void {
  const current = lstatOrUndefined(path);

  if (current === undefined) {
    throw new ApiTokenStorageError('The API token file disappeared unexpectedly.');
  }

  if ((current.mode & 0o077) !== 0) {
    try {
      chmodSync(path, 0o600);
    } catch {
      throw new ApiTokenStorageError('The API token file permissions could not be restricted.');
    }

    const rechecked = lstatOrUndefined(path);

    if (rechecked === undefined || (rechecked.mode & 0o077) !== 0) {
      throw new ApiTokenStorageError('The API token file is accessible to other users.');
    }
  }
}

function restrictPermissions(
  path: string,
  platform: NodeJS.Platform,
  dependencies: TokenStorageDependencies
): boolean {
  if (platform === 'win32') {
    const restrict = dependencies.restrictWindowsPermissions ?? restrictFileToCurrentUserWindows;

    return restrict(path);
  }

  ensureOwnerOnlyPosix(path);

  return true;
}

/**
 * Load the API token from `path`, creating it (exclusively, owner-only) when
 * it does not exist. Fails closed on a symlink, a non-regular file, an invalid
 * token, or (POSIX) a file that cannot be made owner-only.
 */
export function loadOrCreateApiToken(
  path: string,
  dependencies: TokenStorageDependencies = {},
  attempt = 0
): LoadedApiToken {
  const platform = dependencies.platform ?? process.platform;

  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });

  const existing = lstatOrUndefined(path);

  if (existing !== undefined) {
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new ApiTokenStorageError('The API token path must be a regular file, not a link.');
    }

    let content: string;

    try {
      content = readFileSync(path, 'utf8').trim();
    } catch {
      throw new ApiTokenStorageError('The API token file could not be read.');
    }

    if (!API_TOKEN_PATTERN.test(content)) {
      throw new ApiTokenStorageError(
        'The API token file is not a valid token. Remove the file and restart to generate a new one.'
      );
    }

    return {
      token: content,
      created: false,
      permissionsRestricted: restrictPermissions(path, platform, dependencies)
    };
  }

  const token = (dependencies.generate ?? generateApiToken)();

  if (!API_TOKEN_PATTERN.test(token)) {
    throw new ApiTokenStorageError('A valid API token could not be generated.');
  }

  try {
    // 'wx' fails if the path already exists (or is a symlink), so an existing
    // file is never overwritten and a planted link is never followed.
    writeFileSync(path, `${token}\n`, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST' && attempt === 0) {
      // Another process created it first: use its token rather than ours.
      return loadOrCreateApiToken(path, dependencies, 1);
    }

    throw new ApiTokenStorageError('The API token file could not be created.');
  }

  return {
    token,
    created: true,
    permissionsRestricted: restrictPermissions(path, platform, dependencies)
  };
}

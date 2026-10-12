import { randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, readFileSync, writeFileSync, type Stats } from 'node:fs';
import { dirname } from 'node:path';
import { restrictFileToCurrentUserWindows } from './file-permissions.js';

/**
 * Per-install audit key (ADR-022).
 *
 * A 32-byte secret used only to authenticate the audit chain heads with
 * HMAC-SHA256. It is generated once, stored base64url-encoded in a file that
 * only the current OS user can read, and held in memory by the audit service.
 * It is never written to the database, a log, an audit event or an API
 * response, and error messages here never contain any part of it.
 */

export const AUDIT_KEY_BYTES = 32;

/** 32 bytes in base64url, without padding. */
export const AUDIT_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface AuditKeyMaterial {
  key: Buffer;
  /**
   * True only for the run that generated the key. An unauthenticated chain
   * head may be adopted (sealed) only in such a run; with an existing key it
   * is treated as tampering.
   */
  createdNow: boolean;
}

/** Safe-to-display failure while reading or creating the audit key file. */
export class AuditKeyStorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuditKeyStorageError';
  }
}

export interface AuditKeyStorageDependencies {
  platform?: NodeJS.Platform;
  /** Windows ACL hardening; injectable so it can be tested on any platform. */
  restrictWindowsPermissions?: (path: string) => boolean;
  /**
   * When false a missing key file is an error instead of being generated.
   * Set when the audit history was already sealed with a key (ADR-023): a
   * fresh key would not authenticate it, and silently replacing the key would
   * hide that the old one is gone.
   */
  allowCreate?: boolean;
}

/** A fresh in-memory key, for databases that do not outlive the process. */
export function createEphemeralAuditKey(): AuditKeyMaterial {
  return { key: randomBytes(AUDIT_KEY_BYTES), createdNow: true };
}

function lstatOrUndefined(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }

    throw new AuditKeyStorageError('The audit key file could not be inspected.');
  }
}

function restrictPermissions(
  path: string,
  platform: NodeJS.Platform,
  dependencies: AuditKeyStorageDependencies
): void {
  if (platform === 'win32') {
    const restrict = dependencies.restrictWindowsPermissions ?? restrictFileToCurrentUserWindows;

    // Unlike the API token, the audit key fails closed on Windows too: a key
    // that other local users can read would let them re-seal a forged chain.
    if (!restrict(path)) {
      throw new AuditKeyStorageError('The audit key file permissions could not be restricted.');
    }

    return;
  }

  const current = lstatOrUndefined(path);

  if (current === undefined) {
    throw new AuditKeyStorageError('The audit key file disappeared unexpectedly.');
  }

  if ((current.mode & 0o077) !== 0) {
    try {
      chmodSync(path, 0o600);
    } catch {
      throw new AuditKeyStorageError('The audit key file permissions could not be restricted.');
    }

    const rechecked = lstatOrUndefined(path);

    if (rechecked === undefined || (rechecked.mode & 0o077) !== 0) {
      throw new AuditKeyStorageError('The audit key file is accessible to other users.');
    }
  }
}

/**
 * Load the audit key from `path`, creating it (exclusively, owner-only) when
 * it does not exist. Fails closed on a symlink, a non-regular file, an invalid
 * key, or a file whose permissions cannot be restricted.
 */
export function loadOrCreateAuditKey(
  path: string,
  dependencies: AuditKeyStorageDependencies = {},
  attempt = 0
): AuditKeyMaterial {
  const platform = dependencies.platform ?? process.platform;

  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });

  const existing = lstatOrUndefined(path);

  if (existing !== undefined) {
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new AuditKeyStorageError('The audit key path must be a regular file, not a link.');
    }

    let content: string;

    try {
      content = readFileSync(path, 'utf8').trim();
    } catch {
      throw new AuditKeyStorageError('The audit key file could not be read.');
    }

    if (!AUDIT_KEY_PATTERN.test(content)) {
      throw new AuditKeyStorageError('The audit key file is not a valid key.');
    }

    restrictPermissions(path, platform, dependencies);

    return { key: Buffer.from(content, 'base64url'), createdNow: false };
  }

  if (dependencies.allowCreate === false) {
    throw new AuditKeyStorageError(
      'The audit key file is missing but the audit log was sealed with it, so the log cannot be verified. Restore the key file, or reset the key file and the database together.'
    );
  }

  const key = randomBytes(AUDIT_KEY_BYTES);

  try {
    // 'wx' fails if the path already exists (or is a symlink): an existing
    // key is never overwritten and a planted link is never followed.
    writeFileSync(path, `${key.toString('base64url')}\n`, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST' && attempt === 0) {
      return loadOrCreateAuditKey(path, dependencies, 1);
    }

    throw new AuditKeyStorageError('The audit key file could not be created.');
  }

  restrictPermissions(path, platform, dependencies);

  return { key, createdNow: true };
}

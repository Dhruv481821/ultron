import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  API_TOKEN_PATTERN,
  ApiTokenStorageError,
  generateApiToken,
  loadOrCreateApiToken,
  tokensMatch
} from '../src/security/api-token.js';
import {
  restrictFileToCurrentUserWindows,
  type CommandRunner
} from '../src/security/file-permissions.js';

const isWindows = process.platform === 'win32';

describe('API token generation and comparison', () => {
  it('generates a 43-character base64url token', () => {
    const token = generateApiToken();

    expect(token).toMatch(API_TOKEN_PATTERN);
    expect(token).toHaveLength(43);
  });

  it('generates a different token every time', () => {
    const tokens = new Set(Array.from({ length: 50 }, () => generateApiToken()));

    expect(tokens.size).toBe(50);
  });

  it('matches only an identical token', () => {
    const token = generateApiToken();

    expect(tokensMatch(token, token)).toBe(true);
    expect(tokensMatch(token, generateApiToken())).toBe(false);
    expect(tokensMatch(token, '')).toBe(false);
    expect(tokensMatch(token, `${token}x`)).toBe(false);
    expect(tokensMatch(token, token.slice(0, -1))).toBe(false);
  });
});

describe('API token file storage', () => {
  let workDir: string;
  let tokenPath: string;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'ultron-token-'));
    tokenPath = join(workDir, 'data', 'api-token');
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('creates a new token file with the token and a trailing newline', () => {
    const loaded = loadOrCreateApiToken(tokenPath);

    expect(loaded.created).toBe(true);
    expect(loaded.token).toMatch(API_TOKEN_PATTERN);
    expect(readFileSync(tokenPath, 'utf8')).toBe(`${loaded.token}\n`);
  });

  it('returns the same token on every later load', () => {
    const first = loadOrCreateApiToken(tokenPath);
    const second = loadOrCreateApiToken(tokenPath);

    expect(second.created).toBe(false);
    expect(second.token).toBe(first.token);
  });

  it.skipIf(isWindows)(
    'creates the file owner-only (0600) in an owner-only (0700) directory',
    () => {
      loadOrCreateApiToken(tokenPath);

      expect(statSync(tokenPath).mode & 0o777).toBe(0o600);
      expect(statSync(join(workDir, 'data')).mode & 0o777).toBe(0o700);
    }
  );

  it.skipIf(isWindows)('tightens an existing group/world-readable token file', () => {
    const first = loadOrCreateApiToken(tokenPath);

    chmodSync(tokenPath, 0o644);

    const reloaded = loadOrCreateApiToken(tokenPath);

    expect(reloaded.token).toBe(first.token);
    expect(reloaded.permissionsRestricted).toBe(true);
    expect(statSync(tokenPath).mode & 0o077).toBe(0);
  });

  it('refuses an invalid token file without revealing its content', () => {
    mkdirSync(join(workDir, 'data'), { recursive: true });
    writeFileSync(tokenPath, 'super-secret-garbage-value\n');

    let thrown: unknown;

    try {
      loadOrCreateApiToken(tokenPath);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ApiTokenStorageError);
    expect((thrown as Error).message).not.toContain('super-secret-garbage-value');
    // The bad file is left untouched, not silently regenerated.
    expect(readFileSync(tokenPath, 'utf8')).toBe('super-secret-garbage-value\n');
  });

  it.skipIf(isWindows)('refuses a token path that is a symbolic link', () => {
    mkdirSync(join(workDir, 'data'), { recursive: true });

    const target = join(workDir, 'elsewhere');

    writeFileSync(target, `${generateApiToken()}\n`);
    symlinkSync(target, tokenPath);

    expect(() => loadOrCreateApiToken(tokenPath)).toThrow(ApiTokenStorageError);
  });

  it('refuses a token path that is a directory', () => {
    mkdirSync(tokenPath, { recursive: true });

    expect(() => loadOrCreateApiToken(tokenPath)).toThrow(ApiTokenStorageError);
  });

  it('adopts the other process token when it wins the creation race', () => {
    const winner = generateApiToken();

    const loaded = loadOrCreateApiToken(tokenPath, {
      generate: () => {
        // Simulate another process creating the file after our existence check.
        writeFileSync(tokenPath, `${winner}\n`);

        return generateApiToken();
      }
    });

    expect(loaded.token).toBe(winner);
    expect(loaded.created).toBe(false);
    expect(readFileSync(tokenPath, 'utf8')).toBe(`${winner}\n`);
  });

  it('refuses a generator that produces a malformed token', () => {
    expect(() => loadOrCreateApiToken(tokenPath, { generate: () => 'short' })).toThrow(
      ApiTokenStorageError
    );
  });

  it('applies Windows ACL hardening on win32 and reports whether it succeeded', () => {
    const calls: string[] = [];

    const ok = loadOrCreateApiToken(tokenPath, {
      platform: 'win32',
      restrictWindowsPermissions: (path) => {
        calls.push(path);

        return true;
      }
    });

    expect(calls).toEqual([tokenPath]);
    expect(ok.permissionsRestricted).toBe(true);

    const failed = loadOrCreateApiToken(tokenPath, {
      platform: 'win32',
      restrictWindowsPermissions: () => false
    });

    expect(failed.permissionsRestricted).toBe(false);
  });
});

describe('Windows token-file ACL hardening (injected runner; not run on real Windows)', () => {
  const sid = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
  const whoamiOutput = `"DESKTOP-ABC\\someone","${sid}"\r\n`;

  function recordingRunner(responses: Record<string, string | Error>): {
    run: CommandRunner;
    calls: { executable: string; args: ReadonlyArray<string> }[];
  } {
    const calls: { executable: string; args: ReadonlyArray<string> }[] = [];

    return {
      calls,
      run: (executable, args) => {
        calls.push({ executable, args });

        const key = /whoami/i.test(executable) ? 'whoami' : 'icacls';
        const response = responses[key];

        if (response instanceof Error) {
          throw response;
        }

        return response ?? '';
      }
    };
  }

  it('removes inheritance and grants access only to the current user SID', () => {
    const { run, calls } = recordingRunner({ whoami: whoamiOutput, icacls: 'processed' });

    expect(restrictFileToCurrentUserWindows('C:\\data\\api-token', run)).toBe(true);

    expect(calls).toHaveLength(2);
    expect(calls[1]?.executable).toMatch(/icacls\.exe$/);
    expect(calls[1]?.args).toEqual([
      'C:\\data\\api-token',
      '/inheritance:r',
      '/grant:r',
      `*${sid}:F`
    ]);
  });

  it('passes the file path as a single argument without shell interpretation', () => {
    const { run, calls } = recordingRunner({ whoami: whoamiOutput });
    const hostilePath = 'C:\\data\\x" & calc.exe & "';

    restrictFileToCurrentUserWindows(hostilePath, run);

    expect(calls[1]?.args[0]).toBe(hostilePath);
  });

  it('refuses to proceed when no SID can be extracted from the identity output', () => {
    const { run, calls } = recordingRunner({ whoami: 'ERROR: something unexpected' });

    expect(restrictFileToCurrentUserWindows('C:\\data\\api-token', run)).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('reports failure instead of throwing when a command fails', () => {
    const { run } = recordingRunner({
      whoami: whoamiOutput,
      icacls: new Error('Access is denied')
    });

    expect(restrictFileToCurrentUserWindows('C:\\data\\api-token', run)).toBe(false);
  });
});

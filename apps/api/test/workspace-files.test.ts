import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UltronApp } from '../src/app.js';
import { buildAuthedApp } from './helpers/auth.js';
import { loadConfig } from '../src/config.js';

describe('Workspace File Endpoints', () => {
  let ultron: UltronApp | undefined;
  let tempDir: string | undefined;

  afterEach(async () => {
    await ultron?.close();
    if (tempDir) {
      try {
        rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  });

  function makeApp(): UltronApp {
    tempDir = mkdtempSync(join(tmpdir(), 'ultron-ws-test-'));
    return buildAuthedApp(
      loadConfig({
        ULTRON_DATABASE_PATH: ':memory:',
        ULTRON_LOG_LEVEL: 'fatal',
        ULTRON_WORKSPACE_DIR: tempDir
      })
    );
  }

  it('lists, creates, reads, and deletes workspace files safely', async () => {
    ultron = makeApp();

    // 1. Initial list is empty
    const listInitial = await ultron.app.inject({
      method: 'GET',
      url: '/v1/workspace/files'
    });
    expect(listInitial.statusCode).toBe(200);
    expect(listInitial.json().files).toHaveLength(0);

    // 2. Create a file
    const createRes = await ultron.app.inject({
      method: 'POST',
      url: '/v1/workspace/files',
      payload: {
        path: 'sub/docs.txt',
        content: 'Workspace test content'
      }
    });
    expect(createRes.statusCode).toBe(200);
    expect(createRes.json().path).toBe('sub/docs.txt');
    expect(createRes.json().content).toBe('Workspace test content');

    // 3. Read the file
    const readRes = await ultron.app.inject({
      method: 'GET',
      url: '/v1/workspace/files/content?path=sub/docs.txt'
    });
    expect(readRes.statusCode).toBe(200);
    expect(readRes.json().content).toBe('Workspace test content');

    // 4. Escape attempt is rejected
    const escapeRes = await ultron.app.inject({
      method: 'GET',
      url: '/v1/workspace/files/content?path=../../etc/passwd'
    });
    expect(escapeRes.statusCode).toBe(404);

    // 5. Delete file
    const deleteRes = await ultron.app.inject({
      method: 'DELETE',
      url: '/v1/workspace/files?path=sub/docs.txt'
    });
    expect(deleteRes.statusCode).toBe(200);
    expect(deleteRes.json().deleted).toBe(true);

    // 6. Read after delete returns 404
    const readAfterDelete = await ultron.app.inject({
      method: 'GET',
      url: '/v1/workspace/files/content?path=sub/docs.txt'
    });
    expect(readAfterDelete.statusCode).toBe(404);
  });

  it('runs bounded commands in workspace terminal endpoint and blocks prohibited commands', async () => {
    ultron = makeApp();

    // 1. Run a valid command (node -e "console.log('hello terminal')")
    const validRes = await ultron.app.inject({
      method: 'POST',
      url: '/v1/workspace/terminal',
      payload: {
        command: 'node -e "console.log(\'hello terminal\')"'
      }
    });

    expect(validRes.statusCode).toBe(200);
    const body = validRes.json();
    expect(body.exitCode).toBe(0);
    expect(body.stdout).toContain('hello terminal');

    // 2. Prohibited command is blocked by security policy with 403
    const blockedRes = await ultron.app.inject({
      method: 'POST',
      url: '/v1/workspace/terminal',
      payload: {
        command: 'rm -rf /'
      }
    });

    expect(blockedRes.statusCode).toBe(403);
    expect(blockedRes.json().error.code).toBe('prohibited_command');

    // 3. Empty command returns 400 validation error
    const emptyRes = await ultron.app.inject({
      method: 'POST',
      url: '/v1/workspace/terminal',
      payload: {
        command: '   '
      }
    });

    expect(emptyRes.statusCode).toBe(400);
  });
});

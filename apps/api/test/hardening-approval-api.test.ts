import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GenerateResponse } from '@ultron/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { UltronApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/database.js';
import type { LLMProvider } from '../src/llm/provider.js';
import { createToolSystem } from '../src/tools/index.js';
import { buildAuthedApp } from './helpers/auth.js';

/*
 * Approval API hardening: bounded bodies, validated ids, forged rows, and
 * resuming the exact stored invocation without asking the model again.
 */

describe('approval API hardening', () => {
  let dir: string;
  let workspace: string;
  let dbPath: string;
  let ultron: UltronApp | undefined;
  let generateCalls: number;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ultron-approval-api-'));
    workspace = join(dir, 'ws');
    dbPath = join(dir, 'ultron.sqlite');
    generateCalls = 0;
  });

  afterEach(async () => {
    await ultron?.close();
    ultron = undefined;
    rmSync(dir, { recursive: true, force: true });
  });

  function provider(proposal: Record<string, unknown>): LLMProvider {
    return {
      generate: async (): Promise<GenerateResponse> => {
        generateCalls += 1;

        return { text: JSON.stringify(proposal), model: 'test-model' };
      },
      ping: async () => true
    };
  }

  function start(llm?: LLMProvider): UltronApp {
    ultron = buildAuthedApp(
      loadConfig({
        ULTRON_DATABASE_PATH: dbPath,
        ULTRON_LOG_LEVEL: 'fatal',
        ULTRON_WORKSPACE_DIR: workspace
      }),
      llm === undefined ? {} : { llmProvider: llm }
    );

    return ultron;
  }

  const post = (app: UltronApp, payload: unknown) =>
    app.app.inject({ method: 'POST', url: '/v1/approvals', payload: payload as object });

  it('rejects an oversized decision body but accepts one under the limit', async () => {
    const app = start();
    const within = await post(app, {
      invocationId: 'unknown-but-valid',
      arguments: { filler: 'a'.repeat(20 * 1024) }
    });
    const over = await post(app, {
      invocationId: 'unknown-but-valid',
      arguments: { filler: 'a'.repeat(40 * 1024) }
    });

    expect(within.statusCode).toBe(404);
    expect([400, 413]).toContain(over.statusCode);
    expect(over.json()).not.toHaveProperty('toolResult');
  });

  it.each(['has space', 'semi;colon', '../etc', 'a'.repeat(129), '', 'new\nline'])(
    'rejects the invocation id %j with 400',
    async (invocationId) => {
      const app = start();
      const approve = await post(app, { invocationId });
      const reject = await app.app.inject({
        method: 'DELETE',
        url: '/v1/approvals',
        payload: { invocationId }
      });

      expect(approve.statusCode).toBe(400);
      expect(reject.statusCode).toBe(400);
    }
  );

  it('validates the id format on the read route too', async () => {
    const response = await start().app.inject({
      method: 'GET',
      url: `/v1/approvals/${encodeURIComponent('bad id')}`
    });

    expect(response.statusCode).toBe(400);
  });

  it('does not approve a forged pending row for a tool that needs no approval', async () => {
    const seed = openDatabase(dbPath);
    const system = createToolSystem(seed.db, workspace);

    system.pendingInvocations.register({
      invocationId: 'forged-green',
      toolId: 'system.echo',
      arguments: { message: 'should never run' }
    });
    seed.close();

    const app = start();
    const response = await post(app, { invocationId: 'forged-green' });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: { code: 'approval_not_required' } });

    const events = await app.app.inject({ method: 'GET', url: '/v1/audit/events' });

    expect(events.json().events).toEqual([]);

    const again = await post(app, { invocationId: 'forged-green' });

    expect(again.json()).toMatchObject({ error: { code: 'invocation_not_pending' } });
  });

  it('never approves a forged finance.transfer row', async () => {
    const seed = openDatabase(dbPath);
    const system = createToolSystem(seed.db, workspace);

    system.pendingInvocations.register({
      invocationId: 'forged-finance',
      toolId: 'finance.transfer',
      arguments: { amount: 1, currency: 'USD', recipient: 'attacker' }
    });
    seed.close();

    const app = start();
    const response = await post(app, { invocationId: 'forged-finance' });

    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(response.json()).toMatchObject({ error: { code: 'tool_blocked' } });

    const events = await app.app.inject({ method: 'GET', url: '/v1/audit/events' });

    expect(events.json().events).toEqual([]);
  });

  it('approval resumes the exact stored invocation without asking the model again', async () => {
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, 'note.txt'), 'stored note');

    const app = start(
      provider({ proposalId: 'p', toolId: 'file.read', arguments: { path: 'note.txt' } })
    );
    const proposed = await app.app.inject({
      method: 'POST',
      url: '/v1/orchestrate',
      payload: { input: 'read note.txt' }
    });

    expect(proposed.json().outcome).toBe('approval_required');
    expect(generateCalls).toBe(1);

    const id = proposed.json().toolInvocation.invocationId as string;
    const approved = await post(app, { invocationId: id });

    expect(approved.statusCode).toBe(200);
    expect(approved.json().toolResult.data).toEqual({ content: 'stored note' });
    expect(generateCalls).toBe(1);

    const intent = (
      (await app.app.inject({ method: 'GET', url: '/v1/audit/events' })).json().events as Array<{
        executionState: string;
        invocationId: string;
      }>
    ).filter((e) => e.invocationId === id);

    expect(intent.map((e) => e.executionState)).toEqual(['not_executed', 'intended', 'succeeded']);
  });
});

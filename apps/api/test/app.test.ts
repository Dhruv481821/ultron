import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GenerateResponse } from '@ultron/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { UltronApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { LLMProvider } from '../src/llm/provider.js';
import { buildAuthedApp } from './helpers/auth.js';

function scriptedProvider(proposal: Record<string, unknown>): LLMProvider {
  const response: GenerateResponse = { text: JSON.stringify(proposal), model: 'test-model' };

  return {
    generate: async () => response,
    ping: async () => true
  };
}

describe('ULTRON API foundation', () => {
  let ultron: UltronApp | undefined;
  let workspace: string;

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), 'ultron-app-'));
    writeFileSync(join(workspace, 'note.txt'), 'workspace note');
  });

  afterEach(async () => {
    await ultron?.close();
    ultron = undefined;
    rmSync(workspace, { recursive: true, force: true });
  });

  function start(proposal?: Record<string, unknown>): UltronApp {
    ultron = buildAuthedApp(
      loadConfig({
        ULTRON_DATABASE_PATH: ':memory:',
        ULTRON_LOG_LEVEL: 'fatal',
        ULTRON_WORKSPACE_DIR: workspace
      }),
      proposal === undefined ? {} : { llmProvider: scriptedProvider(proposal) }
    );

    return ultron;
  }

  /** Drive the orchestrator so a YELLOW file.read becomes a real pending invocation. */
  async function proposeFileRead(app: UltronApp): Promise<string> {
    const response = await app.app.inject({
      method: 'POST',
      url: '/v1/orchestrate',
      payload: { input: 'read note.txt' }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().outcome).toBe('approval_required');

    return response.json().toolInvocation.invocationId as string;
  }

  const fileReadProposal = {
    proposalId: 'p-1',
    toolId: 'file.read',
    arguments: { path: 'note.txt' }
  };

  it('starts and exposes the local status boundary', async () => {
    const app = start();

    const response = await app.app.inject({ method: 'GET', url: '/v1/status' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: 'ok', service: 'ultron-api' });
  });

  describe('/v1/approvals', () => {
    it('lists a pending invocation created by the application, with its exact arguments', async () => {
      const app = start(fileReadProposal);
      const id = await proposeFileRead(app);

      const response = await app.app.inject({ method: 'GET', url: '/v1/approvals' });

      expect(response.statusCode).toBe(200);
      expect(response.json().invocations).toHaveLength(1);
      expect(response.json().invocations[0]).toMatchObject({
        invocationId: id,
        toolId: 'file.read',
        arguments: { path: 'note.txt' },
        status: 'pending'
      });
    });

    it('approving a real pending invocation executes it once and returns the result', async () => {
      const app = start(fileReadProposal);
      const id = await proposeFileRead(app);

      const response = await app.app.inject({
        method: 'POST',
        url: '/v1/approvals',
        payload: { invocationId: id }
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        invocationId: id,
        toolId: 'file.read',
        status: 'granted',
        invocationStatus: 'executed',
        toolResult: { success: true, data: { content: 'workspace note' } }
      });
    });

    it('refuses to approve an invocationId the application never created', async () => {
      const app = start();

      const response = await app.app.inject({
        method: 'POST',
        url: '/v1/approvals',
        payload: { invocationId: 'made-up', toolId: 'system.echo', arguments: { message: 'x' } }
      });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ error: { code: 'unknown_invocation' } });
    });

    it('a second approval of the same invocation does not execute again', async () => {
      const app = start(fileReadProposal);
      const id = await proposeFileRead(app);

      await app.app.inject({ method: 'POST', url: '/v1/approvals', payload: { invocationId: id } });
      const again = await app.app.inject({
        method: 'POST',
        url: '/v1/approvals',
        payload: { invocationId: id }
      });

      expect(again.statusCode).toBe(409);
      expect(again.json()).toMatchObject({ error: { code: 'invocation_not_pending' } });

      const events = (await app.app.inject({ method: 'GET', url: '/v1/audit/events' })).json()
        .events as { executionState: string }[];

      expect(events.filter((event) => event.executionState === 'succeeded')).toHaveLength(1);
    });

    it('concurrent approvals run the tool exactly once', async () => {
      const app = start(fileReadProposal);
      const id = await proposeFileRead(app);

      const responses = await Promise.all(
        Array.from({ length: 5 }, () =>
          app.app.inject({ method: 'POST', url: '/v1/approvals', payload: { invocationId: id } })
        )
      );

      expect(responses.filter((r) => r.statusCode === 200)).toHaveLength(1);
      expect(responses.filter((r) => r.statusCode === 409)).toHaveLength(4);
    });

    it('refuses a different tool than the stored invocation and leaves it pending', async () => {
      const app = start(fileReadProposal);
      const id = await proposeFileRead(app);

      const response = await app.app.inject({
        method: 'POST',
        url: '/v1/approvals',
        payload: { invocationId: id, toolId: 'system.echo' }
      });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ error: { code: 'invocation_mismatch' } });

      const stored = await app.app.inject({ method: 'GET', url: `/v1/approvals/${id}` });

      expect(stored.json().status).toBe('pending');
    });

    it('refuses changed arguments and never runs them', async () => {
      const app = start(fileReadProposal);
      const id = await proposeFileRead(app);

      const response = await app.app.inject({
        method: 'POST',
        url: '/v1/approvals',
        payload: { invocationId: id, arguments: { path: '../../etc/passwd' } }
      });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ error: { code: 'invocation_mismatch' } });
    });

    it.each(['policy', 'riskClassification', 'capabilityToken', 'implementation', 'replacement'])(
      'rejects client-supplied %s field',
      async (field) => {
        const app = start(fileReadProposal);
        const id = await proposeFileRead(app);

        const response = await app.app.inject({
          method: 'POST',
          url: '/v1/approvals',
          payload: { invocationId: id, [field]: 'GREEN' }
        });

        expect(response.statusCode).toBe(400);
        expect(response.json()).toMatchObject({ error: { code: 'validation_failed' } });
      }
    );

    it('rejects an approval body missing the invocationId', async () => {
      const app = start();

      const response = await app.app.inject({
        method: 'POST',
        url: '/v1/approvals',
        payload: { toolId: 'system.echo' }
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: { code: 'validation_failed' } });
    });

    it('rejecting a pending invocation prevents it from ever running', async () => {
      const app = start(fileReadProposal);
      const id = await proposeFileRead(app);

      const rejected = await app.app.inject({
        method: 'DELETE',
        url: '/v1/approvals',
        payload: { invocationId: id }
      });

      expect(rejected.statusCode).toBe(200);
      expect(rejected.json()).toMatchObject({ status: 'revoked', invocationStatus: 'rejected' });

      const approve = await app.app.inject({
        method: 'POST',
        url: '/v1/approvals',
        payload: { invocationId: id }
      });

      expect(approve.statusCode).toBe(409);
    });

    it('never approves finance.transfer, even if a client names it', async () => {
      const app = start({
        proposalId: 'p-fin',
        toolId: 'finance.transfer',
        arguments: { amount: 1, recipient: 'acct' }
      });

      const proposed = await app.app.inject({
        method: 'POST',
        url: '/v1/orchestrate',
        payload: { input: 'send money' }
      });

      expect(proposed.json().outcome).toBe('tool_blocked');

      const invocationId = proposed.json().toolInvocation.invocationId as string;
      const response = await app.app.inject({
        method: 'POST',
        url: '/v1/approvals',
        payload: {
          invocationId,
          toolId: 'finance.transfer',
          arguments: { amount: 1, recipient: 'acct' }
        }
      });

      expect(response.statusCode).toBe(404);
      expect((await app.app.inject({ method: 'GET', url: '/v1/approvals' })).json()).toEqual({
        invocations: []
      });
    });
  });

  describe('/v1/audit', () => {
    it('GET /v1/audit/events returns an empty list before any tool has executed', async () => {
      const app = start();

      const response = await app.app.inject({ method: 'GET', url: '/v1/audit/events' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ events: [] });
    });

    it('records grant and reject decisions only for real invocations, in order', async () => {
      const app = start(fileReadProposal);
      const first = await proposeFileRead(app);

      await app.app.inject({
        method: 'POST',
        url: '/v1/approvals',
        payload: { invocationId: first }
      });
      // Unknown ids must not create audit noise or state.
      await app.app.inject({
        method: 'POST',
        url: '/v1/approvals',
        payload: { invocationId: 'nope' }
      });

      const second = await proposeFileRead(app);

      await app.app.inject({
        method: 'DELETE',
        url: '/v1/approvals',
        payload: { invocationId: second }
      });

      const response = await app.app.inject({ method: 'GET', url: '/v1/audit/approvals' });
      const approvalEvents = response.json().approvalEvents as { decision: string }[];

      expect(approvalEvents.map((event) => event.decision)).toEqual(['granted', 'rejected']);
    });

    it('GET /v1/audit/verify reports both chains valid after approval activity', async () => {
      const app = start(fileReadProposal);
      const id = await proposeFileRead(app);

      await app.app.inject({ method: 'POST', url: '/v1/approvals', payload: { invocationId: id } });

      const response = await app.app.inject({ method: 'GET', url: '/v1/audit/verify' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        events: { valid: true, brokenAtIndex: null, reason: null },
        approvalEvents: { valid: true, brokenAtIndex: null, reason: null }
      });
    });
  });
});

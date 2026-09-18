import { afterEach, describe, expect, it } from 'vitest';
import { buildApp, type UltronApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('ULTRON API foundation', () => {
  let ultron: UltronApp | undefined;

  afterEach(async () => {
    await ultron?.close();
  });

  it('starts and exposes the local status boundary', async () => {
    ultron = buildApp(loadConfig({ ULTRON_DATABASE_PATH: ':memory:', ULTRON_LOG_LEVEL: 'fatal' }));

    const response = await ultron.app.inject({ method: 'GET', url: '/v1/status' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: 'ok', service: 'ultron-api' });
  });

  describe('/v1/approvals', () => {
    it('grants approval for an exact invocation of a registered tool', async () => {
      ultron = buildApp(
        loadConfig({ ULTRON_DATABASE_PATH: ':memory:', ULTRON_LOG_LEVEL: 'fatal' })
      );

      const response = await ultron.app.inject({
        method: 'POST',
        url: '/v1/approvals',
        payload: {
          invocationId: 'inv-approve-1',
          toolId: 'system.echo',
          arguments: { message: 'hi' }
        }
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        invocationId: 'inv-approve-1',
        toolId: 'system.echo',
        status: 'granted'
      });
    });

    it('rejects granting approval for an unregistered tool', async () => {
      ultron = buildApp(
        loadConfig({ ULTRON_DATABASE_PATH: ':memory:', ULTRON_LOG_LEVEL: 'fatal' })
      );

      const response = await ultron.app.inject({
        method: 'POST',
        url: '/v1/approvals',
        payload: {
          invocationId: 'inv-approve-2',
          toolId: 'not.a.real.tool',
          arguments: {}
        }
      });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ error: { code: 'unknown_tool' } });
    });

    it('rejects an approval body missing required fields', async () => {
      ultron = buildApp(
        loadConfig({ ULTRON_DATABASE_PATH: ':memory:', ULTRON_LOG_LEVEL: 'fatal' })
      );

      const response = await ultron.app.inject({
        method: 'POST',
        url: '/v1/approvals',
        payload: { toolId: 'system.echo' }
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: { code: 'validation_failed' } });
    });

    it('revokes a previously granted approval', async () => {
      ultron = buildApp(
        loadConfig({ ULTRON_DATABASE_PATH: ':memory:', ULTRON_LOG_LEVEL: 'fatal' })
      );

      const body = {
        invocationId: 'inv-approve-3',
        toolId: 'system.echo',
        arguments: { message: 'hi' }
      };

      await ultron.app.inject({ method: 'POST', url: '/v1/approvals', payload: body });

      const response = await ultron.app.inject({
        method: 'DELETE',
        url: '/v1/approvals',
        payload: body
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        invocationId: body.invocationId,
        toolId: body.toolId,
        status: 'revoked'
      });
    });
  });

  describe('/v1/audit', () => {
    it('GET /v1/audit/events returns an empty list before any tool has executed', async () => {
      ultron = buildApp(
        loadConfig({ ULTRON_DATABASE_PATH: ':memory:', ULTRON_LOG_LEVEL: 'fatal' })
      );

      const response = await ultron.app.inject({ method: 'GET', url: '/v1/audit/events' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ events: [] });
    });

    it('GET /v1/audit/approvals reflects grant and revoke decisions in order', async () => {
      ultron = buildApp(
        loadConfig({ ULTRON_DATABASE_PATH: ':memory:', ULTRON_LOG_LEVEL: 'fatal' })
      );

      const body = {
        invocationId: 'inv-audit-1',
        toolId: 'system.echo',
        arguments: { message: 'hi' }
      };

      await ultron.app.inject({ method: 'POST', url: '/v1/approvals', payload: body });
      await ultron.app.inject({ method: 'DELETE', url: '/v1/approvals', payload: body });

      const response = await ultron.app.inject({ method: 'GET', url: '/v1/audit/approvals' });

      expect(response.statusCode).toBe(200);
      const approvalEvents = response.json().approvalEvents as { decision: string }[];
      expect(approvalEvents).toHaveLength(2);
      expect(approvalEvents[0]?.decision).toBe('granted');
      expect(approvalEvents[1]?.decision).toBe('revoked');
    });

    it('GET /v1/audit/verify reports both chains valid after approval activity', async () => {
      ultron = buildApp(
        loadConfig({ ULTRON_DATABASE_PATH: ':memory:', ULTRON_LOG_LEVEL: 'fatal' })
      );

      await ultron.app.inject({
        method: 'POST',
        url: '/v1/approvals',
        payload: {
          invocationId: 'inv-audit-2',
          toolId: 'system.echo',
          arguments: { message: 'hi' }
        }
      });

      const response = await ultron.app.inject({ method: 'GET', url: '/v1/audit/verify' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        events: { valid: true, brokenAtIndex: null, reason: null },
        approvalEvents: { valid: true, brokenAtIndex: null, reason: null }
      });
    });
  });
});

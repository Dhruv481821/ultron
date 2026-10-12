import { afterEach, describe, expect, it } from 'vitest';
import { buildApp, type UltronApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TEST_API_TOKEN } from './helpers/auth.js';

/*
 * Regression tests for the local API trust boundary (ADR-017).
 *
 * These use buildApp() directly, NOT the authenticated test helper, because
 * they exist to prove that unauthenticated, wrongly-addressed and
 * cross-origin requests are refused.
 */

const baseEnvironment = { ULTRON_DATABASE_PATH: ':memory:', ULTRON_LOG_LEVEL: 'fatal' };

const bearer = { authorization: `Bearer ${TEST_API_TOKEN}` };

describe('local API request guard (ADR-017)', () => {
  let ultron: UltronApp | undefined;

  afterEach(async () => {
    await ultron?.close();
    ultron = undefined;
  });

  function make(extraEnvironment: Record<string, string> = {}): UltronApp {
    ultron = buildApp(loadConfig({ ...baseEnvironment, ...extraEnvironment }), {
      apiToken: TEST_API_TOKEN
    });

    return ultron;
  }

  describe('authentication', () => {
    it('serves only the status route without a token', async () => {
      const response = await make().app.inject({ method: 'GET', url: '/v1/status' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ status: 'ok', service: 'ultron-api' });
    });

    it.each([
      ['GET', '/v1/tasks'],
      ['POST', '/v1/tasks'],
      ['POST', '/v1/orchestrate'],
      ['POST', '/v1/approvals'],
      ['DELETE', '/v1/approvals'],
      ['GET', '/v1/audit/events'],
      ['GET', '/v1/audit/approvals'],
      ['GET', '/v1/audit/verify']
    ] as const)('rejects %s %s without a token', async (method, url) => {
      const response = await make().app.inject({ method, url, payload: {} });

      expect(response.statusCode).toBe(401);
      expect(response.json()).toMatchObject({ error: { code: 'unauthenticated' } });
      expect(response.headers['www-authenticate']).toBe('Bearer');
    });

    it('does not execute the handler for an unauthenticated approval attempt', async () => {
      const app = make().app;

      const response = await app.inject({
        method: 'POST',
        url: '/v1/approvals',
        payload: { invocationId: 'anything' }
      });

      expect(response.statusCode).toBe(401);

      const approvals = await app.inject({
        method: 'GET',
        url: '/v1/audit/approvals',
        headers: bearer
      });

      expect(approvals.json()).toEqual({ approvalEvents: [] });
    });

    it('rejects a wrong token of the correct length', async () => {
      const response = await make().app.inject({
        method: 'GET',
        url: '/v1/tasks',
        headers: { authorization: `Bearer ${'W'.repeat(43)}` }
      });

      expect(response.statusCode).toBe(401);
    });

    it.each([
      ['wrong scheme', `Basic ${TEST_API_TOKEN}`],
      ['no scheme', TEST_API_TOKEN],
      ['empty bearer', 'Bearer '],
      ['bearer with extra parts', `Bearer ${TEST_API_TOKEN} extra`]
    ])('rejects a malformed Authorization header (%s)', async (_label, value) => {
      const response = await make().app.inject({
        method: 'GET',
        url: '/v1/tasks',
        headers: { authorization: value }
      });

      expect(response.statusCode).toBe(401);
    });

    it('never accepts the token in the URL or a non-standard header', async () => {
      const app = make().app;

      const inQuery = await app.inject({
        method: 'GET',
        url: `/v1/tasks?token=${TEST_API_TOKEN}&access_token=${TEST_API_TOKEN}`
      });
      const inCustomHeader = await app.inject({
        method: 'GET',
        url: '/v1/tasks',
        headers: { 'x-api-token': TEST_API_TOKEN, 'x-api-key': TEST_API_TOKEN }
      });

      expect(inQuery.statusCode).toBe(401);
      expect(inCustomHeader.statusCode).toBe(401);
    });

    it('accepts a valid bearer token (scheme is case-insensitive)', async () => {
      const app = make().app;

      const standard = await app.inject({ method: 'GET', url: '/v1/tasks', headers: bearer });
      const lower = await app.inject({
        method: 'GET',
        url: '/v1/tasks',
        headers: { authorization: `bearer ${TEST_API_TOKEN}` }
      });

      expect(standard.statusCode).toBe(200);
      expect(lower.statusCode).toBe(200);
    });

    it('protects unknown routes so routes cannot be enumerated without the token', async () => {
      const app = make().app;

      const anonymous = await app.inject({ method: 'GET', url: '/v1/does-not-exist' });
      const authenticated = await app.inject({
        method: 'GET',
        url: '/v1/does-not-exist',
        headers: bearer
      });

      expect(anonymous.statusCode).toBe(401);
      expect(authenticated.statusCode).toBe(404);
    });

    it('never echoes a presented credential or the real token in an error response', async () => {
      const presented = 'P'.repeat(43);
      const response = await make().app.inject({
        method: 'GET',
        url: '/v1/tasks',
        headers: { authorization: `Bearer ${presented}` }
      });

      const body = response.body;

      expect(body).not.toContain(presented);
      expect(body).not.toContain(TEST_API_TOKEN);
      expect(JSON.stringify(response.headers)).not.toContain(TEST_API_TOKEN);
    });

    it('sets no-store and nosniff headers', async () => {
      const response = await make().app.inject({ method: 'GET', url: '/v1/status' });

      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['x-content-type-options']).toBe('nosniff');
    });

    it('sends no CORS headers (CORS is not relied on as a control)', async () => {
      const response = await make().app.inject({
        method: 'GET',
        url: '/v1/tasks',
        headers: { ...bearer, origin: 'http://127.0.0.1:5173' }
      });

      expect(response.headers['access-control-allow-origin']).toBeUndefined();
    });
  });

  describe('Host header (DNS rebinding defence)', () => {
    it.each([
      'localhost',
      'localhost:3000',
      'LOCALHOST:3000',
      '127.0.0.1',
      '127.0.0.1:3000',
      '[::1]:3000'
    ])('accepts Host %s', async (host) => {
      const response = await make().app.inject({
        method: 'GET',
        url: '/v1/tasks',
        headers: { ...bearer, host }
      });

      expect(response.statusCode).toBe(200);
    });

    it.each([
      'attacker.example',
      'attacker.example:3000',
      '127.0.0.1.attacker.example',
      'localhost.attacker.example',
      'localhost.',
      'localhost:99999',
      'localhost:0',
      'user@localhost',
      'localhost/path',
      '0.0.0.0:3000',
      '192.168.1.10:3000'
    ])('rejects Host %s even with a valid token', async (host) => {
      const response = await make().app.inject({
        method: 'GET',
        url: '/v1/tasks',
        headers: { ...bearer, host }
      });

      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ error: { code: 'forbidden' } });
    });

    it('also applies the Host check to the public status route', async () => {
      const response = await make().app.inject({
        method: 'GET',
        url: '/v1/status',
        headers: { host: 'attacker.example' }
      });

      expect(response.statusCode).toBe(403);
    });

    it('accepts an extra Host only when it is explicitly configured', async () => {
      const app = make({
        ULTRON_HOST: '0.0.0.0',
        ULTRON_ALLOW_NON_LOOPBACK_BIND: 'true',
        ULTRON_ALLOWED_HOSTS: 'ultron.lan'
      }).app;

      const allowed = await app.inject({
        method: 'GET',
        url: '/v1/tasks',
        headers: { ...bearer, host: 'ultron.lan:3000' }
      });
      const other = await app.inject({
        method: 'GET',
        url: '/v1/tasks',
        headers: { ...bearer, host: 'other.lan:3000' }
      });

      expect(allowed.statusCode).toBe(200);
      expect(other.statusCode).toBe(403);
    });
  });

  describe('Origin header', () => {
    it.each(['http://127.0.0.1:5173', 'http://localhost:5173'])(
      'accepts the default dashboard origin %s',
      async (origin) => {
        const response = await make().app.inject({
          method: 'GET',
          url: '/v1/tasks',
          headers: { ...bearer, origin }
        });

        expect(response.statusCode).toBe(200);
      }
    );

    it('accepts a request that carries no Origin header (non-browser clients)', async () => {
      const response = await make().app.inject({
        method: 'GET',
        url: '/v1/tasks',
        headers: bearer
      });

      expect(response.statusCode).toBe(200);
    });

    it.each([
      'http://attacker.example',
      'https://127.0.0.1:5173',
      'http://127.0.0.1:5174',
      'http://127.0.0.1',
      'null',
      'http://localhost:5173.attacker.example'
    ])('rejects Origin %s even with a valid token', async (origin) => {
      const response = await make().app.inject({
        method: 'GET',
        url: '/v1/tasks',
        headers: { ...bearer, origin }
      });

      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ error: { code: 'forbidden' } });
    });

    it('refuses a cross-origin state-changing request before it reaches the handler', async () => {
      const app = make().app;

      const response = await app.inject({
        method: 'POST',
        url: '/v1/tasks',
        headers: { ...bearer, origin: 'http://attacker.example' },
        payload: { title: 'planted by another site' }
      });

      expect(response.statusCode).toBe(403);

      const list = await app.inject({ method: 'GET', url: '/v1/tasks', headers: bearer });

      expect(list.json()).toEqual({ tasks: [] });
    });

    it('honours a configured origin list instead of the default', async () => {
      const app = make({ ULTRON_ALLOWED_ORIGINS: 'http://127.0.0.1:8080' }).app;

      const configured = await app.inject({
        method: 'GET',
        url: '/v1/tasks',
        headers: { ...bearer, origin: 'http://127.0.0.1:8080' }
      });
      const formerDefault = await app.inject({
        method: 'GET',
        url: '/v1/tasks',
        headers: { ...bearer, origin: 'http://127.0.0.1:5173' }
      });

      expect(configured.statusCode).toBe(200);
      expect(formerDefault.statusCode).toBe(403);
    });
  });

  describe('startup credential handling', () => {
    it('refuses a supplied token that does not match the required format', () => {
      expect(() => buildApp(loadConfig(baseEnvironment), { apiToken: 'too-short' })).toThrow(
        'required format'
      );
    });
  });
});

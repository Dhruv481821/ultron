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
});

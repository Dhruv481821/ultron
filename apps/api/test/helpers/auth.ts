import type { FastifyInstance } from 'fastify';
import { buildApp, type AppDependencies, type UltronApp } from '../../src/app.js';
import type { AppConfig } from '../../src/config.js';

/** A syntactically valid (43-character base64url) token used only by tests. */
export const TEST_API_TOKEN = 'T'.repeat(43);

export function authHeaders(): Record<string, string> {
  return { authorization: `Bearer ${TEST_API_TOKEN}` };
}

type InjectOptions = Parameters<FastifyInstance['inject']>[0];

function withAuthorization(options: InjectOptions): InjectOptions {
  const base = typeof options === 'string' ? { method: 'GET' as const, url: options } : options;

  return {
    ...base,
    headers: { ...authHeaders(), ...(base.headers ?? {}) }
  };
}

/**
 * Build the application with the test token and make `app.inject()` send it
 * by default. Tests that exercise the guard itself must use `buildApp()`
 * directly (or pass explicit headers) instead of this helper.
 */
export function buildAuthedApp(config: AppConfig, dependencies: AppDependencies = {}): UltronApp {
  const ultron = buildApp(config, { apiToken: TEST_API_TOKEN, ...dependencies });
  const originalInject = ultron.app.inject.bind(ultron.app) as (
    options: InjectOptions
  ) => ReturnType<FastifyInstance['inject']>;

  (ultron.app as unknown as { inject: unknown }).inject = (options: InjectOptions) =>
    originalInject(withAuthorization(options));

  return ultron;
}

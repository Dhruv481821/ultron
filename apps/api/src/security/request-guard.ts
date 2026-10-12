import type { FastifyInstance } from 'fastify';
import { tokensMatch } from './api-token.js';
import { parseHostHeader } from './network.js';

/**
 * Local API request guard (ADR-017).
 *
 * A single `onRequest` hook, run before any body is parsed, applies in order:
 *
 *   1. Host allowlist     - defeats DNS rebinding (the rebound page still
 *                           sends the attacker's hostname in Host).
 *   2. Origin allowlist   - rejects browser requests from unexpected pages.
 *                           A missing Origin is allowed: non-browser clients
 *                           send none, and the token check below still applies.
 *   3. Bearer token       - the actual authentication. Skipped only for routes
 *                           that explicitly declare `config: { public: true }`.
 *
 * CORS is deliberately NOT relied on: it limits which pages may read a
 * response, it does not authenticate callers.
 *
 * SECURITY: rejections are logged with a reason code only. Header values,
 * and in particular the Authorization header, are never logged or echoed.
 */

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Route may be called without the API token (still Host/Origin checked). */
    public?: boolean;
  }
}

export interface RequestGuardOptions {
  apiToken: string;
  allowedHosts: ReadonlySet<string>;
  allowedOrigins: ReadonlySet<string>;
}

const BEARER_PATTERN = /^Bearer\s+(\S{1,512})$/i;

function extractBearerToken(header: unknown): string | undefined {
  if (typeof header !== 'string') {
    return undefined;
  }

  return BEARER_PATTERN.exec(header)?.[1];
}

export function registerRequestGuard(app: FastifyInstance, options: RequestGuardOptions): void {
  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    reply.header('X-Content-Type-Options', 'nosniff');

    const host = parseHostHeader(request.headers.host);

    if (host === undefined || !options.allowedHosts.has(host)) {
      request.log.warn({ reason: 'host_not_allowed' }, 'Request rejected by the local API guard');

      return reply.status(403).send({
        error: {
          code: 'forbidden',
          message: 'The request host is not allowed.',
          requestId: request.id
        }
      });
    }

    const origin = request.headers.origin;

    if (origin !== undefined && !options.allowedOrigins.has(origin)) {
      request.log.warn({ reason: 'origin_not_allowed' }, 'Request rejected by the local API guard');

      return reply.status(403).send({
        error: {
          code: 'forbidden',
          message: 'The request origin is not allowed.',
          requestId: request.id
        }
      });
    }

    if (request.routeOptions.config.public === true) {
      return;
    }

    const presented = extractBearerToken(request.headers.authorization);

    if (presented === undefined || !tokensMatch(options.apiToken, presented)) {
      request.log.warn({ reason: 'unauthenticated' }, 'Request rejected by the local API guard');

      return reply
        .status(401)
        .header('WWW-Authenticate', 'Bearer')
        .send({
          error: {
            code: 'unauthenticated',
            message: 'A valid API token is required.',
            requestId: request.id
          }
        });
    }

    return;
  });
}

import { randomUUID } from 'node:crypto';
import type { ToolDefinition } from '@ultron/contracts';
import { canonicalizeUrl } from '../browser/url-policy.js';
import { fetchUrl, type FetchResult } from '../browser/fetcher.js';
import { sanitizeHtml } from '../browser/sanitizer.js';
import type { BrowserSupervisor } from '../browser/supervisor.js';
import type {
  ArgumentValidationOutcome,
  ArgumentValidator,
  ToolImplementation,
  ToolExecutionContext
} from './runner.js';

export const BROWSER_TOOL_ID = 'browser.open';

export const browserOpenToolDefinition: ToolDefinition = {
  id: BROWSER_TOOL_ID,
  name: 'Open and Read Web Page',
  description:
    'Fetches a public web page under strict SSRF policy and parses it into bounded, untrusted text. Requires owner approval.',
  riskClassification: 'RED',
  timeoutMs: 30_000, // 30s total budget (18s fetch, 8s render, 4s teardown)
  inputSchema: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        description: 'The canonical http:// or https:// URL to fetch and read.'
      }
    },
    required: ['url'],
    additionalProperties: false
  },
  outputDescription:
    'Bounded untrusted web envelope with extracted page title, text (capped at 64 KiB), and verified link candidates.'
};

export interface BrowserToolDependencies {
  supervisor?: BrowserSupervisor | undefined;
  customFetch?: typeof fetchUrl | undefined;
}

/**
 * Creates the trusted argument validator for `browser.open`.
 * Validates, rejects non-http/https, and normalizes URLs to canonical representation.
 */
export function createBrowserUrlValidator(): ArgumentValidator {
  return (rawArguments: Record<string, unknown>): ArgumentValidationOutcome => {
    const url = rawArguments['url'];
    if (typeof url !== 'string' || url.length === 0) {
      return {
        ok: false,
        reasonCode: 'invalid_arguments',
        message: 'The URL argument must be a non-empty string.'
      };
    }

    const outcome = canonicalizeUrl(url);
    if (!outcome.ok) {
      return {
        ok: false,
        reasonCode: outcome.code,
        message: outcome.message
      };
    }

    return {
      ok: true,
      canonicalArguments: {
        url: outcome.canonicalUrl
      }
    };
  };
}

/**
 * Creates the runner-compatible implementation for `browser.open`.
 */
export function createBrowserOpenImplementation(
  deps: BrowserToolDependencies = {}
): ToolImplementation {
  const fetchFn = deps.customFetch ?? fetchUrl;

  return async (
    argumentsValue: Record<string, unknown>,
    context: ToolExecutionContext
  ): Promise<Record<string, unknown>> => {
    const rawUrl = argumentsValue['url'];
    if (typeof rawUrl !== 'string' || !rawUrl) {
      throw new Error('URL argument is required and must be a string.');
    }

    // 1. Fetch web page with 18s sub-deadline and strict network policy (Stage B)
    const fetchResult: FetchResult = await fetchFn(rawUrl, {
      timeoutMs: 18_000,
      signal: context.signal
    });

    if (!fetchResult.ok) {
      throw new Error(`Fetch failed (${fetchResult.code}): ${fetchResult.message}`);
    }

    // 2. Render and extract content
    if (deps.supervisor) {
      // Sandboxed container execution path (Phase 5b)
      const admission = await deps.supervisor.admit(context.invocationId ?? randomUUID());
      if (!admission.admitted) {
        throw new Error(`Browser admission refused (${admission.code}): ${admission.message}`);
      }

      const renderOutcome = await deps.supervisor.render(
        admission.sessionId,
        {
          protocolVersion: 1,
          canonicalUrl: fetchResult.finalUrl,
          mediaType: fetchResult.contentType,
          charset: 'utf-8',
          body: fetchResult.body
        },
        {
          timeoutMs: 8_000,
          signal: context.signal
        }
      );

      if (!renderOutcome.ok) {
        throw new Error(`Rendering failed (${renderOutcome.code}): ${renderOutcome.message}`);
      }

      return renderOutcome.envelope as unknown as Record<string, unknown>;
    }

    // Direct AST sanitizer path (Phase 5a fallback)
    const envelope = sanitizeHtml(fetchResult.body, rawUrl, fetchResult.finalUrl);
    return envelope as unknown as Record<string, unknown>;
  };
}

/**
 * Convenience helper wrapping definition and execute.
 */
export function createBrowserOpenTool(deps: BrowserToolDependencies = {}) {
  const impl = createBrowserOpenImplementation(deps);

  return {
    definition: browserOpenToolDefinition,
    async execute(
      invocation: { invocationId: string; arguments: Record<string, unknown> },
      options: { signal?: AbortSignal } = {}
    ): Promise<Record<string, unknown>> {
      return impl(invocation.arguments, {
        signal: options.signal ?? new AbortController().signal,
        invocationId: invocation.invocationId
      });
    }
  };
}

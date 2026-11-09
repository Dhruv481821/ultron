import { describe, expect, it, vi } from 'vitest';
import {
  createWebSearchImplementation,
  createWebSearchToolDefinition,
  WEB_SEARCH_TOOL_ID
} from '../src/tools/web-search.js';
import type { ToolExecutionContext } from '../src/tools/runner.js';

describe('Web Search Tool (web.search)', () => {
  it('creates a valid GREEN risk tool definition', () => {
    const def = createWebSearchToolDefinition();
    expect(def.id).toBe(WEB_SEARCH_TOOL_ID);
    expect(def.riskClassification).toBe('GREEN');
    expect(def.inputSchema.required).toContain('query');
  });

  it('rejects missing or empty query', async () => {
    const impl = createWebSearchImplementation();
    const ctx: ToolExecutionContext = {
      invocationId: 'inv-1',
      capabilityToken: 'tok-1',
      signal: new AbortController().signal
    };

    await expect(impl({}, ctx)).rejects.toThrow("web.search requires a non-empty 'query' string.");
    await expect(impl({ query: '   ' }, ctx)).rejects.toThrow("web.search requires a non-empty 'query' string.");
  });

  it('executes search successfully and returns structured results', async () => {
    const impl = createWebSearchImplementation();
    const ctx: ToolExecutionContext = {
      invocationId: 'inv-2',
      capabilityToken: 'tok-2',
      signal: new AbortController().signal
    };

    // Mock fetch for deterministic testing
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      text: async () => `
        <div class="result">
          <a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fquantum">Quantum Computing Overview</a>
          <a class="result__snippet">Quantum computers use qubits to perform complex calculations exponentially faster.</a>
        </div>
      `
    } as unknown as Response);

    try {
      const res = await impl({ query: 'quantum computing', maxResults: 3 }, ctx);
      expect(res['query']).toBe('quantum computing');
      expect(res['count']).toBe(1);
      const results = res['results'] as Array<{ title: string; url: string; snippet: string }>;
      expect(results[0]?.title).toBe('Quantum Computing Overview');
      expect(results[0]?.url).toBe('https://example.com/quantum');
      expect(results[0]?.snippet).toContain('Quantum computers use qubits');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('falls back to Wikipedia when DuckDuckGo fails', async () => {
    const impl = createWebSearchImplementation();
    const ctx: ToolExecutionContext = {
      invocationId: 'inv-3',
      capabilityToken: 'tok-3',
      signal: new AbortController().signal
    };

    const originalFetch = globalThis.fetch;
    // 1st call fails (DDG)
    // 2nd call succeeds (Wikipedia)
    globalThis.fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error('Network timeout'))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          query: {
            search: [
              {
                title: 'Alan Turing',
                snippet: 'Alan Mathison Turing was an English mathematician, computer scientist...',
                pageid: 1234
              }
            ]
          }
        })
      } as unknown as Response);

    try {
      const res = await impl({ query: 'Alan Turing', maxResults: 2 }, ctx);
      expect(res['query']).toBe('Alan Turing');
      expect(res['count']).toBe(1);
      const results = res['results'] as Array<{ title: string; url: string; snippet: string }>;
      expect(results[0]?.title).toBe('Alan Turing');
      expect(results[0]?.url).toBe('https://en.wikipedia.org/wiki/Alan_Turing');
      expect(results[0]?.snippet).toContain('Alan Mathison Turing');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

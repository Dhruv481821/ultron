import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildAuthedApp } from './helpers/auth.js';
import type { AppConfig } from '../src/config.js';
import { MultiProviderRouter, type LLMProvider } from '../src/llm/index.js';

describe('MultiProviderRouter (ADR-038 Unified Multi-Provider Architecture)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  const fullConfig: AppConfig = {
    host: '127.0.0.1',
    port: 3000,
    databasePath: ':memory:',
    logLevel: 'info',
    workspaceDir: process.cwd(),
    llmProvider: 'multi',
    defaultCloudProvider: 'gemini',
    ollamaBaseUrl: 'http://127.0.0.1:11434',
    ollamaModel: 'llama3.2',
    allowRemoteLlm: true,
    llmTimeoutMs: 5000,
    apiTokenPath: './data/api-token',
    allowedHosts: [],
    allowedOrigins: [],
    allowNonLoopbackBind: false,
    approvalTtlMs: 300000,
    enableBrowser: false,
    browserReviewToken: '',
    geminiApiKey: 'test-gemini-key',
    geminiModel: 'gemini-2.5-flash',
    anthropicApiKey: 'test-anthropic-key',
    anthropicModel: 'claude-3-5-sonnet-20241022',
    openaiApiKey: 'test-openai-key',
    openaiModel: 'gpt-4o'
  };

  it('initializes all active providers and enumerates them', () => {
    const router = new MultiProviderRouter(fullConfig);

    expect(router.configuredProviders).toContain('gemini');
    expect(router.configuredProviders).toContain('anthropic');
    expect(router.configuredProviders).toContain('openai');
    expect(router.configuredProviders).toContain('ollama');

    const models = router.availableModels;
    expect(models.length).toBe(4);
    expect(models.some((m) => m.provider === 'gemini' && m.default)).toBe(true);
    expect(models.some((m) => m.provider === 'anthropic')).toBe(true);
    expect(models.some((m) => m.provider === 'openai')).toBe(true);
    expect(models.some((m) => m.provider === 'ollama')).toBe(true);
  });

  it('routes to Google Gemini when model begins with gemini or gemini:', async () => {
    let capturedUrl = '';
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      capturedUrl = String(url);
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Response from Gemini.' }] } }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const router = new MultiProviderRouter(fullConfig);

    const res1 = await router.generate({ prompt: 'Hello', model: 'gemini:gemini-2.5-pro' });
    expect(res1.text).toBe('Response from Gemini.');
    expect(capturedUrl).toContain('generativelanguage.googleapis.com');
    expect(capturedUrl).toContain('gemini-2.5-pro');

    const res2 = await router.generate({ prompt: 'Hello', model: 'gemini-1.5-flash' });
    expect(res2.text).toBe('Response from Gemini.');
    expect(capturedUrl).toContain('gemini-1.5-flash');
  });

  it('routes to Anthropic Claude when model begins with claude or anthropic:', async () => {
    let capturedUrl = '';
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      capturedUrl = String(url);
      return new Response(
        JSON.stringify({
          id: 'msg-1',
          content: [{ type: 'text', text: 'Response from Claude.' }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const router = new MultiProviderRouter(fullConfig);

    const res = await router.generate({ prompt: 'Hello', model: 'claude-3-5-sonnet-20241022' });
    expect(res.text).toBe('Response from Claude.');
    expect(capturedUrl).toContain('api.anthropic.com');
  });

  it('routes to OpenAI when model begins with gpt- or openai:', async () => {
    let capturedUrl = '';
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      capturedUrl = String(url);
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Response from GPT-4o.' } }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const router = new MultiProviderRouter(fullConfig);

    const res = await router.generate({ prompt: 'Hello', model: 'openai:gpt-4o-mini' });
    expect(res.text).toBe('Response from GPT-4o.');
    expect(capturedUrl).toContain('api.openai.com');
  });

  it('routes to default provider when no model is specified', async () => {
    let capturedUrl = '';
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      capturedUrl = String(url);
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Default Gemini response.' }] } }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const router = new MultiProviderRouter(fullConfig);
    const res = await router.generate({ prompt: 'Hello' });
    expect(res.text).toBe('Default Gemini response.');
    expect(capturedUrl).toContain('generativelanguage.googleapis.com');
  });

  it('performs automatic resilient failover when primary provider fails', async () => {
    let callCount = 0;
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      callCount++;
      const urlStr = String(url);

      // First call is to Gemini (default) -> simulate HTTP 429 rate limit
      if (urlStr.includes('generativelanguage.googleapis.com')) {
        return new Response(
          JSON.stringify({ error: { code: 429, message: 'Resource exhausted (quota exceeded)' } }),
          { status: 429, headers: { 'Content-Type': 'application/json' } }
        );
      }

      // Fallback call is to Anthropic -> succeeds!
      if (urlStr.includes('api.anthropic.com')) {
        return new Response(
          JSON.stringify({
            id: 'msg-fallback',
            model: 'claude-3-5-sonnet-20241022',
            content: [{ type: 'text', text: 'Resilient fallback from Claude.' }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response('{}', { status: 500 });
    });

    const router = new MultiProviderRouter(fullConfig, { enableFallback: true });
    const res = await router.generate({ prompt: 'Hello' });

    expect(res.text).toBe('Resilient fallback from Claude.');
    expect(callCount).toBeGreaterThanOrEqual(2);
  });

  it('exposes GET /v1/llm/providers with all configured providers in Fastify app', async () => {
    const ultron = buildAuthedApp(fullConfig);

    const res = await ultron.app.inject({
      method: 'GET',
      url: '/v1/llm/providers'
    });

    expect(res.statusCode).toBe(200);
    const json = JSON.parse(res.body);

    expect(json.configuredProviders).toEqual(['gemini', 'anthropic', 'openai', 'ollama']);
    expect(json.defaultProvider).toBe('gemini');
    expect(json.availableModels.length).toBe(4);
    expect(json.allowRemoteLlm).toBe(true);

    await ultron.close();
  });

  it('passes requested model in POST /v1/orchestrate through to provider', async () => {
    let capturedModel = '';
    const mockProvider: LLMProvider = {
      generate: vi.fn().mockImplementation(async (req) => {
        capturedModel = req.model || '';
        return { text: 'Orchestrated reply', model: req.model || 'default' };
      }),
      ping: vi.fn().mockResolvedValue(true)
    };

    const ultron = buildAuthedApp(fullConfig, { llmProvider: mockProvider });

    const res = await ultron.app.inject({
      method: 'POST',
      url: '/v1/orchestrate',
      payload: {
        input: 'Calculate the total revenue',
        model: 'openai:gpt-4o'
      }
    });

    expect(res.statusCode).toBe(200);
    expect(capturedModel).toBe('openai:gpt-4o');

    await ultron.close();
  });

  it('intelligently routes coding tasks to Claude and search tasks to Gemini', async () => {
    let capturedUrl = '';
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      capturedUrl = String(url);
      if (capturedUrl.includes('anthropic')) {
        return new Response(
          JSON.stringify({
            id: 'msg-claude',
            content: [{ type: 'text', text: 'Claude code solution.' }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (capturedUrl.includes('generativelanguage')) {
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Gemini search results.' }] } }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 200 });
    });

    const router = new MultiProviderRouter(fullConfig);

    // 1. Coding query without explicit model -> routes to Anthropic Claude
    const codingRes = await router.generate({
      prompt: 'Write a TypeScript function to parse JSON safely'
    });
    expect(codingRes.text).toBe('Claude code solution.');
    expect(capturedUrl).toContain('api.anthropic.com');

    // 2. Web search query without explicit model -> routes to Gemini
    const searchRes = await router.generate({
      prompt: 'Search the web for the latest advancements in AI models'
    });
    expect(searchRes.text).toBe('Gemini search results.');
    expect(capturedUrl).toContain('generativelanguage.googleapis.com');

    // 3. Conversational directive: "Ask Gemini to explain quantum physics"
    const directiveRes = await router.generate({
      prompt: 'Ask Gemini to explain quantum physics simply'
    });
    expect(directiveRes.text).toBe('Gemini search results.');
    expect(capturedUrl).toContain('generativelanguage.googleapis.com');
  });
});

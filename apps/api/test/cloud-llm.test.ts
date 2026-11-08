import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, type AppConfig } from '../src/config.js';
import {
  createLLMProvider,
  createGeminiProvider,
  createAnthropicProvider,
  createOpenAIProvider,
  LLMProviderError
} from '../src/llm/index.js';

describe('Remote Cloud Model Adapters (ADR-038)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  const baseConfig: AppConfig = {
    host: '127.0.0.1',
    port: 3000,
    databasePath: ':memory:',
    logLevel: 'info',
    workspaceDir: process.cwd(),
    llmProvider: 'none',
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
    geminiApiKey: 'test-gemini-key-12345',
    geminiModel: 'gemini-2.5-flash',
    anthropicApiKey: 'test-anthropic-key-67890',
    anthropicModel: 'claude-3-5-sonnet-20241022',
    openaiApiKey: 'test-openai-key-abcde',
    openaiModel: 'gpt-4o'
  };

  // -------------------------------------------------------------------------
  // 1. Google Gemini Adapter
  // -------------------------------------------------------------------------
  describe('1. Google Gemini Provider Adapter', () => {
    it('refuses initialization if allowRemoteLlm is false', () => {
      const cfg = { ...baseConfig, allowRemoteLlm: false };
      expect(() => createGeminiProvider(cfg)).toThrow(LLMProviderError);
      expect(() => createGeminiProvider(cfg)).toThrow(/ULTRON_ALLOW_REMOTE_LLM=true/);
    });

    it('refuses initialization if GEMINI_API_KEY is missing', () => {
      const cfg = { ...baseConfig, geminiApiKey: undefined };
      expect(() => createGeminiProvider(cfg)).toThrow(LLMProviderError);
      expect(() => createGeminiProvider(cfg)).toThrow(/GEMINI_API_KEY/);
    });

    it('sends unredacted prompt over HTTPS with x-goog-api-key header', async () => {
      let capturedUrl = '';
      let capturedHeaders: Record<string, string> = {};
      let capturedBody: any = null;

      global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        capturedUrl = String(url);
        capturedHeaders = (init?.headers as Record<string, string>) || {};
        capturedBody = JSON.parse(String(init?.body || '{}'));

        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: 'Gemini synthesis response for owner.' }],
                  role: 'model'
                },
                finishReason: 'STOP'
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      });

      const provider = createGeminiProvider(baseConfig);
      const personalPrompt =
        'Personal note: Contact John Doe at john@personal.org for confidential handover.';
      const res = await provider.generate({ prompt: personalPrompt });

      expect(res.text).toBe('Gemini synthesis response for owner.');
      expect(res.model).toBe('gemini-2.5-flash');

      // Verify HTTPS and host
      expect(capturedUrl).toContain('https://generativelanguage.googleapis.com');
      expect(capturedUrl).toContain('gemini-2.5-flash:generateContent');

      // Verify header authentication (not in query params)
      expect(capturedHeaders['x-goog-api-key']).toBe('test-gemini-key-12345');

      // Verify unredacted prompt fidelity: zero synthetic masking or truncation
      expect(capturedBody.contents[0].parts[0].text).toBe(personalPrompt);
    });

    it('redacts API key from error messages on provider failure', async () => {
      global.fetch = vi.fn().mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                code: 400,
                message: 'Invalid request containing test-gemini-key-12345 in parameter.'
              }
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          )
        )
      );

      const provider = createGeminiProvider(baseConfig);
      await expect(provider.generate({ prompt: 'test' })).rejects.toThrow(LLMProviderError);

      try {
        await provider.generate({ prompt: 'test' });
      } catch (err: any) {
        expect(err.message).not.toContain('test-gemini-key-12345');
        expect(err.message).toContain('[REDACTED_KEY]');
      }
    });

    it('rejects empty generated text response', async () => {
      global.fetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: { parts: [{ text: '   ' }] }
              }
            ]
          }),
          { status: 200 }
        )
      );

      const provider = createGeminiProvider(baseConfig);
      await expect(provider.generate({ prompt: 'test' })).rejects.toThrow(/empty generated text/);
    });

    it('probes connectivity via ping()', async () => {
      global.fetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
      const provider = createGeminiProvider(baseConfig);
      expect(await provider.ping()).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 2. Anthropic Claude Adapter
  // -------------------------------------------------------------------------
  describe('2. Anthropic Claude Provider Adapter', () => {
    it('refuses initialization if allowRemoteLlm is false', () => {
      const cfg = { ...baseConfig, allowRemoteLlm: false };
      expect(() => createAnthropicProvider(cfg)).toThrow(LLMProviderError);
    });

    it('refuses initialization if ANTHROPIC_API_KEY is missing', () => {
      const cfg = { ...baseConfig, anthropicApiKey: undefined };
      expect(() => createAnthropicProvider(cfg)).toThrow(LLMProviderError);
      expect(() => createAnthropicProvider(cfg)).toThrow(/ANTHROPIC_API_KEY/);
    });

    it('sends unredacted prompt over HTTPS with x-api-key and anthropic-version', async () => {
      let capturedUrl = '';
      let capturedHeaders: Record<string, string> = {};
      let capturedBody: any = null;

      global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        capturedUrl = String(url);
        capturedHeaders = (init?.headers as Record<string, string>) || {};
        capturedBody = JSON.parse(String(init?.body || '{}'));

        return new Response(
          JSON.stringify({
            id: 'msg-123',
            model: 'claude-3-5-sonnet-20241022',
            content: [{ type: 'text', text: 'Anthropic Claude generated response.' }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      });

      const provider = createAnthropicProvider(baseConfig);
      const personalPrompt =
        'Strictly unredacted: Process project files with budget $50,000 and client Alice.';
      const res = await provider.generate({ prompt: personalPrompt });

      expect(res.text).toBe('Anthropic Claude generated response.');
      expect(res.model).toBe('claude-3-5-sonnet-20241022');

      expect(capturedUrl).toBe('https://api.anthropic.com/v1/messages');
      expect(capturedHeaders['x-api-key']).toBe('test-anthropic-key-67890');
      expect(capturedHeaders['anthropic-version']).toBe('2023-06-01');
      expect(capturedBody.messages[0].content).toBe(personalPrompt);
    });

    it('redacts API key from error messages on provider failure', async () => {
      global.fetch = vi.fn().mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                type: 'invalid_request_error',
                message: 'Authentication error for test-anthropic-key-67890.'
              }
            }),
            { status: 401 }
          )
        )
      );

      const provider = createAnthropicProvider(baseConfig);
      try {
        await provider.generate({ prompt: 'test' });
      } catch (err: any) {
        expect(err.message).not.toContain('test-anthropic-key-67890');
        expect(err.message).toContain('[REDACTED_KEY]');
      }
    });

    it('probes connectivity via ping()', async () => {
      global.fetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
      const provider = createAnthropicProvider(baseConfig);
      expect(await provider.ping()).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 3. OpenAI Adapter
  // -------------------------------------------------------------------------
  describe('3. OpenAI Provider Adapter', () => {
    it('refuses initialization if allowRemoteLlm is false', () => {
      const cfg = { ...baseConfig, allowRemoteLlm: false };
      expect(() => createOpenAIProvider(cfg)).toThrow(LLMProviderError);
    });

    it('refuses initialization if OPENAI_API_KEY is missing', () => {
      const cfg = { ...baseConfig, openaiApiKey: undefined };
      expect(() => createOpenAIProvider(cfg)).toThrow(LLMProviderError);
      expect(() => createOpenAIProvider(cfg)).toThrow(/OPENAI_API_KEY/);
    });

    it('sends unredacted prompt over HTTPS with Bearer Authorization', async () => {
      let capturedUrl = '';
      let capturedHeaders: Record<string, string> = {};
      let capturedBody: any = null;

      global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        capturedUrl = String(url);
        capturedHeaders = (init?.headers as Record<string, string>) || {};
        capturedBody = JSON.parse(String(init?.body || '{}'));

        return new Response(
          JSON.stringify({
            id: 'chatcmpl-123',
            model: 'gpt-4o',
            choices: [
              {
                message: { role: 'assistant', content: 'OpenAI GPT-4o output.' }
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      });

      const provider = createOpenAIProvider(baseConfig);
      const personalPrompt = 'Confidential client roadmap draft for 2026.';
      const res = await provider.generate({ prompt: personalPrompt });

      expect(res.text).toBe('OpenAI GPT-4o output.');
      expect(res.model).toBe('gpt-4o');

      expect(capturedUrl).toBe('https://api.openai.com/v1/chat/completions');
      expect(capturedHeaders['Authorization']).toBe('Bearer test-openai-key-abcde');
      expect(capturedBody.messages[0].content).toBe(personalPrompt);
    });

    it('redacts API key from error messages on provider failure', async () => {
      global.fetch = vi.fn().mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                message: 'Invalid token test-openai-key-abcde provided.'
              }
            }),
            { status: 401 }
          )
        )
      );

      const provider = createOpenAIProvider(baseConfig);
      try {
        await provider.generate({ prompt: 'test' });
      } catch (err: any) {
        expect(err.message).not.toContain('test-openai-key-abcde');
        expect(err.message).toContain('[REDACTED_KEY]');
      }
    });

    it('probes connectivity via ping()', async () => {
      global.fetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
      const provider = createOpenAIProvider(baseConfig);
      expect(await provider.ping()).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 4. Configuration & Factory Routing
  // -------------------------------------------------------------------------
  describe('4. Factory Routing and Configuration Security', () => {
    it('selects the requested provider in createLLMProvider', () => {
      const gemini = createLLMProvider({ ...baseConfig, llmProvider: 'gemini' });
      expect(gemini).toBeDefined();

      const anthropic = createLLMProvider({ ...baseConfig, llmProvider: 'anthropic' });
      expect(anthropic).toBeDefined();

      const openai = createLLMProvider({ ...baseConfig, llmProvider: 'openai' });
      expect(openai).toBeDefined();
    });

    it('fails configuration parsing when remote cloud provider is enabled without remote consent', () => {
      expect(() =>
        loadConfig({
          ULTRON_LLM_PROVIDER: 'gemini',
          GEMINI_API_KEY: 'valid-key',
          ULTRON_ALLOW_REMOTE_LLM: 'false'
        })
      ).toThrow(/requires explicit consent via ULTRON_ALLOW_REMOTE_LLM=true/);
    });

    it('fails configuration parsing when API key is missing for the selected cloud provider', () => {
      expect(() =>
        loadConfig({
          ULTRON_LLM_PROVIDER: 'anthropic',
          ULTRON_ALLOW_REMOTE_LLM: 'true'
        })
      ).toThrow(/ANTHROPIC_API_KEY must be provided/);
    });

    it('successfully loads config when provider, consent, and key are provided', () => {
      const cfg = loadConfig({
        ULTRON_LLM_PROVIDER: 'openai',
        OPENAI_API_KEY: 'sk-test-valid-key',
        ULTRON_ALLOW_REMOTE_LLM: 'true'
      });

      expect(cfg.llmProvider).toBe('openai');
      expect(cfg.openaiApiKey).toBe('sk-test-valid-key');
      expect(cfg.allowRemoteLlm).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 5. Multimodal Vision & Image Ingestion (ADR-039)
  // -------------------------------------------------------------------------
  describe('5. Multimodal Vision & Image Ingestion (ADR-039)', () => {
    const fakeImage = {
      mimeType: 'image/png' as const,
      data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      name: 'screenshot.png'
    };

    it('Google Gemini formats images into inlineData parts with mimeType and base64', async () => {
      let capturedBody: any = null;

      global.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
        capturedBody = JSON.parse(String(init?.body || '{}'));
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: 'Vision analysis of UI screenshot.' }],
                  role: 'model'
                },
                finishReason: 'STOP'
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      });

      const provider = createGeminiProvider(baseConfig);
      const res = await provider.generate({
        prompt: 'Inspect this terminal error.',
        images: [fakeImage]
      });

      expect(res.text).toBe('Vision analysis of UI screenshot.');
      expect(capturedBody.contents[0].parts).toHaveLength(2);
      expect(capturedBody.contents[0].parts[0]).toEqual({ text: 'Inspect this terminal error.' });
      expect(capturedBody.contents[0].parts[1]).toEqual({
        inlineData: {
          mimeType: 'image/png',
          data: fakeImage.data
        }
      });
    });

    it('Anthropic Claude formats images into image content blocks', async () => {
      let capturedBody: any = null;

      global.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
        capturedBody = JSON.parse(String(init?.body || '{}'));
        return new Response(
          JSON.stringify({
            id: 'msg-123',
            model: 'claude-3-5-sonnet-20241022',
            content: [{ type: 'text', text: 'Claude vision report: stack trace on line 42.' }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      });

      const provider = createAnthropicProvider(baseConfig);
      const res = await provider.generate({
        prompt: 'Analyze this stack trace screenshot.',
        images: [fakeImage]
      });

      expect(res.text).toBe('Claude vision report: stack trace on line 42.');
      const userContent = capturedBody.messages[0].content;
      expect(Array.isArray(userContent)).toBe(true);
      expect(userContent).toHaveLength(2);
      expect(userContent[0]).toEqual({
        type: 'image',
        source: {
          type: 'base64',
          media_type: 'image/png',
          data: fakeImage.data
        }
      });
      expect(userContent[1]).toEqual({
        type: 'text',
        text: 'Analyze this stack trace screenshot.'
      });
    });

    it('OpenAI formats images into image_url content parts', async () => {
      let capturedBody: any = null;

      global.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
        capturedBody = JSON.parse(String(init?.body || '{}'));
        return new Response(
          JSON.stringify({
            id: 'chatcmpl-123',
            model: 'gpt-4o',
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: 'OpenAI vision report: Architecture diagram shows microservices.'
                }
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      });

      const provider = createOpenAIProvider(baseConfig);
      const res = await provider.generate({
        prompt: 'Inspect this architecture diagram.',
        images: [fakeImage]
      });

      expect(res.text).toBe('OpenAI vision report: Architecture diagram shows microservices.');
      const userContent = capturedBody.messages[0].content;
      expect(Array.isArray(userContent)).toBe(true);
      expect(userContent).toHaveLength(2);
      expect(userContent[0]).toEqual({
        type: 'text',
        text: 'Inspect this architecture diagram.'
      });
      expect(userContent[1]).toEqual({
        type: 'image_url',
        image_url: {
          url: `data:image/png;base64,${fakeImage.data}`
        }
      });
    });
  });
});

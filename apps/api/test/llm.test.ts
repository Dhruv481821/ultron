import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createLLMProvider, LLMProviderError } from '../src/llm/index.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build an AppConfig with LLM fields overridable, rest forced to test-safe values. */
function makeLLMConfig(
  overrides: Partial<{
    ULTRON_LLM_PROVIDER: string;
    ULTRON_OLLAMA_BASE_URL: string;
    ULTRON_OLLAMA_MODEL: string;
    ULTRON_LLM_TIMEOUT_MS: string;
  }> = {}
) {
  return loadConfig({
    ULTRON_DATABASE_PATH: ':memory:',
    ULTRON_LOG_LEVEL: 'fatal',
    ULTRON_LLM_PROVIDER: 'ollama',
    ULTRON_OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
    ULTRON_OLLAMA_MODEL: 'test-model',
    ULTRON_LLM_TIMEOUT_MS: '5000',
    ...overrides
  });
}

/** A minimal valid Ollama /api/generate response body. */
function ollamaGenerateBody(text = 'Hello from the model', model = 'test-model') {
  return JSON.stringify({ model, response: text, done: true });
}

/** A minimal valid Ollama /api/tags response body. */
function ollamaTagsBody() {
  return JSON.stringify({ models: [] });
}

/** Stub globalThis.fetch to return a controlled Response. */
function stubFetch(response: Response | (() => Promise<Response>)) {
  const fn =
    typeof response === 'function'
      ? vi.fn().mockImplementation(response)
      : vi.fn().mockResolvedValue(response);
  vi.stubGlobal('fetch', fn);
  return fn;
}

function makeOkResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function makeErrorResponse(status: number): Response {
  return new Response('{"error":"upstream error"}', {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

// ---------------------------------------------------------------------------
// Config — LLM fields
// ---------------------------------------------------------------------------

describe('loadConfig — LLM fields', () => {
  it('applies safe local defaults for LLM configuration', () => {
    const config = loadConfig({ ULTRON_DATABASE_PATH: ':memory:' });

    expect(config.llmProvider).toBe('ollama');
    expect(config.ollamaBaseUrl).toBe('http://127.0.0.1:11434');
    expect(config.ollamaModel).toBe('llama3.2');
    expect(config.llmTimeoutMs).toBe(30000);
  });

  it('accepts provider=none', () => {
    const config = makeLLMConfig({ ULTRON_LLM_PROVIDER: 'none' });
    expect(config.llmProvider).toBe('none');
  });

  it('accepts a custom Ollama base URL', () => {
    const config = makeLLMConfig({ ULTRON_OLLAMA_BASE_URL: 'http://127.0.0.1:22222' });
    expect(config.ollamaBaseUrl).toBe('http://127.0.0.1:22222');
  });

  it('accepts a custom model name', () => {
    const config = makeLLMConfig({ ULTRON_OLLAMA_MODEL: 'mistral' });
    expect(config.ollamaModel).toBe('mistral');
  });

  it('accepts a custom timeout', () => {
    const config = makeLLMConfig({ ULTRON_LLM_TIMEOUT_MS: '15000' });
    expect(config.llmTimeoutMs).toBe(15000);
  });

  it('rejects an invalid provider value', () => {
    expect(() => makeLLMConfig({ ULTRON_LLM_PROVIDER: 'openai' })).toThrow(
      'Invalid ULTRON configuration'
    );
  });

  it('rejects a timeout below the minimum', () => {
    expect(() => makeLLMConfig({ ULTRON_LLM_TIMEOUT_MS: '500' })).toThrow(
      'Invalid ULTRON configuration'
    );
  });

  it('rejects a non-URL Ollama base URL', () => {
    expect(() => makeLLMConfig({ ULTRON_OLLAMA_BASE_URL: 'not-a-url' })).toThrow(
      'Invalid ULTRON configuration'
    );
  });
});

// ---------------------------------------------------------------------------
// createLLMProvider — factory
// ---------------------------------------------------------------------------

describe('createLLMProvider', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('returns an LLMProvider with generate and ping methods for ollama', () => {
    const provider = createLLMProvider(makeLLMConfig());
    expect(typeof provider.generate).toBe('function');
    expect(typeof provider.ping).toBe('function');
  });

  it('returns a stub provider for provider=none', () => {
    const provider = createLLMProvider(makeLLMConfig({ ULTRON_LLM_PROVIDER: 'none' }));
    expect(typeof provider.generate).toBe('function');
    expect(typeof provider.ping).toBe('function');
  });
});

// ---------------------------------------------------------------------------
// provider=none stub
// ---------------------------------------------------------------------------

describe('none provider', () => {
  it('generate rejects with provider_not_configured', async () => {
    const provider = createLLMProvider(makeLLMConfig({ ULTRON_LLM_PROVIDER: 'none' }));

    await expect(provider.generate({ prompt: 'hello' })).rejects.toSatisfy(
      (e: unknown) => e instanceof LLMProviderError && e.code === 'provider_not_configured'
    );
  });

  it('ping returns false without making any network call', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const provider = createLLMProvider(makeLLMConfig({ ULTRON_LLM_PROVIDER: 'none' }));
    const result = await provider.ping();

    expect(result).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Ollama adapter — generate — success paths
// ---------------------------------------------------------------------------

describe('Ollama adapter — generate — success', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('returns normalised text and model on a valid response', async () => {
    stubFetch(makeOkResponse(ollamaGenerateBody('The answer is 42', 'test-model')));

    const provider = createLLMProvider(makeLLMConfig());
    const result = await provider.generate({ prompt: 'What is the answer?' });

    expect(result.text).toBe('The answer is 42');
    expect(result.model).toBe('test-model');
  });

  it('sends the configured model when no override is given', async () => {
    const fetchMock = stubFetch(makeOkResponse(ollamaGenerateBody()));

    const provider = createLLMProvider(makeLLMConfig({ ULTRON_OLLAMA_MODEL: 'llama3.2' }));
    await provider.generate({ prompt: 'Hello' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as { model: string };
    expect(body.model).toBe('llama3.2');
  });

  it('sends the per-request model override when provided', async () => {
    const fetchMock = stubFetch(makeOkResponse(ollamaGenerateBody('response', 'codellama')));

    const provider = createLLMProvider(makeLLMConfig());
    const result = await provider.generate({ prompt: 'Write code', model: 'codellama' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as { model: string };
    expect(body.model).toBe('codellama');
    expect(result.model).toBe('codellama');
  });

  it('sends stream:false in the request body', async () => {
    const fetchMock = stubFetch(makeOkResponse(ollamaGenerateBody()));

    const provider = createLLMProvider(makeLLMConfig());
    await provider.generate({ prompt: 'Hello' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as { stream: boolean };
    expect(body.stream).toBe(false);
  });

  it('sends the prompt to the configured Ollama endpoint', async () => {
    const fetchMock = stubFetch(makeOkResponse(ollamaGenerateBody()));

    const provider = createLLMProvider(
      makeLLMConfig({ ULTRON_OLLAMA_BASE_URL: 'http://127.0.0.1:11434' })
    );
    await provider.generate({ prompt: 'Hello' });

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:11434/api/generate');
  });
});

// ---------------------------------------------------------------------------
// Ollama adapter — generate — failure paths
// ---------------------------------------------------------------------------

describe('Ollama adapter — generate — failures', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('throws provider_unavailable when fetch rejects (connection refused)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));

    const provider = createLLMProvider(makeLLMConfig());

    await expect(provider.generate({ prompt: 'Hello' })).rejects.toSatisfy(
      (e: unknown) => e instanceof LLMProviderError && e.code === 'provider_unavailable'
    );
  });

  it('throws request_timeout when the request is aborted', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => {
        const error = new Error('The operation was aborted');
        error.name = 'AbortError';
        return Promise.reject(error);
      })
    );

    const provider = createLLMProvider(makeLLMConfig({ ULTRON_LLM_TIMEOUT_MS: '1000' }));

    await expect(provider.generate({ prompt: 'Hello' })).rejects.toSatisfy(
      (e: unknown) => e instanceof LLMProviderError && e.code === 'request_timeout'
    );
  });

  it('throws provider_error on a non-2xx HTTP response', async () => {
    stubFetch(makeErrorResponse(503));

    const provider = createLLMProvider(makeLLMConfig());

    await expect(provider.generate({ prompt: 'Hello' })).rejects.toSatisfy(
      (e: unknown) => e instanceof LLMProviderError && e.code === 'provider_error'
    );
  });

  it('throws provider_error on a 404 response', async () => {
    stubFetch(makeErrorResponse(404));

    const provider = createLLMProvider(makeLLMConfig());

    await expect(provider.generate({ prompt: 'Hello' })).rejects.toSatisfy(
      (e: unknown) => e instanceof LLMProviderError && e.code === 'provider_error'
    );
  });

  it('throws invalid_response when response body is not valid JSON', async () => {
    stubFetch(new Response('not json at all', { status: 200 }));

    const provider = createLLMProvider(makeLLMConfig());

    await expect(provider.generate({ prompt: 'Hello' })).rejects.toSatisfy(
      (e: unknown) => e instanceof LLMProviderError && e.code === 'invalid_response'
    );
  });

  it('throws invalid_response when response body is missing required fields', async () => {
    stubFetch(makeOkResponse(JSON.stringify({ model: 'x' }))); // missing response + done

    const provider = createLLMProvider(makeLLMConfig());

    await expect(provider.generate({ prompt: 'Hello' })).rejects.toSatisfy(
      (e: unknown) => e instanceof LLMProviderError && e.code === 'invalid_response'
    );
  });

  it('throws invalid_response when response field has wrong type', async () => {
    stubFetch(makeOkResponse(JSON.stringify({ model: 'x', response: 123, done: true })));

    const provider = createLLMProvider(makeLLMConfig());

    await expect(provider.generate({ prompt: 'Hello' })).rejects.toSatisfy(
      (e: unknown) => e instanceof LLMProviderError && e.code === 'invalid_response'
    );
  });

  it('throws empty_response when the generated text is blank', async () => {
    stubFetch(makeOkResponse(JSON.stringify({ model: 'test-model', response: '   ', done: true })));

    const provider = createLLMProvider(makeLLMConfig());

    await expect(provider.generate({ prompt: 'Hello' })).rejects.toSatisfy(
      (e: unknown) => e instanceof LLMProviderError && e.code === 'empty_response'
    );
  });

  it('throws empty_response when response is an empty string', async () => {
    stubFetch(makeOkResponse(JSON.stringify({ model: 'test-model', response: '', done: true })));

    const provider = createLLMProvider(makeLLMConfig());

    await expect(provider.generate({ prompt: 'Hello' })).rejects.toSatisfy(
      (e: unknown) => e instanceof LLMProviderError && e.code === 'empty_response'
    );
  });

  it('LLMProviderError exposes a safe message without secrets', async () => {
    stubFetch(makeErrorResponse(500));

    const provider = createLLMProvider(makeLLMConfig());

    try {
      await provider.generate({ prompt: 'Hello' });
      expect.fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(LLMProviderError);
      const err = e as LLMProviderError;
      expect(err.message).not.toContain('127.0.0.1:11434');
      expect(err.message).not.toContain('password');
      expect(err.message).not.toContain('secret');
      expect(err.name).toBe('LLMProviderError');
    }
  });
});

// ---------------------------------------------------------------------------
// Ollama adapter — ping
// ---------------------------------------------------------------------------

describe('Ollama adapter — ping', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('returns true when Ollama responds with a valid tags response', async () => {
    stubFetch(makeOkResponse(ollamaTagsBody()));

    const provider = createLLMProvider(makeLLMConfig());
    const result = await provider.ping();

    expect(result).toBe(true);
  });

  it('returns false when fetch rejects (Ollama not running)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));

    const provider = createLLMProvider(makeLLMConfig());
    const result = await provider.ping();

    expect(result).toBe(false);
  });

  it('returns false when Ollama returns a non-2xx status', async () => {
    stubFetch(makeErrorResponse(503));

    const provider = createLLMProvider(makeLLMConfig());
    const result = await provider.ping();

    expect(result).toBe(false);
  });

  it('returns false when Ollama tags response has an unexpected shape', async () => {
    stubFetch(makeOkResponse(JSON.stringify({ unexpected: true })));

    const provider = createLLMProvider(makeLLMConfig());
    const result = await provider.ping();

    expect(result).toBe(false);
  });

  it('pings the /api/tags endpoint', async () => {
    const fetchMock = stubFetch(makeOkResponse(ollamaTagsBody()));

    const provider = createLLMProvider(
      makeLLMConfig({ ULTRON_OLLAMA_BASE_URL: 'http://127.0.0.1:11434' })
    );
    await provider.ping();

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:11434/api/tags');
  });

  it('never throws even when fetch throws an unexpected error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unexpected crash')));

    const provider = createLLMProvider(makeLLMConfig());
    await expect(provider.ping()).resolves.toBe(false);
  });
});

// ---------------------------------------------------------------------------
// LLMProviderError
// ---------------------------------------------------------------------------

describe('LLMProviderError', () => {
  it('is an instance of Error', () => {
    const err = new LLMProviderError('provider_unavailable', 'test');
    expect(err).toBeInstanceOf(Error);
  });

  it('has name LLMProviderError', () => {
    const err = new LLMProviderError('provider_unavailable', 'test');
    expect(err.name).toBe('LLMProviderError');
  });

  it('exposes the typed error code', () => {
    const err = new LLMProviderError('request_timeout', 'timed out');
    expect(err.code).toBe('request_timeout');
  });

  it('preserves the message', () => {
    const err = new LLMProviderError('empty_response', 'the model said nothing');
    expect(err.message).toBe('the model said nothing');
  });
});

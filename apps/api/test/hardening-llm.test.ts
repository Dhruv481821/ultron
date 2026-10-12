import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkOllamaBaseUrl, loadConfig, OLLAMA_MODEL_PATTERN } from '../src/config.js';
import { createLLMProvider, LLMProviderError, type LLMProvider } from '../src/llm/index.js';
import {
  MAX_GENERATE_RESPONSE_BYTES,
  MAX_PROMPT_CHARS,
  MAX_TAGS_RESPONSE_BYTES
} from '../src/llm/ollama.js';

/*
 * Ollama endpoint and response limits. The prompt goes to this URL and the
 * reply is untrusted input, so both are constrained.
 */

const env = (extra: Record<string, string> = {}) => ({
  ULTRON_DATABASE_PATH: ':memory:',
  ULTRON_LOG_LEVEL: 'fatal',
  ULTRON_LLM_PROVIDER: 'ollama',
  ...extra
});

describe('Ollama base URL policy', () => {
  it.each([
    'http://127.0.0.1:11434',
    'http://localhost:11434',
    'http://127.0.0.2:11434',
    'http://[::1]:11434'
  ])('accepts loopback %s', (url) => {
    expect(checkOllamaBaseUrl(url, false)).toBeUndefined();
  });

  it.each([
    ['ftp://127.0.0.1', 'http or https'],
    ['file:///etc/passwd', 'http or https'],
    ['http://user:pw@127.0.0.1:11434', 'credentials'],
    ['http://127.0.0.1:11434/api', 'origin only'],
    ['http://127.0.0.1:11434/?x=1', 'origin only'],
    ['http://127.0.0.1:11434/#frag', 'origin only'],
    ['not a url', 'valid URL']
  ])('rejects %s', (url, reason) => {
    expect(checkOllamaBaseUrl(url, true)).toContain(reason);
  });

  it('refuses a remote host without the override, and plain http even with it', () => {
    expect(checkOllamaBaseUrl('https://ollama.example.com', false)).toContain(
      'ULTRON_ALLOW_REMOTE_LLM'
    );
    expect(checkOllamaBaseUrl('http://ollama.example.com', true)).toContain('https');
    expect(checkOllamaBaseUrl('https://ollama.example.com', true)).toBeUndefined();
  });

  it('is enforced by loadConfig and normalised to an origin', () => {
    expect(() => loadConfig(env({ ULTRON_OLLAMA_BASE_URL: 'http://10.0.0.5:11434' }))).toThrow(
      'Invalid ULTRON configuration'
    );
    expect(
      loadConfig(
        env({
          ULTRON_OLLAMA_BASE_URL: 'https://ollama.example.com',
          ULTRON_ALLOW_REMOTE_LLM: 'true'
        })
      ).ollamaBaseUrl
    ).toBe('https://ollama.example.com');
    expect(loadConfig(env()).allowRemoteLlm).toBe(false);
  });

  it('is re-checked when the provider is constructed', () => {
    const config = { ...loadConfig(env()), ollamaBaseUrl: 'http://evil.example.com' };

    expect(() => createLLMProvider(config)).toThrow(/ULTRON_ALLOW_REMOTE_LLM/);
  });

  it.each(['llama3.2', 'library/mistral:7b-q4', 'a.b_c-d'])('accepts model %s', (model) => {
    expect(OLLAMA_MODEL_PATTERN.test(model)).toBe(true);
  });

  it.each(['', ' x', 'a b', '-x', 'a;b', '../x', 'a'.repeat(129), 'x\n'])(
    'rejects model %j',
    (model) => {
      expect(OLLAMA_MODEL_PATTERN.test(model)).toBe(false);
    }
  );
});

describe('Ollama adapter limits', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const provider = (timeout = '5000'): LLMProvider =>
    createLLMProvider(loadConfig(env({ ULTRON_LLM_TIMEOUT_MS: timeout })));

  const okBody = (text = 'hi') => JSON.stringify({ model: 'm', response: text, done: true });

  async function code(promise: Promise<unknown>): Promise<string> {
    try {
      await promise;
    } catch (error) {
      if (error instanceof LLMProviderError) {
        return error.code;
      }

      throw error;
    }

    return 'no_error';
  }

  it('disables redirects on generate and ping', async () => {
    const fetchMock = vi.fn(async () => new Response(okBody()));

    vi.stubGlobal('fetch', fetchMock);

    const llm = provider();

    await llm.generate({ prompt: 'p' });
    await llm.ping();

    for (const call of fetchMock.mock.calls as unknown as Array<[string, RequestInit]>) {
      expect(call[1].redirect).toBe('error');
    }
  });

  it('treats a redirect failure as provider_unavailable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('redirect mode is set to error');
      })
    );

    expect(await code(provider().generate({ prompt: 'p' }))).toBe('provider_unavailable');
  });

  it('rejects an oversized Content-Length without reading the body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(okBody(), {
            headers: { 'content-length': String(MAX_GENERATE_RESPONSE_BYTES + 1) }
          })
      )
    );

    expect(await code(provider().generate({ prompt: 'p' }))).toBe('response_too_large');
  });

  it('stops a streamed body that exceeds the limit with no Content-Length', async () => {
    let pulled = 0;
    const chunk = new Uint8Array(64 * 1024).fill(97);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += chunk.byteLength;
        controller.enqueue(chunk);
      }
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(stream))
    );

    expect(await code(provider().generate({ prompt: 'p' }))).toBe('response_too_large');
    expect(pulled).toBeLessThan(MAX_GENERATE_RESPONSE_BYTES * 2);
  });

  it('cuts off a server that sends headers and then stalls', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            init.signal?.addEventListener('abort', () => {
              controller.error(new DOMException('aborted', 'AbortError'));
            });
          }
        });

        return new Response(stream);
      })
    );

    expect(await code(provider('1000').generate({ prompt: 'p' }))).toBe('request_timeout');
  });

  it('rejects a prompt that is too long and an invalid model before any request', async () => {
    const fetchMock = vi.fn(async () => new Response(okBody()));

    vi.stubGlobal('fetch', fetchMock);

    const llm = provider();

    expect(await code(llm.generate({ prompt: 'x'.repeat(MAX_PROMPT_CHARS + 1) }))).toBe(
      'invalid_request'
    );
    expect(await code(llm.generate({ prompt: 'p', model: 'bad model;' }))).toBe('invalid_request');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an absurdly long model name in the response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ model: 'm'.repeat(500), response: 'hi', done: true }))
      )
    );

    expect(await code(provider().generate({ prompt: 'p' }))).toBe('invalid_response');
  });

  it('ping is false for an oversized or redirecting response and true for a normal one', async () => {
    const llm = provider();

    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () => new Response(JSON.stringify({ models: ['x'.repeat(MAX_TAGS_RESPONSE_BYTES)] }))
      )
    );
    expect(await llm.ping()).toBe(false);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('redirect');
      })
    );
    expect(await llm.ping()).toBe(false);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ models: [] })))
    );
    expect(await llm.ping()).toBe(true);
  });
});

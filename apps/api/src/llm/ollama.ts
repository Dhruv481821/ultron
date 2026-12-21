import type { GenerateRequest, GenerateResponse } from '@ultron/contracts';
import { checkOllamaBaseUrl, OLLAMA_MODEL_PATTERN, type AppConfig } from '../config.js';
import { LLMProviderError, type LLMProvider } from './provider.js';

// ---------------------------------------------------------------------------
// Ollama wire shapes — kept private to this module.
// No other layer should import or depend on these types.
// ---------------------------------------------------------------------------

interface OllamaGenerateBody {
  model: string;
  prompt: string;
  stream: false;
  keep_alive?: string;
  options?: { num_ctx?: number };
  images?: string[];
}

interface OllamaGenerateResponse {
  model: string;
  response: string;
  done: boolean;
}

// Minimal shape needed for the ping health check.
interface OllamaTagsResponse {
  models: unknown[];
}

// ---------------------------------------------------------------------------
// Type guard — validates the generate response shape without exposing it.
// ---------------------------------------------------------------------------

function isOllamaGenerateResponse(value: unknown): value is OllamaGenerateResponse {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>)['model'] === 'string' &&
    typeof (value as Record<string, unknown>)['response'] === 'string' &&
    typeof (value as Record<string, unknown>)['done'] === 'boolean'
  );
}

function isOllamaTagsResponse(value: unknown): value is OllamaTagsResponse {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as Record<string, unknown>)['models'])
  );
}

// ---------------------------------------------------------------------------
// Limits - a provider response is untrusted input
// ---------------------------------------------------------------------------

/** Longest prompt (characters) this adapter will send. */
export const MAX_PROMPT_CHARS = 100_000;

/** Largest /api/generate response body that will be read. */
export const MAX_GENERATE_RESPONSE_BYTES = 1024 * 1024;

/** Largest /api/tags response body that will be read. */
export const MAX_TAGS_RESPONSE_BYTES = 256 * 1024;

/** Longest model name accepted back from the provider. */
const MAX_MODEL_NAME_LENGTH = 128;

/** Availability probe deadline. */
const PING_TIMEOUT_MS = 5000;

/**
 * Read a response body as text, never holding more than `maxBytes`.
 *
 * Rejects before reading when Content-Length already exceeds the limit, and
 * stops reading (cancelling the stream) the moment the running total does,
 * so a hostile or broken server cannot make this process buffer an unbounded
 * body. The caller's AbortSignal covers the read, so a server that sends
 * headers and then stalls is cut off by the same deadline as everything else.
 */
async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'));

  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new LLMProviderError('response_too_large', 'Ollama response exceeded the size limit');
  }

  if (response.body === null) {
    return '';
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let total = 0;
  let text = '';

  for (;;) {
    const { done, value } = await reader.read();

    if (done) {
      break;
    }

    total += value.byteLength;

    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new LLMProviderError('response_too_large', 'Ollama response exceeded the size limit');
    }

    text += decoder.decode(value, { stream: true });
  }

  return text + decoder.decode();
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

/**
 * Ollama HTTP adapter.
 *
 * Uses the Ollama /api/generate endpoint with stream:false (single blocking
 * response, no streaming). All provider-specific paths, response shapes, and
 * error codes are contained here; no other module may import Ollama-specific
 * types or endpoint paths.
 *
 * SECURITY: This adapter sends only the content of GenerateRequest to Ollama.
 * It has no access to filesystem, shell, database, credentials, or any system
 * resource. It must not be extended to relay tool calls, secrets, or
 * environment configuration to the model.
 */
export function createOllamaProvider(config: AppConfig): LLMProvider {
  // Defence in depth: loadConfig() already enforces this, but an AppConfig can
  // be built by other code, and this is where prompts leave the process.
  const urlProblem = checkOllamaBaseUrl(config.ollamaBaseUrl, config.allowRemoteLlm);

  if (urlProblem !== undefined) {
    throw new Error(urlProblem);
  }

  const baseUrl = new URL(config.ollamaBaseUrl).origin;
  const generateUrl = `${baseUrl}/api/generate`;
  const tagsUrl = `${baseUrl}/api/tags`;

  return {
    async generate(request: GenerateRequest): Promise<GenerateResponse> {
      const model =
        request.model ??
        (request.images && request.images.length > 0
          ? config.ollamaVisionModel || 'llava'
          : config.ollamaModel);

      if (!OLLAMA_MODEL_PATTERN.test(model)) {
        throw new LLMProviderError('invalid_request', 'The model name is not acceptable');
      }

      if (typeof request.prompt !== 'string' || request.prompt.length > MAX_PROMPT_CHARS) {
        throw new LLMProviderError('invalid_request', 'The prompt is too long');
      }

      const body: OllamaGenerateBody = {
        model,
        prompt: request.prompt,
        stream: false,
        keep_alive: '24h',
        options: { num_ctx: 4096 },
        ...(request.images && request.images.length > 0
          ? { images: request.images.map((img) => img.data) }
          : {})
      };

      // One deadline covers connecting, the headers AND reading the body.
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), config.llmTimeoutMs);

      try {
        let response: Response;

        try {
          response = await fetch(generateUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            // A redirect would forward the prompt to a host nobody configured.
            redirect: 'error',
            signal: controller.signal
          });
        } catch (error) {
          throw describeTransportFailure(error, config.llmTimeoutMs);
        }

        if (!response.ok) {
          let detail = '';
          try {
            const errText = await readBoundedText(response, 1024);
            const parsed = JSON.parse(errText) as { error?: string };
            if (typeof parsed?.error === 'string' && parsed.error.trim()) {
              const rawErr = parsed.error.trim();
              if (
                rawErr.toLowerCase().includes('multimodal data provided') ||
                rawErr.toLowerCase().includes('does not support multimodal')
              ) {
                detail =
                  ': The selected local model does not support image/vision input. Please switch to a vision model (e.g. Gemini, Claude, GPT-4o, or Ollama llava/minicpm-v).';
              } else {
                detail = `: ${rawErr}`;
              }
            }
          } catch {
            await response.body?.cancel().catch(() => undefined);
          }

          throw new LLMProviderError(
            'provider_error',
            `Ollama returned HTTP ${response.status.toString()}${detail}`
          );
        }

        let text: string;

        try {
          text = await readBoundedText(response, MAX_GENERATE_RESPONSE_BYTES);
        } catch (error) {
          if (error instanceof LLMProviderError) {
            throw error;
          }

          throw describeTransportFailure(error, config.llmTimeoutMs);
        }

        let raw: unknown;

        try {
          raw = JSON.parse(text);
        } catch {
          throw new LLMProviderError('invalid_response', 'Ollama response body was not valid JSON');
        }

        if (!isOllamaGenerateResponse(raw) || raw.model.length > MAX_MODEL_NAME_LENGTH) {
          throw new LLMProviderError(
            'invalid_response',
            'Ollama response did not match the expected shape'
          );
        }

        if (raw.response.trim().length === 0) {
          throw new LLMProviderError('empty_response', 'Ollama returned an empty generated text');
        }

        return { text: raw.response, model: raw.model };
      } finally {
        clearTimeout(timer);
      }
    },

    async ping(): Promise<boolean> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), PING_TIMEOUT_MS);

      try {
        const response = await fetch(tagsUrl, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          redirect: 'error',
          signal: controller.signal
        });

        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);

          return false;
        }

        const raw: unknown = JSON.parse(await readBoundedText(response, MAX_TAGS_RESPONSE_BYTES));

        return isOllamaTagsResponse(raw);
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
      }
    }
  };
}

/** Map a fetch/body failure to a safe typed error (no provider detail leaks). */
function describeTransportFailure(error: unknown, timeoutMs: number): LLMProviderError {
  if (error instanceof Error && error.name === 'AbortError') {
    return new LLMProviderError(
      'request_timeout',
      `Ollama request timed out after ${timeoutMs.toString()}ms`
    );
  }

  return new LLMProviderError(
    'provider_unavailable',
    'Could not connect to the local Ollama service'
  );
}

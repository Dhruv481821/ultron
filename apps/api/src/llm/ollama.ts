import type { GenerateRequest, GenerateResponse } from '@ultron/contracts';
import type { AppConfig } from '../config.js';
import { LLMProviderError, type LLMProvider } from './provider.js';

// ---------------------------------------------------------------------------
// Ollama wire shapes — kept private to this module.
// No other layer should import or depend on these types.
// ---------------------------------------------------------------------------

interface OllamaGenerateBody {
  model: string;
  prompt: string;
  stream: false;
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
  const generateUrl = `${config.ollamaBaseUrl}/api/generate`;
  const tagsUrl = `${config.ollamaBaseUrl}/api/tags`;

  return {
    async generate(request: GenerateRequest): Promise<GenerateResponse> {
      const model = request.model ?? config.ollamaModel;
      const body: OllamaGenerateBody = { model, prompt: request.prompt, stream: false };

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), config.llmTimeoutMs);

      let response: Response;
      try {
        response = await fetch(generateUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal
        });
      } catch (error) {
        clearTimeout(timer);
        if (error instanceof Error && error.name === 'AbortError') {
          throw new LLMProviderError(
            'request_timeout',
            `Ollama request timed out after ${config.llmTimeoutMs}ms`
          );
        }
        throw new LLMProviderError(
          'provider_unavailable',
          'Could not connect to the local Ollama service'
        );
      } finally {
        clearTimeout(timer);
      }

      if (!response.ok) {
        throw new LLMProviderError(
          'provider_error',
          `Ollama returned HTTP ${response.status.toString()}`
        );
      }

      let raw: unknown;
      try {
        raw = await response.json();
      } catch {
        throw new LLMProviderError('invalid_response', 'Ollama response body was not valid JSON');
      }

      if (!isOllamaGenerateResponse(raw)) {
        throw new LLMProviderError(
          'invalid_response',
          'Ollama response did not match the expected shape'
        );
      }

      if (raw.response.trim().length === 0) {
        throw new LLMProviderError('empty_response', 'Ollama returned an empty generated text');
      }

      return { text: raw.response, model: raw.model };
    },

    async ping(): Promise<boolean> {
      const controller = new AbortController();
      // Use a short deadline for the availability probe.
      const timer = setTimeout(() => controller.abort(), 5000);

      try {
        const response = await fetch(tagsUrl, {
          method: 'GET',
          signal: controller.signal
        });
        if (!response.ok) return false;
        const raw: unknown = await response.json();
        return isOllamaTagsResponse(raw);
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
      }
    }
  };
}

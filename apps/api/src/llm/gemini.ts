import type { GenerateRequest, GenerateResponse } from '@ultron/contracts';
import type { AppConfig } from '../config.js';
import { LLMProviderError, type LLMProvider } from './provider.js';
import {
  describeTransportFailure,
  MAX_PROMPT_CHARS,
  MAX_RESPONSE_BYTES,
  readBoundedText
} from './transport.js';

export const GEMINI_API_HOST = 'generativelanguage.googleapis.com';
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash';

interface GeminiPart {
  text?: string;
  inlineData?: {
    mimeType: string;
    data: string;
  };
}

interface GeminiCandidate {
  content?: {
    parts?: GeminiPart[];
    role?: string;
  };
  finishReason?: string;
}

interface GeminiResponse {
  candidates?: GeminiCandidate[];
  error?: {
    code?: number;
    message?: string;
    status?: string;
  };
}

/**
 * Google Gemini API Provider Adapter (ADR-038).
 *
 * Securely connects to Google Generative Language API via HTTPS using the x-goog-api-key header.
 * Transmits sovereign personal AI prompts without synthetic redaction or loss of fidelity.
 */
export function createGeminiProvider(config: AppConfig): LLMProvider {
  if (!config.allowRemoteLlm) {
    throw new LLMProviderError(
      'provider_not_configured',
      'Remote LLM execution is disallowed. Set ULTRON_ALLOW_REMOTE_LLM=true to enable Gemini'
    );
  }

  const apiKey = config.geminiApiKey;
  if (!apiKey || apiKey.trim().length === 0) {
    throw new LLMProviderError('provider_not_configured', 'GEMINI_API_KEY is not configured');
  }

  const defaultModel = config.geminiModel || DEFAULT_GEMINI_MODEL;

  return {
    async generate(request: GenerateRequest): Promise<GenerateResponse> {
      const model = (request.model || defaultModel).trim();

      if (typeof request.prompt !== 'string' || request.prompt.length > MAX_PROMPT_CHARS) {
        throw new LLMProviderError('invalid_request', 'The prompt is too long');
      }

      const endpoint = `https://${GEMINI_API_HOST}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const parts: GeminiPart[] = [{ text: request.prompt }];

      if (request.images && request.images.length > 0) {
        for (const img of request.images) {
          parts.push({
            inlineData: {
              mimeType: img.mimeType,
              data: img.data
            }
          });
        }
      }

      const body = {
        contents: [
          {
            role: 'user',
            parts
          }
        ],
        generationConfig: {
          temperature: 0.2
        }
      };

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), config.llmTimeoutMs);

      try {
        let response: Response;
        try {
          response = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
              'x-goog-api-key': apiKey
            },
            body: JSON.stringify(body),
            redirect: 'error',
            signal: controller.signal
          });
        } catch (error) {
          throw describeTransportFailure('Gemini', error, config.llmTimeoutMs);
        }

        if (!response.ok) {
          let errorDetail = '';
          try {
            const errText = await readBoundedText(response, 2048);
            const parsed = JSON.parse(errText) as GeminiResponse;
            if (parsed.error?.message) {
              // Strip any potential key reflection from Google error messages
              errorDetail = `: ${parsed.error.message.replace(apiKey, '[REDACTED_KEY]')}`;
            }
          } catch {
            await response.body?.cancel().catch(() => undefined);
          }

          throw new LLMProviderError(
            'provider_error',
            `Gemini returned HTTP ${response.status.toString()}${errorDetail}`
          );
        }

        const rawText = await readBoundedText(response, MAX_RESPONSE_BYTES);
        let data: GeminiResponse;
        try {
          data = JSON.parse(rawText) as GeminiResponse;
        } catch {
          throw new LLMProviderError('invalid_response', 'Gemini response body was not valid JSON');
        }

        const candidate = data.candidates?.[0];
        const textPart = candidate?.content?.parts?.find((p) => typeof p.text === 'string');
        const outputText = textPart?.text ?? '';

        if (!outputText || outputText.trim().length === 0) {
          throw new LLMProviderError('empty_response', 'Gemini returned an empty generated text');
        }

        return {
          text: outputText,
          model
        };
      } finally {
        clearTimeout(timer);
      }
    },

    async ping(): Promise<boolean> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);

      try {
        const endpoint = `https://${GEMINI_API_HOST}/v1beta/models/${encodeURIComponent(defaultModel)}`;
        const response = await fetch(endpoint, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'x-goog-api-key': apiKey
          },
          redirect: 'error',
          signal: controller.signal
        });

        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          return false;
        }

        return true;
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
      }
    }
  };
}

import type { GenerateRequest, GenerateResponse } from '@ultron/contracts';
import type { AppConfig } from '../config.js';
import { LLMProviderError, type LLMProvider } from './provider.js';
import {
  describeTransportFailure,
  MAX_PROMPT_CHARS,
  MAX_RESPONSE_BYTES,
  readBoundedText
} from './transport.js';

export const OPENAI_API_HOST = 'api.openai.com';
export const DEFAULT_OPENAI_MODEL = 'gpt-4o';

interface OpenAIMessageContentPart {
  type: 'text' | 'image_url';
  text?: string;
  image_url?: {
    url: string;
  };
}

interface OpenAIChoice {
  index?: number;
  message?: {
    role?: string;
    content?: string | null;
  };
  finish_reason?: string;
}

interface OpenAIResponse {
  id?: string;
  model?: string;
  choices?: OpenAIChoice[];
  error?: {
    message?: string;
    type?: string;
    code?: string | number;
  };
}

/**
 * OpenAI Provider Adapter (ADR-038).
 *
 * Connects securely to OpenAI Chat Completions API v1.
 * Transmits sovereign prompts without artificial redaction or distortion.
 */
export function createOpenAIProvider(config: AppConfig): LLMProvider {
  if (!config.allowRemoteLlm) {
    throw new LLMProviderError(
      'provider_not_configured',
      'Remote LLM execution is disallowed. Set ULTRON_ALLOW_REMOTE_LLM=true to enable OpenAI'
    );
  }

  const apiKey = config.openaiApiKey;
  if (!apiKey || apiKey.trim().length === 0) {
    throw new LLMProviderError('provider_not_configured', 'OPENAI_API_KEY is not configured');
  }

  const defaultModel = config.openaiModel || DEFAULT_OPENAI_MODEL;

  return {
    async generate(request: GenerateRequest): Promise<GenerateResponse> {
      const model = (request.model || defaultModel).trim();

      if (typeof request.prompt !== 'string' || request.prompt.length > MAX_PROMPT_CHARS) {
        throw new LLMProviderError('invalid_request', 'The prompt is too long');
      }

      const endpoint = `https://${OPENAI_API_HOST}/v1/chat/completions`;
      let content: string | OpenAIMessageContentPart[] = request.prompt;
      if (request.images && request.images.length > 0) {
        const parts: OpenAIMessageContentPart[] = [{ type: 'text', text: request.prompt }];
        for (const img of request.images) {
          parts.push({
            type: 'image_url',
            image_url: {
              url: `data:${img.mimeType};base64,${img.data}`
            }
          });
        }
        content = parts;
      }

      const body = {
        model,
        messages: [
          {
            role: 'user',
            content
          }
        ],
        temperature: 0.2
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
              Authorization: `Bearer ${apiKey}`
            },
            body: JSON.stringify(body),
            redirect: 'error',
            signal: controller.signal
          });
        } catch (error) {
          throw describeTransportFailure('OpenAI', error, config.llmTimeoutMs);
        }

        if (!response.ok) {
          let errorDetail = '';
          try {
            const errText = await readBoundedText(response, 2048);
            const parsed = JSON.parse(errText) as OpenAIResponse;
            if (parsed.error?.message) {
              errorDetail = `: ${parsed.error.message.replace(apiKey, '[REDACTED_KEY]')}`;
            }
          } catch {
            await response.body?.cancel().catch(() => undefined);
          }

          throw new LLMProviderError(
            'provider_error',
            `OpenAI returned HTTP ${response.status.toString()}${errorDetail}`
          );
        }

        const rawText = await readBoundedText(response, MAX_RESPONSE_BYTES);
        let data: OpenAIResponse;
        try {
          data = JSON.parse(rawText) as OpenAIResponse;
        } catch {
          throw new LLMProviderError('invalid_response', 'OpenAI response body was not valid JSON');
        }

        const firstChoice = data.choices?.[0];
        const outputText = firstChoice?.message?.content ?? '';

        if (!outputText || outputText.trim().length === 0) {
          throw new LLMProviderError('empty_response', 'OpenAI returned an empty generated text');
        }

        return {
          text: outputText,
          model: data.model || model
        };
      } finally {
        clearTimeout(timer);
      }
    },

    async ping(): Promise<boolean> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);

      try {
        const endpoint = `https://${OPENAI_API_HOST}/v1/models`;
        const response = await fetch(endpoint, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${apiKey}`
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

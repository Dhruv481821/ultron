import type { GenerateRequest, GenerateResponse } from '@ultron/contracts';
import type { AppConfig } from '../config.js';
import { LLMProviderError, type LLMProvider } from './provider.js';
import {
  describeTransportFailure,
  MAX_PROMPT_CHARS,
  MAX_RESPONSE_BYTES,
  readBoundedText
} from './transport.js';

export const ANTHROPIC_API_HOST = 'api.anthropic.com';
export const DEFAULT_ANTHROPIC_MODEL = 'claude-3-5-sonnet-20241022';
export const ANTHROPIC_VERSION = '2023-06-01';

interface AnthropicContentBlock {
  type: string;
  text?: string;
  source?: {
    type: 'base64';
    media_type: string;
    data: string;
  };
}

interface AnthropicResponse {
  id?: string;
  model?: string;
  content?: AnthropicContentBlock[];
  error?: {
    type?: string;
    message?: string;
  };
}

/**
 * Anthropic Claude Provider Adapter (ADR-038).
 *
 * Connects securely to Anthropic Messages API v1.
 * Transmits sovereign prompts without artificial redaction or distortion.
 */
export function createAnthropicProvider(config: AppConfig): LLMProvider {
  if (!config.allowRemoteLlm) {
    throw new LLMProviderError(
      'provider_not_configured',
      'Remote LLM execution is disallowed. Set ULTRON_ALLOW_REMOTE_LLM=true to enable Anthropic'
    );
  }

  const apiKey = config.anthropicApiKey;
  if (!apiKey || apiKey.trim().length === 0) {
    throw new LLMProviderError('provider_not_configured', 'ANTHROPIC_API_KEY is not configured');
  }

  const defaultModel = config.anthropicModel || DEFAULT_ANTHROPIC_MODEL;

  return {
    async generate(request: GenerateRequest): Promise<GenerateResponse> {
      const model = (request.model || defaultModel).trim();

      if (typeof request.prompt !== 'string' || request.prompt.length > MAX_PROMPT_CHARS) {
        throw new LLMProviderError('invalid_request', 'The prompt is too long');
      }

      const endpoint = `https://${ANTHROPIC_API_HOST}/v1/messages`;
      let content: string | AnthropicContentBlock[] = request.prompt;
      if (request.images && request.images.length > 0) {
        const blocks: AnthropicContentBlock[] = [];
        for (const img of request.images) {
          blocks.push({
            type: 'image',
            source: {
              type: 'base64',
              media_type: img.mimeType,
              data: img.data
            }
          });
        }
        blocks.push({
          type: 'text',
          text: request.prompt
        });
        content = blocks;
      }

      const body = {
        model,
        max_tokens: 4096,
        messages: [
          {
            role: 'user',
            content
          }
        ]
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
              'x-api-key': apiKey,
              'anthropic-version': ANTHROPIC_VERSION
            },
            body: JSON.stringify(body),
            redirect: 'error',
            signal: controller.signal
          });
        } catch (error) {
          throw describeTransportFailure('Anthropic', error, config.llmTimeoutMs);
        }

        if (!response.ok) {
          let errorDetail = '';
          try {
            const errText = await readBoundedText(response, 2048);
            const parsed = JSON.parse(errText) as AnthropicResponse;
            if (parsed.error?.message) {
              errorDetail = `: ${parsed.error.message.replace(apiKey, '[REDACTED_KEY]')}`;
            }
          } catch {
            await response.body?.cancel().catch(() => undefined);
          }

          throw new LLMProviderError(
            'provider_error',
            `Anthropic returned HTTP ${response.status.toString()}${errorDetail}`
          );
        }

        const rawText = await readBoundedText(response, MAX_RESPONSE_BYTES);
        let data: AnthropicResponse;
        try {
          data = JSON.parse(rawText) as AnthropicResponse;
        } catch {
          throw new LLMProviderError(
            'invalid_response',
            'Anthropic response body was not valid JSON'
          );
        }

        const textBlocks =
          data.content?.filter((b) => b.type === 'text' && typeof b.text === 'string') || [];
        const outputText = textBlocks
          .map((b) => b.text)
          .join('\n')
          .trim();

        if (outputText.length === 0) {
          throw new LLMProviderError(
            'empty_response',
            'Anthropic returned an empty generated text'
          );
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
        const endpoint = `https://${ANTHROPIC_API_HOST}/v1/models`;
        const response = await fetch(endpoint, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': ANTHROPIC_VERSION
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

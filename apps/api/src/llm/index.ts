import type { AppConfig } from '../config.js';
import { createOllamaProvider } from './ollama.js';
import { createGeminiProvider } from './gemini.js';
import { createAnthropicProvider } from './anthropic.js';
import { createOpenAIProvider } from './openai.js';
import { MultiProviderRouter } from './multi-router.js';
import { LLMProviderError, type LLMProvider } from './provider.js';

export {
  LLMProvider,
  LLMProviderError,
  createOllamaProvider,
  createGeminiProvider,
  createAnthropicProvider,
  createOpenAIProvider,
  MultiProviderRouter
};

/**
 * Construct the LLMProvider implementation selected by the application config (ADR-010, ADR-038).
 *
 * Supports local Ollama, remote cloud providers (Gemini, Anthropic, OpenAI),
 * and the unified MultiProviderRouter allowing simultaneous configuration and dynamic routing.
 */
export function createLLMProvider(config: AppConfig): LLMProvider {
  switch (config.llmProvider) {
    case 'multi':
      return new MultiProviderRouter(config);
    case 'ollama':
      return createOllamaProvider(config);
    case 'gemini':
      return createGeminiProvider(config);
    case 'anthropic':
      return createAnthropicProvider(config);
    case 'openai':
      return createOpenAIProvider(config);
    case 'none':
    default:
      return {
        generate() {
          return Promise.reject(
            new LLMProviderError(
              'provider_not_configured',
              'No LLM provider is configured. Set ULTRON_LLM_PROVIDER to multi, gemini, anthropic, openai, or ollama to enable generation.'
            )
          );
        },
        ping() {
          return Promise.resolve(false);
        }
      };
  }
}

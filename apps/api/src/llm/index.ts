import type { AppConfig } from '../config.js';
import { createOllamaProvider } from './ollama.js';
import { LLMProviderError, type LLMProvider } from './provider.js';

export { LLMProvider, LLMProviderError };

/**
 * Construct the LLMProvider implementation selected by the application config.
 *
 * Returns an LLMProvider that always rejects with 'provider_not_configured'
 * when llmProvider is 'none', so callers get a uniform typed error regardless
 * of whether a real provider is wired up.
 */
export function createLLMProvider(config: AppConfig): LLMProvider {
  if (config.llmProvider === 'ollama') {
    return createOllamaProvider(config);
  }

  // provider === 'none': return a stub that fails cleanly.
  return {
    generate() {
      return Promise.reject(
        new LLMProviderError(
          'provider_not_configured',
          'No LLM provider is configured. Set ULTRON_LLM_PROVIDER=ollama to enable generation.'
        )
      );
    },
    ping() {
      return Promise.resolve(false);
    }
  };
}

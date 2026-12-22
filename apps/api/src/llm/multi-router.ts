import type {
  ActiveModelOption,
  GenerateRequest,
  GenerateResponse,
  LLMProviderType
} from '@ultron/contracts';
import type { AppConfig } from '../config.js';
import { createAnthropicProvider } from './anthropic.js';
import { createGeminiProvider } from './gemini.js';
import { createOllamaProvider } from './ollama.js';
import { createOpenAIProvider } from './openai.js';
import { LLMProviderError, type LLMProvider } from './provider.js';

export interface MultiProviderRegistry {
  gemini?: LLMProvider | undefined;
  anthropic?: LLMProvider | undefined;
  openai?: LLMProvider | undefined;
  ollama?: LLMProvider | undefined;
}

export interface MultiRouterOptions {
  enableFallback?: boolean;
}

/**
 * Unified Multi-Provider LLM Router (ADR-038).
 *
 * Dynamically routes generation requests between Google Gemini, Anthropic Claude,
 * OpenAI, and local Ollama based on explicit model prefixes or automatic detection.
 * Supports resilient automatic failover between providers when configured.
 */
export class MultiProviderRouter implements LLMProvider {
  private readonly providers: MultiProviderRegistry = {};
  private readonly defaultProviderKey: 'gemini' | 'anthropic' | 'openai' | 'ollama';
  private readonly config: AppConfig;
  private readonly enableFallback: boolean;

  constructor(config: AppConfig, options: MultiRouterOptions = {}) {
    this.config = config;
    this.enableFallback = options.enableFallback ?? true;

    // 1. Initialize Google Gemini if key is provided and remote LLM is consented
    if (config.geminiApiKey && config.allowRemoteLlm) {
      try {
        this.providers.gemini = createGeminiProvider(config);
      } catch {
        // Ignored during optional multi-init
      }
    }

    // 2. Initialize Anthropic Claude if key is provided and remote LLM is consented
    if (config.anthropicApiKey && config.allowRemoteLlm) {
      try {
        this.providers.anthropic = createAnthropicProvider(config);
      } catch {
        // Ignored during optional multi-init
      }
    }

    // 3. Initialize OpenAI if key is provided and remote LLM is consented
    if (config.openaiApiKey && config.allowRemoteLlm) {
      try {
        this.providers.openai = createOpenAIProvider(config);
      } catch {
        // Ignored during optional multi-init
      }
    }

    // 4. Initialize Local Ollama
    if (config.ollamaBaseUrl) {
      try {
        this.providers.ollama = createOllamaProvider(config);
      } catch {
        // Ignored during optional multi-init
      }
    }

    // Determine default provider
    if (config.defaultCloudProvider && this.providers[config.defaultCloudProvider]) {
      this.defaultProviderKey = config.defaultCloudProvider;
    } else if (this.providers.gemini) {
      this.defaultProviderKey = 'gemini';
    } else if (this.providers.anthropic) {
      this.defaultProviderKey = 'anthropic';
    } else if (this.providers.openai) {
      this.defaultProviderKey = 'openai';
    } else {
      this.defaultProviderKey = 'ollama';
    }
  }

  get configuredProviders(): LLMProviderType[] {
    const list: LLMProviderType[] = [];
    if (this.providers.gemini) list.push('gemini');
    if (this.providers.anthropic) list.push('anthropic');
    if (this.providers.openai) list.push('openai');
    if (this.providers.ollama) list.push('ollama');
    return list;
  }

  get defaultProvider(): LLMProviderType {
    return this.defaultProviderKey;
  }

  get availableModels(): ActiveModelOption[] {
    const models: ActiveModelOption[] = [];

    if (this.providers.gemini) {
      models.push({
        provider: 'gemini',
        model: this.config.geminiModel || 'gemini-2.5-flash',
        label: `Google Gemini (${this.config.geminiModel || 'gemini-2.5-flash'})`,
        default: this.defaultProviderKey === 'gemini'
      });
    }

    if (this.providers.anthropic) {
      models.push({
        provider: 'anthropic',
        model: this.config.anthropicModel || 'claude-3-5-sonnet-20241022',
        label: `Anthropic Claude (${this.config.anthropicModel || 'claude-3-5-sonnet-20241022'})`,
        default: this.defaultProviderKey === 'anthropic'
      });
    }

    if (this.providers.openai) {
      models.push({
        provider: 'openai',
        model: this.config.openaiModel || 'gpt-4o',
        label: `OpenAI (${this.config.openaiModel || 'gpt-4o'})`,
        default: this.defaultProviderKey === 'openai'
      });
    }

    if (this.providers.ollama) {
      models.push({
        provider: 'ollama',
        model: this.config.ollamaModel || 'llama3.2',
        label: `Local Ollama (${this.config.ollamaModel || 'llama3.2'})`,
        default: this.defaultProviderKey === 'ollama'
      });
      if (
        this.config.ollamaVisionModel &&
        this.config.ollamaVisionModel !== this.config.ollamaModel
      ) {
        models.push({
          provider: 'ollama',
          model: this.config.ollamaVisionModel,
          label: `Local Vision (${this.config.ollamaVisionModel})`
        });
      }
    }

    return models;
  }

  /**
   * Resolves the target provider and clean model name from user input, model string,
   * or cognitive semantic prompt intent (ADR-038 Unified Multi-Model Brain).
   */
  resolveTarget(
    modelStr?: string,
    hasImages?: boolean,
    promptText?: string
  ): {
    providerKey: 'gemini' | 'anthropic' | 'openai' | 'ollama';
    provider: LLMProvider;
    model?: string | undefined;
  } {
    if (!modelStr || modelStr.trim().length === 0) {
      // 1. If request includes images and default is local text-only Ollama, automatically
      // route to a vision-capable cloud provider if available.
      if (hasImages && this.defaultProviderKey === 'ollama') {
        if (this.providers.gemini) {
          return { providerKey: 'gemini', provider: this.providers.gemini };
        }
        if (this.providers.anthropic) {
          return { providerKey: 'anthropic', provider: this.providers.anthropic };
        }
        if (this.providers.openai) {
          return { providerKey: 'openai', provider: this.providers.openai };
        }
        if (this.providers.ollama) {
          return {
            providerKey: 'ollama',
            provider: this.providers.ollama,
            model: this.config.ollamaVisionModel || 'llava'
          };
        }
      }

      // 2. Cognitive & Conversational Intent Routing (ADR-038 Unified Multi-Model Brain)
      if (typeof promptText === 'string' && promptText.trim().length > 0) {
        // Isolate the actual user query from any orchestrator prompt wrapping
        const userMatch = promptText.match(/(?:^|\n)User:\s*([\s\S]*?)(?:\n\nAssistant:|$)/i);
        const userQuery = userMatch && userMatch[1] ? userMatch[1].trim() : promptText;
        const lower = userQuery.toLowerCase();

        // A. Explicit conversational model directives
        if (
          /\b(?:ask|use|using|with|switch\s+to|route\s+to)\s+claude\b/i.test(lower) ||
          /\bclaude\s+(?:sonnet|opus|haiku|3\.5|3\.7)\b/i.test(lower)
        ) {
          if (this.providers.anthropic) {
            return { providerKey: 'anthropic', provider: this.providers.anthropic };
          }
        }

        if (
          /\b(?:ask|use|using|with|switch\s+to|route\s+to)\s+gemini\b/i.test(lower) ||
          /\bgemini\s+(?:flash|pro|2\.0|2\.5|3\.5|3\.8)\b/i.test(lower)
        ) {
          if (this.providers.gemini) {
            return { providerKey: 'gemini', provider: this.providers.gemini };
          }
        }

        if (
          /\b(?:ask|use|using|with|switch\s+to|route\s+to)\s+(?:deepseek|ollama|locally|local\s+model)\b/i.test(lower) ||
          /\bdeepseek(?:-r1)?\b/i.test(lower)
        ) {
          if (this.providers.ollama) {
            return { providerKey: 'ollama', provider: this.providers.ollama };
          }
        }

        if (
          /\b(?:ask|use|using|with|switch\s+to|route\s+to)\s+(?:chatgpt|openai|gpt-?4o?)\b/i.test(lower)
        ) {
          if (this.providers.openai) {
            return { providerKey: 'openai', provider: this.providers.openai };
          }
        }

        // B. Deep code & software architecture specialization -> Claude is premier
        const isCodingTask =
          /\b(?:write|create|implement|refactor|debug|architect)\s+(?:a\s+)?(?:python|typescript|javascript|react|node|rust|c\+\+|sql|database|function|class|api|script|regex|unit\s*test)\b/i.test(lower) ||
          /\b(?:syntax\s*error|stack\s*trace|typeerror|segmentation\s*fault)\b/i.test(lower);
        if (isCodingTask && this.providers.anthropic) {
          return { providerKey: 'anthropic', provider: this.providers.anthropic };
        }

        // C. Deep reasoning / step-by-step thinking
        const isDeepThinking =
          /\b(?:think\s+deeply|deep\s+thinking|think\s+step\s+by\s+step|mathematical\s+proof|solve\s+this\s+riddle|logic\s+puzzle)\b/i.test(lower);
        if (isDeepThinking) {
          if (this.providers.anthropic) {
            return { providerKey: 'anthropic', provider: this.providers.anthropic };
          }
          if (this.providers.gemini) {
            return { providerKey: 'gemini', provider: this.providers.gemini };
          }
        }

        // D. Web research, search, latest events
        const isWebResearch =
          /\b(?:search\s+(?:the\s+)?web|latest\s+news|recent\s+events|who\s+won|current\s+weather|google\s+search)\b/i.test(lower);
        if (isWebResearch && this.providers.gemini) {
          return { providerKey: 'gemini', provider: this.providers.gemini };
        }

        // E. Complex reasoning, strategy, coding, analysis -> prefer cloud Gemini when available
        const isComplexReasoning =
          lower.length > 100 ||
          /\b(?:plan|strategy|campaign|architect|debug|refactor|explain|compare|analyze|summarize|write\s+code|script)\b/i.test(
            lower
          );
        if (isComplexReasoning && this.providers.gemini) {
          return { providerKey: 'gemini', provider: this.providers.gemini };
        }
      }

      const defaultProv = this.providers[this.defaultProviderKey];
      if (!defaultProv) {
        throw new LLMProviderError(
          'provider_not_configured',
          `Default provider '${this.defaultProviderKey}' is not configured.`
        );
      }
      return { providerKey: this.defaultProviderKey, provider: defaultProv };
    }

    const trimmed = modelStr.trim();

    // 1. Check explicit provider prefixes: "gemini:...", "anthropic:...", "openai:...", "ollama:..."
    if (trimmed.startsWith('gemini:')) {
      const cleanModel = trimmed.slice(7);
      const prov = this.providers.gemini;
      if (!prov)
        throw new LLMProviderError(
          'provider_not_configured',
          'Google Gemini provider is not configured.'
        );
      return { providerKey: 'gemini', provider: prov, model: cleanModel || undefined };
    }

    if (trimmed.startsWith('anthropic:') || trimmed.startsWith('claude:')) {
      const cleanModel = trimmed.includes(':') ? trimmed.split(':')[1] : trimmed;
      const prov = this.providers.anthropic;
      if (!prov)
        throw new LLMProviderError(
          'provider_not_configured',
          'Anthropic Claude provider is not configured.'
        );
      return { providerKey: 'anthropic', provider: prov, model: cleanModel || undefined };
    }

    if (trimmed.startsWith('openai:') || trimmed.startsWith('chatgpt:')) {
      const cleanModel = trimmed.includes(':') ? trimmed.split(':')[1] : trimmed;
      const prov = this.providers.openai;
      if (!prov)
        throw new LLMProviderError('provider_not_configured', 'OpenAI provider is not configured.');
      return { providerKey: 'openai', provider: prov, model: cleanModel || undefined };
    }

    if (trimmed.startsWith('ollama:')) {
      const cleanModel = trimmed.slice(7);
      const prov = this.providers.ollama;
      if (!prov)
        throw new LLMProviderError(
          'provider_not_configured',
          'Local Ollama provider is not configured.'
        );
      return { providerKey: 'ollama', provider: prov, model: cleanModel || undefined };
    }

    // 2. Prefix matching by model family
    const lower = trimmed.toLowerCase();
    if (lower.startsWith('gemini')) {
      const prov = this.providers.gemini;
      if (!prov)
        throw new LLMProviderError(
          'provider_not_configured',
          'Google Gemini provider is not configured.'
        );
      return { providerKey: 'gemini', provider: prov, model: trimmed };
    }

    if (lower.startsWith('claude')) {
      const prov = this.providers.anthropic;
      if (!prov)
        throw new LLMProviderError(
          'provider_not_configured',
          'Anthropic Claude provider is not configured.'
        );
      return { providerKey: 'anthropic', provider: prov, model: trimmed };
    }

    if (
      lower.startsWith('gpt-') ||
      lower.startsWith('o1-') ||
      lower.startsWith('o3-') ||
      lower.startsWith('chatgpt')
    ) {
      const prov = this.providers.openai;
      if (!prov)
        throw new LLMProviderError('provider_not_configured', 'OpenAI provider is not configured.');
      return { providerKey: 'openai', provider: prov, model: trimmed };
    }

    if (
      lower.startsWith('llama') ||
      lower.startsWith('mistral') ||
      lower.startsWith('deepseek') ||
      lower.startsWith('qwen')
    ) {
      if (this.providers.ollama) {
        return { providerKey: 'ollama', provider: this.providers.ollama, model: trimmed };
      }
    }

    // 3. Fallback to default configured provider
    const defaultProv = this.providers[this.defaultProviderKey];
    if (!defaultProv) {
      throw new LLMProviderError(
        'provider_not_configured',
        `No provider is configured to handle model '${trimmed}'.`
      );
    }
    return { providerKey: this.defaultProviderKey, provider: defaultProv, model: trimmed };
  }

  async generate(request: GenerateRequest): Promise<GenerateResponse> {
    const hasImages = Boolean(request.images && request.images.length > 0);
    const { providerKey, provider, model } = this.resolveTarget(
      request.model,
      hasImages,
      request.prompt
    );

    try {
      return await provider.generate(model !== undefined ? { ...request, model } : { ...request });
    } catch (primaryError) {
      if (!this.enableFallback) {
        throw primaryError;
      }

      // Check if primary error is transient and fallback is possible
      const isTransient =
        primaryError instanceof LLMProviderError &&
        (primaryError.code === 'provider_unavailable' ||
          primaryError.code === 'request_timeout' ||
          primaryError.code === 'provider_error');

      if (!isTransient) {
        throw primaryError;
      }

      // Find an alternate healthy provider (prioritize local Ollama)
      const fallbackKeys: Array<'gemini' | 'anthropic' | 'openai' | 'ollama'> = [
        'ollama',
        'gemini',
        'anthropic',
        'openai'
      ].filter((k) => k !== providerKey) as Array<'gemini' | 'anthropic' | 'openai' | 'ollama'>;

      for (const fallbackKey of fallbackKeys) {
        const fallbackProvider = this.providers[fallbackKey];
        if (fallbackProvider) {
          try {
            return await fallbackProvider.generate({
              ...request,
              model: undefined
            });
          } catch {
            // Continue trying remaining fallbacks
          }
        }
      }

      // All fallbacks exhausted or failed; rethrow primary error
      throw primaryError;
    }
  }

  async ping(): Promise<boolean> {
    // Healthy if at least one configured provider succeeds in ping()
    const active = Object.values(this.providers).filter(Boolean) as LLMProvider[];
    if (active.length === 0) return false;

    const results = await Promise.allSettled(active.map((p) => p.ping()));
    return results.some((r) => r.status === 'fulfilled' && r.value === true);
  }
}

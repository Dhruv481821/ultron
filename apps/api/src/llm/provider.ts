import type { GenerateRequest, GenerateResponse, LLMErrorCode } from '@ultron/contracts';

/**
 * Provider-neutral interface for bounded LLM text generation.
 *
 * SECURITY BOUNDARY: The model receives only what is placed in GenerateRequest.
 * This interface must never be extended to grant the model filesystem, shell,
 * database, credential, or network-account access. There is no direct
 * model-to-tool path through this boundary.
 */
export interface LLMProvider {
  /**
   * Generate a bounded text response from the given prompt.
   *
   * Rejects with LLMProviderError on any failure; never rejects with a
   * raw provider error or one that contains secrets or internal topology.
   */
  generate(request: GenerateRequest): Promise<GenerateResponse>;

  /**
   * Check whether the provider endpoint is reachable.
   *
   * Returns true if the provider is available, false otherwise.
   * Never throws; callers may use this for informational status only.
   */
  ping(): Promise<boolean>;
}

/**
 * Typed error thrown by any LLMProvider implementation.
 *
 * The message is safe to log at info/warn level; it contains no secrets,
 * no raw provider response bodies, and no internal stack frames.
 */
export class LLMProviderError extends Error {
  readonly code: LLMErrorCode;

  constructor(code: LLMErrorCode, message: string) {
    super(message);
    this.name = 'LLMProviderError';
    this.code = code;
  }
}

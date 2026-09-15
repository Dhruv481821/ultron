import type { OrchestrateRequest, OrchestrateResponse } from '@ultron/contracts';
import { z } from 'zod';
import { LLMProviderError, type LLMProvider } from '../llm/provider.js';
import { OrchestrationError } from './errors.js';
import { buildPrompt } from './prompt.js';

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

/** Maximum allowed length for user input, in characters. */
export const MAX_INPUT_LENGTH = 4000;

const inputSchema = z.object({
  input: z
    .string()
    .min(1, 'input must not be empty')
    .max(MAX_INPUT_LENGTH, `input must not exceed ${MAX_INPUT_LENGTH.toString()} characters`)
    .refine((s) => s.trim().length > 0, 'input must not be whitespace only')
});

// ---------------------------------------------------------------------------
// Orchestrator interface
// ---------------------------------------------------------------------------

/**
 * The orchestrator mediates between the API boundary and the LLM provider.
 *
 * SECURITY BOUNDARY: The orchestrator constructs a bounded prompt from
 * validated user input and delegates text generation to the injected
 * LLMProvider. It has no access to tools, filesystem, shell, database,
 * credentials, or environment secrets, and it does not expose any direct
 * model-to-tool path. No autonomous execution occurs here.
 */
export interface Orchestrator {
  handle(request: OrchestrateRequest): Promise<OrchestrateResponse>;
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Create an Orchestrator backed by the supplied LLMProvider.
 *
 * The provider is injected rather than instantiated internally so that any
 * LLMProvider implementation can be substituted without changing orchestration
 * logic (including test doubles).
 */
export function createOrchestrator(provider: LLMProvider): Orchestrator {
  return {
    async handle(request: OrchestrateRequest): Promise<OrchestrateResponse> {
      // 1. Validate input.
      const parsed = inputSchema.safeParse(request);
      if (!parsed.success) {
        const first = parsed.error.issues[0];
        throw new OrchestrationError(
          'invalid_input',
          first?.message ?? 'Request input is invalid.'
        );
      }

      // 2. Build a bounded prompt. No env vars, secrets, or DB content.
      const prompt = buildPrompt(parsed.data.input);

      // 3. Call the injected provider. Map typed provider errors to
      //    OrchestrationError so callers get a uniform error type.
      let generated;
      try {
        generated = await provider.generate({ prompt });
      } catch (error) {
        if (error instanceof LLMProviderError) {
          throw new OrchestrationError(error.code, error.message);
        }
        throw new OrchestrationError(
          'provider_unavailable',
          'The language model provider encountered an unexpected error.'
        );
      }

      // 4. Normalise and return the result.
      return { reply: generated.text, model: generated.model };
    }
  };
}

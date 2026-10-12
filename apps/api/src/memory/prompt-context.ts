import type {
  MemoryRetrievalHit,
  MemoryRetrievalSensitivity,
  MemoryScope
} from '@ultron/contracts';
import { MemoryError } from './errors.js';
import type { MemoryRetrievalService } from './types.js';
import { validateRetrievalRequest, validateScope } from './validation.js';

/** The only fields of a retrieved record that may reach a prompt. */
export type MemoryPromptItem = Pick<MemoryRetrievalHit, 'id' | 'type' | 'content'>;

/** Structurally the orchestrator's `MemoryContext`; defined here so neither module imports the other. */
export interface MemoryPromptContext {
  retrieve(input: string): MemoryPromptItem[];
}

export interface MemoryPromptContextOptions {
  retrieval: MemoryRetrievalService;
  /**
   * The owner/workspace whose memory may be used. Application-owned: it is
   * fixed here by the composition root and is never taken from a request, the
   * model or memory content. Validated now, so a bad scope fails at startup.
   */
  scope: MemoryScope;
  /** Most records requested per prompt (the prompt builder enforces its own cap too). */
  limit: number;
  /**
   * Application-owned retrieval policy. Defaults to `normal_only`; sensitive
   * memory reaches a prompt only if the composition root says
   * `include_sensitive`. Nothing in a request or in text can change it.
   */
  sensitivity?: MemoryRetrievalSensitivity;
}

/**
 * Adapter between deterministic retrieval and prompt assembly (ADR-027).
 *
 * The user's input is the retrieval query, only through the validated
 * retrieval request. Input that cannot be a memory query (longer than the
 * query limit, more than the term limit, or containing control characters)
 * simply yields no memory for that turn; it is not an error, because the
 * model request itself is valid. Any other failure (scope, policy, storage,
 * integrity) is thrown, so the caller fails closed instead of continuing
 * without the memory it was configured to use.
 */
export function createMemoryPromptContext(
  options: MemoryPromptContextOptions
): MemoryPromptContext {
  const scope = Object.freeze({ ...validateScope(options.scope) });
  const sensitivity = options.sensitivity ?? 'normal_only';
  const { limit } = options;

  // Reject a bad policy or limit at composition time rather than on first use.
  validateRetrievalRequest({ query: 'x', sensitivity, limit });

  return {
    retrieve(input: string): MemoryPromptItem[] {
      try {
        return options.retrieval
          .retrieve(scope, { query: input, sensitivity, limit })
          .items.map(({ id, type, content }) => ({ id, type, content }));
      } catch (error) {
        if (
          error instanceof MemoryError &&
          error.code === 'invalid_input' &&
          error.field === 'query'
        ) {
          return [];
        }

        throw error;
      }
    }
  };
}

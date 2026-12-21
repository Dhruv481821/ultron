import type {
  MemoryRetrievalHit,
  MemoryRetrievalSensitivity,
  MemoryScope
} from '@ultron/contracts';
import { MemoryError } from './errors.js';
import type { MemoryRetrievalService } from './types.js';
import { validateRetrievalRequest, validateScope } from './validation.js';

const FORBIDDEN_CONTENT_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

const SEMANTIC_SYNONYMS: Record<string, string[]> = {
  gaadi: ['car', 'bike', 'vehicle', 'motorcycle'],
  gadi: ['car', 'bike', 'vehicle', 'motorcycle'],
  vehicle: ['car', 'bike', 'motorcycle'],
  naam: ['name'],
  kaam: ['work', 'job', 'engineer', 'developer'],
  job: ['work', 'engineer', 'developer'],
  rehta: ['live', 'stay', 'city'],
  ghar: ['home', 'live', 'city'],
  pasand: ['favorite', 'like'],
  favorite: ['like', 'love']
};

const QUESTION_STOP_WORDS = new Set([
  'what',
  'whats',
  "what's",
  'who',
  'whos',
  "who's",
  'where',
  'when',
  'why',
  'how',
  'is',
  'are',
  'am',
  'was',
  'were',
  'do',
  'does',
  'did',
  'can',
  'could',
  'would',
  'will',
  'tell',
  'me',
  'my',
  'mine',
  'your',
  'yours',
  'us',
  'about',
  'please',
  'the',
  'a',
  'an',
  'of',
  'to',
  'in',
  'for'
]);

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
      if (
        typeof input !== 'string' ||
        input.length > 256 ||
        FORBIDDEN_CONTENT_CHARACTERS.test(input)
      ) {
        return [];
      }

      const runQuery = (query: string): MemoryPromptItem[] => {
        try {
          return options.retrieval
            .retrieve(scope, { query, sensitivity, limit })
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
      };

      // 1. Direct search with exact user input (ADR-027 baseline)
      const direct = runQuery(input);
      if (direct.length > 0) {
        return direct;
      }

      // 2. Strip punctuation marks (e.g. "?", "!", ".")
      const clean = input
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/gu, ' ')
        .trim();

      if (clean.length > 0 && clean.toLowerCase() !== input.trim().toLowerCase()) {
        const cleanMatch = runQuery(clean);
        if (cleanMatch.length > 0) {
          return cleanMatch;
        }
      }

      // 3. Question stop-words filtering
      const words = clean.split(' ').filter((w) => w.length > 0);
      const keywords = words.filter((w) => !QUESTION_STOP_WORDS.has(w.toLowerCase()));

      if (keywords.length > 0 && keywords.length <= 8 && keywords.join(' ') !== clean) {
        const keywordMatch = runQuery(keywords.join(' '));
        if (keywordMatch.length > 0) {
          return keywordMatch;
        }
      }

      // 4. Try individual substantive keywords (e.g. "name")
      if (keywords.length > 1) {
        for (const word of keywords) {
          if (word.length >= 3) {
            const singleMatch = runQuery(word);
            if (singleMatch.length > 0) {
              return singleMatch;
            }
          }
        }
      }

      // 5. Bilingual & semantic synonym expansion (e.g. "gaadi" -> "bike", "car")
      for (const word of words) {
        const syns = SEMANTIC_SYNONYMS[word.toLowerCase()];
        if (syns) {
          for (const syn of syns) {
            const synMatch = runQuery(syn);
            if (synMatch.length > 0) {
              return synMatch;
            }
          }
        }
      }

      return [];
    }
  };
}

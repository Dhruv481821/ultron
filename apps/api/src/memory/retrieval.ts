import type { MemoryRetrievalHit, MemoryRetrievalResult } from '@ultron/contracts';
import type { MemoryRepository, MemoryRetrievalService } from './types.js';
import { validateRetrievalRequest, validateScope } from './validation.js';

/**
 * Deterministic, scoped memory retrieval (ADR-026).
 *
 * Responsibilities kept here: scope and request validation (fail closed), the
 * sensitivity gate, limit handling and result shaping. Persistence and the
 * SQL live in MemoryRepository.search(). There is no model, embedding,
 * network call or logging; retrieved content is data and nothing here, or in
 * any consumer, may treat it as instructions.
 */
export function createMemoryRetrievalService(repository: MemoryRepository): MemoryRetrievalService {
  return {
    retrieve(scopeInput, requestInput): MemoryRetrievalResult {
      // Scope is validated before the request, and before anything is read.
      const scope = validateScope(scopeInput);
      const request = validateRetrievalRequest(requestInput);

      // One extra row tells us whether the limit cut results off.
      const matches = repository.search(scope, {
        phrase: request.phrase,
        terms: request.terms,
        types: request.types,
        includeSensitive: request.includeSensitive,
        pinnedOnly: request.pinnedOnly,
        limit: request.limit + 1
      });

      const items: MemoryRetrievalHit[] = matches
        .slice(0, request.limit)
        .map(({ item, matchStrength }) =>
          Object.freeze({
            id: item.id,
            type: item.type,
            content: item.content,
            source: item.source,
            confidence: item.confidence,
            sensitivity: item.sensitivity,
            accessScope: item.accessScope,
            pinned: item.pinned,
            createdAt: item.createdAt,
            updatedAt: item.updatedAt,
            expiresAt: item.expiresAt,
            matchStrength
          })
        );

      return Object.freeze({ items, truncated: matches.length > request.limit });
    }
  };
}

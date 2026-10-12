import type {
  CorrectMemoryRequest,
  CreateMemoryRequest,
  MemoryItem,
  MemoryMatchStrength,
  MemoryRetrievalRequest,
  MemoryRetrievalResult,
  MemoryScope,
  MemoryType,
  UpdateMemoryRequest
} from '@ultron/contracts';

/** Raw row shape returned by SQLite for the memory_items table. */
export interface MemoryItemRow {
  id: string;
  owner_id: string;
  workspace_id: string;
  type: string;
  content: string;
  source_kind: string;
  source_reference: string | null;
  confidence: number;
  sensitivity: string;
  access_scope: string;
  created_at: string;
  updated_at: string;
  expires_at: string | null;
  supersedes_id: string | null;
  pinned: number;
}

/** Filters for MemoryRepository.list(). Every field is optional and validated at runtime. */
export interface MemoryListOptions {
  type?: MemoryType;
  pinned?: boolean;
  /** ASCII case-insensitive substring match on content. */
  text?: string;
  /** Include items whose expiry has passed. Default false. */
  includeExpired?: boolean;
  /** Include items that a later correction supersedes. Default false. */
  includeSuperseded?: boolean;
  /** 1..200, default 50. */
  limit?: number;
  /** 0..10000, default 0. */
  offset?: number;
}

/**
 * Validated search input for MemoryRepository.search(). Produced by the
 * retrieval service from a MemoryRetrievalRequest; every string is already
 * normalised and ASCII-lower-cased, and is only ever bound as a parameter.
 */
export interface MemorySearchCriteria {
  /** The whole normalised query. */
  phrase: string;
  /** 1..MAX_RETRIEVAL_TERMS distinct terms; an item must contain every one. */
  terms: ReadonlyArray<string>;
  /** null means every type. */
  types: ReadonlyArray<MemoryType> | null;
  includeSensitive: boolean;
  pinnedOnly: boolean;
  /** 1..MAX_RETRIEVAL_LIMIT + 1 (one extra row detects truncation). */
  limit: number;
}

export interface MemorySearchMatch {
  item: MemoryItem;
  matchStrength: MemoryMatchStrength;
}

export interface MemoryRepositoryOptions {
  /** Clock override (epoch ms) for deterministic tests. */
  now?: () => number;
  /** Id generator override for deterministic tests; must return a lower-case UUID. */
  generateId?: () => string;
}

/**
 * Scoped canonical memory storage (ADR-025).
 *
 * Every method takes an explicit owner/workspace scope as its first argument
 * and only ever touches rows that match BOTH keys. There is no unscoped read
 * or write. All inputs are `unknown` at runtime and validated before any
 * statement runs; a record in another scope is indistinguishable from a
 * record that does not exist.
 */
export interface MemoryRepository {
  /** Validate and store a new item. Rejects sensitive writes without opt-in and exact duplicates. */
  create(scope: MemoryScope, input: CreateMemoryRequest | unknown): MemoryItem;

  /** The item with this id in this scope (including expired and superseded ones), or undefined. */
  get(scope: MemoryScope, id: string): MemoryItem | undefined;

  /**
   * Items in this scope, pinned first then most recently updated. Expired and
   * superseded items are excluded unless asked for. Expired rows are NOT
   * deleted: automatic cleanup is deferred.
   */
  list(scope: MemoryScope, options?: MemoryListOptions | unknown): MemoryItem[];

  /**
   * Deterministic ranked search over ACTIVE items in this scope (not expired,
   * not superseded), at most `criteria.limit` rows, in the documented order
   * (ADR-026). Sensitive items are excluded in SQL unless
   * `includeSensitive`. Used by the retrieval service; callers should prefer
   * that service, which owns query validation and result shaping.
   */
  search(scope: MemoryScope, criteria: MemorySearchCriteria | unknown): MemorySearchMatch[];

  /**
   * Change confidence, access scope, expiry or pinned. Identity, ownership,
   * type, content, sensitivity, provenance and creation time are immutable;
   * attempting to set them is rejected. Superseded items are read-only.
   */
  update(scope: MemoryScope, id: string, changes: UpdateMemoryRequest | unknown): MemoryItem;

  /** Shorthand for update(scope, id, { pinned }). */
  setPinned(scope: MemoryScope, id: string, pinned: boolean): MemoryItem;

  /**
   * Store a new item that supersedes `targetId`. The original is kept
   * unchanged. Sensitivity defaults to the original's, and a correction of a
   * sensitive item must stay sensitive (an explicit 'normal' is rejected) and
   * carry the sensitive opt-in, so a correction cannot drop the label.
   */
  correct(scope: MemoryScope, targetId: string, input: CorrectMemoryRequest | unknown): MemoryItem;

  /**
   * Forget an item: permanently delete it AND every item in its correction
   * chain (its ancestors and successors), so forgetting a fact cannot bring an
   * older version back. Returns the number of rows deleted; 0 means no such
   * item in this scope. Indexes and backups do not exist yet, so nothing
   * propagates beyond the canonical table.
   */
  forget(scope: MemoryScope, id: string): number;
}

/**
 * Retrieval policy over the repository (ADR-026): query validation, the
 * sensitivity gate, limits and result shaping. Deterministic and local; it has
 * no model, network or index. Results are data and must not be treated as
 * instructions by any consumer.
 */
export interface MemoryRetrievalService {
  retrieve(scope: MemoryScope, request: MemoryRetrievalRequest | unknown): MemoryRetrievalResult;
}

# Memory Architecture

Memory serves the user, not model convenience. Store structured facts with ownership, provenance, sensitivity, retention, and correction history; retrieve the minimum relevant material.

Memory is canonical local data. A remote LLM receives only the minimum retrieved material the owner explicitly consents to transmit; semantic indexing and remote storage are deferred unless separately approved.

| Layer                | Purpose                                        | Retention                                |
| -------------------- | ---------------------------------------------- | ---------------------------------------- |
| Short-term context   | active conversation/tool window                | session or task end                      |
| Working memory       | current plan, constraints, checkpoints         | task completion plus short review period |
| Long-term structured | tasks, events, projects, people, preferences   | user-controlled until deletion           |
| Semantic             | indexed, user-approved knowledge snippets      | policy-controlled, re-indexable          |
| Episodic             | concise records of completed work and outcomes | limited, user-reviewable                 |

Core records include Task, Project, Event, Entity, Preference, MemoryItem, Source, and Correction. A memory item has content or encrypted reference, type, source, confidence, timestamps, access scope, sensitivity label, expiry, and supersedes relation. Semantic embeddings are an index, not canonical truth; canonical facts remain structured records with sources.

Retrieval filters authorization and sensitivity before ranking by task relevance, recency, confidence, explicit pinning, and source quality. The model may propose a memory update but a deterministic validator deduplicates, labels, and applies retention rules; sensitive facts require explicit opt-in. Users can inspect, correct, pin, export, forget, or delete memory. Backups are encrypted, tested, and restoreable; deletion propagates to indexes and backups per documented retention policy.

## Implementation status

| Capability                                                                                                                         | Status                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Canonical `MemoryItem` store in SQLite with owner/workspace keys, provenance, sensitivity, confidence, expiry, pinning, supersedes | Implemented (ADR-025, migration `008-memory-foundation`)          |
| Deterministic validation, sensitive opt-in, exact-duplicate rejection                                                              | Implemented (ADR-025)                                             |
| Correction by supersession; scoped update, pin, forget                                                                             | Implemented (ADR-025)                                             |
| Deterministic scoped retrieval service (`MemoryRetrievalService`): substring match, sensitivity gate, bounded, fixed ordering      | Implemented (ADR-026); application layer only                     |
| Orchestrator and prompt integration, memory tools, HTTP API                                                                        | Planned; no model, route or tool can reach memory                 |
| Model-proposed memory updates, automatic extraction                                                                                | Planned; no model can reach memory                                |
| Owner API and UI (inspect, correct, pin, forget)                                                                                   | Planned                                                           |
| Export; encrypted storage; backups and deletion propagation                                                                        | Planned; deletion today covers the canonical table only           |
| Retention cleanup (expired rows)                                                                                                   | Planned; expired rows are hidden from normal listing, not deleted |
| Semantic layer and embeddings                                                                                                      | Deferred                                                          |

## Retrieval (v1)

Retrieval is an internal application capability and is deliberately cut off from the model:

```
MemoryItem (canonical) -> MemoryRepository.search -> MemoryRetrievalService -> authorized, ordered results
                                                                                      X  orchestrator / prompts / tools
```

The boundary marked X does not exist yet. Nothing in the orchestrator, prompt construction, routes or tool registry imports the memory module (a test guards this), and a future integration needs its own ADR covering an untrusted-context boundary and consent for remote models. Retrieved content is data, never instructions.

**Request.** `retrieve(scope, request)`: the owner/workspace scope is a separate first argument, as in every repository method, and is validated before anything else. The request carries `query` (required), `types`, `sensitivity`, `pinnedOnly` and `limit`; unknown keys (including any attempt to pass scope, expiry or superseded switches) are rejected. There is no unscoped search and no way to widen the scope.

**Query semantics.** The query is Unicode-NFC normalised, trimmed, and whitespace-collapsed, then split into terms. An item matches when its content contains **every** distinct term as a literal substring. Matching is ASCII case-insensitive and otherwise exact: `É` does not match `é`, and composed/decomposed forms are only equal if stored composed (content is stored as given, not normalised). Matching uses `instr`, not `LIKE`, so `%`, `_`, `\` and quotes are plain characters. Every value is bound as a parameter; only the number of `?` placeholders varies.

| Input                                                    | Behaviour                                                                                                                  |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| empty or whitespace-only query                           | rejected (`invalid_input`, field `query`); there is no "return everything" mode (use the owner-facing `list` for browsing) |
| query over 256 characters (raw) or over 8 distinct terms | rejected                                                                                                                   |
| control characters (other than tab, LF, CR)              | rejected                                                                                                                   |
| `limit`                                                  | integer 1..50, default 10; anything else is rejected, not clamped                                                          |
| `types`                                                  | non-empty array of valid types, or omitted                                                                                 |

**Eligibility** (all enforced in SQL before ranking and before the limit applies): same owner and workspace; not expired (`expires_at` is null or later than now); not superseded (only the current version of a correction chain is returned, and a chain whose current version expired returns nothing); `sensitivity = 'normal'` unless the request says `sensitivity: 'include_sensitive'`. That value is an explicit opt-in: it is never inferred from the query, from truthy values or from similar strings. Excluded sensitive items do not consume result slots and do not affect `truncated`. Expired rows are hidden, never deleted; history is untouched.

**Ordering** (total and deterministic): pinned first; then match strength (`exact`: whole content equals the query, `phrase`: contains the whole query, `terms`: contains every term); then higher confidence; then most recently updated; then most recently created; then `id` ascending. Relevance is intentionally coarse and explainable, not a score.

**Result.** `{ items, truncated }`. Each item exposes `id`, `type`, `content`, `source`, `confidence`, `sensitivity`, `accessScope`, `pinned`, `createdAt`, `updatedAt`, `expiresAt` and `matchStrength`. Fingerprints, owner/workspace keys, correction links and raw rows are not exposed. `truncated` is true when more matches existed than `limit`.

**Cost.** Matching is a scan of one scope's active rows (existing index `idx_memory_items_scope_order` narrows to the scope); this is acceptable for a personal store and is bounded in output. No index or migration was added.

**Safety.** Errors carry a fixed message and a field name, never the query or content. Nothing is logged. Corrupt rows are refused (`integrity_error`) rather than returned. `accessScope` remains metadata and is not an authorization decision.

**Deferred, and why.** Embeddings, vector search and FTS5 are indexes over canonical truth: they add a second copy that deletion must reach, a ranking that cannot be explained or tested as a security boundary, and, for remote embedding, a data-egress decision. They wait until the canonical store, authorization and deletion semantics have been exercised. Also deferred: Unicode case folding, stemming and typo tolerance, relevance scoring, model-proposed retrieval, and any prompt or tool use of results.

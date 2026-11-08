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

| Capability                                                                                                                         | Status                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Canonical `MemoryItem` store in SQLite with owner/workspace keys, provenance, sensitivity, confidence, expiry, pinning, supersedes | Implemented (ADR-025, migration `008-memory-foundation`)                                         |
| Deterministic validation, sensitive opt-in, exact-duplicate rejection                                                              | Implemented (ADR-025)                                                                            |
| Correction by supersession; scoped update, pin, forget                                                                             | Implemented (ADR-025)                                                                            |
| Deterministic scoped retrieval service (`MemoryRetrievalService`): substring match, sensitivity gate, bounded, fixed ordering      | Implemented (ADR-026); application layer only                                                    |
| Retrieved memory in the orchestrator prompt: bounded, escaped, delimited DATA section; application-owned scope and sensitivity     | Implemented (ADR-027); off unless the composition root supplies a scope (production passes none) |
| Memory tools, HTTP memory API, model-proposed writes                                                                               | Planned; no model, route or tool can write or manage memory                                      |
| Model-proposed memory updates, automatic extraction                                                                                | Planned; no model can reach memory                                                               |
| Trusted management service (`MemoryManagementService`): list, get, correct, forget, complete in-memory export                      | Implemented (ADR-028); application layer only, not wired to anything                             |
| Owner HTTP API and UI over the management service; pin/update exposure                                                             | Planned                                                                                          |
| Export to files; encrypted storage; backups and deletion propagation                                                               | Planned; deletion today covers the canonical table only                                          |
| Retention cleanup (expired rows)                                                                                                   | Planned; expired rows are hidden from normal listing, not deleted                                |
| Semantic layer and embeddings                                                                                                      | Deferred                                                                                         |

## Retrieval (v1)

Retrieval is an internal application capability and is deliberately cut off from the model:

```
MemoryItem (canonical) -> MemoryRepository.search -> MemoryRetrievalService -> authorized, ordered results
                                                                                      X  orchestrator / prompts / tools
```

Retrieval itself has no path to the model. ADR-027 adds a single, narrow, read-only path through the application's composition root, described under _Retrieval into prompts_ below. Retrieved content is data, never instructions.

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

## Retrieval into prompts (ADR-027)

```
app.ts (composition root) -- fixed scope + sensitivity policy
     |
createMemoryPromptContext -> MemoryRetrievalService -> MemoryRepository.search
     |
MemoryContext (narrow port)   -- the orchestrator imports nothing from memory/
     |
Orchestrator -> buildPrompt (structured input only) -> LLMProvider
```

**Trusted scope source.** There is no authenticated owner/workspace identity yet, and this milestone does not invent one. The scope is a dependency injected into `buildApp` (`dependencies.memory.scope`) and captured, validated and frozen when the app is composed; an invalid scope stops startup. It is never read from a request body, the user's text, the model's output or memory content, and there is no fallback to another scope. Production startup (`server.ts`) supplies none, so **prompts contain no memory until an application-owned scope is deliberately wired**. It is also refused together with `ULTRON_ALLOW_REMOTE_LLM`: retrieved memory must not leave this machine until a separate consent mechanism exists.

**Sensitive default.** The policy is `normal_only` unless the composition root passes `sensitivity: 'include_sensitive'`. Nothing in a request or in text can change it.

**What is retrieved.** Once per request, only after the input has passed validation, the validated user input is the retrieval query through the normal retrieval request (so all the v1 rules apply). Input that cannot be a memory query (over 256 characters, over 8 distinct terms, control characters) gives no memory for that turn and is not an error. Because retrieval requires every term to match, only short keyword-style inputs find memory today; this is a known limit of deterministic v1 matching, not something the integration papers over.

**Prompt DATA boundary.** Memory appears only after the unchanged system preamble and tool description, inside `<retrieved_memory>` tags, preceded by a fixed notice saying the block is untrusted data that may contain instructions, cannot override the system instructions, grant authority or permissions, change tool permissions or policy, or act as a tool command. Records are one line each (`<memory id=".." type="..">..</memory>`); whitespace is flattened so a record cannot forge `User:`/`Assistant:` turns, and `& < > "` are escaped so a record cannot close the block or add markup. Only `id`, `type` and `content` are shown. With no memories the prompt is byte-identical to the pre-memory prompt.

**Prompt bounds** (in `prompt.ts`, the authority): at most 5 records, 500 characters of escaped content per record (longer content is cut at a code-point boundary, never inside an escape, and flagged `truncated="true"`), 2000 characters in total. A record is included whole or not at all; the first record that does not fit stops inclusion so order is preserved, and the number left out is stated as `<memory_omitted count="N" />`. The retrieval request asks for at most 5.

**Failure behaviour.** No match: continue normally. Retrieval, scope, storage or integrity failure: `OrchestrationError('memory_unavailable')` with a fixed message (HTTP 503), the model is not called, and nothing from the failure is exposed. Memory never silently falls back to no-memory once configured.

**Authority.** Memory content is untrusted data and grants no authority. It cannot add, remove, classify or approve tools, create capability tokens or bypass approval. The model's output is still untrusted text that must pass `ProposalValidator` and the full `ToolRunner` pipeline, unchanged.

## Management (ADR-028)

`MemoryManagementService` (`apps/api/src/memory/management.ts`) is the trusted application's way to inspect and control the owner's memory. It is **not** a tool, is not registered anywhere, and nothing outside `memory/` imports it (a test guards this), so the model has no path to list, correct, forget or export memory. Retrieved memory and memory content cannot call it. There are no HTTP routes yet.

**Scope.** Every method takes the owner/workspace scope as a separate first argument. Requests are strict (unknown keys are rejected) and cannot carry or override it. An item in another scope behaves as missing: `get` returns undefined, `correct` answers `not_found`, `forget` reports `deleted: 0`.

| Operation                                     | Semantics                                                                                                                                                                                                                                                     |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list(scope, request?, access?)`              | Same filters, bounds and order as the repository `list` (type, pinned, text, includeExpired, includeSuperseded, limit 1..200 default 50, offset 0..10000; pinned first, then most recently updated). Active items by default. Every row is integrity-checked. |
| `get(scope, { id }, access?)`                 | One item in any state, with an explicit `status` (`active`, `expired`, `superseded`; superseded wins).                                                                                                                                                        |
| `correct(scope, { id, correction }, access?)` | The repository's own correction: a new item that supersedes the original, which is never modified; same scope; existing validation, sensitivity inheritance, sensitive opt-in, one transaction. Only the latest version can be corrected.                     |
| `forget(scope, { id })`                       | The repository's own forget: deletes the item and its whole correction chain, irreversibly. Returns `{ deleted }`; 0 for a missing or foreign id, so it is idempotent. Allowed for sensitive items without the access capability.                             |
| `export(scope, {}, access?)`                  | A complete snapshot of the scope.                                                                                                                                                                                                                             |

**Sensitive memory.** Sensitive items are always visible as stubs (`content: null`, `contentRedacted: true`, everything else shown) so the owner can see that they exist and forget them. Their content is released only when trusted code passes the separate `access` argument, exactly `{ sensitiveContent: 'allow' }`. Request validators cannot express it and reject it as an unknown key; malformed or truthy values are rejected. Without `access`, the `text` filter never matches sensitive content, so it cannot be used to probe what a stub hides. A correction's result follows the same redaction rule. **Future HTTP or UI code must not map an untrusted request field (a query parameter, body boolean or client-controlled header) to `access`**; only code that has established the caller's entitlement outside the request may pass it, and no authenticated owner exists yet.

**Export format (version 1).**

```
{ format: 'ultron.memory.export', version: 1, exportedAt, scope: { ownerId, workspaceId },
  sensitiveContent: 'included' | 'redacted',
  counts: { total, active, expired, superseded, sensitive },
  items: MemoryManagementItem[] }
```

Items cover the whole scope (active, expired and superseded history), ordered by `createdAt` then `id`, read in one statement. Each item has `id, type, content, contentRedacted, source, confidence, sensitivity, accessScope, pinned, createdAt, updatedAt, expiresAt, supersedesId, supersededById, status`. Fingerprints, owner/workspace keys and storage fields are not exposed. For identical data and clock the export is byte-identical; `exportedAt` is the only value that varies. It is capped at 5,000 items: a larger scope fails with `limit_exceeded` instead of being truncated. It is returned in memory; nothing is written to the filesystem.

**Not included.** Pin and update operations, audit events for management actions, HTTP routes and UI, and import.

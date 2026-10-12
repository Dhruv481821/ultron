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
| Retrieval filtering and ranking, orchestrator and prompt integration                                                               | Planned; nothing reads memory yet                                 |
| Model-proposed memory updates, automatic extraction                                                                                | Planned; no model can reach memory                                |
| Owner API and UI (inspect, correct, pin, forget)                                                                                   | Planned                                                           |
| Export; encrypted storage; backups and deletion propagation                                                                        | Planned; deletion today covers the canonical table only           |
| Retention cleanup (expired rows)                                                                                                   | Planned; expired rows are hidden from normal listing, not deleted |
| Semantic layer and embeddings                                                                                                      | Deferred                                                          |

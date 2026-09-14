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

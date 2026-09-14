# Technical Architecture (Proposed)

These are provisional choices pending a small local prototype and threat-model review; nothing is installed by this document.

## MVP complexity boundary

MVP requires only the local UI/API, a replaceable LLM adapter, SQLite persistence, schema validation/migrations, local owner-bound authorization and approval checks, local audit-chain verification, structured local logs, and tests. The technology rows below are proposals, not an installation plan.

MVP defers durable scheduling, browser automation, live integrations, external credentials, remote access, semantic indexing, and write-capable tools. Distributed tracing, circuit breakers, job leases, advanced DLP, a dedicated capability-token service, hardened container/VM sandboxing, multi-role authorization, multi-user identity, remote deployment, and enterprise observability are future/scale concerns. Browser, terminal, and computer control require a separate isolation review before implementation.

| Area             | Proposed choice                                   | Why / status                                                 |
| ---------------- | ------------------------------------------------- | ------------------------------------------------------------ |
| Backend/API      | TypeScript, Node.js, Fastify                      | typed ecosystem, compact API; required for initial prototype |
| UI               | React + TypeScript                                | accessible component ecosystem; required when UI begins      |
| Database         | SQLite locally; PostgreSQL for future hosted mode | simple local durability, credible migration path             |
| ORM/migrations   | Drizzle or equivalent                             | typed migrations; evaluate before adoption                   |
| Local AI         | Ollama-compatible runtime behind adapter          | local-first and replaceable; optional initially              |
| LLM abstraction  | internal provider interface                       | prevents provider lock-in; required boundary                 |
| Jobs             | durable database-backed queue                     | avoids a separate broker initially                           |
| Browser          | Playwright in isolated profile                    | API-first fallback only; future                              |
| Auth             | local account/session first; OIDC later           | avoids premature third party dependence                      |
| Secrets          | OS keychain plus encrypted references             | credentials unavailable to models/tools by default           |
| Logs/tests       | structured JSON logs; Vitest; Playwright later    | practical TypeScript tooling                                 |
| Packaging/deploy | local desktop/container evaluation later          | deployment decision deferred                                 |

Use REST/JSON externally and typed internal contracts; events are append-only domain events, not a distributed-event platform. Required initial qualities are schema validation, migrations, policy enforcement, local audit-chain verification, and test harnesses. Encrypted backup becomes required before users rely on retained personal data. Optional remote LLMs require explicit per-provider consent and redaction; the system must remain operable with a compatible local provider. Future technologies may include PostgreSQL vector search, a workflow engine, and a desktop shell only after demonstrated need.

Intentionally rejected for MVP: microservices, Kubernetes, unrestricted shell agents, direct model-to-tool SDKs, a vector database as the only memory store, and a multi-agent framework. They add operational or security complexity before evidence justifies it.

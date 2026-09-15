# Architecture Decision Record Index

Status terms: **Accepted** is binding until superseded; **Provisional** requires experiment/review; **Deferred** intentionally has no current choice.

## ADR-001: Local-first, single-user initial scope — Accepted

**Context:** privacy and learning-oriented incremental delivery. **Alternatives:** hosted multi-tenant first; hybrid first. **Decision:** local persistence and single-user boundaries lead. **Reasoning:** reduces exposure and operational complexity. **Consequences:** deployment and collaboration features are deferred; schema retains ownership boundaries.

## ADR-002: Policy gateway mediates all tool actions — Accepted

**Context:** LLM output is untrusted and tools can cause side effects. **Alternatives:** direct function calling; per-tool ad hoc checks. **Decision:** a single deterministic gateway validates capability, scope, approval, and schema. **Consequences:** initial implementation is slower but auditable; direct model credentials are prohibited.

## ADR-003: One orchestrated agent first — Accepted

**Context:** multi-agent systems increase coordination and authority risks. **Alternatives:** role-based swarm. **Decision:** one agent with typed plans and isolated tool runners. **Consequences:** specialized agents need evidence and a new ADR.

## ADR-004: TypeScript/Node + React; SQLite initially — Provisional

**Context:** need maintainable, typed local implementation. **Alternatives:** Python backend; desktop-native stack; PostgreSQL from day one. **Decision:** evaluate TypeScript/Node, React, and SQLite through a minimal security prototype. **Consequences:** no dependency commitment until benchmark, threat review, and owner approval.

## ADR-005: High-risk operations are blocked or just-in-time approved — Accepted

**Context:** irreversible or external-account actions create disproportionate harm. **Alternatives:** broad persistent delegation. **Decision:** apply GREEN/YELLOW/RED/BLOCKED policy. Financial execution, privilege escalation, credential export, and disabling controls are BLOCKED. **Consequences:** convenience is deliberately limited; approval UX is core functionality.

## ADR-006: ULTRON control system is separate from the LLM — Accepted

**Context:** a model provider/model can change and must not become the application’s authority. **Alternatives:** provider-specific agent implementation; direct model-to-tool calls. **Decision:** ULTRON owns orchestration, memory, policy, approval, tools, execution boundaries, persistence, scheduling, audit, and UI; the LLM is reached only through a replaceable reasoning abstraction. **Consequences:** provider adapters require normalized contracts and consent/redaction; no model receives ambient system or account access.

## ADR-007: Single-owner local MVP identity and audit chain — Accepted

**Context:** the initial product is local-first and must avoid accidental enterprise scope while retaining traceability. **Alternatives:** multi-user/OIDC first; no local identity; claim immutable local audit storage. **Decision:** MVP binds actions to one local owner and uses an application-append-only, hash-chain tamper-evident audit log. **Consequences:** remote access, roles/tenancy, centralized identity, WORM storage, and enterprise observability are deferred; audit records never contain raw secrets.

## ADR-008: MVP complexity boundary — Accepted

**Context:** advanced resilience and containment controls are valuable but can block a safe first vertical slice if treated as prerequisites. **Alternatives:** enterprise-grade infrastructure before MVP; omit future controls entirely. **Decision:** retain deterministic policy, approval, audit, local OS restrictions, and mock/read-only tools in MVP; defer distributed tracing, circuit breakers, job leases, advanced DLP, dedicated capability-token infrastructure, hardened container/VM isolation, multi-user authorization, remote deployment, and enterprise observability. **Consequences:** any browser, terminal, computer-control, live integration, or remote deployment phase must pass an additional security/containment review before implementation.

## ADR-009: Phase 1 stack validation — Accepted

**Context:** Phase 1 required validation before installing the proposed TypeScript, Node.js, React, and SQLite stack. **Alternatives:** Python-first backend, desktop shell, PostgreSQL, or a framework-heavy monorepo. **Decision:** use npm workspaces with TypeScript, Node.js/Fastify, React/Vite, Node's local SQLite API, and a small shared-contract package. **Reasoning:** it preserves local-first operation, strict typing, isolated API/UI boundaries, deterministic testing, and a replaceable future LLM adapter without adding desktop, cloud, ORM, or broker complexity. **Consequences:** Node 24+ is required; SQLite's Node API is currently experimental and must be reassessed before relying on it for retained user data or a production distribution.

## ADR-010: Bounded orchestrator as the LLM→application boundary — Accepted

**Context:** Phase 1 requires bounded text-generation answers with no tool execution. The LLM adapter exists as an isolated provider; something must mediate between the API boundary and that adapter: validate input, construct a prompt that contains only safe content, call the provider, and return a normalised result. Without this boundary the API would either call the provider directly (coupling the route handler to provider details) or expose raw provider shapes to callers.

**Alternatives:** Route handler calls provider directly with ad hoc validation; a full agent-loop orchestrator with planning, tools, and memory; a third-party agent framework (LangChain, etc.).

**Decision:** Introduce a minimal `Orchestrator` interface (`handle(request): Promise<OrchestrateResponse>`) in `apps/api/src/orchestrator/` with four focused modules: `errors.ts` (typed `OrchestrationError`), `prompt.ts` (deterministic bounded prompt construction), `orchestrator.ts` (input validation, prompt build, provider call, result normalisation, error mapping), and `index.ts` (barrel). The orchestrator depends on the `LLMProvider` abstraction via dependency injection; it never imports the Ollama adapter directly. The `POST /v1/orchestrate` endpoint wires them together. The prompt builder is the sole location where LLM input is assembled; it contains only a static system preamble and validated user text — no environment variables, credentials, database content, or filesystem paths.

**Reasoning:** Keeps Phase 1 acceptance criteria (bounded answers, no tool execution) testable and auditable at a single boundary. Dependency injection lets any `LLMProvider` be substituted — including test doubles — without changing orchestration logic. Separating prompt construction into its own module makes the security boundary explicit and independently testable. A minimal interface defers planning loops, memory retrieval, tool dispatch, and agent sub-roles to later phases without blocking the current deliverable.

**Consequences:** Tool execution, memory retrieval, autonomous planning, policy/approval checks, and multi-step loops are not present and must not be added here without a new ADR and the relevant phase security gates passing. The `MAX_INPUT_LENGTH` constant (4000 characters) and the system preamble are intentional product decisions; changes to either require review. The `OrchestrationErrorCode` type extends `LLMErrorCode` with `invalid_input`; future orchestration-specific codes must be added here, not to `LLMErrorCode`.

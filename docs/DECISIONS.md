# Architecture Decision Record Index

Status terms: **Accepted** is binding until superseded; **Provisional** requires experiment/review; **Deferred** intentionally has no current choice.

## ADR-001: Local-first, single-user initial scope - Accepted

**Context:** privacy and learning-oriented incremental delivery. **Alternatives:** hosted multi-tenant first; hybrid first. **Decision:** local persistence and single-user boundaries lead. **Reasoning:** reduces exposure and operational complexity. **Consequences:** deployment and collaboration features are deferred; schema retains ownership boundaries.

## ADR-002: Policy gateway mediates all tool actions - Accepted

**Context:** LLM output is untrusted and tools can cause side effects. **Alternatives:** direct function calling; per-tool ad hoc checks. **Decision:** a single deterministic gateway validates capability, scope, approval, and schema. **Consequences:** initial implementation is slower but auditable; direct model credentials are prohibited.

## ADR-003: One orchestrated agent first - Accepted

**Context:** multi-agent systems increase coordination and authority risks. **Alternatives:** role-based swarm. **Decision:** one agent with typed plans and isolated tool runners. **Consequences:** specialized agents need evidence and a new ADR.

## ADR-004: TypeScript/Node + React; SQLite initially - Provisional

**Context:** need maintainable, typed local implementation. **Alternatives:** Python backend; desktop-native stack; PostgreSQL from day one. **Decision:** evaluate TypeScript/Node, React, and SQLite through a minimal security prototype. **Consequences:** no dependency commitment until benchmark, threat review, and owner approval.

## ADR-005: High-risk operations are blocked or just-in-time approved - Accepted

**Context:** irreversible or external-account actions create disproportionate harm. **Alternatives:** broad persistent delegation. **Decision:** apply GREEN/YELLOW/RED/BLOCKED policy. Financial execution, privilege escalation, credential export, and disabling controls are BLOCKED. **Consequences:** convenience is deliberately limited; approval UX is core functionality.

## ADR-006: ULTRON control system is separate from the LLM - Accepted

**Context:** a model provider/model can change and must not become the application's authority. **Alternatives:** provider-specific agent implementation; direct model-to-tool calls. **Decision:** ULTRON owns orchestration, memory, policy, approval, tools, execution boundaries, persistence, scheduling, audit, and UI; the LLM is reached only through a replaceable reasoning abstraction. **Consequences:** provider adapters require normalized contracts and consent/redaction; no model receives ambient system or account access.

## ADR-007: Single-owner local MVP identity and audit chain - Accepted

**Context:** the initial product is local-first and must avoid accidental enterprise scope while retaining traceability. **Alternatives:** multi-user/OIDC first; no local identity; claim immutable local audit storage. **Decision:** MVP binds actions to one local owner and uses an application-append-only, hash-chain tamper-evident audit log. **Consequences:** remote access, roles/tenancy, centralized identity, WORM storage, and enterprise observability are deferred; audit records never contain raw secrets.

## ADR-008: MVP complexity boundary - Accepted

**Context:** advanced resilience and containment controls are valuable but can block a safe first vertical slice if treated as prerequisites. **Alternatives:** enterprise-grade infrastructure before MVP; omit future controls entirely. **Decision:** retain deterministic policy, approval, audit, local OS restrictions, and mock/read-only tools in MVP; defer distributed tracing, circuit breakers, job leases, advanced DLP, dedicated capability-token infrastructure, hardened container/VM isolation, multi-user authorization, remote deployment, and enterprise observability. **Consequences:** any browser, terminal, computer-control, live integration, or remote deployment phase must pass an additional security/containment review before implementation.

## ADR-009: Phase 1 stack validation - Accepted

**Context:** Phase 1 required validation before installing the proposed TypeScript, Node.js, React, and SQLite stack. **Alternatives:** Python-first backend, desktop shell, PostgreSQL, or a framework-heavy monorepo. **Decision:** use npm workspaces with TypeScript, Node.js/Fastify, React/Vite, Node's local SQLite API, and a small shared-contract package. **Reasoning:** it preserves local-first operation, strict typing, isolated API/UI boundaries, deterministic testing, and a replaceable future LLM adapter without adding desktop, cloud, ORM, or broker complexity. **Consequences:** Node 24+ is required; SQLite's Node API is currently experimental and must be reassessed before relying on it for retained user data or a production distribution.

## ADR-010: Bounded orchestrator as the LLM->application boundary - Accepted

**Context:** Phase 1 requires bounded text-generation answers with no tool execution. The LLM adapter exists as an isolated provider; something must mediate between the API boundary and that adapter: validate input, construct a prompt that contains only safe content, call the provider, and return a normalised result. Without this boundary the API would either call the provider directly (coupling the route handler to provider details) or expose raw provider shapes to callers.

**Alternatives:** Route handler calls provider directly with ad hoc validation; a full agent-loop orchestrator with planning, tools, and memory; a third-party agent framework (LangChain, etc.).

**Decision:** Introduce a minimal `Orchestrator` interface (`handle(request): Promise<OrchestrateResponse>`) in `apps/api/src/orchestrator/` with four focused modules: `errors.ts` (typed `OrchestrationError`), `prompt.ts` (deterministic bounded prompt construction), `orchestrator.ts` (input validation, prompt build, provider call, result normalisation, error mapping), and `index.ts` (barrel). The orchestrator depends on the `LLMProvider` abstraction via dependency injection; it never imports the Ollama adapter directly. The `POST /v1/orchestrate` endpoint wires them together. The prompt builder is the sole location where LLM input is assembled; it contains only a static system preamble and validated user text - no environment variables, credentials, database content, or filesystem paths.

**Reasoning:** Keeps Phase 1 acceptance criteria (bounded answers, no tool execution) testable and auditable at a single boundary. Dependency injection lets any `LLMProvider` be substituted - including test doubles - without changing orchestration logic. Separating prompt construction into its own module makes the security boundary explicit and independently testable. A minimal interface defers planning loops, memory retrieval, tool dispatch, and agent sub-roles to later phases without blocking the current deliverable.

**Consequences:** Tool execution, memory retrieval, autonomous planning, policy/approval checks, and multi-step loops are not present and must not be added here without a new ADR and the relevant phase security gates passing. The `MAX_INPUT_LENGTH` constant (4000 characters) and the system preamble are intentional product decisions; changes to either require review. The `OrchestrationErrorCode` type extends `LLMErrorCode` with `invalid_input`; future orchestration-specific codes must be added here, not to `LLMErrorCode`.

## ADR-011: Tool registry and policy gateway as the controlled execution boundary - Accepted

**Context:** Phase 2 requires establishing the architecture through which ULTRON can eventually propose and execute tools safely. The critical non-negotiable constraint from ADR-002, ADR-005, and ADR-006 is that the LLM must never directly execute code or call tools; it may only produce bounded reasoning artifacts. Without a formal, tested boundary between LLM output and tool execution, any future tool capability would have no reliable security control point.

**Problem with direct LLM tool execution:** If the orchestrator passed LLM output directly to a tool executor, the model could fabricate tool names, supply executable code as arguments, escalate risk classification by claiming a tool is safe, or cause financial or destructive side effects without owner review. LLM output is untrusted data, never an authority.

**Decision:** Introduce `apps/api/src/tools/` as a dedicated, security-critical module with five independent boundaries wired together:

1. **ToolRegistry** - application-owned map of trusted `ToolDefinition` records, frozen on insertion. The LLM cannot register, modify, or override a definition or its risk classification. Only application startup code may call `register()`.

2. **PolicyGateway** - a pure, deterministic function of the tool's registered `RiskClassification`. GREEN -> ALLOW; YELLOW/RED -> REQUIRE_APPROVAL; BLOCKED -> BLOCK; unknown -> BLOCK (fail closed). No LLM-generated claim, runtime argument, or user-supplied string influences this decision.

3. **PermissionGateway** - an in-memory approval boundary. `grant()` may only be called through a trusted application path; it must never be called as a consequence of LLM output. BLOCKED actions cannot be approved regardless of any grant. Missing approval fails closed.

4. **AuditService** - an append-only in-memory event store. Every tool action that reaches the policy boundary is recorded regardless of outcome. No update or delete operation is exposed. Records contain no credentials, secrets, raw tokens, or unrestricted prompt content.

5. **ToolRunner** - the single entry point for tool execution. Enforces a strict seven-step pipeline: resolve from registry -> validate arguments -> evaluate policy -> check approval -> record pre-execution audit -> execute registered implementation -> record outcome. The implementation is provided by application code, never by LLM output. Failures at any step fail closed.

**Fake/simulation tools:** One `system.echo` tool (GREEN, no side effects) proves the complete pipeline end-to-end. One `finance.transfer` definition (BLOCKED, no implementation) proves financial tools are unconditionally blocked at the policy layer before any implementation is ever reached.

**BLOCKED financial actions:** Financial transactions, payments, money movement, and equivalent operations must always carry `BLOCKED` classification. The policy gateway returns `BLOCK` without consulting approval state, and the runner throws `policy_blocked` before reaching any implementation. Tests verify this with `finance.transfer`.

**Orchestrator integration:** The orchestrator (`apps/api/src/orchestrator/`) was not modified. Its current contract is bounded text-generation with no tool proposal or execution concept. Adding tool-proposal wiring to the orchestrator at this stage would require speculative abstractions not yet supported by the existing design. The tool system stands as an independently tested security boundary; integration with the orchestrator's planning loop is deferred to a later phase.

**No HTTP endpoint for tool execution:** No `POST /v1/tools/execute` or equivalent endpoint was added. The tool runner is tested directly. Exposing a general-purpose tool execution endpoint before the orchestrator has a tool-proposal concept and before the approval UX exists would create an unapproved attack surface.

**Consequences:** Real tool implementations (filesystem, browser, email, integrations) must not be added without passing the Phase 2-4 security gates defined in `ROADMAP.md`. The approval boundary (`PermissionGateway`) is in-memory only; persistent grants are deferred per ADR-008. The audit store is in-memory; tamper-evident hash-chain persistence is deferred. Single-use capability tokens and hardened container/VM sandboxing are future controls. The `RiskClassification` type, `PolicyDecision` type, and all tool contract types in `@ultron/contracts` are the authoritative shared contract for any future tool integration.

## ADR-012: Tool capability and proposal boundary - Accepted

**Context:** Phase 2B requires a formal boundary between untrusted future LLM-generated tool proposals and the trusted tool execution system established by ADR-011. The LLM must never determine tool authority, risk classification, or execution policy. A proposal is untrusted input and must be validated before it can become a tool invocation.

**Problem:** Without an explicit capability and proposal boundary, future orchestrator integration could accidentally expose the full tool registry, allow fabricated tool definitions, permit invalid arguments, or allow LLM output to influence risk classification or execution authority.

**Decision:** Introduce a read-only capability projection and a validated tool-proposal boundary in `apps/api/src/tools/`.

1. **Capability projection** exposes only safe metadata from the trusted `ToolRegistry`: tool ID, name, description, risk classification, input schema, and output description. The projection cannot register, modify, or execute tools.

2. **Tool proposals** are untrusted data containing only a proposal ID, trusted tool ID, and arguments. Proposal data cannot define or override a tool's risk classification, implementation, permissions, or policy.

3. **Proposal validation** resolves the referenced tool only through the application-owned `ToolRegistry` and validates arguments against the registered tool definition. Unknown tools and invalid arguments are rejected.

4. **Invocation conversion** converts a validated proposal into the existing `ToolInvocation` contract. The resulting invocation remains subject to the existing `PolicyGateway`, `PermissionGateway`, `AuditService`, and `ToolRunner` established by ADR-011.

5. **Risk authority remains application-owned.** Risk classification is always read from the trusted `ToolDefinition`; no LLM-generated field or proposal field can change it.

6. **Orchestrator integration is deferred.** Phase 2B does not connect Ollama or the orchestrator to proposal generation, does not introduce an agent loop, and does not add real-world tools or a general-purpose HTTP execution endpoint.

**Consequences:** Future LLM tool-calling can be integrated through a narrow, testable boundary without granting the model execution authority. Proposal validation becomes an explicit security control point. Real tools, automated proposal generation, persistent capability grants, capability tokens, sandboxing, and orchestrator planning-loop integration remain deferred until their respective security gates are satisfied.

## ADR-013: Execution capability tokens as a runner-enforced boundary between approval and execution - Accepted

**Context:** ADR-011 established that `ToolRunner` enforces policy and approval before calling a trusted implementation. As implemented, `PermissionGateway.consume()` and the implementation call were adjacent statements with nothing enforcing that gap - a correct today, but structurally unguarded, property. ADR-008/ADR-011/ADR-012 each listed "capability tokens" among deferred, non-MVP controls, and `docs/TOOL_SYSTEM.md` explicitly called the concept "a future hardening design, not an MVP infrastructure requirement." Phase 2G is a deliberate, explicit decision by the project owner to pull this specific piece forward, following the escalation path `docs/DEVELOPMENT_STANDARDS.md` and `docs/AI_AGENT_INSTRUCTIONS.md` both require when documentation and a work request conflict: the conflict was surfaced and confirmed before implementation began, not silently resolved.

**Narrowing, not full reversal:** Every prior deferral was specifically about a _distributed capability-token service_ - the phrasing in `docs/SECURITY_ARCHITECTURE.md`, `docs/TECHNICAL_ARCHITECTURE.md`, and `docs/SYSTEM_ARCHITECTURE.md` all qualify the deferred item as a "service." What this ADR introduces is materially smaller: an in-process, single-instance, synchronous authorization primitive with no network surface, no persistence, and no caller-facing API. This ADR narrows and supersedes the token-specific language in ADR-008/ADR-011/ADR-012's consequences; it does not reopen sandboxing, container/VM isolation, or any other item those ADRs deferred.

**The distinction from approval:** Approval (ADR-011's `PermissionGateway`) answers "did the owner authorize this exact proposed invocation?" A capability token answers a narrower, different question: "is this specific execution attempt, right now, authorized to call the implementation?" A capability token is not a replacement for approval and cannot be minted for a tool that lacks required approval or carries `BLOCKED` risk classification - policy and approval remain independently authoritative and are evaluated first, unchanged.

**Naming:** The new type is `ExecutionCapabilityToken`, filed in `apps/api/src/tools/capability-token.ts` - deliberately not `capability.ts` or `CapabilityToken`, because `ToolCapability`/`ToolCapabilityView` (ADR-012) already use that name for an unrelated concept, the safe read-only registry-metadata projection exposed toward the LLM. The two share only the English word.

**Decision - token model:** A token carries `tokenId` (identity, exposed for lookup only), `secret` (32 bytes of `crypto.randomBytes`, the actual unforgeable material, compared with `crypto.timingSafeEqual`), `invocationId`, `toolId`, an `argumentsFingerprint` (reusing `fingerprintArguments()` from `approval.ts` - the same canonicalization already trusted for approval, not a second incompatible mechanism), `issuedAtMs`/`expiresAtMs` (epoch milliseconds, application-computed only, never caller-supplied), and a `version` field.

**Decision - lifecycle:** `ToolRunner.run()` calls `mint()` immediately after policy and (if required) approval pass, then immediately calls `consume()` with that same token, before looking up the implementation. This applies to every invocation that reaches this point, including GREEN tools that never required approval - the capability gate is a defense-in-depth boundary independent of risk tier, not an extension of the approval-required path. Mint and consume are back-to-back with no `await` between them.

**Decision - single-use and concurrency:** `consume()` transitions a token's stored status to `'consumed'` as its first action, before any validity check - so a token can be _presented_ at most once, successfully or not; a second presentation of the same `tokenId`, even to correct a mistake, is rejected as `capability_consumed`, distinct from `capability_invalid` (never existed / forged). This ordering, combined with `mint`/`consume`/`revoke` all being fully synchronous with no `await`, is the entire atomicity guarantee: Node's single-threaded execution model means no two calls can interleave, so whichever call reaches the status-transition line first, in event-loop order, is the only one that can succeed. This is the same pattern `PermissionGateway.consume()` already relies on, applied consistently rather than reinvented.

**Decision - expiration:** Fixed 10-second TTL, epoch-millisecond comparison, inclusive boundary (`Date.now() > expiresAtMs`, so the exact expiry millisecond is still valid). The presented token's own `expiresAtMs`/`invocationId`/`toolId`/`argumentsFingerprint` claims are never trusted - `consume()` validates only against the service's own stored record, so a forged token cannot claim a longer lifetime or a different scope than what was actually minted. Tests explicitly attempt this forgery and confirm it fails.

**Decision - revocation:** `revoke(tokenId)` exists and fails closed (a revoked token is always rejected, even with an otherwise-correct match), but has no reachable trigger path in the current single synchronous mint-then-consume flow - nothing can call it between mint and consume without an `await` in between, and none exists today. It is implemented now, and tested now, because the property must be provably correct before a future asynchronous or cross-process caller (e.g. a sandboxed runner in a later phase) needs it, not assumed correct later.

**Decision - persistence:** In-memory only, matching `PermissionGateway`'s own precedent (ADR-011). A token's entire legitimate lifetime is a handful of synchronous statements inside one `run()` call; a process restart mid-call loses the JS call stack that would consume it regardless of what durable state exists, so no restart-survival guarantee is claimed, and none is needed - persisting it would add overhead without adding a real guarantee. `docs/DATA_ARCHITECTURE.md`'s restart-testing expectations are satisfied by an explicit test asserting a fresh service has no knowledge of a previous instance's tokens, not by adding SQLite persistence.

**Decision - audit integration:** No separate audit event is recorded for capability mint/consume/revoke. A capability failure is recorded using the _existing_ `ToolAuditEvent` shape - `resultClassification`/`executionState: 'blocked'`, with `policyDecision`/`approvalState` reflecting their true prior values (not fabricated as `'BLOCK'` just because execution didn't happen). This avoids three near-duplicate audit rows for one invocation (policy pass, approval pass, capability fail) and keeps the audit chain reflecting owner-facing decisions rather than internal execution-mechanics events. No raw token secret ever reaches the audit log, an error message, or an HTTP response - `ToolRunnerError`'s message is a fixed, generic string regardless of the specific `CapabilityFailureReason`.

**Decision - runner enforcement:** The gate lives inside `ToolRunner.run()` itself, not in the orchestrator or any higher layer, so a caller reaching `ToolRunner` directly still encounters it. `createToolRunner()`'s signature gained a required `capabilityTokens: CapabilityService` parameter; there is exactly one construction path (`createToolSystem()`), so no code path can construct a working runner without it.

**No new HTTP endpoint:** No `/v1/capabilities` route of any kind was added. Token issuance is an internal `ToolRunner` mechanism; no external client can request, present, or observe a token.

**Testing:** `apps/api/test/capability-token.test.ts` adversarially tests the service in isolation - forgery, cross-tool/cross-invocation/cross-argument scope mismatch, the exact expiry boundary (via `vi.useFakeTimers()`, deterministic, not a real-time wait), single-use, replay, concurrent consumption (exactly one of several simultaneous attempts succeeds), revocation, and restart semantics. `apps/api/test/tools.test.ts` adds runner-level integration tests that inject a deliberately-denying `CapabilityService` and confirm the trusted implementation is never called - for a GREEN tool (proving the gate isn't approval-path-only) and for a RED tool with valid approval (proving capability is a genuinely separate, additional gate, not redundant with approval).

**Consequences:** `createToolRunner()` and `ToolRunnerDependencies` both gained a required parameter; any future direct construction site (there is currently exactly one, `createToolSystem()`) must supply a `CapabilityService`. `ToolRunnerErrorCode` gained six new members in both its declaration in `@ultron/contracts` and its independently-maintained duplicate in `runner.ts` (this pre-existing duplication was not unified - doing so is an unrelated refactor outside this phase's scope, noted here for visibility). Sandboxed/isolated execution ("run in isolation" in `docs/TOOL_SYSTEM.md`'s invocation-flow list) remains fully deferred - this ADR closes the authorization gap between approval and the implementation call, not the isolation gap between the implementation call and the host machine. Persistent, cross-restart, or cross-process capability tokens remain deferred until a real trigger for them exists (e.g. sandboxed execution in a later phase). A distributed or multi-instance capability-token service remains out of scope, unchanged from ADR-008/ADR-011/ADR-012.

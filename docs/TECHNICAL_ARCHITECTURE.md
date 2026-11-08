# Technical Architecture — ULTRON Autonomous Sovereign Platform

This document describes the production technical architecture of **ULTRON**, encompassing the complete 12-phase capability set accepted across 37 Architectural Decision Records ([docs/DECISIONS.md](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md)).

---

## 1. Executive Architecture Overview

ULTRON is engineered as a **local-first, sovereign personal AI assistant and autonomous agent platform**. It is designed around a **fail-closed security architecture** where every capability is mediated by a policy gateway, validated against strict schemas, recorded in an append-only cryptographic hash chain, and guarded by explicit human owner approvals for high-risk operations.

```mermaid
flowchart TD
    User["Owner (Local Browser / UI)"] <--> WebApp["Web Application (@ultron/web)"]
    WebApp <-->|"Bearer Token / REST / SSE"| ApiGateway["API Gateway (Fastify 127.0.0.1)"]

    subgraph CoreEngine["ULTRON Core System Boundary (@ultron/api)"]
        ApiGateway --> AuthMiddleware["Auth, Host & Origin Guard (ADR-017)"]
        AuthMiddleware --> Orchestrator["Autonomous Orchestrator & Planner (ADR-010, ADR-031)"]

        Orchestrator <--> MemorySystem["Structured Memory Engine (ADR-025 - ADR-028)"]
        Orchestrator <--> RoutineEngine["Routines & Scheduled Automation (ADR-034, ADR-035)"]

        Orchestrator --> PolicyGateway["Policy Gateway & Capability Broker (ADR-002, ADR-011)"]

        PolicyGateway -->|GREEN / YELLOW| ToolRunner["Sandboxed Tool Runner (ADR-015)"]
        PolicyGateway -->|RED| ApprovalSystem["Owner Approval & Token Store (ADR-013, ADR-018)"]
        PolicyGateway -->|BLOCKED| RefusalSink["Unconditional Policy Refusal (ADR-005)"]

        ApprovalSystem -->|"Consented Token"| ToolRunner

        ToolRunner --> AuditEngine["Cryptographic Audit Engine (ADR-007, ADR-022)"]
        EmergencyStop["Emergency Stop Preemption (ADR-024)"] -.->|Abort Signal| ToolRunner
    end

    subgraph SpecializedTools["Specialized Execution Subsystems"]
        ToolRunner --> CoreTools["System, Calc & File I/O (Ph 2)"]
        ToolRunner --> BrowserSandbox["Air-Gapped Docker Browser (Ph 5)"]
        ToolRunner --> EmailService["Bounded Gmail Integration (Ph 6)"]
        ToolRunner --> CalendarService["Bounded Google Calendar (Ph 7)"]
        ToolRunner --> ShellRunner["Contained Shell Runner (Ph 8)"]
        ToolRunner --> ContentEngine["Content & Publishing (Ph 10)"]
        ToolRunner --> CrmEngine["Consented Client CRM (Ph 11)"]
    end

    subgraph StorageSubsystem["Persistence Boundary (SQLite)"]
        AuditEngine --> SQLiteDB[("Local SQLite Database (ultron.sqlite)")]
        MemorySystem --> SQLiteDB
        ApprovalSystem --> SQLiteDB
        RoutineEngine --> SQLiteDB
    end

    subgraph OfflineTools["Standalone CLI"]
    OfflineVerifier["Offline Audit Verifier (scripts/verify-audit.ts)"] -.->|Direct Inspection| SQLiteDB
    end
```

---

## 2. Core Architectural Subsystems

### 2.1 API Application & Local Security Gateway

- **Technology**: Node.js >= 24, Fastify 5.
- **Network Confinement**: Binds strictly to `127.0.0.1` (loopback). Network-facing external binding is prohibited.
- **Authentication**: All endpoints (except unauthenticated health check `GET /v1/status`) require a cryptographically random, per-install Bearer token stored with owner-only OS file permissions at `ULTRON_API_TOKEN_PATH` ([ADR-017](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md)).
- **Host & Origin Validation**: Fastify hook enforces that the `Host` header strictly matches `127.0.0.1` or `localhost`, and browser requests strictly originate from allowlisted local origins to prevent DNS rebinding and cross-site request forgery attacks.

### 2.2 Tool System & Policy Gateway

- **Four-Tier Policy Gateway ([ADR-002](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md), [ADR-005](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md), [ADR-011](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md))**:
  - `GREEN`: Read-only, side-effect-free tools execute automatically without owner interruption (`system.dateTime`, `system.calculator`, `system.info`, `file.read`).
  - `YELLOW`: Low-risk side effects (e.g. drafting an email, staging a calendar event preview) that are logged and surfaced to the UI.
  - `RED`: High-impact actions that modify state or touch the outside world (`file.write`, `shell.execute`, `email.send`, `content.publish`, `crm.promote_stage`). Must be approved by the human owner.
  - `BLOCKED`: Prohibited actions (fork bombs, destructive shell commands, financial transfers, bulk spam outreach) that are rejected immediately at the gateway boundary.
- **Capability Tokens ([ADR-013](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md), [ADR-018](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md))**:
  - When a RED tool is invoked, the gateway registers a pending invocation and returns an `approvalRequired` status with an invocation ID.
  - Upon explicit human approval via `POST /v1/approvals/:id/approve`, a cryptographically random, single-use Capability Token is generated with a strict TTL (default: 5 minutes).
  - The Tool Runner accepts execution only when presented with a valid, unconsumed token matching the invocation fingerprint. Tokens are atomic and consumed upon execution.
- **Tool Runner Confinement & Cancellation ([ADR-015](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md))**:
  - Every tool execution is bounded by an execution timeout and an `AbortSignal`.
  - Long-running processes are terminated cleanly upon timeout.

### 2.3 Autonomous Orchestration, Routines & Scheduler

- **Bounded Planner ([ADR-010](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md), [ADR-031](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md))**:
  - Decomposes high-level owner instructions into a bounded plan of concrete tool invocations.
  - Enforces a maximum step limit (preventing infinite autonomous loops) and halts immediately upon any tool failure or rejection.
- **Personal Workflows & Compound Routines ([ADR-034](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md))**:
  - Pre-defined and user-defined multistep workflows execute sequentially with step rollback or compensation capabilities.
  - Compound routines seamlessly integrate cross-domain operations (e.g., `routine-client-executive-briefing` coordinates Phase 11 CRM data extraction with Phase 10 draft generation).
- **Proactive Automation Service ([ADR-035](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md))**:
  - An internal scheduler executes registered routines at user-defined cron intervals, capturing output and notifying the owner.

### 2.4 Cryptographic Audit Subsystem

- **Tamper-Evident Hash Chain ([ADR-007](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md), [ADR-022](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md), [ADR-023](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md))**:
  - Dual audit chains stored in SQLite: `tool_audit_events` and `approval_audit_events`.
  - Every event calculates a SHA-256 hash of its payload and chains to the preceding event hash using HMAC-SHA256 authenticated by an authenticating key (`audit-key`).
  - SQLite database triggers (`BEFORE UPDATE`, `BEFORE DELETE`) prevent application-level tampering or deletion of audit rows.
- **Standalone Offline Verifier CLI**:
  - Executable script [`scripts/verify-audit.ts`](file:///d:/VS_code/Projects/Ultron/scripts/verify-audit.ts) walks the cryptographic chain directly from the `.sqlite` file on disk, validating HMAC seals and reporting any unauthorized modification.

### 2.5 Emergency Stop Primitive

- **Immediate Preemption ([ADR-024](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md))**:
  - State maintained in-memory and persistently recorded.
  - Activating emergency stop (`POST /v1/emergency-stop`) signals an immediate abort on all active runner `AbortControllers`, voids all unconsumed approval tokens, and prevents new tool admissions.

### 2.6 Model Provider Architecture & Sovereign Cloud Adapters

- **Local & Frontier Cloud Support ([ADR-010](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md), [ADR-038](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md))**:
  - Normalizes text generation across **Ollama** (offline local runtime), **Google Gemini API** (`gemini-2.5-flash`), **Anthropic Claude** (`claude-3-5-sonnet-20241022`), and **OpenAI** (`gpt-4o`).
  - **Sovereign Unredacted Prompting**: Prompts, memories, and proposals reach the selected model with 100% fidelity without synthetic masking or censorship.
  - **Credential Isolation**: API keys are loaded strictly from environment configuration and never stored in SQLite, URLs, logs, or diagnostic traces.
  - **Consent Gate**: Remote egress requires `ULTRON_ALLOW_REMOTE_LLM=true`; fails closed if unconsented.
  - **Transport Bounds**: Enforces `MAX_RESPONSE_BYTES` (1 MiB) stream cutoffs and AbortController timeout bounds.

---

## 3. Specialized Execution Subsystems

| Subsystem              | Phase | Core Capabilities                                                                  | Containment & Safeguards                                                                                   |
| :--------------------- | :---- | :--------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------- |
| **System & File I/O**  | 2     | `system.info`, `system.dateTime`, `system.calculator`, `file.read`, `file.write`   | Path traversal normalization; file operations confined to `ULTRON_WORKSPACE_ROOT`. `file.write` is RED.    |
| **Structured Memory**  | 3     | Task, project, and preference storage; deterministic recall; prompt injection      | Partitioned SQLite tables; owner-only deletion; prevents prompt pollution.                                 |
| **Air-Gapped Browser** | 5     | Read-only web page text and link extraction (`browser.open`)                       | Docker Desktop container with `--network none`; pinned-IP API fetcher; HTML sanitization; RED approval.    |
| **Google Email**       | 6     | Search messages, draft authoring (`email.draft`), email dispatch (`email.send`)    | OAuth2 least privilege; sending email requires RED human approval with recipient and subject preview.      |
| **Google Calendar**    | 7     | Event lookup (`calendar.events`), previewed event creation/update                  | Read operations are GREEN; event creation and updates require RED human approval.                          |
| **Shell & OS Control** | 8     | Command execution (`shell.execute`)                                                | Command allowlist; fork-bomb and destructive command interceptor (`rm -rf`, format, reboot); RED approval. |
| **Content Operations** | 10    | Content drafting (`content.create_draft`), preview (`content.preview`), publishing | Publishing requires RED human approval; bulk autoposting is strictly BLOCKED.                              |
| **Client CRM Engine**  | 11    | Client lookup (`crm.lookup_client`), interaction log, reports, stage promotion     | Stage promotion requires RED human approval; bulk contact export is strictly BLOCKED.                      |
| **Scheduler Engine**   | 12    | Background task scheduling, cron triggers                                          | Runs within local process; honors emergency stop preemption.                                               |

---

## 4. Packaging and Production Operations

- **Single-Click Launchers**:
  - Windows: [`scripts/start-ultron.ps1`](file:///d:/VS_code/Projects/Ultron/scripts/start-ultron.ps1) verifies Node >= 24, prepares directories, and launches dev or production.
  - POSIX (Linux/macOS): [`scripts/start-ultron.sh`](file:///d:/VS_code/Projects/Ultron/scripts/start-ultron.sh) provides parity execution for Unix environments.
- **Verification Commands**:
  - `npm test`: Monorepo test suite (60+ test suites, 1,200+ unit, integration, and red-team tests).
  - `npm run verify:audit`: Standalone offline audit integrity verifier.
  - `npm run typecheck`: Strict TypeScript project reference verification across all workspaces.

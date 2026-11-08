# ULTRON

**ULTRON** is a sovereign, local-first personal AI assistant and autonomous agent platform built with a **fail-closed security architecture**, strict human-in-the-loop governance, and verifiable cryptographic integrity.

Every action taken by ULTRON is mediated by a policy gateway, validated against strict schemas, recorded in an append-only cryptographic hash chain, and guarded by explicit owner approval for high-risk capabilities.

---

## 🏛️ System Architecture & Phase Matrix

ULTRON is engineered according to 37 formal Architectural Decision Records ([docs/DECISIONS.md](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md)) spanning Phases 0 through 12.

| Phase   | Title                                         | ADR References                                                                                                                                                                                                                                                                                                                      | Security Classification & Capabilities                                                                                                                                               | Status       |
| :------ | :-------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------- |
| **0**   | **Foundation & Governance**                   | [ADR-001](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md), [ADR-007](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md), [ADR-008](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md)                                                                                                                                   | Single-user local-first boundary, threat model, repository conventions.                                                                                                              | ✅ Completed |
| **1**   | **Local API & Control Boundary**              | [ADR-009](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md), [ADR-010](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md), [ADR-017](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md)                                                                                                                                   | Fastify HTTP API, loopback-only binding (`127.0.0.1`), per-install token auth, Host/Origin protection.                                                                               | ✅ Completed |
| **2**   | **Tool System & Execution Gateway**           | [ADR-002](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md), [ADR-011](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md), [ADR-012](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md), [ADR-016](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md)                                                                  | GREEN/YELLOW/RED/BLOCKED tiers, schema validation, workspace confinement, read-only tools (`file.read`, `system.info`, `system.dateTime`, `system.calculator`).                      | ✅ Completed |
| **3**   | **Memory Foundation & Retrieval**             | [ADR-025](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md), [ADR-026](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md), [ADR-027](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md), [ADR-028](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md)                                                                  | Structured SQLite memory store for tasks, projects, user preferences; prompt context injection; owner deletion.                                                                      | ✅ Completed |
| **4**   | **Human-in-the-Loop Permissions & Audit**     | [ADR-005](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md), [ADR-013](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md), [ADR-018](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md), [ADR-022](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md), [ADR-024](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md) | Just-in-time capability tokens, HMAC-SHA256 audit hash chain, emergency stop preemption switch.                                                                                      | ✅ Completed |
| **5**   | **Air-Gapped Isolated Web Browser**           | [ADR-029](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md)                                                                                                                                                                                                                                                                     | Pinned-IP fetcher, offline Chromium sandbox (`--network none`), strict HTML sanitization, untrusted content extraction.                                                              | ✅ Completed |
| **6**   | **Bounded Email Operations**                  | [ADR-030](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md)                                                                                                                                                                                                                                                                     | OAuth2 Gmail integration: read-only message search, draft generation (`email.draft`), RED approval send (`email.send`).                                                              | ✅ Completed |
| **7**   | **Bounded Calendar Management**               | [ADR-032](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md)                                                                                                                                                                                                                                                                     | Google Calendar integration: event lookup (`calendar.events`), previewed create/update (`calendar.create_event`, `calendar.update_event`).                                           | ✅ Completed |
| **8**   | **Controlled Computer Interaction**           | [ADR-033](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md)                                                                                                                                                                                                                                                                     | Command-allowlisted shell runner (`shell.execute`), fork-bomb/destructive interceptor, workspace path confinement.                                                                   | ✅ Completed |
| **9**   | **Personal Workflows & Routine Engine**       | [ADR-034](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md)                                                                                                                                                                                                                                                                     | Composable multistep routine execution (`routines.execute`), reversible steps, execution state tracking.                                                                             | ✅ Completed |
| **10**  | **Content Operations & Developer Publishing** | [ADR-036](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md)                                                                                                                                                                                                                                                                     | Draft authoring (`content.create_draft`), preview generation (`content.preview`), RED gated publishing (`content.publish`), BLOCKED mass-autoposting.                                | ✅ Completed |
| **11**  | **Consented Client Workflows & CRM Engine**   | [ADR-037](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md)                                                                                                                                                                                                                                                                     | Client record management (`crm.lookup_client`), interaction logging (`crm.log_interaction`), executive reporting (`crm.generate_report`), RED stage promotion (`crm.promote_stage`). | ✅ Completed |
| **12**  | **Scheduled Proactive Automation**            | [ADR-035](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md)                                                                                                                                                                                                                                                                     | Cron-based scheduler service, scheduled routine dispatch, background execution monitoring.                                                                                           | ✅ Completed |
| **Ext** | **Sovereign Cloud Model Adapters**            | [ADR-038](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md)                                                                                                                                                                                                                                                                     | Google Gemini, Anthropic Claude, and OpenAI adapters with unredacted personal AI prompting fidelity and strict HTTPS credential insulation.                                          | ✅ Completed |

---

## 🔒 Core Security Principles

1. **Fail-Closed by Design**: If any security parameter, audit sink, token check, or origin validation is invalid, missing, or corrupt, dispatch is immediately refused.
2. **Four-Tier Policy Gateway**:
   - 🟢 **GREEN**: Safe, read-only tools run without interactive confirmation (e.g., [`system.dateTime`](file:///d:/VS_code/Projects/Ultron/apps/api/src/tools/index.ts), [`system.calculator`](file:///d:/VS_code/Projects/Ultron/apps/api/src/tools/index.ts), [`file.read`](file:///d:/VS_code/Projects/Ultron/apps/api/src/tools/index.ts)).
   - 🟡 **YELLOW**: Low-risk operations that are logged and surfaced to the UI.
   - 🔴 **RED**: High-impact operations (file writes, shell execution, sending emails, publishing content, stage promotions) require explicit owner approval via a short-lived, single-use Capability Token.
   - ⛔ **BLOCKED**: Inherently dangerous actions (destructive shell commands, fork bombs, financial transfers, mass email blasts, bulk social autoposting) are unconditionally refused by the gateway.
3. **Cryptographic Tamper-Evident Audit Trail**:
   - Audit events are written to append-only SQLite tables with SQLite triggers preventing `UPDATE` and `DELETE`.
   - Each event contains a payload hash and is cryptographically chained to its predecessor using HMAC-SHA256.
   - The chain head is sealed using an authenticating key file restricted to the local OS user account.
4. **Emergency Stop (Kill Switch)**:
   - A hardware/software kill switch aborts executing tools in real-time via `AbortController` cooperative cancellation and invalidates all pending approval tokens.

---

## 🚀 Quick Start & Single-Click Launchers

### Prerequisites

- **Node.js**: >= 24.0.0 (required for native `node:sqlite` `DatabaseSync`)
- **npm**: >= 11.0.0

### Windows (PowerShell)

Launch ULTRON API and Web UI with the included launcher:

```powershell
.\scripts\start-ultron.ps1 -Mode dev -Port 3000
```

Or for production mode:

```powershell
.\scripts\start-ultron.ps1 -Mode production -Port 3000
```

### Linux / macOS (POSIX Bash)

```bash
chmod +x scripts/start-ultron.sh
./scripts/start-ultron.sh --mode dev --port 3000
```

---

## 🧠 LLM Provider Configuration (Local & Sovereign Cloud)

ULTRON supports both offline local models via Ollama and frontier cloud models (ADR-038):

- **Local Ollama (Default)**: Set `ULTRON_LLM_PROVIDER=ollama` (default model `llama3.2` on `http://127.0.0.1:11434`).
- **Google Gemini API**: Set `ULTRON_LLM_PROVIDER=gemini`, `GEMINI_API_KEY=<key>`, and `ULTRON_ALLOW_REMOTE_LLM=true` (default model `gemini-2.5-flash`).
- **Anthropic Claude**: Set `ULTRON_LLM_PROVIDER=anthropic`, `ANTHROPIC_API_KEY=<key>`, and `ULTRON_ALLOW_REMOTE_LLM=true` (default model `claude-3-5-sonnet-20241022`).
- **OpenAI**: Set `ULTRON_LLM_PROVIDER=openai`, `OPENAI_API_KEY=<key>`, and `ULTRON_ALLOW_REMOTE_LLM=true` (default model `gpt-4o`).

> **Sovereign Unredacted Prompting**: For cloud adapters, the owner's personal prompts and memories are transmitted intact with 100% fidelity without synthetic masking or artificial censoring. All requests enforce strict HTTPS encryption and automatic credential redaction in diagnostic outputs.

---

## 🔍 Standalone Offline Audit Verifier CLI

ULTRON includes a standalone cryptographic audit verification CLI ([`scripts/verify-audit.ts`](file:///d:/VS_code/Projects/Ultron/scripts/verify-audit.ts)) that inspects on-disk SQLite databases independently of the running API server:

```bash
# Verify default database (./data/ultron.sqlite) and key (./data/audit-key)
npm run verify:audit

# Verify custom database and key path
npx tsx scripts/verify-audit.ts --db ./data/ultron.sqlite --key ./data/audit-key
```

The CLI verifies:

1. Complete link-by-link HMAC-SHA256 hashes of the **Tool Execution Audit Chain** (`tool_audit_events`).
2. Complete link-by-link HMAC-SHA256 hashes of the **Owner Approval Decision Chain** (`approval_audit_events`).
3. Payload consistency (flags any modification of event arguments, tool IDs, timestamps, or decisions).

---

## 🤖 Compound Multi-Phase Autonomous Workflows

ULTRON orchestrates complex workflows across multiple sub-systems using built-in compound routines:

1. **Client Executive Briefing** (`routine-client-executive-briefing`):
   - Combines Phase 11 CRM client lookup and interaction analysis with Phase 10 Content draft authoring to generate synthesized briefing documents.
2. **Workspace Release Pipeline** (`routine-workspace-release-pipeline`):
   - Combines Phase 2 system inspection, workspace changelog generation, and Phase 10 draft creation for release documentation.
3. **Client Engagement Upgrade** (`routine-client-engagement-upgrade`):
   - Interacts with Phase 11 CRM, enforces RED approval gate for contract stage promotions, logs the audit record, and produces draft follow-up correspondence.

---

## 🛠️ Monorepo Commands

| Command                | Description                                                                 |
| :--------------------- | :-------------------------------------------------------------------------- |
| `npm run dev`          | Concurrently start `@ultron/api` (port 3000) and `@ultron/web` (port 5173). |
| `npm run build`        | Compile all workspaces (`@ultron/contracts`, `@ultron/api`, `@ultron/web`). |
| `npm test`             | Run entire test suite across all packages (60+ suites, 1,200+ tests).       |
| `npm run typecheck`    | Run TypeScript project-references typecheck (`tsc -b`).                     |
| `npm run lint`         | Run ESLint across monorepo.                                                 |
| `npm run verify:audit` | Run standalone offline cryptographic audit verification CLI.                |

---

## 📂 Repository Structure

- [`apps/api`](file:///d:/VS_code/Projects/Ultron/apps/api): Fastify application, SQLite persistence, tool policy gateway, cryptographic audit engine, orchestrator, routines, and scheduled automation service.
- [`apps/web`](file:///d:/VS_code/Projects/Ultron/apps/web): Modern React 19 single-page application with real-time approvals, system status, routine launcher, memory inspection, and audit explorer.
- [`packages/contracts`](file:///d:/VS_code/Projects/Ultron/packages/contracts): Shared TypeScript types, Zod schemas, tool interfaces, and API contracts.
- [`scripts`](file:///d:/VS_code/Projects/Ultron/scripts): Standalone offline audit CLI verifier ([`verify-audit.ts`](file:///d:/VS_code/Projects/Ultron/scripts/verify-audit.ts)), PowerShell launcher ([`start-ultron.ps1`](file:///d:/VS_code/Projects/Ultron/scripts/start-ultron.ps1)), and POSIX launcher ([`start-ultron.sh`](file:///d:/VS_code/Projects/Ultron/scripts/start-ultron.sh)).
- [`docs`](file:///d:/VS_code/Projects/Ultron/docs): Formal architectural documentation, threat modeling, and 37 Architectural Decision Records ([`docs/DECISIONS.md`](file:///d:/VS_code/Projects/Ultron/docs/DECISIONS.md)).

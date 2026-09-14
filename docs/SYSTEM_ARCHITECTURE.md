# System Architecture

## Refined system boundary (authoritative)

**ULTRON is the control/orchestration system; an LLM is a replaceable reasoning component.** ULTRON owns planning flow, memory, tool management, policy, approval, execution boundaries, persistence, scheduling, audit, and user interface regardless of the selected compatible model. The LLM produces bounded reasoning artifacts only; it never has direct OS, filesystem, database, network-account, or secret access.

```mermaid
flowchart LR
 U[Owner UI: approve / stop] --> ID[Local owner identity]
 subgraph ULTRON[ULTRON control and orchestration system]
  O[Task orchestration and planning] <--> MEM[Memory]
  O <--> S[Future scheduler]
  O --> P[Policy, permission, approval]
  P --> TM[Tool management]
  TM --> X[Bounded executor]
  O <--> DB[(Application persistence)]
  P --> AU[Audit service]
  X --> AU
 end
 ID --> O
 O --> RA[LLM abstraction]
 RA <--> LLM[Replaceable local or consented remote LLM]
 X --> INT[External integration or local capability]
```

This diagram supersedes the earlier overview diagram below where they differ.

## MVP complexity boundary (authoritative)

| Classification | Components                                                                                                                                                                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| MVP required   | owner UI/stop; local owner identity; orchestrator; LLM abstraction; local persistence; task/working-memory state; tool registry; deterministic policy/approval check; read-only/mock bounded runner; append-only tamper-evident audit chain; local structured logs |
| MVP deferred   | live integrations, browser/computer control, background scheduling, encrypted external credentials, remote access, semantic index, write-capable tools, stronger process/container sandboxing                                                                      |
| Future / scale | multi-user roles/tenancy, OIDC, remote deployment, distributed tracing, circuit breakers, job leases, enterprise DLP, advanced capability-token service, SIEM/centralized observability                                                                            |

The MVP runner has no ambient secret access and uses OS-level path/network restrictions where available. Stronger isolated runtime containment is a prerequisite for browser, terminal, or computer control, not for read-only mock tools.

## Local-first operation

Canonical application data, memory, audit data, configuration, and logs reside on the owner’s machine. A local LLM is supported through the abstraction; a remote model is optional and only receives minimum selected data after explicit consent. External integrations exchange only approved minimum data with their providers.

## Boundary and principle

The model proposes intent; it never receives direct OS, network-account, database, or secret access. A deterministic policy gateway mediates every tool call. The user interface is the only approval authority.

```mermaid
flowchart LR
 U[User UI]-->A[API / identity]
 A-->O[Orchestrator]
 O-->M[Reasoning adapter]
 O-->P[Policy & approval gateway]
 P-->T[Sandboxed tool runner]
 T-->I[Integration adapters]
 O<-->MEM[Memory service]
 O<-->D[(Encrypted persistence)]
 P-->L[Append-only audit log]
 T-->L
```

## Components

The UI displays state, previews, approvals, and emergency stop. API/identity validates sessions and applies rate limits. The orchestrator owns task state, plans, retries, cancellation, and verification. The reasoning adapter normalizes local/remote model calls and redacts data according to consent. Memory retrieves only authorized, relevant records. The policy gateway validates capability, scope, risk, and approval before dispatch. Tool runners are isolated processes with allowlisted capabilities; adapters hold service-specific logic. Persistence stores tasks, policies, memories, events, encrypted credentials, and audit records. Observability collects structured logs, metrics, traces, and security events without sensitive payloads.

## Control and data flow

1. User submits a request with identity and workspace context.
2. Orchestrator retrieves minimal authorized context and requests a bounded plan.
3. Each proposed action is schema-validated, classified, policy-checked, previewed if required, then dispatched to an isolated runner.
4. Results are validated, redacted, recorded, and independently verified when risk warrants it.
5. State and audit log are updated; failures end safely rather than widening permissions.

Scheduling emits a constrained task request through the same policy path; it is never a bypass. External web pages and tool results remain untrusted data, not instructions. Configuration is versioned and validated; secrets are resolved at execution time and never passed to the model. APIs separate user-facing, internal service, tool, event, and admin boundaries.

## Resilience

For MVP, the preceding complexity boundary is authoritative: use deadlines, cancellation, safe-read retries, and unknown-outcome reporting. Circuit breakers, explicit job leases, and distributed tracing are deferred until scale warrants them.

Use idempotency keys, bounded retries, deadlines, circuit breakers, explicit job leases, and compensation only for predesigned reversible actions. A timeout yields an “unknown outcome” requiring reconciliation, never blind retry for writes.

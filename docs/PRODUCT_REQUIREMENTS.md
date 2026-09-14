# Product Requirements Document

## Vision and problem

ULTRON will help an individual plan, remember, research, and complete routine digital work while retaining human control over consequential actions. Today, work is fragmented among calendars, files, communications, and web tools; automation is valuable only when it is private, understandable, and reversible.

## Goals

- Local-first personal task assistance with inspectable history.
- Safe, explicit tool use and approvals.
- Reliable task, memory, and research workflows.
- A modular base that can later support integrations and commercial deployment.

## Non-goals

The MVP is not an unrestricted autonomous computer operator, a financial adviser/executor, a social-media autoposter, an enterprise multi-tenant platform, or a replacement for user judgment.

## Users and use cases

Primary users are technically curious individuals managing projects and personal workflows. They need to capture tasks, ask for plans or research summaries, retrieve approved memories, and review proposed actions. A user story: “As an owner, I can see what ULTRON intends to do, why, and which permission authorizes it before it changes anything.”

## Requirements

Functional requirements: authenticated local user identity; task capture/status; conversational planning; bounded memory retrieval and correction; tool registry with typed inputs; action preview, approval, execution record, and stop control. Every external or state-changing action must be attributable to a user and policy decision.

Non-functional requirements: secure defaults, graceful failure, accessible UI (WCAG 2.1 AA target), structured observability, backup/export, deterministic policy evaluation, and testability. Initial interactive actions should provide feedback promptly; long jobs must report progress and be cancellable. Privacy requires minimization, local storage by default, explicit consent before sharing data with a remote model or service, export/delete support, and no training on user data without opt-in.

## Scope by release

### Authoritative action classes

The definitions in [Autonomy and Permissions](AUTONOMY_AND_PERMISSIONS.md) are authoritative: **GREEN** actions are non-sensitive, read-only or locally generated drafts and may run automatically within scope; **YELLOW** actions are bounded, reversible local changes or approved read-only syncs and require a preconfigured scope plus enhanced logging; **RED** actions create an external side effect, materially alter data/policy, grant access, send/publish/share/delete, or control a browser/computer and require exact just-in-time owner approval; **BLOCKED** actions (including financial transactions, credential export, self-privilege grant, disabling controls, and destructive OS commands) are never autonomously executable. An uncertain class is RED until the owner decides, and may not execute.

| Stage     | Included                                                                                                                                                               | Excluded                                                                               |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| MVP       | single-owner local workspace; tasks; bounded chat/planning; provider abstraction; local authorization; audit log; mock or read-only tool contracts; approval framework | live accounts, browser control, background autonomy, enterprise identity/observability |
| V1        | approved integrations, scheduling, encrypted secrets, memory management, selected read/write tools                                                                     | computer control, unsupervised publishing/payments                                     |
| V2        | browser sessions, user-configured workflows, richer integrations, optional remote deployment                                                                           | unrestricted OS or account delegation                                                  |
| Long-term | multi-step autonomy, commercial multi-user capability, specialized workflows                                                                                           | removal of approval/policy boundaries                                                  |

## Constraints and assumptions

Implementation proceeds incrementally with a single trusted owner initially. Local-first means canonical data, memory, audit data, configuration, and logs remain on that owner’s device; remote model use is optional and requires explicit consent for the minimum data sent. Internet content and LLM output are untrusted input. Hardware, model costs, provider policies, and integration APIs require validation. Scalability begins with one user and clear isolation boundaries, not premature distributed systems.

## Roadmap success

MVP is complete only when a user can create/review a task, receive a transparent plan, reject or approve an action preview, inspect an append-only, tamper-evident local audit record, stop execution, and demonstrate denied actions are not executed. See [ROADMAP](ROADMAP.md).

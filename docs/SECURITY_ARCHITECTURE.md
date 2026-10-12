# Security Architecture

## Threat model and trust boundaries

Threats include stolen sessions/secrets, malicious prompts or webpages, confused-deputy tool use, unsafe model output, integration OAuth overreach, data exfiltration, compromised dependencies, and accidental destructive actions. Trust boundaries exist at UI<->API, orchestrator<->model, policy<->runner, runner<->OS/network, and adapter<->external service. Treat user content, web content, LLM output, and tool output as untrusted until validated.

## Mandatory controls

### MVP identity and authorization

MVP assumes one trusted owner using ULTRON locally. The operating-system account and a local application unlock/session establish that owner; the application has no remote listener, shared accounts, or role administration. This is a deliberately narrow threat model, not a claim that a local machine is inherently safe. The MVP authorization check binds each action to the owner, registered tool, requested resource, action class, and approval state. It does not require a distributed capability-token service or multi-role policy engine. As of Phase 2G (ADR-013), `ToolRunner` does mint and consume an in-process, single-use execution token between approval and execution - a materially smaller thing than the distributed/multi-instance service this paragraph exempts MVP from; see ADR-013 for the distinction.

Future remote access requires stronger authentication, encrypted transport, device/session management, rate limiting, and a renewed threat model. Multi-user mode adds explicit roles and workspace/tenant isolation; it must preserve the existing action-policy interface so callers do not bypass it.

Authenticate users; authorize workspace, role, capability, resource scope, and action. Default roles: Owner (policy/credential administration), Operator (approved work), Viewer (read-only). Use short-lived sessions, CSRF protection where relevant, encrypted credential storage, secret references rather than values, least-scoped OAuth tokens, rotation/revocation, dependency scanning, input schemas, output redaction, and append-only tamper-evident audit events. Runners receive ephemeral capability tokens (implemented in-process as of Phase 2G/ADR-013) and an allowlisted filesystem/network sandbox (the sandbox itself remains deferred - see ADR-013 consequences).

Prompt injection is data, never authority: isolate instructions from retrieved content; label provenance; prohibit content from changing policy, tools, recipients, or scopes; require explicit user confirmation for changed intent. Render untrusted pages safely, deny arbitrary downloads/executables, and block secret-bearing URLs/commands. Egress allowlists, payload limits, recipient previews, and DLP checks reduce exfiltration.

## Action policy

| Class   | Examples                                                                                                                          | Rule                                                       |
| ------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| GREEN   | local read of owner-selected non-sensitive record; local draft generation                                                         | automatic within registered scope and logs                 |
| YELLOW  | reversible local edit; approved read-only sync; low-risk query                                                                    | preconfigured narrow scope and enhanced logs               |
| RED     | send/publish/share/delete; OAuth grant; material data/policy change; filesystem write outside workspace; browser/computer control | explicit just-in-time owner approval with exact parameters |
| BLOCKED | financial transactions, credential export, disabling audit/policy, self-granting privileges, destructive OS commands              | autonomous agent may never execute                         |

These action classes are defined jointly with, and defer to, [Autonomy and Permissions](AUTONOMY_AND_PERMISSIONS.md). If classification is uncertain, dispatch is denied pending owner decision; it is never treated as GREEN or YELLOW.

## Audit model

**Application data** is the mutable state used to operate ULTRON (tasks, memory, settings, and references). **Audit data** is a separate chronological record of security-relevant intent, decisions, and outcomes. **Sensitive secret data** is credential material and private key material; it is stored only in the secret subsystem and is never copied to audit data, application logs, prompts, or tool results.

For MVP, **append-only** means the application exposes no update/delete operation for committed audit events. **Tamper-evident** means every event contains a hash of its canonical payload and the preceding event hash; verification detects a modified, removed, reordered, or inserted event within the retained chain. Since ADR-022 the chain heads are also authenticated with a per-install key, events carry the trusted actor, target and policy version, and SQLite triggers reject `UPDATE`/`DELETE` on audit tables. Since ADR-023 verification also fails closed on malformed rows, a head whose count, hash or MAC disagrees with the stored events, and any internal error, with a `category` for each; appends take the SQLite write lock; and a missing audit key is never regenerated for a history that was sealed with one (recover by restoring the key, or resetting key and database together). It does not mean physically immutable media or protection from an owner with full machine control. **Immutable audit log** must not be used as an MVP claim; immutable/WORM storage is a future deployment control.

Minimum event schema: `eventId`, `timestampUtc`, `actorType`, `actorId`, `taskId` (nullable), `actionId`, `action`, `toolName` and version (nullable), sanitized `targetResource`, `policyDecision`, `permissionReference` (nullable), `approvalState`, `executionState`, `resultClassification`, `correlationId`, `policyVersion`, `payloadHash`, `previousEventHash`, and `eventHash`. Audit event payloads use stable identifiers, classifications, hashes, and redacted metadata rather than raw sensitive content.

## Detection, containment, recovery

An emergency stop (ADR-024) is a persisted application-wide state: while stopped, no tool executes (GREEN included), no pending approval is claimed or granted, grants issued before the stop cannot be spent after it, and cooperative running tools receive an abort signal; unreadable state is treated as stopped and STOPPED is never cleared automatically. Security events include denied calls, policy changes, credential access, suspicious egress, injection indicators, and failed approvals. Alert the owner, revoke runner tokens/sessions, stop jobs, preserve audit evidence, rotate affected credentials, restore verified backups, and perform incident review. Security tests must include authorization matrices, sandbox escape attempts, injection corpora, secret scans, abuse/rate-limit tests, and recovery drills.

MVP security controls are schema validation, owner-bound policy/approval checks, least-privilege local OS permissions, secret references, local audit-chain verification, and safe failure. Advanced DLP, centralized alerting/SIEM, distributed tokens, and enterprise sandboxing are deferred until the relevant exposure exists.

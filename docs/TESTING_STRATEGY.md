# Testing Strategy

Autonomous systems must prove safe refusal as carefully as successful execution. Tests run deterministically with fake clocks, synthetic accounts, isolated filesystems, model/tool fixtures, and no production credentials.

| Layer               | Focus                                                                                               |
| ------------------- | --------------------------------------------------------------------------------------------------- |
| Unit                | domain logic, schemas, policy classification, ranking, redaction                                    |
| Integration         | storage migrations, API/auth boundaries, queue leases, adapters with mock providers                 |
| Tool                | contract validation, sandbox profile, timeout/cancel, idempotency, error/unknown outcome            |
| Agent behavior      | plans, tool selection, verification, bounded retries, context limits                                |
| Permission/security | role matrix, capability narrowing/revocation, approval tampering, injection, egress, secret leakage |
| E2E                 | user request → preview → approve/reject → audit record → final state                                |
| Browser             | isolated fixtures; malicious-page and download/form defenses                                        |

Maintain regression cases for every escaped defect and representative prompt-injection corpus. Property/fuzz tests target parsers and policy boundaries. Failure tests simulate model outage, provider rate limit, process crash, partial write, expired token, clock skew, cancelled job, and restore. Security testing includes dependency scans, static analysis, secret scanning, sandbox escape attempts, authorization-negative tests, and periodic external review when exposure expands.

Acceptance criteria: all required tests pass; no live external actions in CI; policy-denied calls demonstrably never reach tools; sensitive fields are absent from logs; recovery is exercised; a human can understand the audit record for every E2E action.

MVP test gates additionally verify local-owner authorization, exact RED approval, GREEN/YELLOW denial on ambiguous scope, audit hash-chain integrity, safe cancellation, and local/remote-model consent handling. Browser, live-provider, hardened-sandbox, multi-user, distributed-tracing, and enterprise-DLP tests begin only with their deferred capability; their absence must not be mistaken for approval to ship those capabilities.

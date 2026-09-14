# Phased Roadmap

Each phase requires review of prior acceptance criteria. A phase is not permission to begin every later capability.

| Phase                  | Objective and deliverables                            | Prerequisites / risks               | Acceptance and explicitly deferred work                                 |
| ---------------------- | ----------------------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------- |
| 0 Foundation           | approve docs, threat model, repository/CI conventions | owner decisions; architecture drift | docs reviewed; no product code or integrations                          |
| 1 Local AI             | local single-user UI, task contract, provider adapter | model quality/hardware              | bounded answers and no tool execution; defer memory/tools               |
| 2 Tool system          | registry, gateway, mock/read-only runner, audit       | policy schemas                      | denied calls cannot dispatch; defer shell/browser/live accounts         |
| 3 Memory               | structured task/project memory, correction/export     | retention design                    | authorized retrieval/correction works; defer pervasive semantic capture |
| 4 Permissions          | approvals, grants, revocation, emergency stop         | tool gateway                        | red/yellow flow tested; defer scheduled write autonomy                  |
| 5 Browser              | isolated read-only research                           | web injection risk                  | provenance/sandbox tests pass; defer form submission                    |
| 6 Email                | Gmail read/search and drafts                          | OAuth review                        | scope/revocation verified; defer autonomous send                        |
| 7 Calendar             | read plus previewed event edits                       | conflict/reconciliation             | exact approval and audit; defer broad scheduling                        |
| 8 Computer interaction | narrow, visible, approved actions                     | OS containment                      | sandbox/kill switch validated; defer unattended desktop control         |
| 9 Personal workflows   | user-defined bounded routines                         | accumulated reliability data        | reversible routines observable; defer cross-account orchestration       |
| 10 Social/marketing    | drafts/analytics; selected publish actions            | platform policy/consent             | per-platform controls; defer bulk/autoposting                           |
| 11 Client workflows    | consented CRM/reporting                               | privacy/tenant isolation            | data classification/audits; defer multi-tenant commercial launch        |
| 12 Advanced autonomy   | scoped scheduled multi-step work                      | extensive safety evidence           | measurable safety/recovery gates; never unrestricted execution          |

At every phase: document dependencies, test unsafe behavior, maintain rollback, and stop expansion if security controls fail. Risks requiring validation include local model performance, OAuth provider limits, sandbox robustness, storage encryption/recovery, and user comprehension of approvals.

## Mandatory security gates

| Phase range            | Gate before proceeding                                                                                                                                                                                   |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0–1                    | owner approves source-of-truth documents; local-first data/model consent and LLM boundary are tested; no tool dispatch                                                                                   |
| 2–4                    | tool schema/policy boundary, RED approval, BLOCKED denial, audit-chain verification, cancellation, and revocation tests pass                                                                             |
| 5 Browser              | isolated profile, untrusted-content handling, download/form denial, and containment review pass; no browser writes                                                                                       |
| 6 Email / 7 Calendar   | least OAuth scope, expiry/revocation, exact recipient/event preview, read-back reconciliation, and RED write approval pass                                                                               |
| 8 Computer interaction | stronger isolation review, visible execution, path/command allowlists, kill switch, and recovery tests pass                                                                                              |
| 9–12                   | every added workflow/integration has a capability inventory, threat-model update, rate-limit/failure tests, and no broadened authority; multi-user/remote deployment requires a new tenancy/identity ADR |

No phase may skip a failed earlier gate. Browser, email, calendar, computer control, social/marketing, client workflows, and advanced autonomy increase privileges only through newly approved tool capabilities and the same GREEN/YELLOW/RED/BLOCKED policy.

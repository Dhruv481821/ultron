# Integration Strategy

Integrate API-first, one service at a time, with a capability inventory and owner-approved OAuth scopes. An integration is unavailable until its API terms, permissions, rate limits, revocation, data handling, and failure behavior are documented and tested. Browser automation is a last resort, isolated, visible for high-risk steps, and never used to evade platform controls.

| Category                                          | Intended capability                                    | Controls / approval                                                 |
| ------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------- |
| Gmail, Calendar, Drive                            | read/search; drafts; selected event/file operations    | OAuth least scopes; sending, sharing, deleting require RED approval |
| GitHub                                            | read issues/repos; draft changes                       | fine-grained tokens; push/merge/token changes require approval      |
| Discord, Telegram, WhatsApp                       | read where API permits; draft/send messages            | recipient/content preview; sends require approval                   |
| Instagram, Facebook, YouTube, LinkedIn, Reddit, X | research/draft/publish only where official APIs permit | policies/rate limits per platform; publish always approval          |
| CRM/marketing                                     | contact lookup, draft workflows, reports               | consent, data minimization, bulk actions approval                   |

Adapters normalize provider results, enforce per-provider quotas/backoff, record consent and scope, and surface revocation/expiry. Never claim a platform supports an operation without current vendor validation. Failed or uncertain writes are reconciled by read-back; do not resubmit blindly. Credentials stay in the secret subsystem and provider data is classified before memory storage.

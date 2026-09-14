# API Architecture

## MVP identity boundary

MVP exposes a local UI/API to one owner and has no public remote API. Local owner identity and the deterministic action-policy check authorize each resource/action. Tool APIs are private and callable only by the policy gateway. Remote access, OIDC, service identities, roles, tenants, and public webhooks are future additions requiring a threat-model and ADR review.

APIs expose bounded domain capabilities, never raw database or tool-runner access. Use HTTPS, JSON, UTF-8, ISO-8601 UTC timestamps, opaque IDs, request IDs, pagination, idempotency keys for writes, and explicit versioning such as `/v1`.

External UI APIs authenticate the user and authorize each resource. Internal APIs use service identity plus least-privilege capability claims. Tool APIs are private and callable only by the policy gateway. Event APIs publish sanitized domain events; consumers cannot infer permission to act.

Initial conceptual resources: `/tasks`, `/projects`, `/memories`, `/events`, `/agent-runs`, `/actions`, `/approvals`, `/permissions`, `/integrations`, and `/audit-events`. Writes return a resource plus action/approval state; asynchronous work returns an operation ID and status endpoint. Agent “execute” accepts a constrained task contract, never arbitrary code.

Errors use `{ "error": { "code", "message", "requestId", "details" } }`; details must not expose secrets or internal topology. Standard codes include validation_failed, unauthenticated, forbidden, approval_required, policy_denied, conflict, rate_limited, timeout, and unknown_outcome. Breaking changes require a new version and deprecation window. Webhooks, if added, are signed, replay-protected, and limited to approved recipients.

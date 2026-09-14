# Tool System

A tool is a versioned, typed capability implemented outside the model. The model can request a tool; only the gateway can issue a scoped invocation.

## Contract

### MVP boundary

MVP implements only registry metadata, schema validation, owner-bound policy/approval evaluation, a local invocation record, audit emission, and mock or read-only bounded tools. It has no live credentials, browser, terminal, computer-control, or write-capable tool. The current reference to a single-use capability token is a future hardening design, not an MVP infrastructure requirement. A hardened container/VM sandbox is also deferred, but is mandatory for sensitive live capabilities; MVP runners still have no ambient secrets and use OS-level path/network restrictions where available.

Each registry entry declares stable name/version, purpose, JSON input/output schemas, idempotency semantics, risk classification, required capability, allowed resources, timeout, retry policy, sandbox profile, and redaction rules. The registry is allowlisted and signed/configuration-reviewed; no dynamic discovery from web content or prompts.

Invocation flow: validate schema → normalize target → evaluate policy/approval → mint single-use capability token → run in isolation → validate/redact result → append audit record → return typed outcome. Tools must return success, failure, or unknown-outcome—not invented success. Deadlines and cancellation are mandatory. Retries are permitted only for known-safe operations and use idempotency keys.

Runners have no ambient credentials, shell, filesystem, or network access. Profiles narrowly grant needed paths, domains, and secret references. Logs contain correlation IDs, policy decision, action fingerprint, timing, and sanitized result metadata. Tool versions are immutable; incompatible changes create a new version and migration plan.

Future categories—filesystem, terminal, browser, research, Gmail, Calendar, Drive, GitHub, communications, social, CRM, computer control—remain designs until individually reviewed. Terminal and computer control have the most restrictive profiles and are never a generic escape hatch.

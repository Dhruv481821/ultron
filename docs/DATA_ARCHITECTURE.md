# Data Architecture

SQLite is the initial local canonical store; an encrypted backup/export format and schema migrations are required before user data is relied upon. PostgreSQL is a future hosted replacement, not a second source of truth.

```mermaid
erDiagram
 USER ||--o{ TASK : owns
 USER ||--o{ CREDENTIAL : owns
 PROJECT ||--o{ TASK : contains
 TASK ||--o{ ACTION : proposes
 ACTION ||--|| AUDIT_EVENT : records
 USER ||--o{ MEMORY_ITEM : controls
 TASK ||--o{ AGENT_RUN : executes
 INTEGRATION ||--o{ CREDENTIAL : authorizes
```

Initial entities: User, Workspace, Project, Task, TaskStep, AgentRun, Action, Approval, PermissionGrant, ToolInvocation, MemoryItem, Entity, Event, Integration, CredentialReference, ConfigurationVersion, AuditEvent, and BackupManifest. Secrets are not ordinary columns: persistence stores opaque references and metadata; keychain/vault contains values. Audit records are append-only with actor, correlation ID, policy version, hashes, timestamps, and sanitized payload metadata.

## Data classes and audit integrity

Application data is mutable owner-controlled operating state. Audit data is a separate chronological security record. Sensitive secret data (credential values, recovery keys, tokens, and private keys) is stored only in the secret subsystem; neither audit nor application records contain its raw value.

`AuditEvent` has at minimum: event ID, UTC timestamp, actor, nullable task ID, action ID, action, nullable tool/version, sanitized target/resource, policy decision, nullable permission reference, approval state, execution state, result classification, correlation ID, policy version, payload hash, previous-event hash, and event hash. MVP audit storage is append-only at the application layer and tamper-evident through a hash chain. It is not claimed to be physically immutable/WORM storage; that is a future deployment option. Audit verification is part of backup/recovery validation.

Define ownership and tenant/workspace keys from the first schema even in single-user mode. Retain operational state only as long as useful; user data follows explicit retention/export/delete controls. Migrations are reviewed, reversible where feasible, backup-gated, and tested against representative datasets. Recovery restores to an isolated copy, validates integrity, then requires owner confirmation before replacement.

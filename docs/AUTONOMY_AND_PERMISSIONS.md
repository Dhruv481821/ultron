# Autonomy and Permissions

Autonomy is a capability granted per user, tool, resource, action, and time—not a global “agent mode.” If permission is uncertain, denied, expired, ambiguous, or mismatched to current parameters, ULTRON stops and asks.

| Level              | Behavior                                                  |
| ------------------ | --------------------------------------------------------- |
| 0 Observe          | answer, plan, and read only                               |
| 1 Propose          | creates action previews; no side effects                  |
| 2 Confirm each     | executes one exact approved action                        |
| 3 Scoped routine   | executes preapproved, bounded, reversible routine actions |
| 4 Scheduled scoped | same as level 3 on defined schedule, with alerts          |

No level permits BLOCKED actions. Permissions contain subject, tool capability, resource constraints, verbs, risk class, expiry, delegation prohibition, and policy version. They do not inherit broadly: a task receives only a narrowed child capability; it cannot expand scope. Temporary grants expire automatically; persistent grants are explicit, reviewable, and revocable. Changes invalidate pending plans.

## Authoritative action classes

| Class   | Meaning and execution rule                                                                                                                                                                    |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GREEN   | Non-sensitive read-only access to owner-selected data or local draft generation. It may execute automatically only within a registered tool/resource scope and is logged.                     |
| YELLOW  | Bounded, reversible local change, approved read-only synchronization, or low-risk query. It needs a preconfigured narrow permission and enhanced logging; a user may configure previews.      |
| RED     | Any external side effect; send, publish, share, delete, OAuth grant, material data/policy change, or browser/computer control. It requires exact just-in-time owner approval after a preview. |
| BLOCKED | Financial transaction, credential export, self-granted privilege, disabling audit/policy, destructive OS command, or any action prohibited by owner policy. It never executes autonomously.   |

An action without a clear registered class, target, or permission is not executable. Treat it as RED for explanation purposes, then deny dispatch until an owner decision creates an explicit policy; an agent cannot create that policy for itself. These definitions are authoritative for product, system, security, and roadmap documentation.

```mermaid
flowchart LR
 X[Proposed action]-->C[Classify + validate]
 C-->Q{Policy/capability valid?}
 Q--No/uncertain-->R[Stop, explain, request decision]
 Q--Yes-->A{Approval required?}
 A--Yes-->P[Exact preview and user approval]
 P-->E[Execute in sandbox]
 A--No-->E
 E-->L[Verify, log, notify]
```

Previews show intent, tool, target, changed data, recipients, cost/irreversibility, policy basis, and rollback option. The user can reject, alter scope, pause a task, revoke grants, or invoke emergency stop. Kill switch immediately prevents new dispatches and cancels interruptible jobs; noninterruptible outcomes are reconciled and reported. Every decision/action/result is auditable.

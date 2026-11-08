# ULTRON Documentation

ULTRON is a proposed local-first personal AI assistant. This directory is the authoritative pre-implementation design record; it describes intended behavior, not deployed capability.

## Reading order

1. [Product requirements](PRODUCT_REQUIREMENTS.md) defines scope and success.
2. [System architecture](SYSTEM_ARCHITECTURE.md), [security architecture](SECURITY_ARCHITECTURE.md), and [autonomy and permissions](AUTONOMY_AND_PERMISSIONS.md) define non-negotiable boundaries.
3. [Technical architecture](TECHNICAL_ARCHITECTURE.md) proposes an intentionally provisional stack.
4. Supporting designs cover agents, memory, tools, data, APIs, integrations, testing, standards, and roadmap.
5. [Decisions](DECISIONS.md) records choices; [AI agent instructions](AI_AGENT_INSTRUCTIONS.md) is binding for coding agents.

## Authority and conflict resolution

The source-of-truth hierarchy is: **Product Requirements → System Architecture → Technical Architecture → Security Architecture and Autonomy/Permissions → accepted ADRs → implementation → tests**. Security and permission controls are mandatory constraints at every lower layer; no lower-layer artifact may weaken them. A more specific document may refine an earlier one only when it does not conflict with it.

When two documents conflict, or code conflicts with documentation, stop the affected change, identify the exact conflict, and request an architectural decision. When implementation exposes a design flaw, document the evidence, propose alternatives, and obtain an ADR update before changing the design. Tests demonstrate intended behavior but do not silently redefine it. Update relevant designs and ADRs in the same approved change as implementation; never represent a planned integration or control as implemented.

## Local-first definition

Local-first means the owner’s canonical application data, memory, audit data, configuration, and model-capable operation reside on the owner-controlled machine by default. A local model is preferred but not required for the architecture to function: a compatible remote model is optional and requires explicit, per-provider consent before selected data leaves the machine. External integrations necessarily exchange only their minimum approved data with their providers. Secrets remain local in the approved secret store; logs are local by default and are not exported without owner action.

## Documentation maintenance

Security and permission documents override convenience-oriented designs. Product requirements override feature requests that enlarge scope. Decisions supersede earlier prose when explicitly marked accepted. Update the relevant design and ADR in the same change as implementation; link rather than duplicate. Proposed changes require a rationale, security impact, tests, and owner review. Never represent a planned integration or control as implemented.

## Documentation map

| Document                                                    | Purpose                              |
| ----------------------------------------------------------- | ------------------------------------ |
| PRODUCT_REQUIREMENTS                                        | Scope, users, phased outcomes        |
| SYSTEM_ARCHITECTURE                                         | Component boundaries and flows       |
| TECHNICAL_ARCHITECTURE                                      | Technology evaluation                |
| SECURITY_ARCHITECTURE                                       | Threats and mandatory controls       |
| AUTONOMY_AND_PERMISSIONS                                    | Action authority and approval policy |
| AGENT_ARCHITECTURE / MEMORY_ARCHITECTURE / TOOL_SYSTEM      | Core AI subsystem designs            |
| DATA_ARCHITECTURE / API_ARCHITECTURE / INTEGRATION_STRATEGY | Contracts and persistence            |
| DEVELOPMENT_STANDARDS / TESTING_STRATEGY                    | Engineering quality gates            |
| ROADMAP / DECISIONS                                         | Sequencing and recorded choices      |
| BROWSER_ARCHITECTURE                                        | PROPOSED — NOT ACCEPTED (Phase 5)    |
| AI_AGENT_INSTRUCTIONS                                       | Operating contract for future agents |

Developers and coding agents must read this index, the relevant requirements, security, and permission documents before modifying code.

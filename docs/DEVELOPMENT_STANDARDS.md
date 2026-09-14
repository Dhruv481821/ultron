# Development Standards

## Code and layout

Use TypeScript with strict type checking. Prefer small domain modules over framework-centric code: `apps/`, `packages/domain`, `packages/policy`, `packages/tools`, `packages/integrations`, `packages/storage`, `tests/`, and `docs/` are proposed conventions, not directories to create yet. Names are explicit: PascalCase types/components, camelCase values/functions, kebab-case files, and no ambiguous `utils` dumping ground.

Validate all boundary inputs, model proposals, configuration, and tool results. Use typed errors; never swallow errors or log secret-bearing payloads. Structured logs require request/task/action correlation IDs. Configuration has a schema and safe defaults; environment variables are local machine configuration only and must never be committed. Secrets belong in the approved secret store, not source, logs, test fixtures, or prompts.

## Collaboration and quality

### Documentation authority and architectural conflicts

The required authority order is Product Requirements → System Architecture → Technical Architecture → Security Architecture and Autonomy/Permissions → accepted ADRs → implementation → tests. Security and permission controls constrain all lower layers. If code and documentation conflict, or two documents conflict, do not choose silently: stop the affected implementation, report the exact references and impact, and request an architectural decision. If implementation reveals a design flaw, record evidence, alternatives, and consequences; update the relevant design/ADR only after owner approval. Tests validate an approved contract; they do not redefine it.

Use short-lived branches and conventional commits (`feat:`, `fix:`, `docs:`, `test:`, `chore:`). Each review considers correctness, security/policy impact, privacy, accessibility, migrations, observability, rollback, and tests. Dependencies need a written need, license/security review, pinned lockfile, and maintenance owner; avoid duplicates and unmaintained packages.

Test behavior at the appropriate level, include denied/unsafe paths, and keep fixtures synthetic. Update authoritative documentation and an ADR whenever contracts or decisions change. Coding agents must obey [AI_AGENT_INSTRUCTIONS](AI_AGENT_INSTRUCTIONS.md): no secret exposure, permission bypass, architectural drift, unrelated refactors, or deletion without explicit authorization.

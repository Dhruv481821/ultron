# ULTRON

ULTRON is a local-first personal AI assistant under incremental development. This repository currently contains the Phase 1 engineering foundation only: a local API status boundary, a small React status page, configuration validation, a SQLite connection/migration boundary, and test/tooling infrastructure. It does not implement an agent, LLM provider, tools, integrations, or autonomous actions.

## Prerequisites

- Node.js 24 or newer
- npm 11 or newer

## Commands

```bash
npm install
npm run dev
npm run test
npm run lint
npm run typecheck
npm run format:check
npm run build
```

Copy `.env.example` to `.env` to override non-secret local settings. `.env` is ignored by Git. The API listens only on `127.0.0.1` by default; the web application proxies `/api` to it during development.

## Structure

- `apps/api`: local Fastify application boundary and SQLite foundation
- `apps/web`: local React status page
- `packages/contracts`: shared API types
- `docs`: authoritative architecture and engineering guidance

See [docs/README.md](docs/README.md) before changing implementation decisions.

# ADR 0005: Postgres persistence behind repositories, with PGlite for tests
- **Status:** accepted
- **Date:** 2026-11-02

## Context
M3 needs versioned knowledge and workflows, executions that survive browser restarts, audit and AI cost logs, and tenant isolation. The product owner chose Postgres (D2).

## Decision
- `packages/persistence`: one `Db` interface over `pg` (Postgres) and PGlite (Postgres compiled to WebAssembly). Numbered, forward-only SQL migrations. Repositories (`Store`) are the only code that writes SQL.
- Every business table carries `tenant_id`; every repository method takes it.
- Knowledge is **immutable per version**. A workflow gets a new version only when its definition hash changes, and executions pin `workflow_version` + `knowledge_version`.
- API keys are stored as SHA-256 hashes; the plaintext is shown once.
- File mode (no `DATABASE_URL`) remains for development: no auth, tenant "local".

## Alternatives
- *ORM (Prisma/Drizzle):* adds code generation and a dependency without much benefit at ~10 tables. Plain SQL keeps PGlite parity trivial.
- *SQLite:* different SQL dialect from production; PGlite gives real Postgres in tests with no Docker.
- *Store only the whole pack (no workflow tables):* simpler, but per-workflow versioning and pinning would then need JSON diffing at runtime.

## Consequences
The server auto-applies migrations at start (idempotent). In multi-instance production, run `pnpm db migrate` in the deploy step instead. The rate limiter is in-memory, so with several server instances move it to Postgres or Redis.

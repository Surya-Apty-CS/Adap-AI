# ADR 0001 — TypeScript monorepo (WXT extension + Fastify server + shared zod schemas)
- **Status:** proposed
- **Date:** 2026-10-19

## Context
The extension must be JS/TS. The story model is exchanged between frames, background, side panel, and server, so type drift is a real risk.

## Options
1. TypeScript everywhere, pnpm workspaces + Turborepo, zod for shared schemas.
2. TS extension + Python (FastAPI) backend, schemas duplicated or generated via OpenAPI.
3. TS extension + Go backend.

## Decision
Option 1. One language, one schema source, one test runner. AI is hosted (Claude API), so Python's ML ecosystem gives little advantage now.

## Consequences
If heavy analytics/ML is needed later, add a separate Python service that reads the same Postgres; don't split the core.

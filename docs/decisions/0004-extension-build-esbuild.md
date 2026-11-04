# ADR 0004: build the extension with plain esbuild (not WXT, for now)
- **Status:** accepted
- **Date:** 2026-10-28
- **Amends:** ADR 0001 (which proposed WXT)

## Context
The extension has three entry points (background, content, side panel) and shares TypeScript packages with discovery and the server. We needed a working MV3 build quickly and an automated test with the real extension loaded.

## Options
1. WXT: dev server with hot reload, manifest generation, multi-browser output. Adds a framework, its conventions and dependencies.
2. Plain esbuild: about 40 lines (`apps/extension/build.ts`), a hand-written manifest, no dev server.

## Decision
Option 2 for the POC. Bundles: 8 KB background, 21 KB content (the content script runs in every frame, so size matters), 5 KB panel.

## Consequences
No hot reload; rebuild with `pnpm ext:build` and press reload in chrome://extensions. Revisit WXT when we need Firefox/Safari builds or a faster UI iteration loop.

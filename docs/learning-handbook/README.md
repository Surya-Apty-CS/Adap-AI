# Adap AI — Technical Learning Handbook

A study guide built from the **actual Adap AI codebase**. It teaches computer science and web engineering from first principles, shows how each idea is used in this repository, and prepares you for full-stack, browser, AI-engineering and system-design interviews.

> **Ground rule.** Everything described as "Adap AI Implementation" exists in the code at the commit this handbook was written against (`64069ba`, 2026-11-11). Anything planned but not built is marked **FUTURE CONCEPT**. If the code and this handbook disagree, the code wins: open an issue or fix the chapter.

---

## Start here

| If you want to… | Read |
|---|---|
| Understand what Adap AI is and how the pieces talk | [ARCHITECTURE_GUIDE.md](ARCHITECTURE_GUIDE.md) |
| Look up a term (knowledge pack, URL template, frame path…) | [PROJECT_GLOSSARY.md](PROJECT_GLOSSARY.md) |
| Learn the fundamentals in order | The roadmap below |
| Prepare for an interview this week | `INTERVIEW_REVISION.md` → `INTERVIEW_PREPARATION.md` *(not yet written)* |

## What Adap AI is, in one paragraph

Adap AI is a **digital adoption platform**: software that teaches people how to use another web application. Instead of a human authoring every walkthrough by hand, Adap AI (1) **explores** the target app with a robot browser (Playwright), recording every page, interactive element and what each click did; (2) turns that evidence into a **knowledge pack** of pages, processes and a navigation graph; and (3) **guides** real users through a Chrome extension: they ask "How do I create an opportunity?", get an answer, press *Guide me*, and see a highlighted balloon on each field, re-planned after every navigation. An LLM (Claude) is used narrowly: to pick which process a question means and to suggest story text. It never invents steps.

## Tech stack at a glance

| Layer | What's actually used | Not used (despite common assumptions) |
|---|---|---|
| Language | TypeScript 7 (strict, `noUncheckedIndexedAccess`), ES modules | — |
| Monorepo | pnpm workspaces (`packages/*`, `apps/*`, `fixtures/demo-crm`) | Turborepo, Nx |
| Runtime UI | Chrome **Manifest V3** extension: side panel, service worker, content scripts; **vanilla TypeScript + DOM** | **React, Next.js**, any UI framework |
| Backend | Node.js built-in `node:http` server, zod validation | Express, Fastify (an early ADR proposed Fastify) |
| Database | PostgreSQL via `pg` pool; **PGlite** (Postgres in WebAssembly) for dev/tests; raw SQL migrations | ORM (Drizzle was planned), pgvector |
| AI | Anthropic SDK `messages.parse` + zod structured output (Claude Haiku 5.5 for runtime intent, Opus 5.5 for story suggestions) | RAG, embeddings, tool/function calling |
| Browser automation | Playwright (Chromium) for discovery; injected analyzer bundle per frame | Puppeteer, Selenium |
| Build | esbuild (extension bundles, analyzer IIFE), `tsx` to run TS directly | Webpack, Vite, WXT |
| Tests | Vitest (unit, jsdom), Vitest + Playwright (e2e with the real extension) | Jest |
| Auth | Hashed tenant API keys (`Authorization: Bearer …`) | JWT, sessions, cookies, OAuth |
| CI/CD | **None in the repo yet** | GitHub Actions etc. — FUTURE CONCEPT |

Because there is no React or Next.js, Chapters 4 and 5 teach the extension and framework-free frontend that Adap AI actually uses, each ending with a React/Next.js comparison section marked FUTURE CONCEPT (see "Chapters 4 and 5" at the bottom).

---

## Learning roadmap

Each chapter follows the same 8-part template for every key concept: *What is it? · Why does it exist? · How it works internally · Practical example · Adap AI implementation · Alternatives & trade-offs · Common mistakes & debugging · Interview questions.* Each ends with exercises; solutions go in `EXERCISE_SOLUTIONS.md`.

```
Stage 1 — Foundations          Stage 2 — The browser            Stage 3 — The server side
 01 CS & web fundamentals  ──►  06 HTML/CSS & browser internals ──► 07 Backend & APIs
 02 JavaScript deep dive        09 Browser automation & DOM        08 Databases & data modelling
 03 TypeScript                     intelligence  ★ core            
 04 Browser extensions (MV3) + React comparison
 05 Frontend without a framework + Next.js comparison

Stage 4 — Intelligence          Stage 5 — Engineering practice    Stage 6 — Interview
 10 AI & LLM engineering   ──►   12 Architecture & system design ──► ADAP_AI_INTERNALS
 11 Application intelligence     13 Testing & debugging              INTERVIEW_PREPARATION
    & knowledge  ★ core          14 Git, DevOps & deployment         INTERVIEW_REVISION
```

★ = chapters where Adap AI has the most original engineering; budget extra time.

## Chapter index

| # | File | Main topics | Main code it draws on | Status |
|---|---|---|---|---|
| 01 | [`01_COMPUTER_SCIENCE_AND_WEB_FUNDAMENTALS.md`](01_COMPUTER_SCIENCE_AND_WEB_FUNDAMENTALS.md) | JS engines, page load, HTTP lifecycle, DNS/ports, cookies vs API keys, sync/async, event-driven design | `apps/server/src/server.ts`, extension message passing | ✅ Written |
| 02 | `02_JAVASCRIPT_DEEP_DIVE.md` | Closures, event loop, promises, DOM APIs, MutationObserver, timers, browser storage | `apps/extension/src/content.ts`, `doc-guides.ts`, `background.ts` | Not yet written |
| 03 | `03_TYPESCRIPT.md` | Inference, unions, discriminated unions, generics, narrowing, `satisfies`, zod (compile vs runtime) | `apps/extension/src/messages.ts`, `packages/shared/src/*` | Not yet written |
| 04 | `04_BROWSER_EXTENSIONS_MV3.md` | Manifest, service worker lifecycle, content scripts & isolated worlds, side panel, messaging, `chrome.storage`, permissions; **+ React comparison** (JSX, virtual DOM, hooks, context; the side panel rewritten in React) | `apps/extension/src/*` | Not yet written |
| 05 | `05_FRONTEND_ARCHITECTURE_WITHOUT_A_FRAMEWORK.md` | Rendering by template strings, XSS-safe escaping, UI state, event delegation, Shadow-DOM-isolated widgets, esbuild bundling; **+ Next.js comparison** (App Router, SSR/CSR/SSG, server vs client components, hydration, route handlers) | `sidepanel.ts`, `overlay.ts`, `build.ts` | Not yet written |
| 06 | `06_HTML_CSS_AND_BROWSER_INTERNALS.md` | DOM/CSSOM, rendering pipeline, stacking contexts, Shadow DOM, iframes, same-origin policy | `apps/extension/src/overlay.ts`, `packages/dom-engine/src/traverse.ts` | Not yet written |
| 07 | `07_BACKEND_ENGINEERING_AND_APIS.md` | REST, status codes, request lifecycle, auth, CORS, rate limiting, validation | `apps/server/src/server.ts`, `security/auth.ts` | Not yet written |
| 08 | `08_DATABASES_AND_DATA_MODELLING.md` | Relational modelling, composite keys, JSONB, indexes, transactions, pooling, migrations, multi-tenancy | `packages/persistence/src/*` | Not yet written |
| 09 | `09_BROWSER_AUTOMATION_AND_DOM_INTELLIGENCE.md` | Deep traversal, accessible names, selector generation/validation, dynamic IDs, closed shadow roots, frames, Playwright | `packages/dom-engine/src/*`, `apps/discovery/src/browser.ts` | Not yet written |
| 10 | `10_ARTIFICIAL_INTELLIGENCE_AND_LLM_ENGINEERING.md` | Tokens, context, system prompts, structured output, grounding, hallucination guards, cost logging | `apps/server/src/ai/*`, `apps/discovery/src/story/*` | Not yet written |
| 11 | `11_APPLICATION_INTELLIGENCE_AND_KNOWLEDGE.md` | Page/element models, URL templates, navigation graph + Dijkstra, evidence/provenance, intent scoring, re-planning | `packages/shared/src/model.ts`, `knowledge.ts`, `packages/guide-core/src/*` | Not yet written |
| 12 | `12_SOFTWARE_ARCHITECTURE_AND_SYSTEM_DESIGN.md` | Ports & adapters, separation of concerns, pure core, multi-tenancy, versioning, caching, scaling | Whole repo; `docs/decisions/` | Not yet written |
| 13 | `13_TESTING_AND_DEBUGGING.md` | Vitest projects, jsdom, fakes vs mocks, Playwright e2e with an extension, source maps | `**/test/*.test.ts`, `vitest.config.ts` | Not yet written |
| 14 | `14_GIT_DEVOPS_AND_DEPLOYMENT.md` | Git workflow, pnpm & lockfiles, env config, secrets, build, what CI/CD would look like | `package.json`, `.env.example`, `.gitignore` | Not yet written |
| — | `ADAP_AI_INTERNALS.md` | Function-level deep dive (signature, I/O, callers, side effects, line-by-line) | Key functions listed in the architecture guide | Not yet written |
| — | `INTERVIEW_PREPARATION.md` | Beginner → advanced → project-specific Q&A | All | Not yet written |
| — | `INTERVIEW_REVISION.md` | One-page cheat sheet | All | Not yet written |
| — | [`EXERCISE_SOLUTIONS.md`](EXERCISE_SOLUTIONS.md) | Solutions to every chapter's exercises | All | Chapter 1 done |

## How to study with this handbook

1. **Run the system once** before reading deeply (commands in the root [README](../../README.md)): `pnpm demo`, `pnpm discover`, `pnpm server`, `pnpm ext:build`, load the extension, ask a question.
2. **Read a chapter with the code open.** File references are relative to the repo root.
3. **Do the codebase task** at the end of each chapter: it's the fastest way to make the knowledge stick and gives you real stories for interviews.
4. **Verify with tests**: `pnpm test` (166 unit tests at time of writing), `pnpm test:e2e`, `pnpm typecheck`.

## Related project docs (outside this handbook)

| Doc | Use it for |
|---|---|
| [docs/POC.md](../POC.md) | The original design: hard problems, safety model, data model, decisions |
| [docs/DEV_NOTES.md](../DEV_NOTES.md) | Chronological journal: what was built, why, alternatives |
| [docs/decisions/](../decisions/) | ADRs 0001–0005 (stack, DOM access, element identity, esbuild, Postgres) |
| [docs/PLAN-M3.md](../PLAN-M3.md) | Production-readiness plan; source of most FUTURE CONCEPT items |
| [docs/specs/ELEMENT_SELECTOR_GENERATION.md](../specs/ELEMENT_SELECTOR_GENERATION.md) | The selector-generation spec the picker implements |

> **Data rule for contributors.** This handbook uses only the built-in demo CRM and neutral examples (`example.com`, "invoices", "opportunities"). Never paste tenant or customer application data into these files: it belongs in the database (`app_configs`, `app_stories`) or the git-ignored `tenant-data/` folder.

---

## Chapters 4 and 5: why they differ from a typical React/Next.js outline

Adap AI uses neither React nor Next.js: the side panel renders HTML strings with `innerHTML` and the extension is bundled with esbuild. Decision (2026-11-11): the main body of each chapter teaches what the code actually does, and each chapter ends with a comparison section (React in Ch. 4, Next.js in Ch. 5) marked **FUTURE CONCEPT**, because interviewers still expect those topics.

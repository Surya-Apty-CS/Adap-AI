# Adap AI — Architecture Guide

How the system is built, how data moves through it, and where to look in the code. Terms in **bold** are defined in [PROJECT_GLOSSARY.md](PROJECT_GLOSSARY.md). Written against commit `64069ba` (2026-11-11).

---

## 1. The big picture

Adap AI has two halves that never run at the same time:

| | **Build time: learn the app** | **Run time: guide a user** |
|---|---|---|
| Who runs it | An admin, from the command line | Any end user, in Chrome |
| Main program | `apps/discovery` (`pnpm discover`) | `apps/extension` + `apps/server` (`pnpm server`) |
| Browser | Playwright-controlled Chromium | The user's own Chrome |
| Output / input | Writes a **knowledge pack** | Reads the knowledge pack |
| AI use | Optional story suggestions (Claude Opus 5.5) | Optional intent picking (Claude Haiku 5.5) |

The **knowledge pack** is the contract between them: a zod-validated JSON document (`KnowledgePack` in `packages/shared/src/knowledge.ts`) holding pages, processes, the navigation graph, glossary, tips, rules and checklists.

```mermaid
flowchart LR
  subgraph BuildTime["Build time (admin, CLI)"]
    CFG[(App config<br/>DB: app_configs<br/>or demo.config.ts)] --> DISC[apps/discovery<br/>runPipeline]
    DISC -->|Playwright| APP1[Target web app<br/>sandbox / demo]
    DISC -->|optional| CLAUDE1[Claude Opus<br/>story suggestions]
    DISC --> KP[Knowledge pack]
  end
  KP -->|file mode| FILES[output/APP/latest/knowledge.json]
  KP -->|database mode| DB[(Postgres<br/>knowledge_versions)]
  subgraph RunTime["Run time (end user, Chrome)"]
    EXT[Chrome extension<br/>side panel · service worker · content scripts] -->|HTTP JSON + API key| SRV[apps/server<br/>node:http :4500]
    SRV -->|optional| CLAUDE2[Claude Haiku<br/>intent]
    EXT -->|highlights & watches| APP2[Target web app<br/>user's real session]
  end
  FILES --> SRV
  DB --> SRV
```

## 2. Repository layout (what's real)

```
apps/
  discovery/    Build-time learner: Playwright crawl, probes, scenarios, story, knowledge pack, CLIs
  server/       Answer server: /api/ask, /api/plan, /api/content, health, status page; db CLI
  extension/    Chrome MV3 extension: background.ts, content.ts, sidepanel.ts, overlay.ts, doc-guides.ts
packages/
  shared/       zod schemas + types used everywhere (model, knowledge, stories, app-config, ids, url-template)
  dom-engine/   In-page analyzer: deep traversal, roles, accessible names, selectors, picker spec, doc-runtime
  guide-core/   Pure logic: intent matching, route planning (Dijkstra), answers, field navigation, stories
  persistence/  Db interface (pg | PGlite), migrations, Store repositories
fixtures/
  demo-crm/     Zero-dependency demo app with deliberate hard cases (dynamic IDs, shadow roots, cross-origin iframe)
```

**Placeholders only (README, no code) — FUTURE CONCEPT:** `apps/server/src/{api,graph,learning,db}/`, `packages/guide-ui/`, `fixtures/gauntlet/`, `tests/e2e/`, `tools/`. The directory tree in the root `README.md` describes the *planned* layout (WXT, options page, main-world script, Drizzle, pgvector); the code above is what exists.

### Package dependency graph

```mermaid
flowchart BT
  shared[@adap/shared<br/>zod schemas]
  dom[@adap/dom-engine<br/>no deps]
  core[@adap/guide-core] --> shared
  pers[@adap/persistence<br/>pg · pglite] --> shared
  srv[@adap/server] --> shared & core & pers
  disc[@adap/discovery<br/>playwright · anthropic] --> shared & dom & pers
  ext[@adap/extension] --> shared & dom
```

Design rule visible in this graph: **the extension never depends on the server, persistence or the AI SDK.** Secrets (`ANTHROPIC_API_KEY`, `DATABASE_URL`) exist only on the server/CLI side. The extension even imports `@adap/shared/url-template` directly instead of the package index, so zod isn't bundled into the service worker (`apps/extension/src/background.ts:7`).

## 3. Runtime components

### 3.1 Chrome extension (Manifest V3) — `apps/extension/src/`

| Part | File | Runs in | Responsibility |
|---|---|---|---|
| Side panel | `sidepanel.ts`, `sidepanel.html` | Extension page | Chat UI, renders the three-part answer, guide progress, checklists, settings (server URL, API key) |
| Service worker | `background.ts` | Background (stopped when idle) | Message hub, calls the server, owns the **guide session** per tab in `chrome.storage.session`, re-plans on navigation |
| Content script | `content.ts` | **Every frame** of matching pages (`all_frames`, `match_origin_as_fallback`) | Finds the step's element, shows the **balloon**, detects completion, auto-skips filled fields |
| Balloon | `overlay.ts` | Inside content script | Highlight ring + card rendered in its own shadow root so the host app's CSS can't affect it |
| Doc guides | `doc-guides.ts` | Inside content script | Document-sourced tips, validation rules, "Show me" highlighting, debounced on DOM changes |
| Contracts | `messages.ts` | Types only | Discriminated unions `ToBackground`, `ToContent`, `FromBackground` |

UI is **vanilla TypeScript**: HTML strings, an `esc()` helper for escaping, `innerHTML`, and `addEventListener`. There is no framework, virtual DOM or component tree.

### 3.2 Answer server — `apps/server/src/server.ts`

One `http.createServer` handler, bound to `127.0.0.1`. Per request: CORS headers → route match → authenticate → rate limit → read body (≤ 64 KB) → zod parse → business logic in `guide-core` → audit → JSON.

| Route | Auth | Body | Returns | Core function |
|---|---|---|---|---|
| `GET /` | no | — | HTML status page | `statusPage()` |
| `GET /api/health` | no | — | `{ ok, mode, ai, apps? }` | — |
| `POST /api/ask` | yes | `{ question, pageUrl? }` | `Answer` | `answerQuestion()` + optional `AiProvider.intent()` |
| `POST /api/plan` | yes | `{ processId, pageUrl?, completedStepIds, appId? }` | `Workflow` + `appId`, `knowledgeVersion` | `planWorkflow()` or `planToPage()` |
| `POST /api/content` | yes | `{ pageUrl }` | `AppContent \| null` | — |
| `OPTIONS *` | no | — | 204 (CORS preflight) | — |

**Two modes**, chosen by `DATABASE_URL`:

| | File mode (dev) | Database mode |
|---|---|---|
| Knowledge from | `output/<app>/latest/knowledge.json` (`FileKnowledgeSource`, mtime cache) | `knowledge_versions` + approved `app_stories` (`DbKnowledgeSource`) |
| Auth | `LocalDevAuth` → tenant `"local"` | `ApiKeyAuth` → SHA-256 lookup in `api_keys` |
| Audit / AI cost | console log | `audit_log`, `ai_calls` tables |

Both are implementations of interfaces (`KnowledgeSource`, `AuthProvider`, `AiProvider`) wired in `startAnswerServer()`: the **ports and adapters** pattern (Chapter 12).

### 3.3 Database — `packages/persistence/`

```mermaid
erDiagram
  tenants ||--o{ api_keys : has
  tenants ||--o{ applications : owns
  tenants ||--o{ app_configs : "config per app"
  tenants ||--o{ app_stories : "stories per app"
  applications ||--o{ knowledge_versions : "immutable versions"
  applications ||--o{ workflows : has
  workflows ||--o{ workflow_versions : "new version only when hash changes"
  tenants ||--o{ executions : "(schema + repo; not used by runtime yet)"
  tenants ||--o{ audit_log : records
  tenants ||--o{ ai_calls : "cost log"
```

- Every business table carries `tenant_id`, and every repository query filters on it: **tenant isolation** at the query layer.
- Composite primary keys like `(tenant_id, app_id, version)`; large documents stored as `jsonb`.
- `Db` interface hides two engines: `pg.Pool` (max 10 connections) or **PGlite** (`pglite:memory` for tests).
- Migrations: numbered `.sql` files, forward-only, each applied in a transaction and recorded in `schema_migrations` (`migrate.ts`).

## 4. End-to-end execution flows

The requested template was *UI action → React component → event handler → API → backend → DB/LLM → response → UI update*. Adap AI has no React, so the equivalent chain is *UI action → side-panel DOM handler → `chrome.runtime` message → service worker → `fetch` → server → guide-core / DB / LLM → JSON → service worker → side panel or content script DOM update.*

### Flow A — "Ask a question"

```mermaid
sequenceDiagram
  actor U as User
  participant SP as Side panel<br/>sidepanel.ts
  participant BG as Service worker<br/>background.ts
  participant S as Server<br/>server.ts
  participant K as KnowledgeSource
  participant GC as guide-core
  participant AI as Claude Haiku<br/>(optional)
  participant DB as Postgres
  U->>SP: types question, presses Enter
  SP->>SP: form "submit" handler: esc + bubble("q")
  SP->>BG: runtime.sendMessage({type:"ask", tabId, question})
  BG->>BG: tabs.get(tabId) → pageUrl; storage.local → serverUrl, apiKey
  BG->>S: POST /api/ask {question, pageUrl}<br/>Authorization: Bearer key
  S->>S: auth.authenticate → limiter.allow → readJson → zod AskBody
  S->>DB: api_keys lookup by sha256 (database mode)
  S->>K: packFor(tenant, pageUrl) — match by origin
  S->>GC: answerQuestion(pack, question, pageUrl)
  alt AI configured and answer is a process answer
    S->>AI: intent({pack catalog, question, pageTitle}) — zod structured output
    AI-->>S: {processId|null, explanation, confidence}
    S->>S: reject unknown processId; steps still from writtenSteps()
    S->>DB: ai_calls row (tokens, cost, latency)
  end
  S->>DB: audit_log (matched id, never the question text)
  S-->>BG: 200 Answer JSON
  BG-->>SP: sendResponse({ok:true, answer})
  SP->>SP: renderAnswer → innerHTML with escaped text,<br/>buttons: Guide me / Show me / Open checklist
  opt answer.navigate set (question named one field)
    SP->>BG: nav:go → tabs.update(url) → on load: docs:point to content script
  end
```

Code path: `sidepanel.ts` submit listener → `background.ts` `onMessage` case `"ask"` → `api()` → `server.ts` `/api/ask` branch → `knowledge-source.ts` `packFor` → `guide-core/src/answer.ts` `answerQuestion` (→ `intent.ts` `matchIntent`, `docs.ts` `matchDocs`, `fieldnav.ts`) → optional `ai/anthropic.ts` `AnthropicProvider.intent` wrapped by `ai/provider.ts` `withUsageLogging`.

### Flow B — "Guide me" (step-by-step guidance)

```mermaid
sequenceDiagram
  actor U as User
  participant SP as Side panel
  participant BG as Service worker
  participant S as Server
  participant CS as Content script<br/>(every frame)
  U->>SP: clicks "Guide me"
  SP->>BG: guide:start {tabId, processId}
  BG->>S: POST /api/plan {processId, pageUrl, completedStepIds: []}
  S->>S: planWorkflow: drop done steps → route() (Dijkstra) → nav steps + process steps
  S-->>BG: Workflow
  BG->>BG: save GuideSession in chrome.storage.session; broadcast guide:update
  BG->>CS: tabs.sendMessage guide:show {step} (retries 8× / 300 ms)
  CS->>CS: frameMatches? → poll findElement ≤ 8 s<br/>(stored selectors in rank order → label locator)
  alt already filled & skipIfFilled
    CS->>BG: guide:step-done (already-filled)
  else found
    CS->>U: Balloon (shadow root) around the element
    U->>CS: clicks / changes value
    CS->>BG: guide:step-done {stepId, how}
  else not found (top frame only)
    CS->>BG: guide:not-found → side panel offers Done / Skip / Re-plan
  end
  BG->>BG: stepDone: mark completed, index++, show next
```

### Flow C — Re-planning after navigation

The user may wander off the planned path. Instead of failing, the service worker re-plans from wherever they are:

```mermaid
flowchart LR
  N[webNavigation.onCompleted<br/>or onHistoryStateUpdated<br/>top frame only] --> D[debounce 500 ms per tab]
  D --> R[replan: detect final-step landing<br/>→ POST /api/plan with completedStepIds]
  R --> P[planWorkflow from current page<br/>'already partway' skip · route · or goto]
  P --> SH[show → guide:show to content scripts]
```

`onHistoryStateUpdated` matters for single-page apps, where the URL changes through `history.pushState` without a page load.

### Flow D — Document content on every page

`content.ts` → `startDocGuides()` → `content:get` → service worker `contentFor()` (cached per origin for 60 s) → `POST /api/content` → tips, rules and checklists applied by `doc-guides.ts` (field reminders, blocking a button until a rule passes, "Show me").

### Flow E — Discovery (build time)

```mermaid
flowchart TD
  CLI[pnpm discover<br/>cli/discover.ts] --> RC[resolveConfig<br/>demo or DB app_configs]
  RC --> RP[runPipeline — pipeline.ts]
  RP --> L[chromium.launch · newContext with saved login<br/>prepareContext: closed-shadow-root shim + analyzer]
  L --> P1[1 · discoverPages<br/>visit routes, follow same-origin links, scan every frame,<br/>reload check, compare two examples per URL template]
  P1 --> P2[2 · runSafeProbes<br/>tabs, disclosures, menus — risk = safe only]
  P2 --> P3[3 · runScenarios<br/>approved + demo/sandbox only; may fill & Save]
  P3 --> S1[4 · generateBaseline — deterministic, evidence only]
  S1 --> AI{AI provider?}
  AI -->|yes| SUG[AnthropicStoryProvider.suggest<br/>compact JSON in, zod out,<br/>forced 'ai-inference / unverified']
  AI -->|no| V
  SUG --> V[validateStory<br/>drop unknown IDs · flag unsupported steps · schema]
  V --> BK[buildKnowledge → KnowledgePack]
  BK --> SAVE[saveRun → output/APP/RUN_ID/*.json + latest]
  BK --> SV[store.knowledge.saveVersion<br/>when a tenant DB is configured]
```

Each phase runs inside `phase()`, which logs a crash and keeps going, so partial evidence is never lost. A `dialog` handler dismisses every `confirm()` unless a scenario step explicitly allows it.

### Flow F — Stories (human/AI explanations in on-screen words)

`pnpm stories digest` writes per-page Markdown digests from the latest run → a person or Claude writes a `StorySet` → `pnpm stories put` validates it and links steps to discovered elements (`stories-link.ts`) → stored as drafts in `app_stories` → `pnpm stories approve` → the server applies approved stories on top of the pack (`guide-core/src/stories.ts` `applyStories`). `pnpm stories coverage` prints a sections × create/view/edit/delete/find matrix.

## 5. Cross-cutting design decisions

| Decision | Where | Why (short) | Chapter |
|---|---|---|---|
| Guidance is grounded: AI picks *which* process, never writes steps | `server.ts` `/api/ask`, `ai/anthropic.ts` | Steps must come from observed behaviour; unknown IDs from the model are discarded | 10 |
| Evidence & provenance on every story claim | `shared/src/model.ts` `Evidence`, `validate.ts` | Separate what was observed from what was inferred | 10, 11 |
| Several selectors per element, validated at scan time (unique, correct target, reload-stable), tried in rank order | `dom-engine/src/selectors.ts`, `picker/*`, `content.ts` `findBySelectors` | Any single selector breaks; fall back to a human-readable locator | 9 |
| Element identity ≠ selector | `apps/discovery/src/state.ts`, ADR 0003 | IDs are hashes of meaning; selectors are just addresses | 9, 11 |
| URL templates (`/accounts/{id}`) as page identity | `shared/src/url-template.ts` | Thousands of record URLs are one page type | 11 |
| Planner is a pure function, re-run after every navigation | `guide-core/src/plan.ts` | No fragile client-side state machine; easy to test | 11, 12 |
| Risk classifier: unknown button = mutating | `discovery/src/risk.ts` | Exploration must never change real data | 9, 12 |
| PII minimisation | `dom-engine/src/text.ts` `clean`, `sanitizeUrl`; audit stores matched id, not the question | Values and personal data are never stored | 7, 12 |
| Tenant data only in the database | `app_configs`, `app_stories`, `ext:build --tenant` | Repository holds tool code only | 8, 14 |
| Ports & adapters for auth, AI, knowledge source, DB engine | `server.ts` wiring, `persistence/src/db.ts` | Swap file ↔ DB, Claude ↔ fake, Postgres ↔ PGlite without touching logic | 12 |
| Session state in `chrome.storage.session` | `background.ts` | MV3 service workers are killed when idle; memory doesn't survive | 1, 4, 12 |

## 6. Key functions to know (index for `ADAP_AI_INTERNALS.md`)

| Function / class | File | One line |
|---|---|---|
| `runPipeline` | `apps/discovery/src/pipeline.ts` | Whole discovery run: browser, phases, story, validation, knowledge |
| `RunState` | `apps/discovery/src/state.ts` | In-memory run record; raw scans → pages, elements, selectors |
| `scanDocument`, `resolveOne` | `packages/dom-engine/src/analyze.ts` | Inventory one frame's interactive elements; resolve a stored selector |
| `walkDeep`, `shadowRootOf` | `packages/dom-engine/src/traverse.ts` | Walk light DOM + open/closed shadow roots |
| `generatePickerSelectors` | `packages/dom-engine/src/picker/generate.ts` | Build-then-simplify selector generation per spec |
| `isDynamicValue`, `isSensitive` | `packages/dom-engine/src/stability.ts` | Heuristics for generated IDs and sensitive fields |
| `classifyRisk` | `apps/discovery/src/risk.ts` | safe / input / mutating / destructive / external |
| `validateStory` | `apps/discovery/src/validate.ts` | References → support → schema |
| `buildKnowledge` | `apps/discovery/src/knowledge.ts` | Run + story + catalog → KnowledgePack |
| `matchIntent` | `packages/guide-core/src/intent.ts` | Deterministic, scored intent matching |
| `answerQuestion` | `packages/guide-core/src/answer.ts` | Three-part answer (explanation, steps, actions) |
| `route`, `planWorkflow`, `planToPage` | `packages/guide-core/src/plan.ts` | Dijkstra over page templates; plan from current page |
| `startAnswerServer` | `apps/server/src/server.ts` | Wiring + routes |
| `AnthropicProvider.intent` | `apps/server/src/ai/anthropic.ts` | Structured-output intent call |
| `Store` | `packages/persistence/src/store.ts` | Tenant-scoped repositories |
| `onShow`, `findElement`, `watch` | `apps/extension/src/content.ts` | Locate element, show balloon, detect completion |
| `start`, `replan`, `stepDone` | `apps/extension/src/background.ts` | Guide session lifecycle |

## 7. Implemented vs FUTURE CONCEPT

| Area | Implemented | FUTURE CONCEPT (planned in POC / PLAN-M3, not in code) |
|---|---|---|
| UI | Vanilla TS side panel and balloon | Options page, kill switch, guide-ui package, any framework |
| Backend | `node:http` with three POST routes | Telemetry ingest, REST resources for apps/pages/elements, OIDC/SSO |
| Data | 11 tables (+ `schema_migrations`), versioned knowledge, stories, audit, AI cost | Using `executions` at runtime (schema + repo + tests exist), pgvector, Drizzle |
| AI | Intent picking (server), story suggestions (discovery) | `recoverElement`, `classifyChange`, `extractInputs`, `findElement` (listed in `ai/provider.ts`), RAG |
| Guidance | Guided mode with completion detection and re-plan | Autocomplete/automation mode, learning loop with Beta-posterior scores |
| Discovery | Playwright at build time | Discovery from inside the extension, CDP mode |
| Ops | Local scripts | CI/CD, hosted deployment, monitoring |

## 8. Health at time of writing

`pnpm typecheck` clean · `pnpm test` 166/166 (13 files) · last journal entry reports `pnpm test:e2e` 20/20.

# Adap AI — Project Glossary

Plain-language definitions of the terms used in this codebase and handbook. Each entry says where the idea lives in code. General CS terms appear only where Adap AI gives them a specific meaning; chapters define the rest.

Jump to: [Product](#product) · [Discovery](#discovery-build-time) · [DOM & selectors](#dom--selectors) · [Knowledge & guidance](#knowledge--guidance) · [Evidence & stories](#evidence--stories) · [Extension](#chrome-extension) · [Server & data](#server--data) · [AI](#ai) · [Tooling](#tooling)

---

## Product

| Term | Meaning | In code |
|---|---|---|
| **DAP (Digital Adoption Platform)** | Software that sits on top of another web app and teaches people how to use it (walkthroughs, tips, help). Adap AI learns the app itself instead of having humans author every walkthrough. | Whole project; `docs/POC.md` §1 |
| **Target app / application** | The web application being learned and guided (the demo CRM in this repo; customer apps are configured in the database). | `applications` table; `DiscoveryConfig` |
| **Tenant** | One customer organisation. Every piece of data belongs to exactly one tenant and is never shared across tenants. | `tenants` table; `tenant_id` columns |
| **Demo CRM** | A small fake CRM in `fixtures/demo-crm` with deliberate hard cases (random IDs, shadow roots, cross-origin iframe, validation). Used by tests and demos. | `fixtures/demo-crm/server.ts` |
| **Sandbox** | A non-production copy of a target app. Discovery may run data-changing scenarios only in `demo` or `sandbox` environments. | `Environment` enum in `shared/src/model.ts` |

## Discovery (build time)

| Term | Meaning | In code |
|---|---|---|
| **Discovery** | The build-time process where a Playwright-controlled browser explores the target app and records what it finds. | `apps/discovery/src/pipeline.ts` `runPipeline` |
| **Discovery run** | One complete discovery execution, identified by a timestamp `runId`. Contains pages, elements, selectors, interactions and observations. | `DiscoveryRun` schema; `RunState` |
| **Discovery config** | Per-app settings: base URL, login, known routes, crawl limits, deny patterns, approved scenarios, document content. Stored in the DB for real apps. | `DiscoveryConfig` in `shared/src/app-config.ts`; `app_configs` |
| **Crawl** | Phase 1: visiting known routes and following same-origin links within a budget. Links outside budget are recorded as *unexplored*, not ignored. | `discover.ts` `discoverPages` |
| **Safe probe** | Phase 2: automatically clicking things that cannot change data (tabs, disclosures, menus) to see what they reveal. | `observe.ts` `runSafeProbes` |
| **Scenario** | Phase 3: a human-approved script (fill these fields, click Save) that discovery may execute, only if approved *and* in demo/sandbox. | `Scenario` schema; `observe.ts` `runScenarios` |
| **Risk class** | `safe` · `input` · `mutating` · `destructive` · `external`. Unknown buttons default to *mutating* (conservative). | `apps/discovery/src/risk.ts` `classifyRisk` |
| **Interaction / Observation** | An *interaction* is one attempted action (including refusals). An *observation* is what was seen: a page scan, or the before/after result of an interaction. | `UserInteraction`, `Observation` in `model.ts` |
| **Settle** | Waiting until the page stops changing (network idle, busy spinners gone) before scanning. | `browser.ts` |
| **Resume** | Continue a run after a sandbox logout: reuse the crawl, finish probes and scenarios. | `pnpm discover --resume`; `RunState.seed` |
| **Digest** | A Markdown summary of one page (labels, roles, areas, what clicks did) written for whoever writes stories. No DOM, no values. | `apps/discovery/src/digest.ts` |
| **Coverage matrix** | App sections × create/view/edit/delete/find, showing what discovery reached and which stories exist. | `apps/discovery/src/coverage.ts` |

## DOM & selectors

| Term | Meaning | In code |
|---|---|---|
| **Analyzer** | Code injected into every frame that returns a JSON inventory of interactive elements. Never returns input values. | `packages/dom-engine/src/analyze.ts` `scanDocument`; bundled by `discovery/src/bundle.ts` |
| **Deep traversal** | Walking the normal DOM *and* every shadow root in document order. Iframes are scanned separately. | `traverse.ts` `walkDeep` |
| **Shadow DOM / shadow root** | A hidden, encapsulated DOM subtree attached to an element (the *host*). *Open* roots are reachable via `el.shadowRoot`; *closed* ones are not. | `traverse.ts` `shadowRootOf` |
| **Closed-shadow-root shim** | Script that runs before page scripts and wraps `attachShadow` to remember closed roots. In the extension, `chrome.dom.openOrClosedShadowRoot` does this instead. | `dom-engine/src/shadow-shim.ts`; ADR 0002 |
| **Shadow host path** | The chain of selectors for shadow hosts you must pass through to reach an element. | `shadowHostPath` in `ElementRef.selectors` |
| **Frame path / frame hop** | The chain of iframes from the top page to the element's document; each hop records the iframe's URL template, origin and selector. | `FrameHop` in `model.ts` |
| **Accessible name** | The name assistive technology would announce for an element (from `aria-label`, `<label>`, text…). Adap AI's main human-readable handle for elements. | `dom-engine/src/accessible-name.ts` |
| **Role** | The ARIA role of an element (explicit `role=` or implicit from its tag: `<a href>` → link). | `dom-engine/src/roles.ts` |
| **Selector candidate** | One way to find an element (strategies: `picker-css`, `picker-xpath`, `picker-jquery`, `test-id`, `id`, `name`, `aria-label`, `role-name`, `css-path`). Each is validated: unique? resolves to the right element? stable after reload? | `SelectorCandidate`; `dom-engine/src/selectors.ts` |
| **Picker spec** | The project's selector-generation specification: build a selector by adding description until it matches only the target, then simplify while it still does. | `docs/specs/ELEMENT_SELECTOR_GENERATION.md`; `dom-engine/src/picker/` |
| **Rank** | The order in which a runtime tries an element's selectors; developer hooks (test IDs, stable IDs) beat visible text, which beats DOM structure. | `STRATEGY_PRIORITY` in `discovery/src/state.ts` |
| **Dynamic value** | An attribute value that changes per load (`input-4821`, `ember123`, UUIDs, React `:r1:`), so it must not anchor a selector. | `dom-engine/src/stability.ts` `isDynamicValue` |
| **Reload check** | Scanning a page twice to catch unstable selectors that the heuristics missed. | `discover.ts` |
| **Sensitive field** | A field whose value must never be read or stored (passwords, card numbers…). Recorded by label only. | `stability.ts` `isSensitive` |
| **Element ID / fingerprint** | Stable identity of an element: a hash of page, frame, role, name, stable key and context. Separate from its selectors ("identity vs address"). | `RunState`; ADR 0003 |
| **Locator (story target)** | A human description of an element: label + role + screen area + nearby text. Used when stored selectors no longer match. | `Locator` in `shared/src/stories.ts`; `LabelIndex` in `dom-engine/src/doc-runtime/` |

## Knowledge & guidance

| Term | Meaning | In code |
|---|---|---|
| **Knowledge pack** | The runtime's single source of truth for one app: pages, processes, navigation graph, glossary, tips, rules, checklists. | `KnowledgePack` in `shared/src/knowledge.ts`; built by `discovery/src/knowledge.ts` |
| **Knowledge version** | An immutable, numbered copy of a pack saved per discovery run. Workflows get a new version only when their content hash changes. | `knowledge_versions`, `workflow_versions`; `Store.knowledge.saveVersion` |
| **URL template** | A URL with variable parts replaced (`/accounts/123` → `/accounts/{id}`). Identifies a *page type*. | `shared/src/url-template.ts` `toUrlTemplate` |
| **Page (template)** | One page type in the app, keyed by its URL template; may have aliases (redirects) and a `directPath`. | `KnowledgePage`; `Page` |
| **Process / process guide** | A task a user can perform ("Create Opportunity"), with ordered step templates, verbs, aliases and terms. | `ProcessGuide` |
| **Step** | One action in a process: page, element reference, action, instruction, completion rule, `skipIfFilled`. | `GuideStepTemplate` (pack) → `WorkflowStep` (planned) |
| **Completion** | How the extension knows a step is done: `click`, `value`, `url` (landed on a page), or `manual` (user presses Done). | `Completion` in `knowledge.ts` |
| **Navigation graph / nav edge** | Directed graph of page templates. Edge kinds: `link` (click this element) and `choice` (pick any record from a list). | `NavEdge`; `pack.nav` |
| **Route** | Cheapest path through the navigation graph, found with Dijkstra's algorithm. Navigation-bar links are cheaper; unobserved edges cost more. | `guide-core/src/plan.ts` `route` |
| **Workflow / plan** | The concrete step list for *this* user from *this* page: navigation steps + remaining process steps, or a `goto` step when no route exists. | `Workflow`; `planWorkflow`, `planToPage` |
| **Re-plan** | Computing the workflow again after every navigation, passing completed step IDs, so guidance continues from wherever the user went. | `background.ts` `replan` |
| **Goto step** | A step that opens a URL directly when there is no known route (unknown page or another site). | `planWorkflow` fallback |
| **Intent matching** | Deciding which process (or glossary term) a question is about, by scoring verbs, terms, aliases and title words. Deterministic and explainable. | `guide-core/src/intent.ts` `matchIntent` |
| **Three-part answer** | Explanation + steps + actions (Guide me / Show me / checklist). | `Answer` schema; `answerQuestion` |
| **Field navigation** | Answering "where is field X?" by opening the field's page and highlighting it, without a full guide. | `guide-core/src/fieldnav.ts`; `Answer.navigate` |
| **Document content** | Tips, validation rules and checklists written from the customer's own documents, applied on every page. | `FieldTip`, `ValidationRule`, `Checklist`; `doc-guides.ts` |
| **Glossary entry** | A business term with definition and aliases, used to answer "what is…?" and to boost intent matching. | `GlossaryEntry` |
| **Catalog** | Human-written titles, descriptions and aliases for processes; acts as admin approval for which processes become guides. | `Catalog` in `app-config.ts` |

## Evidence & stories

| Term | Meaning | In code |
|---|---|---|
| **Application story** | The structured description of the app produced by discovery: a deterministic *baseline* plus optional *AI suggestions*, kept separate. | `ApplicationStory` in `model.ts` |
| **Baseline** | Story text generated only from observations by fixed rules. It explicitly does not infer business purpose. | `story/deterministic.ts` `generateBaseline` |
| **Claim** | One statement in a story, always paired with evidence. | `Claim` |
| **Evidence** | Provenance + verification status + confidence + observation IDs for a claim. | `Evidence` |
| **Provenance** | Where a fact came from: `browser-observed`, `source-code`, `config`, `deterministic-inference`, `ai-inference`. | `Provenance` enum |
| **Verification status** | `verified` (action executed, outcome seen), `observed`, `unverified`, `contradicted`, `rejected`. | `VerificationStatus` enum |
| **Story validation** | Removing claims that reference unknown pages/elements, flagging steps with no supporting interaction, then schema-checking. | `discovery/src/validate.ts` |
| **Stories (StorySet)** | Page and process explanations in on-screen words, written from digests by a person or Claude; drafts until approved. | `shared/src/stories.ts`; `app_stories`; `pnpm stories` |
| **Apply stories** | Overlaying approved stories onto a pack at serve time (titles, steps with human targets). | `guide-core/src/stories.ts` `applyStories` |

## Chrome extension

| Term | Meaning | In code |
|---|---|---|
| **MV3 (Manifest V3)** | Current Chrome extension platform: background logic runs in a *service worker* that Chrome stops when idle. | `apps/extension/src/manifest.json` |
| **Service worker (background)** | The extension's hub: calls the server, owns guide sessions, listens for navigation. | `background.ts` |
| **Content script** | Script Chrome injects into web pages; here into every frame of matching origins. Runs in an *isolated world* (shares the DOM, not the page's JS variables). | `content.ts` |
| **Side panel** | Chrome's docked panel UI; Adap AI's chat. | `sidepanel.ts`, `sidepanel.html` |
| **Guide session** | Per-tab state of a running guide (workflow, current index, completed steps, status), stored in `chrome.storage.session`. | `GuideSession` in `messages.ts` |
| **Balloon** | The on-page highlight ring + instruction card, rendered inside its own shadow root. | `overlay.ts` `Balloon` |
| **Message contracts** | Typed unions describing every message between panel, worker and content scripts. | `messages.ts` |
| **Show token** | Counter that cancels stale element searches when a newer step arrives. | `content.ts` `showToken` |
| **Tenant build** | `pnpm ext:build --tenant a,b` adds those tenants' app origins (from the DB) to the built manifest; customer hosts never appear in source. | `apps/extension/build.ts` |

## Server & data

| Term | Meaning | In code |
|---|---|---|
| **Answer server** | The Node HTTP server the extension talks to. | `apps/server/src/server.ts` |
| **File mode / database mode** | Dev mode reading `output/` with no auth vs. production-style mode with Postgres, API keys and audit. Chosen by `DATABASE_URL`. | `startAnswerServer` |
| **Knowledge source** | Interface that returns packs for a tenant: `FileKnowledgeSource` or `DbKnowledgeSource`. | `server/src/knowledge-source.ts` |
| **Principal** | The authenticated caller: `{ tenantId, actor }`. | `security/auth.ts` |
| **Tenant API key** | Secret `adap_…` string the extension sends as `Bearer`. Shown once; only its SHA-256 hash is stored; revocable. | `Store.tenants.createApiKey` |
| **Rate limiter** | Fixed-window, in-memory, per-tenant request cap (default 120/min). | `security/auth.ts` `RateLimiter` |
| **Store** | Repository object grouping tenant-scoped queries (`tenants`, `applications`, `appConfigs`, `stories`, `knowledge`, `executions`, `audit`, `aiCalls`). | `packages/persistence/src/store.ts` |
| **Db interface** | One small interface (`query`, `exec`, `tx`, `close`) over two engines: node-postgres pool or PGlite. | `persistence/src/db.ts` |
| **PGlite** | Postgres compiled to WebAssembly, run in-process. Used for dev and tests (`pglite:memory`). | `@electric-sql/pglite` |
| **Migration** | Numbered SQL file applied once, in a transaction, tracked in `schema_migrations`. | `persistence/src/migrate.ts` |
| **Audit log** | Append-only record of who did what. Stores matched IDs, not question text (data minimisation). | `audit_log` |
| **AI call log** | Tokens, cost and latency of each model call, per tenant. | `ai_calls`; `withUsageLogging` |
| **Execution** | A recorded run of a workflow by a user, pinned to versions. Schema, repository and tests exist; the runtime does not write executions yet (FUTURE CONCEPT). | `executions` |

## AI

| Term | Meaning | In code |
|---|---|---|
| **AI provider (port)** | Interface for typed AI operations; Claude is one adapter. Today only `intent` is implemented. | `server/src/ai/provider.ts` |
| **Intent (AI)** | Claude picks one process ID (or none) and writes a 2–4 sentence explanation. It never writes steps. | `ai/anthropic.ts` `AnthropicProvider.intent` |
| **Structured output** | Asking the model for JSON matching a schema (zod → `zodOutputFormat`) and parsing it on return. | `messages.parse` calls |
| **Grounding** | Restricting AI output to things that exist: unknown process IDs are set to `null`; AI story claims are forced to `ai-inference / unverified`. | `anthropic.ts`; `story/anthropic.ts` |
| **Story provider** | Interface for AI story suggestions during discovery; Claude adapter or none (`--provider deterministic`). | `story/provider.ts`, `story/anthropic.ts` |
| **LLM input** | The compact, privacy-safe JSON sent to the model: IDs, roles, labels, context, observation summaries; never the DOM or values. | `story/llm-input.ts` |
| **Model tiers** | Cheapest model that works per operation: Haiku 5.5 for runtime intent, Opus 5.5 for story suggestions. | `server/src/config.ts`; `story/anthropic.ts` |

## Tooling

| Term | Meaning | In code |
|---|---|---|
| **pnpm workspace** | Monorepo where each package is linked locally (`workspace:*`). | `pnpm-workspace.yaml` |
| **tsx** | Runs TypeScript files directly without a compile step; used by every `pnpm` script. | `package.json` scripts |
| **esbuild** | Fast bundler; builds the extension's three bundles and the analyzer IIFE. | `apps/extension/build.ts`; `discovery/src/bundle.ts` |
| **zod** | Runtime schema library; schemas double as TypeScript types (`z.infer`). | `packages/shared/src/*` |
| **Vitest projects** | Two test suites: `unit` (fast, jsdom/PGlite) and `e2e` (real Chromium, extension loaded). | `vitest.config.ts` |
| **ADR** | Architecture Decision Record: one Markdown file per significant choice, with options and reasons. | `docs/decisions/` |
| **`tenant-data/`** | Git-ignored folder for local copies of tenant configs, digests and stories. | `.gitignore` |

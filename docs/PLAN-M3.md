# Milestone 3: production readiness, workflow recovery and automation

**Phase 1 (assessment).** Written 2026-11-02, before any code changes.
Source requirements: "Adap AI – Production Readiness, Intelligent Workflow Recovery & Process Automation" (Modules 1–6).

---

## 1. Current architecture

```
 ┌────────────── Build time (Playwright, Node) ──────────────┐     ┌──── Runtime ─────────────────────────────────────────────┐
 │ apps/discovery                                            │     │ apps/server (Node http, :4500)                            │
 │  crawl pages → scan every frame (dom-engine) →            │     │  PackStore: loads output/<app>/latest/knowledge.json      │
 │  validate selectors (+reload check) → safe probes +       │     │  /api/ask  → guide-core answer (+ optional Claude Haiku)  │
 │  approved scenarios → baseline story → validator →        │     │  /api/plan → guide-core planner (from current page)       │
 │  knowledge pack (+ human catalog text)                    │     │  GET / status page                                        │
 │  output/<app>/<runId>/*.json   (files, no database)       │     └───────────────▲──────────────────────────────────────────┘
 └──────────────────────────────┬────────────────────────────┘                     │ fetch (no auth)
                                │ knowledge.json                                    │
                                └──────────────────────────────►  apps/extension (MV3) ─────────────────────────────────────┐
                                                                  │ background: guide session (chrome.storage.session),   │
                                                                  │   re-plan on navigation, completion of final step      │
                                                                  │ content (all frames): resolve element → balloon →      │
                                                                  │   completion detection (click / change / value)        │
                                                                  │ side panel: chat, 3-part answer, Guide me, progress    │
                                                                  └────────────────────────────────────────────────────────┘
 Shared packages: shared (zod schemas, URL templating) · dom-engine (analyzer, picker-spec selectors, resolver) · guide-core (intent, planner, answer)
```

Size: about 6,200 lines of TypeScript. Health on 2026-11-02: typecheck clean; unit 100/100; e2e 9/9.

## 2. Functionality inventory

| Area | What exists | Where | State |
|---|---|---|---|
| Page analysis | Deep scan of every frame (open/closed shadow DOM, cross-origin iframes): role, accessible name, ARIA, stable attributes, context (form, landmark, heading, ancestors, shadow hosts), state, sensitive-field redaction | `packages/dom-engine/src/analyze.ts` | Working |
| Selector generation | Studio picker spec (CSS/XPath/jQuery, host selectors, iframe path) + semantic fallbacks (test-id, id, name, aria-label, role-name), each validated (unique, correct target, reload-stable) | `dom-engine/src/picker/*`, `selectors.ts` | Working; spec compliance verified |
| Element identity | Stable ID = hash(page, frame, role, name, stable key, context); selectors stored separately | `apps/discovery/src/state.ts`, `shared/model.ts` | Working; renamed labels create new IDs |
| Page identity | URL templates (`{id}`, `{recordId}`, …), aliases for redirects, example URLs, headings, landmarks, template-similarity check | `shared/url-template.ts`, `discover.ts` | Working; no page fingerprint is stored in the knowledge pack |
| Interaction observation | Safe probes; approved scenarios with risk policy; before/after state, validation messages, expectations | `apps/discovery/src/observe.ts`, `risk.ts` | Working (Playwright only, build time) |
| Story | Deterministic baseline; optional AI suggestions (Claude) kept separate; validator rejects unknown IDs | `story/*`, `validate.ts` | Working |
| Workflow ("process guide") | Steps with page, element ref, action, completion, skip-if-filled, ordering; navigation graph; catalog = admin approval | `shared/knowledge.ts`, `discovery/knowledge.ts` | Working; one version only (overwritten per run) |
| Planner | Route from any page (Dijkstra), "already partway", off-site → goto, re-plan with completed steps | `packages/guide-core/src/plan.ts` | Working |
| Execution (guided) | Balloons, element resolution by stored selectors (rank order), auto-skip filled fields, completion detection, re-plan on every navigation | `apps/extension/src/{background,content,overlay}.ts` | Working on the demo app; not yet hand-tested on Salesforce |
| Help widget | Side panel: question → explanation + steps + Guide me | `apps/extension/src/sidepanel.*` | Working |
| AI | `AiStoryProvider` interface + Claude implementation (discovery); `AiAnswerer` (server, Claude-specific, no interface) | `discovery/story/*`, `server/src/ai.ts` | Partial; never run with a real key |
| Persistence | JSON files per run; extension session in `chrome.storage.session` | `discovery/src/store.ts` | Prototype only |
| Security | Server binds 127.0.0.1; key server-side; CORS `*`; no auth, tenants, audit, rate limits | `server/src/server.ts` | Prototype only |
| Tests | Unit (dom-engine, picker spec, schemas, guide-core, server, story validation); e2e (discovery pipeline; extension guiding in real Chromium) | `**/test/*` | Good coverage of what exists |

## 3. Requirements → code mapping

Legend: ✅ exists · 🟡 partial · ❌ missing

### Module 1: element detection and recovery

| Requirement | Status | Notes |
|---|---|---|
| 1.1 Analyze once, reuse stored selectors at runtime | ✅ | Runtime never re-analyzes; it resolves stored selectors |
| 1.2 Element metadata (selectors, tag, type, id/class, accessible name, ARIA, label, placeholder, text, nearby text, parent, attributes, page, fingerprint, position, last-success time, confidence) | 🟡 | Most fields exist in `elements.json` (`UIElement`), but the **knowledge pack's `ElementRef` carries only selectors, role and name**. Missing: nearby/neighbour text, placeholder as its own field, page fingerprint, last-success timestamp, confidence, workflow position on the element |
| 1.3 Priority: primary → fallbacks → validate visible/enabled/appropriate → disambiguate → recovery | 🟡 | Rank-order fallback + visibility exist (`content.ts findElement`). Missing: enabled/action-appropriateness check, contextual disambiguation, structured "why it failed" result |
| 1.3 Waiting, retries, dynamic content | 🟡 | Fixed 8 s poll. Missing: mutation-driven waiting, spinner awareness at runtime, configurable policy |
| 1.4 A: page check → continuity anchors (previous 2 elements) → minimal context → AI recovery → DOM validation → auto-continue or ask user | ❌ | Not started |
| 1.4 B: wrong page → balloon with Stop / Guide me to that page / Direct me; resume at the same step | 🟡 | The planner already routes automatically back to the step's page and keeps completed steps, but **silently**: no explicit balloon, no three choices. "Direct me" exists only for off-site/no-route (`goto` step). Stop **deletes** the session today; the spec says preserve progress |
| 1.4 C: URL matches but anchors missing → re-analyze, classify minor vs major change, update selector or ask the user / new workflow version | ❌ | Not started; no workflow versioning |
| 1.5 Dedicated recovery service | ❌ | Locator logic lives inside `content.ts` |

### Module 2: autocomplete and batch automation

| Requirement | Status | Notes |
|---|---|---|
| Guided vs Autocomplete modes | 🟡 | Guided only. Discovery's Playwright `act()` can fill and click, but it's a build-time tool, not user-facing |
| Workflow input schema (required, types, validation, options, dependencies) | 🟡 | `required`, field kind and labels are known per step. Missing: option lists (the analyzer doesn't record `<option>` values), types beyond role, dependencies, confirmation flags |
| Conversational / voice collection, extraction, missing-field prompts | ❌ | — |
| Fill, dropdowns, lookups, dependent fields in the user's browser | ❌ | Needs an in-page action executor (see decision D1) |
| Review + explicit confirmation before consequential actions | 🟡 | Risk classifier exists (`risk.ts`: safe/input/mutating/destructive/external) and is enforced in discovery. Not yet used at runtime |
| Batch (CSV / conversational / integration), per-record status, retries, idempotency | ❌ | — |
| Voice provider interfaces | ❌ | — |

### Module 3: on-demand discovery ("where is X?")

| Requirement | Status | Notes |
|---|---|---|
| Understand the request; search saved metadata first | 🟡 | Intent matching covers processes and glossary terms only, not individual elements or pages |
| Element on current page → highlight + explain | ❌ | The balloon renderer can be reused |
| Element on another page → route, then highlight | 🟡 | The planner already routes between pages; it needs an "element target" instead of a process |
| Index of all elements (not only those in processes) | 🟡 | `elements.json` has every element; the knowledge pack keeps only process and navigation elements |

### Module 4: production architecture

| Requirement | Status | Notes |
|---|---|---|
| AI provider abstraction with typed operations | 🟡 | Two Claude-specific classes; no common port, registry or config switch |
| Database: apps, environments, pages, elements, workflows, versions, steps, input schemas, executions, recovery attempts, confirmations, batches, records, AI logs, integrations | ❌ | Files only. No repository interfaces |
| Workflow and selector versioning; in-flight executions unaffected | ❌ | `latest/knowledge.json` is overwritten |
| Integration interfaces (REST, DB, auth, voice, AI, files, business systems); capability-based strategy (API → browser → guided) | ❌ | — |
| Security: auth, tenant isolation, permission-aware execution, audit, retries, timeouts, rate limits, AI cost tracking, file safety | ❌ | Only: server-side key, localhost binding, sensitive-value redaction in analysis |

### Module 5: tests

Existing tests cover the current features. All the Module 5 scenarios are new.

## 4. Gaps and architectural issues

1. **The knowledge pack is too thin for recovery.** Runtime only has selectors, role and name, but recovery needs labels, placeholder, neighbours, parent context and page fingerprints. The data exists at discovery time, so it's a builder and schema change, not new analysis.
2. **No versioning.** Re-running discovery overwrites `latest/knowledge.json` while a user may be mid-workflow. This is a correctness risk as soon as more than one person uses it.
3. **Element-location logic is embedded in the content script.** It can't be reused (recovery, discovery, autocomplete) or unit-tested in isolation, which is the dedicated-service problem the spec calls out.
4. **Execution state lives only in the browser** (`chrome.storage.session`, cleared on browser restart). "Stop preserves progress", resume, audit and batch tracking all need server-side executions.
5. **AI is not behind a port.** Each operation has to be re-implemented per provider, and there's no single place for validation, logging, cost tracking or rate limits.
6. **The server is one `http.createServer` file.** That's fine for a POC, but there's no routing layer, auth, tenancy, input validation middleware, audit or config management, and it isn't built or packaged for deployment.
7. **Automation in the user's browser runs into trusted-input limits.** Content scripts can set values and dispatch events, but Salesforce lookups only react to real keystrokes (we proved this in discovery). Reliable autocomplete needs one of: `chrome.debugger` trusted input, the application's API, or guided fallback. This is decision D1.
8. **Voice in an MV3 side panel.** Microphone permission can't be requested directly from a side panel; it needs a one-time permission page or an offscreen document. This is solvable, but an architectural detail.
9. **No AI key exists.** Every AI operation needs a deterministic fallback that is clearly labelled as such (not presented as AI), and AI paths can only be tested with recorded or fake model responses until a key is provided.
10. **Shared layout elements are duplicated per page** (each nav link is a separate element on every page). This is acceptable, but cross-workflow element reuse (spec 1.2) needs a page-independent "element descriptor" concept.

## 5. Proposed architecture changes (extend, not rewrite)

```
packages/shared         + ElementDescriptor (rich metadata, versioned), PageFingerprint, WorkflowVersion,
                          InputSchema, Execution / RecoveryAttempt / Confirmation / Batch types
packages/dom-engine     + locator/   (new, DOM-only, unit-testable in jsdom)
                            locate(): primary → fallbacks → validate (visible, enabled, action-appropriate)
                                      → disambiguate by context → result with reason codes
                            pageCheck(): URL template + fingerprint comparison
                            continuity(): previous-step anchors
                            collectContext(): minimal context window around an expected target
                            matchCandidates(): deterministic scoring (labels, ARIA, neighbours, parent)
                        + executor/  (new) fill / select / lookup / click with proper event sequences
packages/guide-core     + element & page search (Module 3), input-schema derivation, field extraction
                          (deterministic), recovery decision logic (Scenario A/B/C state machine)
apps/server             restructured into: routes/ · services/ (ask, plan, recovery, discovery, autocomplete,
                          batches) · ports/ (AiProvider ops, repositories, integrations, voice) · adapters/
                          (anthropic, file + postgres repositories) · security/ (auth, tenant, audit, rate
                          limit, AI cost log) · config/
apps/extension          content: uses dom-engine/locator (no logic in content.ts) · recovery UI (A: confirm
                          candidate; B: 3-action balloon; C: "what are you trying to do?") · discovery
                          highlight · autocomplete executor with review/confirm gate
                        side panel: mode switch (Guided / Autocomplete), input collection, review screen,
                          batch table, voice button
apps/discovery          knowledge builder emits ElementDescriptors + page fingerprints + element index
                          + input schemas (+ select options for non-sensitive fields)
```

**Principles carried forward:**
- Steps and selectors always come from observed behaviour.
- AI output is validated against the live DOM before it can drive any action.
- Consequential actions (from the existing risk classifier) always need explicit confirmation.

## 6. Implementation sequence

| Phase | Deliverable (each one tested before moving on) |
|---|---|
| **2a** Metadata | `ElementDescriptor` + `PageFingerprint` in shared; builder emits them; pack v2 with version IDs (old packs still load) |
| **2b** Locator | `dom-engine/locator`: priority chain, validation, disambiguation, waits; `content.ts` switched to it (no behaviour change for working cases) |
| **2c** Scenario B | Wrong-page balloon with Stop (preserve) / Guide me to that page / Direct me; resume at the same step |
| **2d** Scenario A | Continuity anchors, context collection, deterministic candidate matching, AI recovery port, DOM validation, confirm-or-continue, selector update (versioned) |
| **2e** Scenario C | Change classification (minor vs major), minor → recover; major → ask the user, record the adaptation as a new workflow version |
| **3** Autocomplete | Input schemas, extraction (deterministic + AI port), review screen, executor, confirmation gate, single-record then batch with per-record status and idempotency keys; voice behind a provider interface (browser Web Speech first) |
| **4** Discovery | "Where is X / take me to Y": element index search, highlight, route-then-highlight |
| **5** Platform | AI provider registry (Claude adapter + OpenAI-compatible interface), repositories (file adapter for dev/tests, Postgres adapter), executions/audit/cost logging, auth + tenant isolation, rate limits, config; capability-based execution (API → browser → guided) with a Salesforce REST adapter interface |
| **6** Stabilization | Module 5 test matrix, regression runs on demo + Salesforce |

## 7. Files expected to change

| Existing file | Change |
|---|---|
| `packages/shared/src/knowledge.ts`, `model.ts` | New types (descriptor, fingerprint, versions, input schema, executions); v1 packs stay readable |
| `packages/dom-engine/src/analyze.ts` | Record `<option>` labels for non-sensitive selects; neighbour text |
| `apps/discovery/src/knowledge.ts` | Emit descriptors, fingerprints, element index, input schemas |
| `apps/extension/src/content.ts` | Thin: delegates to `dom-engine/locator` and `executor`; recovery and discovery UI hooks |
| `apps/extension/src/background.ts` | Execution modes; server-side execution IDs; Stop preserves progress; recovery state machine |
| `apps/extension/src/overlay.ts` | Balloon variants: wrong-page (3 actions), confirm candidate, review/confirm |
| `apps/extension/src/sidepanel.*` | Mode switch, input collection, review, batch, voice |
| `apps/server/src/server.ts`, `ai.ts`, `packs.ts` | Split into routes/services/ports/adapters; `ai.ts` becomes the Claude adapter behind `AiProvider` |
| `packages/guide-core/src/*` | Element/page search, recovery decisions, field extraction |
| New | `dom-engine/src/locator/*`, `dom-engine/src/executor/*`, `apps/server/src/{routes,services,ports,adapters,security,config}/*`, migrations (if Postgres), new tests |

## 8. Decisions (answered 2026-11-02)

| # | Decision |
|---|---|
| D1 | **Automate clicks and field input in the page** (content-script execution), for non-Salesforce customer apps. Fields that can't be driven reliably fall back to guided mode for that step |
| D2 | **Postgres.** Setup guide: [SETUP-POSTGRES.md](SETUP-POSTGRES.md) (Docker local, Neon free cloud, or embedded PGlite). Implemented: migrations, repositories, versioned knowledge/workflows, executions, audit, AI cost log |
| D3 | **Claude** (Anthropic API key, separate from a claude.ai subscription) for every AI task, behind the `AiProvider` port. Rule-based fallbacks until the key is set |
| D4 | **Tenant API keys now** (hashed, revocable); OIDC/SSO later through the `AuthProvider` interface |
| D5 | **Browser Web Speech API first**, behind a provider interface |
| D6 | **No Salesforce API.** The capability-based strategy stays (API → browser → guided), with no Salesforce adapter |

**New test target: a customer sandbox.** Needs a discovery config (URL, login, processes), stored in the database per tenant.

### Original options (for reference)

| # | Decision | Options | My recommendation |
|---|---|---|---|
| **D1** | How Autocomplete types into the app | (a) content-script events: no extra permission, but fails on fields that need real keystrokes (Salesforce lookups); (b) `chrome.debugger` trusted input: reliable, but shows a "debugging this browser" bar and needs a scary permission; (c) application API (Salesforce REST): most reliable, needs an OAuth connected app | **(c) for Salesforce, (a) with per-field fallback to guided mode elsewhere**; (b) only as an opt-in admin build |
| **D2** | Database | Postgres (Docker is installed locally) vs SQLite for the POC | **Postgres**, as in the original POC; a file adapter stays for tests |
| **D3** | AI provider and key | Claude (default per POC), OpenAI, other | Claude adapter now; OpenAI-compatible interface only. **Recovery, extraction and semantic search run on deterministic fallbacks until a key is provided.** These are clearly labelled and not presented as AI |
| **D4** | Authentication and tenants | API key per tenant for the extension (POC) vs SSO/OIDC now | Tenant API keys now; OIDC interface defined, implemented when an identity provider is chosen |
| **D5** | Voice | Browser Web Speech API (free, Chrome/Edge) vs a cloud STT provider | **Web Speech API first** behind a `SpeechProvider` interface |
| **D6** | Salesforce API integration | Create a connected app in the dev org for REST access? | Yes, if you want API-first execution for Salesforce in Phase 5 |

## 9. Baseline before changes

- Typecheck clean; unit 100/100 (1.3 s).
- e2e: 9/9 passed in 111 s on 2026-11-02 (unloaded machine). This confirms that the 2026-10-29 timeouts were machine load, not regressions from the Salesforce fixes.
- Salesforce: create account/opportunity verified; edit flows verified via "Show more actions → Edit". The last three discovery fixes (redirect aliases, datatable record picks, tip fallback) still need one `pnpm discover:sf` after `pnpm sf:login`.

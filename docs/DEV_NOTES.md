# Development Notes (running journal)

Every implementation entry answers the same questions, so the reasoning is never lost:

1. **What** was implemented
2. **How** it works (with pointers to files)
3. **Why** this way
4. **Alternatives** that exist, and why we didn't use them
5. **If no alternative exists**, why we aren't building one (or whether we should)
6. **Known limits / follow-ups**

Big, hard-to-reverse choices also get an ADR in [decisions/](decisions/).

---

## Entry template
```
## YYYY-MM-DD — <title>
**What:**
**How:**
**Why:**
**Alternatives considered:**
**Why no alternative / why not build one:**
**Limits & follow-ups:**
```

---

## 2026-10-19 — POC design and project skeleton
**What:** Wrote [POC.md](POC.md), created the folder skeleton (READMEs only, no code), and started ADRs 0001–0003.
**How:** Split the system into four engines (DOM Engine, Explorer, Story Engine, Guide + Learning) so each can be built and tested on its own. The DOM Engine is a pure package because it is the riskiest and most reusable part.
**Why:** The riskiest unknowns are (1) seeing across cross-origin frames and closed shadow roots, and (2) stable element identity. Milestones M1–M3 attack these before any AI work, because AI on top of unreliable element identity produces unreliable guidance.
**Alternatives considered:** Server-side headless crawler (rejected for POC: needs credentials and MFA handling); CDP-only DOM access (rejected as primary: debugger banner and permission scare users and store reviewers); strict linear step lists (rejected: form fields are order-independent and pre-filled fields must be skippable).
**Why no alternative / why not build one:** n/a yet.
**Limits & follow-ups:** Open questions in POC.md §15 need answers before M5 (explorer safety in production vs sandbox).

## 2026-10-19 — Open questions answered; POC updated to v0.2
**What:** Recorded the seven decisions in POC.md §15 and updated the sections they affect: §6.2 (sandbox-only explorer), §10 (cost-first model choice and free options), §12 (strict org isolation).
**How:** Chrome + Edge, CRM first, sandbox-only exploration, admin approval of stories, guide-only runtime, Claude at the lowest cost that works, and no cross-org data.
**Why:** Haiku 5.5 costs about 1/40th of Opus 5.5 per token, and most of our AI tasks are classification or choosing from short lists. Opus 5.5 is kept only for process synthesis, which runs once per app, so its cost stays small. Isolation is enforced with Postgres Row-Level Security, so a bug in application code can't leak data across orgs.
**Alternatives considered:** Local open models as the production LLM (free, but weaker structured output and we would host GPUs); paid embeddings API (unnecessary at POC scale); app-level-only tenant filtering (one missed WHERE clause leaks data, so we use RLS as a second wall).
**Why no alternative / why not build one:** n/a.
**Limits & follow-ups:** Haiku-vs-Opus quality must be measured on a labeled sample in M6 before we trust the cost plan. Sandbox-vs-production drift needs the health alerting described in §15.

---

## 2026-10-27 — Milestone 1: Application discovery and story generation

**What:** A working pipeline that inspects our own demo app with Playwright, builds an inventory of pages, elements and selectors, runs safe and approved interactions, and generates an evidence-backed story. Optional Claude suggestions are kept separate. Output is JSON plus a developer viewer.

**Run it:** `pnpm install`, `pnpm --filter @adap/discovery exec playwright install chromium`, `pnpm discover`, `pnpm viewer` and open http://localhost:4400. Tests: `pnpm test` (unit) and `pnpm test:e2e`.

### Files, one by one

| File | What it does | Why it exists |
|---|---|---|
| `packages/shared/src/model.ts` | zod schemas for Application, Page, UIElement, SelectorCandidate, UserInteraction, Observation, Process, ProcessStep, Evidence, ApplicationStory, ValidationReport | One definition gives both TS types and runtime validation. Needed because data comes from browsers, files and LLMs. |
| `packages/shared/src/ids.ts` | FNV-1a hashes → `pg_…`, `el_…`, `sel_…` IDs | Deterministic IDs, so the same element gets the same ID on every run. |
| `packages/dom-engine/src/analyze.ts` | `scanDocument()`: interactive elements, roles, names, ARIA, stable attrs, context, visibility, state, selector candidates; `checkSelectors()` for reload checks | The core of "seeing" a page. Pure browser code, so the extension can reuse it later. |
| `…/roles.ts`, `accessible-name.ts` | Implicit ARIA roles, simplified accessible-name algorithm | Element meaning comes from what a user or screen reader sees, not from CSS classes. |
| `…/stability.ts` | Dynamic-value heuristics (`input-4821`, hashes, UUIDs), sensitive-field detection | Keeps random IDs out of selectors. Keeps passwords and tokens out of the data entirely. |
| `…/traverse.ts` | Deep walk through open shadow roots, plus closed roots via the shim | Modern apps (web components) hide controls inside shadow DOM. |
| `…/selectors.ts` | Builds candidates (test-id, id, name, aria-label, role-name, css-path) and validates each one: match count, and whether it hits the right element | Identity and location are separate. Each address is checked, not trusted. |
| `…/shadow-shim.ts` | Init script that wraps `attachShadow` to remember closed roots | Closed roots are otherwise invisible to page JS. |
| `…/text.ts` | Whitespace cleanup, PII masking (email, phone, long tokens), URL sanitizing (query values → `*`) | Privacy by default on every string we persist. |
| `fixtures/demo-crm/` | Zero-dependency CRM on two ports | A controlled environment with deliberate hard cases: dynamic IDs, open and closed shadow DOM, a cross-origin iframe, validation, a destructive button. |
| `apps/discovery/src/config.ts`, `demo.config.ts` | Known routes, deny list, budgets, approved scenarios (targets given as role + name) | Exploration scope and permissions are explicit, reviewable data. |
| `…/url-template.ts` | `/accounts/2` → `/accounts/{id}`, query keys only | Many URLs are one page. |
| `…/risk.ts` | safe / input / mutating / destructive / external, conservative by default | The basis of the safety policy. |
| `…/browser.ts` | Injects the analyzer into every frame, frame paths, settle-wait, locator building | The bridge between Playwright and the analyzer. |
| `…/state.ts` | RunState: pages, element ID assignment (hash + ordinal for duplicates), selectors, observations | Turns raw scans into the data model. |
| `…/discover.ts` | BFS crawl of routes and same-origin links, reload stability check, same-template comparison | Step 3. |
| `…/observe.ts` | Safe probes and scenarios with a policy gate. Records before/after state, newly visible or hidden elements, validation messages, URL change, and expectation result. | Step 4. |
| `…/story/deterministic.ts` | Baseline story from observations only | Works with no API key, and says plainly what it doesn't know. |
| `…/story/provider.ts`, `anthropic.ts`, `llm-input.ts` | Replaceable AI provider. Claude gets a compact inventory, not the DOM. Output is zod-validated and forced to `ai-inference`/`unverified`. | Step 5. |
| `…/validate.ts` | Reference check, step support check, provenance rules, schema parse | Step 6. |
| `…/store.ts`, `cli/*.ts`, `viewer/` | JSON per run plus `latest/`, CLI, static viewer | Step 7. |

### Key decisions (why this way, and alternatives)

1. **Element identity = hash(page, frame, role, accessible name, stable key, form/landmark context, shadow hosts).** Selectors are separate records pointing at the element.
   *Alternatives:* a DOM-position ID breaks on any layout change. A selector-as-ID breaks whenever the selector breaks. A random UUID per scan can't be matched across runs.
   *Known limits:* renaming a label creates a new element. Duplicates such as two "View" links get position-based ordinals.
2. **Selectors are validated, not just generated.** Every candidate records match count, whether it hits the right element, and whether it still works after a reload. The demo randomises input IDs on each load. The heuristic rejects those IDs, and the reload check would catch anything it missed.
   *Alternative:* Playwright codegen-style "best selector" without validation. Rejected because it gives no evidence of quality.
3. **Prefer CSS candidates when driving Playwright.** Our accessible-name algorithm is a simplified subset. It strips the `*` from "Opportunity Name *", and Chromium gives `<summary>` a different role. So `getByRole` with our name can miss, and this actually happened in the first run. CSS candidates resolve exactly as we validated them.
   *Better future option:* compute names with Chrome's accessibility tree (CDP `Accessibility.getFullAXTree`) or the `dom-accessibility-api` library. Not done now, to keep the analyzer dependency-free. Revisit in the extension.
4. **One scan per frame, including cross-origin frames.** Playwright can evaluate in any frame. This mirrors the extension design in ADR 0002, where a content script runs in every frame. Links inside iframes are recorded but not crawled in M1.
5. **Closed shadow roots via an init-script shim** that keeps references without opening the roots. Playwright still cannot click inside them, and we record that honestly as "skipped-target-not-found". The extension will use `chrome.dom.openOrClosedShadowRoot`.
6. **Safety policy.** Probes only run `safe` actions. Scenarios need `approved: true` and a demo or sandbox environment. Destructive and external actions are allowed only in the resettable demo. Every refusal is recorded as an interaction with a reason. `confirm()`/`alert()` dialogs are auto-dismissed. GET links are assumed safe except for deny-list matches, which is a stated assumption.
7. **Two story sections.** `baseline` comes from deterministic rules over observations and is always present. `aiSuggestions` is optional and always `unverified`. Our code assigns provenance, not the model.
   *Alternative:* one merged story. Rejected because users couldn't tell facts from guesses.
8. **The validator removes bad items instead of failing the whole story.** Unknown element or page IDs go to `report.rejectedItems`. AI steps with no matching observed interaction are flagged `unsupported`. The baseline must be fully supported, or it's an error.
9. **Scenario `purpose`.** A negative test ("save empty form") is a `validation-check`. Its messages attach to processes on the same page instead of producing a fake process. The first draft made it a process and wrongly said it "creates data".
10. **Claude call:** model `claude-opus-5-5` (POC decision: the best model for synthesis), overridable with `ADAP_LLM_MODEL`, for example `claude-haiku-5-5` for cost. It uses structured output via `betaZodOutputFormat`, effort `medium`, streaming, and server-side refusal fallback (`fallbacks: "default"`) on models that support it. It checks for `refusal` and `max_tokens` stop reasons. *Not live-tested:* no API key in this environment. Unit tests cover the conversion and validation with a fake output.

### Bugs found while building (kept for learning)
- The demo CSS `section[role=tabpanel]{display:flex}` overrode the `hidden` attribute, so "hidden" panels were visible. The analyzer was right. Fixed in the demo with `[hidden]{display:none!important}`.
- The browser's native "Please fill out this field." was reported for a `novalidate` form, where users never see it. The analyzer now skips those messages.
- `pnpm view` is a built-in pnpm command, so the script is named `viewer`.
- `import.meta.url` file paths broke under jsdom. Node-only code moved to `@adap/dom-engine/node`.

### Verification results (2026-10-27)
- `pnpm typecheck`: clean.
- `pnpm test`: 5 files, 40 tests passed.
- `pnpm test:e2e`: 6 tests passed (≈56 s, real Chromium).
- `pnpm discover`: 7 pages, 66 elements, 157 selectors (all unique and correct, none broke on reload), 34 interactions (22 executed, 12 refused or skipped), 2 verified processes, validation OK.

### Limits & follow-ups
- English-only risk keywords. Simplified accessible names. No crawling inside iframes.
- Shared layout elements (nav links) are stored once per page. Component-level identity comes later.
- The story describes structure. Business meaning needs the AI section plus human review in the future Studio.
- The Claude provider needs a live run with a key, plus an eval comparing Haiku 5.5 and Opus 5.5 (POC §10).

---

## 2026-10-27 — CRM support for the Milestone 1 pipeline

**What:** The same discovery test can now target a CRM test org: `pnpm crm:login` once, then `pnpm discover:crm`.

**How (files):**
| File | Change | Why |
|---|---|---|
| `apps/discovery/src/crm.config.ts` | Org URL, Sales-tab routes, deny list (logout, Setup, delete…), spinner selectors, 15 s timeouts, three scenarios | CRM scope and permissions as reviewable data |
| `apps/discovery/src/configs.ts`, `cli/discover.ts` | `--config demo|crm` | The CLI was hard-wired to the demo |
| `apps/discovery/src/cli/crm-login.ts` | Opens a visible browser; you log in (MFA ok); session saved to `.auth/crm.json` (mode 600, git-ignored) | No password ever passes through our code or chat |
| `apps/discovery/src/pipeline.ts` | Loads the saved session; stops with an instruction if CRM redirects to login; closes popup tabs | Fail fast and clearly on an expired session |
| `browser.ts` `settle()` | Also waits for configured spinners to disappear (max 15 s) | The CRM UI keeps long-polling connections open, so "network idle" alone is unreliable |
| `shared/model.ts`, `observe.ts` | New actions `choose` (custom combobox → option) and `lookup` (type → pick suggestion) | The CRM UI's Stage and Account fields are not native `<select>`s |
| `values.ts` | `{{run}}` and `{{date:+N}}` placeholders; date format read from the app's locale setting, else M/d/yyyy | Unique record names per run; dates typed in the user's locale |
| `state.ts` | Pages on another origin keep the origin in their template | The login page `/` must not merge with an app page `/` |
| `observe.ts` probes | Automatic probes never follow links to other origins | Keeps the crawler inside the org |
| `dom-engine/traverse.ts`, `accessible-name.ts` | Duck-typed shadow-root check; ID lookup fallback | web components "synthetic shadow" objects may fail `instanceof ShadowRoot` |
| `fixtures/demo-crm` | Added a custom combobox ("Lead source") and a lookup ("Campaign") | The new actions are covered by the e2e test before touching CRM |

**Alternatives considered:**
- *The vendor's CLI login + frontdoor URL:* clean, but the CLI is not installed here. It would be easy to add later.
- *Username/password in env vars:* rejected. MFA breaks it, and secrets end up in shell history.
- *OAuth connected app:* right for a product, but too much setup for a dev test.

**Environment:** the Developer Edition org is treated as `sandbox`, per the POC decision "explore only in sandbox". Approved scenarios may create records. Destructive actions never run. There is no reset, so created records are printed for manual cleanup. Deleting them through Delete buttons was not approved.

**Verified without a session (2026-10-27):** a missing session file and an empty session both stop with the correct message. The empty session was confirmed against the real org, which redirected to `crm.example.com`. Unit tests: 49 passed. e2e: 6 passed, including the new choose/lookup steps.

**Not yet verified (needs your login):** everything inside the CRM UI. The likely friction points:
- The CRM UI labels may be computed differently by our simplified accessible-name logic.
- Record types may add a selection step.
- The sample account "Edge Communications" may not exist in your org.
- The "Complete this field" text may differ.
The run reports each of these as a failed expectation rather than hiding it.

---

## 2026-10-27 — First real CRM run: three failures and their fixes

The first `pnpm discover:crm` run against the Developer Edition org found problems the demo app could not.

1. **"Disallowed method getElementById on ShadowRoot".** web components synthetic shadow throws on this standard API. Because it was called inside the scan, one throw aborted the whole frame, and the Account and Opportunity list pages showed 0 elements.
   *Fix:* `byId()` tries `getElementById`, then falls back to an `[id="…"]` query. Each element is also analysed inside its own try/catch, so a hostile element is skipped and counted in the scan notes instead of killing the scan.
   *Lesson:* never assume standard DOM APIs behave inside framework-managed trees.
2. **"Invalid URL" crash in safe probes.** `javascript:void(0)` links were sanitized to `nullvoid(0)`, and parsing that threw.
   *Fix:* non-http(s) links are sanitized to just their scheme (`javascript:`). Origin checks use a non-throwing parser.
3. **Crawl scope.** The navigation bar led the crawler into Chatter, Reports, Dashboards and Users, which used up the page budget.
   *Fix:* a new `allowUrlPatterns` config, which for the CRM test org allows Home plus Account, Contact, Opportunity and Lead pages only. "Budget reached" is logged once per template.

**Resilience change:** the pipeline phases (discover, probes, scenarios) and every probe and scenario are isolated with try/catch. A crash is logged and the run continues to story generation with the evidence collected so far. Before this, one exception discarded 15 minutes of discovery.

**Tests added:** a throwing `getElementById` on a shadow root, a throwing element API, and `javascript:` link sanitizing. Unit: 52 passed. e2e: 6 passed.

### Follow-up the same day: getting "Create an opportunity" to pass on the CRM test org

| Symptom | Root cause (verified with a diagnostic script against the org) | Fix |
|---|---|---|
| `lookup "Account Name"` timed out | 1) The sample account "Edge Communications" doesn't exist in this org. 2) the CRM UI lookups only search on focus plus real keystrokes; `fill()` alone shows no suggestions. | Config uses "Acme Inc" (`SF_TEST_ACCOUNT` overrides it). Lookup = click, clear, `pressSequentially`, then pick. |
| Risk of picking the wrong suggestion | The option 'Search Show more results for "Acme Inc"' also contains the typed text | `pickOption()` prefers exact text, then starts-with, then contains, and never helper rows (Search, Show more, Add New) |
| Save "failed" although the record was created | CRM opens `/app/r/{recordId}/view` (short form), not `/app/r/Opportunity/{recordId}/view` | New `Expectation.urlTemplateAnyOf` |
| Opportunity name masked as `[phone]` in the toast | The digits-only run tag matched the phone-number mask | Run tag is base36 (letters and digits) |
| "To Do ListTo Do ListTo Do List" names | CRM repeats text for assistive tech, and textContent concatenates it | `collapseRepeats()` in accessible-name |
| Many UI buttons refused as "mutating" | Close, Dismiss, Minimize, Refresh, Help… had no safe rule | Exact-name UI_ONLY list → `safe` |

New flag `--scenarios-only` skips crawl and probes, for fast iteration (about 1 minute instead of about 15).

**Result (2026-10-27 12:58 UTC):** all 3 scenarios passed on the org. 2 verified processes, validation OK, 0 selectors broke on reload in the scenario run. Unit 53/53, e2e 6/6.
**Records created in the org by our runs:** `006gL00000YfCEXQA3` (run where Save worked but the URL check was too strict) and `006gL00000YfCUfQAN` (passing run). Both are named "Adap Test Opportunity …". Delete them when done.
**Findings from the full crawl run (12:19):**
- 914 elements over 7 pages, with native shadow DOM throughout.
- 276 of 2032 selectors broke on reload. Mostly `css-path` inside shadow roots ("button") and role-names on data rows ("test"), which are data-driven and reorder.
- 56 elements had no reload-stable selector.
- This is the case for the multi-signal matching planned in POC §4.2.

---

## 2026-10-28 — Studio element-picker selector spec implemented

**What:** Selector generation now follows `docs/specs/ELEMENT_SELECTOR_GENERATION.md`. The spec's CSS selector is the rank-1 selector for every element, with XPath and jQuery as alternates. Full write-up, measurements and open decisions: [reports/selector-generation-comparison.md](reports/selector-generation-comparison.md).

**How (files):**
- `packages/dom-engine/src/picker/pattern.ts`: Pattern model; CSS, XPath and jQuery writers (spec 3, 7).
- `packages/dom-engine/src/picker/generate.ts`: climb (5), simplify (6), jQuery (8.2), shadow hosts (9.1). Also `QueryEngine`, which memoises queries per scan and enforces the 1 s trial limit.
- `packages/dom-engine/src/picker/target.ts`: target rules (4), ready for the Studio picker UI.
- `selectors.ts` / `analyze.ts`: `picker-css`, `picker-xpath` and `picker-jquery` candidates replace `css-path`. The semantic candidates stay as fallbacks.
- `apps/discovery/src/browser.ts`: iframe selectors in frame paths (9.2). `targetFor()` resolves stored selectors in the page with spec semantics instead of Playwright's shadow-piercing CSS.
- Config and CLI: `selectorAttributePriority`; opt-ins `--selector-exclude-dynamic` and `--selector-shadow-root`; `--skip-scenarios`, for crawls that create no records.

**Why the executor change:** the spec's selector `select` was unique in the light DOM, but Playwright's CSS engine also matched a `<select>` inside a component's shadow root, causing a strict-mode violation. Uniqueness is only meaningful with the same query semantics it was tested with.

**Alternatives considered:** passing selectors to Playwright as `css=` was rejected for the reason above. Tagging the target with a temporary attribute was rejected because it mutates the page and would pollute later attribute-based selectors.

**Verification:** all 8 spec worked examples reproduce exactly. Unit 73/73, e2e 6/6. Demo comparison runs are in `output-compare/` (git-ignored).
**Blocked:** the CRM comparison, because the saved session expired. Commands are in report §5.3.

---

## 2026-10-28 — Milestone 2: knowledge pack, answer server, extension with guided balloons

**What:** From any page, the side panel answers "how do I…?" with an explanation, written steps that start from the current page, and **Guide me**. Guide me shows balloons until the task is complete, re-planning after every navigation. Plan and status: [PLAN-M2.md](PLAN-M2.md).

**How (by layer):**
| Layer | Files | Key idea |
|---|---|---|
| Knowledge pack | `packages/shared/src/knowledge.ts`, `apps/discovery/src/knowledge.ts`, `pnpm knowledge` | Run + story + **catalog** (human text) → page graph, process guides with user-facing step text + validated element refs, glossary. A catalog entry = admin approval to show a process |
| Guide core | `packages/guide-core` | Deterministic intent matching (verbs, terms, aliases); Dijkstra over the page graph from the current page; "already partway" detection; off-site → "goto"; three-part answer |
| Answer server | `apps/server` | `/api/ask`, `/api/plan`; optional Claude Haiku 5.5 picks the process and writes the explanation (steps always from the planner); key stays server-side |
| Extension | `apps/extension` | Background owns the session (survives service-worker restarts), re-plans on `webNavigation` (incl. SPA), detects completion of the final navigating step; content script in all frames resolves elements with spec semantics, auto-skips filled fields, balloon in a shadow root |

**Why these choices:**
- **Planning is stateless on the server**, called again after every navigation. "Wherever the user goes" then needs no special cases: the planner always starts from the current page, and completed step IDs prevent repeats.
- **Steps never come from the LLM.** They come from observed scenarios, so the guide can't invent a button. The LLM only does what it's good at: understanding the question and explaining concepts.
- **Completion detection uses commit signals.** Clicks; native `change` events, which fire on blur, select change or a complete date, never mid-typing; or "value changed and focus left" for custom widgets. A manual **Done** is always available.
- **skipIfFilled applies only to fields that were empty at discovery.** Edit forms are pre-filled by design, so auto-skipping there would make the edit guide skip everything.
- **The final step is recognised by navigation:** leaving the final step's page and landing on its target page.

**Alternatives considered:**
- *Planning in the extension:* would need the pack and planner shipped to every frame. Rejected for now; the server can cache and later learn.
- *Recording a fixed linear script per process:* this is the classic DAP approach, and it breaks as soon as the user starts elsewhere.
- *WXT:* see ADR 0004.

**Bugs found while building:**
- "Edit" was misclassified as "pick a record". Fixed by requiring list/table context.
- A bogus choice edge appeared from the edit page. Fixed by the same rule.
- The pack origin was the discovery port, not the user's port. Discovery now uses or reuses 4310.
- Chrome date inputs keep focus inside their own segments, so "moved on" never fired. Fixed with `change` events.
- Bundles were 840 KB because importing via the shared index pulled in zod. Fixed with a dedicated url-template entry point; now 21 KB.
- `/api/plan` failed off-site. Fixed by carrying `appId`.

**Verification:** typecheck clean. Unit 95/95 (guide-core 18, server 4). e2e 9/9, including the real extension in Chromium: ask; guided edit from Settings across 4 pages; guided create from an account page with Account auto-skipped, a shadow-DOM field, and optional steps skipped.

**Not verified yet:** CRM guidance (session expired; config, draft catalog and edit scenario are ready), and manual use in your own Chrome/Edge.
**Housekeeping:** removed the README-only placeholder folders under `apps/extension/src/` from the original skeleton; the real sources replace them.

---

## 2026-10-28 — Server status page; account processes (create/edit) for demo and CRM

**Issue reported:** "pnpm server shows not found". The server was running, but it only served `/api/*`, so opening http://localhost:4500 in a browser gave a 404. **Fix:** `GET /` now shows a status page: running, AI on/off, which apps and guides are loaded, and a hint when no knowledge pack exists yet.

**Processes in scope (per the product owner):** create account, edit account, create opportunity, edit opportunity.
- **Demo app:** added "New Account" (`/accounts/new`) and "Edit" (`/accounts/{id}/edit`) with a required-name check. Added scenarios `create-account`, `edit-account`, `save-empty-account` (validation check), and catalog text for both.
- **CRM:** added `create-account` (creates "Adap Test Account …") and `edit-account` (opens that account from Recent, Edit, changes Website, Save), with draft catalog text. Approved by the product owner, including editing test records.

**Fix found on the way:** validation tips were only collected from a process's start page. "Create an account" starts on the account list, so its "Account Name is required" tip was lost. Tips now come from every page the process passes through.

**Gotcha:** `pnpm discover` reuses a demo app already on port 4310. A `pnpm demo` started before a code change serves the old pages, and the new scenarios then fail with "no element". Restart `pnpm demo` after updates (now noted in the README).

**Verification:** unit 100/100 (adds account intent tests, including "create an opportunity for the Acme account" → create-opportunity). e2e 9/9.

### CRM runs on 2026-10-28/29: what the org taught us

| Finding | Fix |
|---|---|
| **Create account** and **create opportunity** pass on the real org | — |
| **Edit** isn't a visible button on record pages in this org: it's inside the action ribbon's **"Show more actions" (▾)** menu | Edit scenarios: click "Show more actions", then menuitem "Edit". Catalog hints explain where ▾ is. Both edits verified end to end (`--only edit-account,edit-opportunity`) |
| The "Recent" list view was stale and missed a record created moments earlier | Scenario steps whose target is missing reload the page once and retry |
| Record links in the CRM's data-table web component sit deeper than the 4 recorded ancestors, so "pick a record" wasn't detected and the step was tied to one test record | Record-list detection also looks at shadow hosts (`datatable`, `grid`, `list-view`, …) |
| Tab links point to `/app/o/X/home`, which redirects to `/app/o/X/list`, so links didn't resolve and Home had almost no routes | Discovery records redirects as page **aliases**; link targets resolve through them |
| The CRM's "Complete this field" isn't exposed as an alert, so no validation tip was captured | Tips fall back to the text the validation check verified |
| New flag `--only id,id` | Retry specific scenarios without creating new test records |

**Not yet re-verified on the CRM test org:** the last three fixes (aliases, datatable record picks, tip fallback). The session expired before the confirming run (CRM sessions last about 2 h). The current CRM knowledge pack predates these fixes.

**Test infrastructure:** e2e hook timeouts raised to 15 min. On 2026-10-29 the machine's load average was 48 (Docker Desktop VM at ~120 % CPU), and a demo discovery that normally takes ~1 min took several minutes. That made the suites time out without any code regression.

**Test records in the org** (named "Adap Test …", safe to delete): opportunities 006gL00000YfCEXQA3, 006gL00000YfCUfQAN, 006gL00000YiuFpQAJ, 006gL00000Yj0gDQAR; accounts 001gL000023CJliQAG, 001gL000023E8CfQAK.

---

## 2026-11-02 — Milestone 3, Phase 1: assessment (no code changes)

The production-readiness requirements (Modules 1–6) were mapped against the codebase in [PLAN-M3.md](PLAN-M3.md): architecture, inventory, requirement-by-requirement status, gaps, proposed changes, sequence, files and open decisions D1–D6.

**Baseline before any M3 change:** typecheck clean; unit 100/100 (1.3 s); e2e 9/9 (111 s). The 2026-10-29 e2e timeouts are confirmed as machine load (the same suite passes unchanged on an idle machine).

**Key findings:**
- The data recovery needs already exists at discovery time but isn't carried into the knowledge pack.
- Element location is embedded in the content script.
- There's no versioning and no server-side execution state.
- AI isn't behind a provider port.
- Autocomplete in the user's browser hits trusted-input limits on the CRM test org lookups (decision D1).

---

## 2026-11-02 — M3 decisions; database (D2), tenant auth (D4), AI provider port (D3)

**Decisions:** see [PLAN-M3.md §8](PLAN-M3.md). The test target changes to a customer sandbox (its specifics are tenant data, kept outside the repository). CRM stays as a regression target without API access (D6).

**What was built:**
| Part | Files | Notes |
|---|---|---|
| Persistence | `packages/persistence/{db,migrate,store}.ts`, `migrations/001_init.sql` | Postgres or PGlite behind one `Db`; tenants, hashed API keys, applications, immutable knowledge versions, workflow versions (hash-based), executions, audit, AI cost log. ADR 0005 |
| Server restructure | `apps/server/src/{server,config,knowledge-source}.ts`, `security/auth.ts`, `ai/{provider,anthropic}.ts` | File mode vs database mode; `AuthProvider` (API keys; local-dev in file mode); per-tenant rate limit; 64 KB body limit; zod-validated bodies; audit without question text; `AiProvider` port with per-request usage/cost logging |
| CLI | `apps/server/src/cli/db.ts` (`pnpm db …`) | migrate, create-tenant, create-key (shown once), revoke-key, import, status |
| Discovery → DB | `apps/discovery/src/cli/discover.ts` | When `DATABASE_URL` is set, each run is saved as a new version for `--tenant` |
| Extension | `background.ts`, `sidepanel.*` | API-key setting; sent as `Authorization: Bearer` |
| Config | `.env.example`; scripts load `.env` (`tsx --env-file-if-exists`) | Secrets only on the server |
| Guide | `docs/SETUP-POSTGRES.md` | Docker / Neon / embedded; link steps; Claude key; troubleshooting |

**Why AI is a port with per-operation methods** (not a generic "prompt" function): each operation has its own input/output schema and model choice, results can be validated against the knowledge pack, and cost is attributed per operation and tenant. Operations are added per phase; only `intent` exists now, because no later operation has a real use yet (no placeholders that pretend to work).

**Bug found by tests:** an ask from a page with no matching app returned before auditing. All asks are now audited.

**Verification:** a CLI walkthrough on embedded Postgres (migrate → tenant → key → import → status → server 401 without key, 200 with key). Unit 113/113, including 6 persistence tests and 7 database-mode server tests (auth, tenant isolation, version pinning, validation 400/413, audit, AI cost, 429 rate limit).

**Not done yet:**
- A real Postgres instance (your choice from the guide).
- A real Claude call (needs `ANTHROPIC_API_KEY`).
- Executions aren't written by the extension yet (Phase 2c).
- No OIDC.

---

## 2026-11-02 — Document-driven guidance; generic login; owned-record deletes; scoped discovery

**Direction change from the product owner:** don't always crawl the whole application. Customers share their use cases; understanding those documents, and reading only their pages plus related pages, is more reliable. The tool must guide within the documents' scope **without AI**.

**What was built:**
| Part | Files | How it works |
|---|---|---|
| Content model | `shared/knowledge.ts`: `DocSource`, `FieldAnchor`, `Condition`, `Checklist`, `FieldTip` (+ `Reminder`), `ValidationRule`, `AppContent` | Checklists, field tips and rules are first-class in the knowledge pack next to processes. Anchors are **visible labels** (plus an optional screen hint); discovery upgrades them to verified selectors when it sees the field |
| Customer content | the app's config (now in the database, see the 2026-11-04 entry) | Transcribed by hand from the customer's documents: a checklist with STOP items and conditional sections, a field tip with a numbered template and two reminders, and validation rules |
| Content-only packs | `discovery/knowledge.ts buildContentPack`, `pnpm knowledge --content-only --tenant` | A pack from documents alone, with no run; saved as a DB version |
| Answers | `guide-core/docs.ts`, `answer.ts` | Keyword/alias matching over checklists, tips, rules and "where is <field>?"; document answers win over processes when they match at least as well; AI never overrides a document answer |
| Page runtime | `dom-engine/doc-runtime`, `extension/doc-guides.ts` | `LabelIndex` (accessible name → elements, one pass per check), `readValue` (option text, not internal value), conditions, template-aware completeness, `appendText` (keeps existing notes), `setBlocked` (disable + capture-click guard, reversible). Rules block Save while firing; tips show on focus; "before-click" reminders pause the click once (Go to field / Continue anyway); "on-value" reminders fire on a value transition. Checks run on DOM change, input and change events, debounced |
| Panel | `sidepanel.*` | Open checklist (stop banner, special-handling toggles → conditional sections, ticks saved per record page, progress, Show me per anchored item); Show me for tips, rules and fields |
| Server | `/api/content` | Tips, rules and checklists for the page's app (cached 60 s in the background worker) |
| Generic login | `cli/login.ts` | Same-origin login detection (`loginPathPattern`, e.g. `/pre-login`) |
| Owned deletes | `observe.ts policy`, config `ownedRecordsOnly / testDataPrefix / acceptDialog` | In a sandbox, a destructive step runs only if the scenario opted in AND opened a record named "Adap Test…" earlier in the same run; confirm() dialogs are accepted only for steps marked `acceptDialog` |
| Scoped crawl | `discover.ts`, `config.crawl = "scoped"`, `relatedDepth` | Seeds = known routes + scenario start pages; links followed at most N hops |

**Design decisions:**
- **Labels, not selectors, as the primary anchor for document content.** Documents name fields by label, which lets guidance work before discovery and survive markup changes. Selectors from discovery are tried first when present.
- **Template-aware completeness.** An inserted, unanswered numbered template doesn't count as complete. A regex alone couldn't tell "1. Current scope:" from "1. Current scope: weekly service".
- **Non-restrictive tips vs. restrictive rules**, as the documents specify (a guidance tip never blocks; a data rule disables Save).

**Bugs found by tests:**
- My first completeness regex accepted a bare template.
- A checklist item count in a test was wrong; the content matched the source document.
- Balloon text lives in a shadow root, so tests must read the inner card.

**Verification:** unit 139/139 (doc runtime in jsdom; document answers; policy). e2e 15/15: discovery (incl. sandbox scoped crawl and owned-record delete vs refused delete) and extension (incl. a rule blocking Save, a tip's reminder/template/Continue anyway/complete, a stage reminder, Show me).

**Not verified then:** the real customer UI (labels assumed from the documents).

---

## 2026-11-02 — Correction: documents are context, discovery covers the whole application

**Product owner:** "The document is only a reference … the tool should go through the whole application and discover the use cases; the document provides additional context and logical handling of a few use cases."

**Changes:**
| Change | Where | Notes |
|---|---|---|
| Customer crawl: **full** (`maxPages` 60), not scoped | the app's config | Scoped mode remains available for other cases |
| Document-informed crawl priority | `discover.ts priorityTerms` | Terms from the documents' screens, labels and titles; links matching them are dequeued first (seeds always first). Doesn't exclude anything |
| **Use cases discovered from the app** | `risk.ts isFormOpener`, `observe.ts` (openers probed first, visible elements only), `knowledge.ts` | A "New …" button is safe to open (discovery never presses the form's Save). From the opened form: required fields (or the first 8) + the Save button → a "Create <X>" guide with `source: "discovered"`, steps `unverified`. Skipped when a verified process already covers the same form |
| Documents mapped onto the app | `knowledge.ts resolveAnchors`, `KnowledgePack.coverage`, `FieldAnchor.pageTemplates` | Every documented field is located on discovered pages. A verified element is attached only if the label is on exactly one page (a generic "Save" never borrows another page's selector) |
| **Take me there** | `guide-core planToPage`, server `page:<template>` plans, background `showLabel`, panel button | "Where is …?" off-page → route → the field is highlighted on arrival |

**Safety bug found by tests:** the navigation graph contained an edge through **Save** (from the create scenario's observed navigation), so "Take me there" would have created a record to reach a page. Navigation edges are now built only from elements classified **safe**.

**Scoring fix:** "where is X?" now favours the field over tips/rules about it, and aliases equal to the anchor label are no longer counted twice.

**Verification:** unit 143/143; e2e 18/18 (adds: Create Contact discovered without any save, coverage mapping, take-me-there from Settings to the opportunity edit page with the notes field highlighted).

---

## 2026-11-02 — Direct navigation to a named field (replaces step-by-step "Take me there")

**Product owner:** don't guide step by step and don't look for the phrase "take me there". If the question names a single known field, open its page directly using the stored page URLs, highlight the field, and show a balloon with where you are and the path from your previous page.

**How it works:**
1. **Field index** (`KnowledgePack.fields`, built in `discovery/knowledge.ts`): every named control discovery saw (inputs, selects, checkboxes, buttons, tabs; not navigation links; not generic names like Save/Cancel) with the **page URL templates** it was visible on. Document fields found by discovery are a fallback source (coverage).
2. **Resolver** (`guide-core/fieldnav.ts`): all label words present in the question → a match. Exactly one most-specific match is required (ambiguous → no jump). Page choice: the current page → a page with no record placeholder → a record page fillable from the current URL. `buildUrl` fills `{id}` from the current URL only when it shares the record path (e.g. `/opportunities/101` → `/opportunities/101/edit`). Otherwise `url = null`, and the closest record-free page on the route (the list) opens with a note to pick the record. Never an arbitrary stored record: that could lead someone to edit the wrong one.
3. **Precedence** (`answer.ts`): process the user wants to perform (verb + object) → checklist → **single named field (navigate)** → other document content → definitions.
4. **Extension:** the panel immediately sends `nav:go`; the background opens the URL **in the same tab** (or stays if already there) and, on load, sends `docs:point`; the content script waits for the field, then shows "You're on <page> · Here is <field> · Path from <previous page>: A → B → C · Also on: …", with **Show guidance** when the field has a document tip.

**Why the path is shown even though we jump:** the user learns the real route for next time, which supports adoption rather than dependence.

**Kept:** `planToPage` (guided route to a page) stays in guide-core and the API (`page:<template>` plans). It's no longer offered by the panel.

**Verification:** unit 147/147, e2e 19/19 (incl. both direct-navigation scenarios). For a customer app, the field index fills in after the first whole-app discovery run; before that, field questions answer with document content and "Show me" on the current page.

---

## 2026-11-02 — Login fixes found on the first real customer-sandbox attempt

| Problem | Root cause | Fix |
|---|---|---|
| `pnpm login --config X` → "Unknown option: 'config'" | `login` is a built-in pnpm command (like `view`) | Script renamed: `pnpm app:login` |
| The login browser closed immediately | The app serves `/app` first and then redirects to `/pre-login` **from script**. The detector saw `/app` at the first instant and concluded "logged in" | The login window now stays open until the user presses **Enter** in the terminal. We then wait for the network to go idle plus 1.5 s and verify we're inside the app (not on a login path). If not, we say where the browser is and wait again |
| Possible token in sessionStorage | Playwright's storage state saves cookies + localStorage only | Login also saves sessionStorage (`.auth/<app>.session.json`); discovery restores it with an init script before page scripts run |
| Discovery's session check had the same timing trap | Same script redirect | Wait idle + 1.5 s before judging the landing page |

Verified headless (test-only switch `ADAP_LOGIN_HEADLESS=1`): after Enter, the tool reported "Still not inside the app (… /pre-login)", kept waiting, and saved nothing.

---

## 2026-11-02 — First real customer-sandbox discovery: what went wrong, and the fixes

**Observed:** about 25 app pages crawled, 2 discovered use cases, low document coverage. The product owner reported "no processes are recorded" and asked how a create task on a list page would be guided.

**Timeline from the run's own observations:**
- First 7 minutes: the crawl scanned the app's pages. This part worked.
- Next 8 minutes: probes ran page by page and spent their budget on top-bar links the crawl had already covered.
- Then the sandbox logged out. The app redirects to `/login` **from script, after the page loads**, so the "after `goto`" check passed. The tool then spent **an hour clicking on the login page** (81 "executed" probes recorded there).
- The list page's **New** button was never reached, so that use case was never learned.

**Fixes:**

| Problem | Fix | Where |
|---|---|---|
| Logout not detected mid-probe | Every snapshot (before/after each click) checks the URL after settling. On a login page it throws `SessionExpiredError`; probes and scenarios stop and keep what they collected. Login pages are never registered as app pages | `observe.ts` `snapshot`, `state.ts` `isLoginUrl` |
| One session (~15 min) can't cover crawl + probes | **`--resume`** loads `output/<app>/latest`, skips the crawl, and runs only the probes not done yet; anything recorded on a login page is dropped. Each login extends the same discovery | `store.ts` `loadLatestRun`, `RunState.seed`, `pipeline.ts`, CLI |
| Probe budget spent on links already crawled | Probes are ordered **app-wide**: "New …" form openers first, pages the documents talk about first; links to pages already scanned are skipped | `runSafeProbes` |
| A navigation per risky element just to record "not clicked" (825 page loads) | Refusals are recorded offline: the element and its risk are already known | `recordRefusal` |
| Steps said "Choose a value for **this field**" | The app's dropdowns are named only by their placeholder ("Select One"). Their real name is in the wrapper's id/name (`<p-dropdown id="contactType">`). `fieldLabel()` humanises it ("Contact Type"; widget words like `momentCalendar` dropped; generated ids rejected). The field index carries the element's selectors because the label isn't its accessible name, and the extension's `LabelIndex` indexes the same derived label live | `dom-engine/field-label.ts`, `knowledge.ts`, `doc-runtime` |
| "Create record" naming for a bare **New** button | Name from the form it opened, then the page heading, then the URL | `knowledge.ts` |
| **"new invoice" matched "Create Issue"** (the word "new" alone) | A process must also match on its object (main term, a glossary term, or a non-verb title word) | `guide-core/intent.ts` |
| No way to say "take me to Invoices" | Pages get `names` (labels of the links that lead to them, then the heading; none for record pages) and `openers` ("New …" buttons). `resolvePageNavigation` opens a named page. For a create question with no learned form, it opens the page and highlights **New**, saying honestly that the form's fields aren't learned yet | `knowledge.ts`, `fieldnav.ts`, `answer.ts`, extension `pointMessage` |

**Alternatives considered:**
- *Keep the session alive* (background pings): rejected for now. It works against the customer's own security setting, and we don't know what counts as activity for their logout timer.
- *Merge knowledge versions server-side*: `--resume` gets the same result with one source of truth (the run files) and no merge rules.
- *Rename elements at scan time* (change `accessibleName`): rejected. It would change element identity hashes and break the runtime's name-based matching; labels are derived at knowledge time instead.

**Not solved (still open):**
1. **Record pages** aren't reached when an app's lists open records by click, not by link href. This needs a probe that opens one row per list, which is safe (navigation only).
2. **Claude's story suggestions** are produced when `ANTHROPIC_API_KEY` is set, but they stay in `story.json`. They don't reach the knowledge pack.

**Verification:** typecheck clean; unit 155/155; e2e 19/19.

---

## 2026-11-04 — Application information moves to the database; the repository holds only the tool

**Product owner:** "Any code/files related to the tenant that has tenant info don't push it. From now we will use the database to store any application information and only the code, logic stays here." The repository is the main base for all code: https://github.com/Surya-Apty-CS/Apty-Navigator (private).

**What changed:**
| Change | Where | How |
|---|---|---|
| Config schema moved to shared | `packages/shared/src/app-config.ts` (`DiscoveryConfig`, `Scenario`, `ContentBundle`, …); `apps/discovery/src/config.ts` re-exports | The database CLI validates configs too, without depending on the discovery app |
| New table `app_configs` | `persistence/src/migrations/002_app_configs.sql`, `Store.appConfigs.get/set/list` | One validated JSON config per tenant and app (URL, login patterns, scope, scenarios, customer document content). `set` registers the application (origin, environment) and writes an audit entry; `applications.delete` removes the config too |
| Database CLI | `pnpm db app-config list <tenant>` · `get <tenant> <app> [--out f.json]` · `set <tenant> --file f.json` | Configs are edited as local JSON files and stored back |
| Discovery reads configs from the database | `apps/discovery/src/config-source.ts`; `discover`, `knowledge`, `app:login` take `--tenant <id> --app <appId>` | No `--app`: the built-in demo. The old named configs (`--config <name>`) are gone, with a message pointing to the new flags |
| Extension hosts from the database | `apps/extension/build.ts`: `pnpm ext:build --tenant a,b` | The source manifest lists only localhost; the build adds the origins of those tenants' applications |
| Demo content is invented | `apps/discovery/src/demo.content.ts`; demo CRM fields renamed (Handover Notes, Create Quote, stage Quote Ready) | Tests exercise every content type without any customer text |
| Tenant files removed from the repository | config and content modules, a content test, runbook and use-case analysis, tenant scripts in `package.json` | Exported to the database first (their tenants), local copies in `tenant-data/` (git-ignored) |
| Customer names removed from code comments, tests and docs | journal entries above rewritten in neutral terms | The full original journal is kept locally in `tenant-data/` |

**Bug found on the way:** page names taken from link labels named a record page "Cancel" (the edit form's Cancel link points back to it). Record pages (`{id}` templates) now get no link-derived names, and action words (Cancel, Close, Save, Edit) are never page names.

**Verification:** typecheck clean; unit 144/144 (tenant-specific tests removed, app-config store tests added); e2e 19/19 with the invented demo content; the database config equals the exported file; `pnpm ext:build --tenant …` adds the tenants' origins.

---

## 2026-11-11 — Stories in on-screen words; guidance that doesn't need selectors

**Product owner:** while discovery parses the application, read every element (label, where it leads, what it opens) and build a story for every process the way a person would explain it: what to click by its label, what opens, what the user sees next, the options offered, whether a step can be repeated (e.g. several filters). Store the stories in the database; when a user asks for a process, guide them even if the stored selector is not found.

**How it works:**
| Part | Where | What it does |
|---|---|---|
| Options per control | `dom-engine/analyze.ts optionsOf`, `UIElement.options` | Native `<select>` options and the options of the listbox a combobox controls (UI labels only, max 40, never for sensitive fields). The richest list seen is kept (options often render only when open) |
| Deeper safe exploration | `observe.ts runSafeProbes`, `risk.ts PANEL_OPENER` | Probe order: "New …" forms → UI reveals (Filter, Sort, Display, Group, Columns, More, action menus, tabs) → dropdown peeks (open, read options, Escape) → links to unscanned pages. What a reveal or form opens is explored `revealDepth` levels deep by replaying the parent clicks (Filter → Add Filter → field dropdown). Panel openers are now "safe": opening a panel changes nothing; what's inside is classified on its own. Budgets: `maxSafeProbesPerPage`, `maxRevealProbesPerPage` |
| Page digests | `apps/discovery/src/digest.ts` | Per page: controls grouped by area (dialog / form / section), required, options, link targets, risk, what each click did (goes to / shows these controls), what was not clicked; app-wide navigation listed once; repeated unlabeled row icons collapsed. Element IDs included so stories can link to them |
| Live digests | `pipeline.ts` (`RunState.onPageUpdated`) | Rewritten after each page scan and each probe while discovery runs. Tenant apps → `tenant-data/<tenant>/<app>/digests/` (git-ignored); demo → `output/` |
| Story model | `shared/src/stories.ts` | `StoryPage` (name, purpose, areas, control meanings and options) and `ProcessStory` (steps that say what to do in on-screen words, a `Locator` target: label + role + area + nearby text + nth, expected result, options, optional / repeatable, frequency, open questions, confidence) |
| Storage | `migrations/003_app_stories.sql`, `Store.stories.put/approve/get` | One row per page/process story; a change bumps the version and returns it to draft; only approved stories are served; audited; tenant-isolated |
| CLI | `pnpm stories digest | put | approve | get --tenant --app` | `put` validates, links `elementId`s to validated selectors (`stories-link.ts`) and derives a description from the element where the story gave none; a step with neither is rejected |
| Serving | `guide-core/stories.ts applyStories`, `knowledge-source.ts` | Approved stories are applied to the latest pack per request: story guides (source `story`) replace guides with the same id/title and discovered guides for the same form; page names/purposes and described controls are added. File (dev) mode reads `stories.json` next to the pack |
| Selector-free guidance | `doc-runtime LabelIndex.locate`, `extension/content.ts` | Selectors first; when none matches, the element is found from its description: label (exact > prefix > contains), a compatible role (button ~ link ~ menu item), screen area, nearby text, visible first, nth in reading order. "Read" steps complete with Done |

**Who writes the stories:** today Claude in a session reads the digests and writes `StorySet` JSON (working files in `tenant-data/`), stored as drafts with `pnpm stories put`; an admin approves. Later the same schema can be filled by the Claude API (no change to storage or runtime).

**Alternatives considered:** storing stories inside knowledge versions (rejected: stories are authored content that must survive re-discovery, and approval is per story); generating stories with no element links (kept possible, but linking gives selectors first and the description as fallback, which is faster and more precise).

**Verification:** unit 150/150 (locate by area / nth / renamed label / role family; stories → guides; story storage, versioning, approval, isolation; linking); e2e 20/20 including a guide driven only by descriptions (no element IDs, no selectors) that anchors every balloon and completes. Pilot: 2 page and 2 process stories for the customer sandbox stored as drafts (tenant data, database only).

---

## 2026-11-11 — First full customer-sandbox run with deeper exploration; first story set

**Run:** 29 pages, 4,347 elements, 181 safe clicks explored in 38 minutes, no logout. Filter, Display, Sort and Group dialogs were opened on most lists; "New" buttons and forms were followed.

**What the digests showed, and the fixes:**
| Finding | Fix |
|---|---|
| Dropdown options came back empty: the app draws option lists in a floating layer not linked to the dropdown (no `aria-controls`) | When a dropdown is opened to peek, the `option` elements that appeared are attached to that dropdown (`act()`, peek branch) |
| Half the reveal budget went to the library's "dropdown trigger" arrow buttons (duplicates of the dropdown, often timing out) | Probes skip "dropdown trigger" and unlabeled buttons |
| "New" opened a menu (Add Purchase Receipt, Add Purchase Credit) whose items were classified **external** because of the word "purchase", so the receipt form was never opened | `isMenuFormOpener`: a menu item starting New / Add / Create opens a form → safe; drill-down now follows form openers from menus; discovered use cases include them |
| A process that works on every list (filter, sort, columns) had to name one start page | `ProcessStory.startPage: "*"`: plan on the user's current page, no navigation |
| "How do I add multiple filters" matched the Filter field instead of the filter guide (object-match rule) | A full alias match counts as naming the task |

**Stories written from the digests (stored as drafts, tenant data):** 6 page stories and 8 process stories, every step linked to a discovered element and described in on-screen words. The receipt form and the field lists inside Filter/Sort are open questions until the next run.

**Verification:** unit 163/163, e2e 20/20.

---

## 2026-11-11 — Whole-app coverage: sections × create / view / edit / delete / find

**Product owner:** the sidebar has many sections (Activities, Contacts, Opportunities, …), each with create/read/update/delete operations; the tool must guide through everything.

**Approach:** measure coverage as a matrix (each section's list page × create, view, edit, delete, find/filter) and make discovery reach every cell.

| Gap | Cause | Fix |
|---|---|---|
| View/Edit/Delete never reached | Record pages open by clicking a list row (no link), so the crawl never sees them | `openRecords()`: before probing, click the first data row of every list once (navigation only; the row's content is never recorded: "first row of the list"); the record page is registered (`discoveredVia: "record-open"`) and probed like other pages; a "pick a record" nav edge links list → record |
| Edit never opened | "Edit" classified mutating (unknown button) | `isEditOpener`: Edit opens a form or edit mode; nothing changes until Save, which stays protected |
| App-wide "New" menu (New Appointment … New Misc. Invoice) not opened | Items hidden until a menu opens; icon-only trigger buttons were skipped | Unlabeled buttons are probed when they declare a popup (`aria-haspopup` / `aria-expanded`); menu items are followed from their trigger |
| No way to see what's covered | — | `pnpm stories coverage --tenant --app`: matrix with ✅ approved / 📝 draft / 👀 discovered without story / · not reached / – n/a, plus details per cell (`tenant-data/<tenant>/<app>/COVERAGE.md`, git-ignored) |

**Delete:** never clicked by discovery. Delete stories are written from the control's label and position; the confirmation step stays an open question unless an approved sandbox scenario deletes a record the tool created ("Adap Test …").

**State before the next run (customer sandbox):** 120 cells; 25 draft stories, 6 discovered without a story, 89 not reached (mostly view/edit on record pages and the New-menu forms).

**Verification:** unit 166/166, e2e 20/20. The row-opening step is exercised only by a real app whose rows aren't links (the demo's rows are links).

---

## 2026-11-11 — Learning handbook, phase 1 (index, architecture guide, glossary)

**What:** `docs/learning-handbook/` with `README.md` (roadmap, chapter index, stack table), `ARCHITECTURE_GUIDE.md` (components, routes, DB schema, Mermaid flows for ask / guide / re-plan / content / discovery / stories, implemented vs FUTURE CONCEPT) and `PROJECT_GLOSSARY.md`. Chapters follow later, one at a time.

**How:** written from a read of the code at `64069ba` (not from POC.md, whose layout and stack differ from what was built: no WXT, Fastify, Drizzle or pgvector). Only demo-CRM and neutral examples; no tenant data.

**Why:** a study and interview-prep guide grounded in the real implementation. **Alternatives:** generating docs from TSDoc (covers API surface, not reasoning or flows); extending POC.md (it's a design document and should stay one).

**Open:** the requested outline has React and Next.js chapters, but the codebase uses neither; awaiting a decision on chapters 4–5.

**Update (same day):** decision on chapters 4–5: option C, meaning chapters on the MV3 extension and framework-free frontend, each ending with a React / Next.js comparison marked FUTURE CONCEPT. Chapter 1 written, with `EXERCISE_SOLUTIONS.md`. The coding solutions were executed; the exercise 1.8 test file passed 5/5 against the server and was then removed, so the exercise stays open.

---

## 2026-11-11 — Second whole-app run: why records and menu forms weren't opened

**Run:** 28 pages, 4,795 elements, 230 safe clicks, no logout; nothing lost against the previous run. Forms reached: New Contact, New Property, Log Event, the dashboard's New Issue dialog, and the New menus (activity types, payment / credit memo, purchase receipt / credit).

| Problem | Cause (from the run data) | Fix |
|---|---|---|
| 0 records opened from lists; and no trace of why | Attempts that found nothing or failed were only logged to the terminal | Every attempt is stored as an interaction with the reason (no list / clicked link, cell or row / double-clicked / error); failed attempts are retried on `--resume`. The row's link is clicked when it has one (the crawl hadn't reached those records either); a double-click is tried when a single click changes nothing |
| "Add Purchase Receipt" / "Add Purchase Credit" timed out | Floating menu items can close when Playwright scrolls them into view | Menu items and options: short normal click, then a click inside the page (`domClick`, no scrolling) |
| Menu forms on the dashboard's New menu not followed | Form openers shared the general 4-per-page budget | Separate budget for form openers (`maxFormOpenersPerPage`, default 20); app-wide menu forms opened once per label across the app (the menu is on every page) |
| Scoped crawl test went beyond its scope once records were opened | Opening a record is following a link | Skipped for scoped crawls at depth 0 |
| Coverage counted sort chips ("Press DELETE to remove"), "Remove Operations Manager", "Delete List" as record deletion | Too broad a destructive match | Record deletion = Delete / Archive / Deactivate, excluding sort chips, lists, tags and filters |

**Stories:** 11 process + 6 page stories (drafts). Every reached cell of the coverage matrix now has a story; 76 cells still need the next run (record pages: view / edit / delete; menu-based create forms). Personal names seen in user pickers (for example "Assigned To" options) stay in tenant data and are not written into stories.

**Verification:** unit 166/166, e2e 20/20 (the demo now exercises opening records via row links).


---

## 2026-11-11 — Learning handbook, phase 2 (Chapters 2 and 3) and full re-read

**What:** `02_JAVASCRIPT_DEEP_DIVE.md` (seven topics, the eight-part template, exercises 2.1–2.8) and `03_TYPESCRIPT.md` (seven topics, exercises 3.1–3.8). Solutions for Chapters 2 and 3 are appended to `EXERCISE_SOLUTIONS.md`. The README index marks Chapters 2 and 3 as written. Every handbook file was re-read after writing, and the architecture guide and README now say they were written against `8f3b187`.

**How it was verified:** every JavaScript example was run with Node 24 (DOM examples with jsdom, the library Vitest uses here). Every TypeScript error quoted is the output of `tsc` 7.0.2 with the repo's `tsconfig.json` flags, and zod outputs come from `tsx` with zod 4. Every `file:line` citation was compared with the source. A script checks every link and anchor, and every function, route, table, script and ADR named in the architecture guide and glossary was grep-verified against the code.

**Corrections the re-read found** (each was checked before the text changed):
- A plain `interface Window` in a module does not merge with the global `Window`; `declare global` is required.
- `@ts-expect-error` suppresses the compile error but not the call: a first draft of the `pluck` test crashed at runtime, so the failing calls now sit in a function that is never called.
- `no-floating-promises` is a typescript-eslint rule, and the repo has no ESLint config.
- The side panel offers "Skip step" and "Re-plan from here", not "Done"; the file-mode pack cache lives in `packs.ts`.
- Exercise 1.8 overstated the gap: `server-db.test.ts` already covers invalid JSON, an empty question and an oversized body.

**Alternatives considered for the Chapter 2 codebase task:** the navigation-timer bookkeeping in `background.ts` depends on `chrome` globals, so it cannot be unit-tested as it stands. The task proposes moving it into a small helper with no `chrome` dependency and testing that with fake timers. This is the smaller change; the alternative (an end-to-end test through the real extension) is slower and was not chosen. The exercise is documented, not applied to the repository.

**Repository state:** no code changed by this work. `pnpm typecheck` passes and `pnpm test` passes 166/166 across 13 files. Nothing committed by this work. Note that commit `8f3b187` (made outside this work) picked up the earlier handbook files as they stood at that point.


---

## 2026-11-11 — Third whole-app run: records still not opened (a tooling bug), menu forms still not followed

**Run:** 29 pages, 4,392 elements, 177 clicks, no logout. Same forms reached as the previous run, so coverage is unchanged (26 draft cells, 75 not reached). Recording every row attempt (previous entry) showed the cause at once.

| Problem | Cause | Fix |
|---|---|---|
| 0 records opened; every attempt says `page.evaluate: ReferenceError: __name is not defined` | `pnpm discover` runs under tsx (esbuild), which wraps named inner functions (`const vis = (el) => …`) in a `__name(...)` helper. A function passed to `page.evaluate` is serialized into the browser, where `__name` does not exist. Vitest doesn't do this, so the e2e tests passed | The in-page row finder is a string (`FIND_FIRST_ROW_JS` in `observe.ts`), so no tool can rewrite it. Reproduced under tsx before and after the change |
| Items of a "New" menu (New Payment / New Credit Memo, Add Purchase Receipt / Credit) never tried | A "New" button counts as a form opener, and from an opener the drill-down kept only dropdowns | From an opener, menu items that open forms are kept too |
| Dashboard New menu items (New Appointment, Task, Email, Milestone) skipped: "No unique, validated selector" | Selectors must survive a reload; a reload closes the menu, so every selector of a menu item fails that check | `targetFor` last resort: role + exact on-screen label, only when exactly one visible element matches at that moment. Validated role-name selectors also prefer visible matches |

**Alternatives considered:** a global `__name` shim injected with `addInitScript` would fix every in-page function, but it defines a global inside the customer's app; the string keeps the app untouched. For menu items, relaxing the reload check for all role-name selectors would also have worked, but would weaken stored selectors used at guidance time; the fallback lives only in discovery's click path.

**Also seen:** Filter / Display / Sort on Daily Plan Report went to `/error` (the app's own error page); recorded as such, nothing to change.

**Verification:** typecheck clean, unit 166/166, e2e 20/20.


---

## 2026-11-11 — `--resume` fills the gaps instead of a full re-run

**What:** a resumed run (`pnpm discover … --resume`) now finishes what earlier runs left open, on top of everything they found:
- Clicks an earlier run could not place ("No unique, validated selector", typically menu items that a reload closes) are retried; their old records are replaced by the new attempt.
- Menus and panels an earlier run opened but did not finish: their children (menu items that open forms, dropdowns, further reveals) are queued with the parent as the path to replay. Example: New → New Payment / New Credit Memo, New → Add Purchase Receipt.
- Pages a click led to (New / Edit forms) are probed for dropdown peeks only (reading options), including pages first reached during this run (second pass).
- Record opening already retried failed lists (previous entries); with the `__name` fix it can now succeed.

**Why:** a full run re-does 25+ list pages to reach a handful of missing forms, and replaces the previous run (see the open question on merging). Resume keeps every page, element and selector already found and adds to them.

**Alternatives considered:** a `--pages` option naming the pages to probe. More control, but someone has to know which pages are missing; the coverage report already knows, and resume derives the same set from the run itself.

**Verification:** typecheck clean, unit 166/166, e2e 20/20. On the demo app: a full run, then `--resume` reused 11 pages and 15 clicks, and retried only the 11 clicks that had failed. On the latest customer-sandbox run, the resume would retry 19 clicks.


---

## 2026-11-11 — Learning handbook, phase 3 (Chapter 4: browser extensions; Chapter 14: Git, GitHub and deployment)

**What:** `04_BROWSER_EXTENSIONS_MV3.md` (seven topics, a React comparison marked FUTURE CONCEPT, exercises 4.1–4.8) and `14_GIT_DEVOPS_AND_DEPLOYMENT.md` (seven topics on Git internals, the repository's workflow, ignored files and secrets, GitHub, pnpm, configuration and deployment, and CI, with exercises 14.1–14.8). Solutions for both are appended to `EXERCISE_SOLUTIONS.md`. The README index marks both chapters as written.

**How it was verified:** the Chrome API snippets were type-checked with `tsc` against the repo's `@types/chrome`. The router, session-store and `.gitignore` examples were run (Node, and scratch git repositories with a throwaway identity). The git demonstrations (objects, merge conflict, rebase, revert, a secret still reachable after deletion, the divergent-pull message) were run in scratch repositories. Every `file:line` citation was checked, and the link and anchor check passes across all nine handbook files.

**Corrections found while checking:** the manifest's `tabs` permission list had `tabs.sendMessage` removed (it needs no permission); unknown manifest keys are warnings or errors, not always errors; `localhost/*` without a scheme is an invalid pattern; migrations run at server start (`server.ts:50`) as well as from `pnpm db`; ADR 0004 records the build choice, not a React decision.

**Repository state:** no code changed by this work. Nothing committed by this work. The sample CI workflow in Chapter 14 is not validated (no YAML parser is installed offline) and is not in the repository.


---

## 2026-11-11 — Learning handbook, phase 4 (Chapters 5 to 13, reference files, interview files)

**What:** Chapters 5 (frontend without a framework, with a Next.js comparison marked FUTURE CONCEPT), 6 (HTML, CSS and browser internals), 7 (backend and APIs), 8 (databases and data modelling), 9 (browser automation and DOM intelligence), 10 (AI and LLM engineering), 11 (application intelligence and knowledge), 12 (software architecture and system design) and 13 (testing and debugging). Also `ADAP_AI_INTERNALS.md` (19 key functions), `INTERVIEW_PREPARATION.md` (a graded question bank) and `INTERVIEW_REVISION.md` (a one-page sheet). Solutions for every exercise in Chapters 5 to 13 are appended to `EXERCISE_SOLUTIONS.md`. The README index marks every chapter and reference file as written.

**How it was verified:** every code example was run against the repository's own modules, or in Node or jsdom, and the printed outputs in the chapters are from those runs. Real-server responses were taken from `startAnswerServer` in file mode. Database behaviour was checked on the repository's migrations in an in-memory PGlite database, including constraint codes and a query plan. The planner's behaviour and the risk rules were run on the demo pack and on sample names. Each `file:line` citation and each test attribution was checked against the source or the test names, and the link and anchor check passes across all 21 handbook files. The unit suite was run with Vitest's JSON reporter: 166 of 166 passing across 13 files. The end-to-end suites were not rerun in this work; their last recorded result (20 of 20) is quoted as such.

**Corrections found while checking** (each was checked before the text changed):
- The extension's shipped source imports only `shared` and `dom-engine`, and its production `dependencies` are exactly those two. Its `devDependencies` also list the server, persistence, discovery, demo app and Playwright, used by its end-to-end test. The architecture guide and Chapter 12 now say "production" dependencies.
- The dependency graph omitted discovery's dependency on `guide-core`; corrected.
- The planner removes completed process steps by id; navigation steps are recomputed from the current page, so completing a navigation id has no effect. Chapter 11 states this.
- The extension's end-to-end test launches full Chromium headless (the headless shell cannot load extensions) and rebuilds `dist` itself. Chapter 13 previously said headed and warned about stale builds; both corrected.
- The executions index: the existing `(tenant_id, updated_at DESC)` index already serves the common query; a new index on `(tenant_id, app_id, updated_at DESC)` helps when an application is rare within a large tenant. Stated that way.
- ADRs 0001 to 0003 are still "proposed" while the code follows them; Chapter 12 says so.
- Integrity errors are not yet mapped to responses in any source file; Chapter 8 says so.

**Observation (not in the handbook):** in file mode, `GET /api/health` returns application origins and process titles without authentication. This is development-only behaviour (the server binds to loopback), and the data comes from the git-ignored `output/` folder. It is recorded here so the team can decide whether the file-mode health response should carry less.

**Repository state:** no code changed by this work. Nothing committed by this work. `pnpm typecheck` passes; `pnpm test` passes 166 of 166.


---

## 2026-11-11 — Gap-filling resume on the customer sandbox: record pages reached; menu clicks and row clicks hardened

**Result of the resume:** 37 pages (was 29), 7,740 elements, 459 clicks. Six record pages opened for the first time (contact, company, property overview, invoice, event, inventory location), plus Edit Property. Stories: 18 process and 7 page stories added as drafts; coverage went from 26 to 40 draft cells.

**What the record pages taught:** a record page is itself the edit form (fields + Save); there is no separate Edit button. Record actions (Delete, Print, Email, Add Credit Memo, Edit Property) sit in a **More** pop-up menu. Coverage reports "no Edit on the record page" for these; the stories cover edit as "change the fields, Save".

| Problem | Cause | Fix |
|---|---|---|
| Pop-up menu items (Add Purchase Receipt, New Payment, the dashboard New menu) still not clicked: "not found" or a 30 s timeout | component-library pop-up menus get generated ids (`pn_id_42_1`) that differ each time the menu opens, and close on any scroll, which Playwright's click does | Menu items, options: clicked inside the page by role + exact label when exactly one visible item matches (`CLICK_MENU_ITEM_JS`, a string for the `__name` reason), no scrolling; waits briefly if the menu is still opening. If the menu closed before the item could be clicked, the parent is opened once more |
| Lists where a row click opened nothing (Opportunities, Work Tickets, Payments, Receipts …) | Only the first text cell was clicked; these grids open a record from one specific cell | Up to 4 spots in the first row, best first: a real link, text with a pointer cursor (not a checkbox / button / menu), then text cells in column order; stops at the first that navigates. Email and phone links are never clicked |
| Resume didn't retry those lists | A list counted as done once a row click ran, even if it opened nothing | Done only when a record page was opened |
| Coverage counted "Create Metric" as creating an opportunity | Any visible "Create …" counted | List customizations (metric, list, filter, view, column, report) are excluded |

**Alternatives considered:** for menus, keyboard navigation (open, arrow down to the item, Enter) works without labels but depends on item order, which differs per page and per user permission. Dispatching the click on the item's content element in the page is what a person's click does, minus the scroll.

**Not written on purpose:** a story for "Delete As Needed Tickets" (a bulk delete), and for Delete Invoice (discovery did not see which menu opens it). Stories for deletes are low or medium confidence: discovery never clicks Delete, so what the app asks after it is listed as an open question in each story.

**Verification:** typecheck clean, unit 166/166, e2e 20/20. Menu click and row spots checked under tsx against a menu that closes on scroll and a grid that opens only from its second column.


---

## 2026-11-11 — Balloons: never cover the app's dropdowns; name every field by its visible label

**Problem (reported from real use):** (1) Step balloons dimmed the whole page with a `0 0 0 9999px` box-shadow around the ring. A dropdown, calendar or lookup list the app opens below the field lies outside the ring, so it appeared greyed out "behind" the overlay. The card was also placed directly below the field, which is exactly where that list opens. (2) Some balloons said "Choose a value for **this field**". Those were calendar/dropdown widgets with no `<label for>`, `aria-label` or `aria-labelledby`. Their caption ("Start Date") sits in a sibling element that discovery never read, and their id (`momentCalendar_undefined`) can't be humanised.

**What changed:**
- `overlay.ts`
  - *Dim:* only step balloons dim (info balloons never do). The dim lifts once the user engages with the target (pointer down or focus inside it) or any popup is open.
  - *Popup detection:* first what the control declares (`aria-controls`/`aria-owns`). Otherwise, while the field is expanded, focused or engaged, visible ARIA popups (`listbox`, `menu`, `tree`, non-modal `dialog`) and the panels of common component libraries within 480px of the field.
  - *Card placement:* the candidates are right, left, above and below the union of the field and its popup, and the first one that fits on screen without overlapping wins. Form fields try "beside" first: below a field is where its list opens and where the next field is. Buttons and links keep "below" first.
  - *Modal dialogs:* when the target is inside a modal `<dialog>` or an open popover (top layer), the balloon host is moved into it. Otherwise it renders under the dialog and its buttons are inert. This is re-checked every 250 ms, so it follows dialogs opening and closing.
  - *Re-rendered targets:* new `retarget()` method.
  - *Smaller fixes:* the card is clamped on narrow viewports (`max-width`). Info and step state no longer leak between calls (`warn` class, `data-kind`). Document listeners are removed on `destroy()`. A field that is already focused isn't scrolled away.
- `dom-engine/visual-label.ts` (new): `visualLabel(el)` reads the caption beside a control.
  - *Where it looks:* earlier siblings at each level, climbing up to six wrappers. For checkboxes and radios it looks at later siblings first.
  - *Where it stops:* another field, a heading or legend, a form/section/dialog boundary, or a container that holds other fields after this one (that text belongs to the section, not this field).
  - *What counts as a caption:* short text only (8 words, 60 characters), with `*`, `:` and "(required)" stripped.
  - *Related helpers:* `liveFieldLabel(el)` = accessible name, else caption, else id/name key. `keyLabel` replaces the private `derivedLabel` in the label index.
- The analyzer stores the caption as `visualLabel` on placeholder-named fields. It is a separate field from `accessibleName`, because the element signature (identity across runs) is built from the accessible name and must not change. It is added to the `UIElement` schema (optional) and kept through discovery state.
- `knowledge.ts`:
  - `fieldLabel()` uses `visualLabel` and returns "" (not the placeholder) when nothing is usable.
  - Date pickers (native date types, or calendar/datepicker in the id or wrapper tags) get "Pick a date for **X**" instead of "Choose a value for".
  - Placeholder-named fields get a `target` (label + role + area) so the extension can still find them by caption if the stored selectors stop matching.
  - "Have these ready" no longer includes empty names.
- The extension (`relabel.ts`, `content.ts`):
  - When the stored text still says "**this field**", "**this**" or a placeholder like "**Select One**", the content script swaps in the live label. Packs built before this change benefit without re-running discovery.
  - The new label is sent to the background (`guide:relabel`) so the side panel's step list matches.
  - The content script follows a target the framework re-rendered, moving the ring and re-attaching completion detection.

**Why this way:**
- *Dim:* lifting it on engagement keeps the "look here" cue for the first glance without ever hiding what the app opens. Raising the app's popups above our overlay isn't possible: we can't change the app's stacking contexts.
- *Field names:* the caption is read from the page because that is what the user sees. The id/name key stays as the next fallback.

**Alternatives considered:**
- Removing the dim entirely: rejected because it helps on busy pages, and lifting it on engagement solves the complaint.
- A "cut-out" mask that includes the popup's area: popups appear asynchronously and in arbitrary places, so the mask would lag and flicker.
- Asking the AI to name the fields: the caption is on the page, so a deterministic read is cheaper and can't invent names.
- Changing `accessibleName` itself: rejected because it would change element identities and invalidate stored runs.

**Known limits:**
- A caption that comes after the input for text fields isn't read.
- A popup that is more than 480px away, or that matches no known role or class, is not avoided. The card can still overlap it, though the dim is lifted once the field is engaged.
- A step that only has a description (no stored element) can still show an unanchored balloon in the top frame while an iframe shows the anchored one. That is a pre-existing issue, not addressed here.
- Existing runs have no `visualLabel`. Their packs get the caption only through the extension's live relabel until the app is discovered again.

**Verification:**
- `pnpm typecheck` clean. Unit tests 173/173, including the new `visual-label.test.ts` and `relabel.test.ts`.
- A Playwright harness bundled the real `overlay.ts` against a page with a library-style dropdown panel appended to `<body>`, a calendar panel without `aria-controls`, a modal `<dialog>` and a 360px viewport. 22/22 checks passed:
  - the dim is present before engagement and gone once the list or calendar is open;
  - the card does not overlap the list, the calendar, the field or the next field;
  - list options are the top element and clickable;
  - captions replace "this field";
  - the balloon lives in the modal, its Done button is clickable, and it follows dialogs that open or close later;
  - the card stays on screen at 360px;
  - `retarget` keeps the ring on a re-rendered element.
- Extension end-to-end test (real Chromium extension on the demo CRM): 10/10 passing. The first run failed one expectation by design: the demo's `<input type="date">` "Close Date" step now reads "Pick a date for **Close Date**" instead of "Enter Close Date". The test was updated to the new wording.
- Nothing committed.


---

## 2026-11-11 — Balloons bring off-screen targets into view

**Problem:** the balloon called `scrollIntoView` once, smoothly, at show time.
- It was skipped when the field was already focused.
- It was never checked: if the app reset the scroll, or late layout moved the element, the target stayed off-screen.
- Re-rendered targets were never scrolled to.
- A target clipped inside a scrolling panel got a ring drawn over unrelated content.
- Once the target was off-screen, the card sat in a corner with nothing pointing to it.

**What changed (`overlay.ts`):**
- *`bringIntoView()`:* if the target isn't comfortably visible, it scrolls it to the centre (every scrolling ancestor, vertical and horizontal). It tries smoothly first, then checks after 700 ms and retries instantly up to 3 times.
  - It runs on show, on `retarget()`, and even when the field already has focus.
  - "Comfortably visible" means 90% of it shows, or half a viewport's worth for very large targets. Visibility is clipped by every ancestor whose overflow isn't `visible`, then by the viewport. The list of clipping ancestors is cached for 0.5 s, because the check runs every frame.
- *Never fights the user:*
  - A wheel, touch-scroll or page-scroll key stops auto-scrolling for that target.
  - Keys typed into a field or list (a space, arrows through options) don't count as scrolling.
- *Off-screen state:* the ring is hidden. The card waits at the edge the target is beyond, and a "↓/↑ Scroll to the highlighted item" button brings the target back. `data-in-view` on the host reflects this.
- *Partly clipped targets:* the ring is drawn around the visible part only.

**Alternatives considered:**
- Re-scrolling every time the target leaves the view: rejected, because it fights users who scroll to read the page.
- `scrollIntoViewIfNeeded`: rejected, because it is non-standard and gives no smooth or centre control across nested containers.

**Known limits:** inside an iframe, "in view" means the iframe's own viewport. If the iframe itself is below the fold of the top page, the check passes and the page isn't scrolled. Chrome's `scrollIntoView` does scroll parent frames when it runs, but the check doesn't account for them.

**Verification:**
- Browser harness: 40/40 checks passed (18 new). The new checks cover:
  - targets below the fold, in a scrolling panel that is itself below the fold, and in a horizontally scrolled container;
  - a focused off-screen target;
  - the app resetting the scroll mid-scroll;
  - the user scrolling away (not pulled back, the button shown, the button restores the view);
  - the ring clipped to a panel;
  - typing a space in a field.
- Unit tests 173/173. Extension end-to-end test 10/10. Typecheck clean.
- Nothing committed.


---

## 2026-11-12 — Test scenarios that create, edit and delete their own records

**What:** the owner authorized creating, editing and deleting records in the customer sandbox, as long as they are the tool's own (named "Adap Test …"). Payments, invoices and receipts are excluded (they can affect balances and may not be deletable once posted). Scenarios are stored in the app config in the database, approved, with `ownedRecordsOnly`.

**Scenario features added:**
- **Field label lookup:** a step target matches the accessible name, else the field's visible label. Customer-style dropdowns are all named "Select One" and labelled "Contact Type", "Branch" …
- **`open-record` step:** opens the list row whose text contains the target name and clicks the same spots as record opening (link, clickable text, cells). Discovery never stores list cells (no record data), so a query on a cell could not work. Refused unless the name starts with the test-data prefix; a successful open counts as "opened an owned record" for the destructive-step rule.
- **`optional` steps:** skipped when the target is not on screen, without the reload a missing target normally triggers (a reload would close the confirmation dialog the next step needs). Used for confirmation buttons whose label has not been seen yet.
- **`nth` on targets:** the n-th visible match, for pages with several identical buttons ("New" per list on a company page).
- The process generator skips element-less steps (an opened row).

**Scenarios (11):** create a test contact together with a new test company (typed into Company); edit the contact; create a test property from the test company's page (the property form's Company is read-only, so it is filled from there); edit the property; open the opportunity form from a template without saving; create, edit and delete a test event; delete the contact (first More menu, then the second); delete the company. All share one run tag, so each run's records are distinguishable.

**Known unknowns, by design learned from the run:** whether typing a new company name offers to create it; five unlabeled required fields on the property form; what each Delete asks; whether a template click creates an opportunity; where a property is deleted (not seen), so a test property may remain and block deleting the test company.

**Alternatives considered:** a "create company" scenario on its own: there is no company form anywhere in the app; companies come from the Company field. Guessing the confirmation label instead of optional steps: a wrong guess stops the scenario with the record half-deleted.

**Verification:** typecheck clean; unit 173/173; e2e 20/20. The sandbox e2e test now opens the test record from its list row, skips a confirmation that does not appear, deletes it, and is refused when opening someone else's record by its row.

---

## 2026-11-12 — Learning handbook moved out of the project

**What:** the handbook (`docs/learning-handbook/`, 21 files) was moved to a folder outside the repository, `/Users/surya/Documents/Adap-AI-Learning-Handbook`, and removed from `docs/`. In the moved copy, the README's links to repository documents (`docs/POC.md`, `docs/DEV_NOTES.md`, `docs/decisions/`, `docs/PLAN-M3.md`, `docs/specs/`, the root README) became plain paths, because links from outside the repository cannot resolve. Earlier journal entries that name `docs/learning-handbook/` describe the folder as it was and are kept as history.

**Verification:** the copy holds all 21 files; its internal links and anchors pass the check; the only difference from the original is the README link edit.

**Repository state:** the project no longer contains the handbook. `pnpm typecheck` and `pnpm test` were not affected (no code changed). Nothing committed by this work.


---

## 2026-11-12 — "Take me there" (direct navigation to a field): review and fixes

**Reviewed flow:**
- *Server:* `answerQuestion` calls `resolvePageNavigation` / `resolveFieldNavigation` in `guide-core/fieldnav.ts`, which produce `Answer.navigate`.
- *Side panel:* sends `nav:go`.
- *Background:* `goToField` opens the URL in the same tab.
- *Content script:* `pointAt` highlights the field.

**Bugs found.** Each one was reproduced by a new end-to-end test that fails on the previous code and passes now.
1. *Redirects used up the highlight.* The waiting highlight was delivered on the tab's next page load, whatever page that was. A redirect hop (login, SSO, a permission page) received it, said "couldn't find", and the highlight was gone. It also never expired.
2. *Iframes gave contradictory results.* Every frame looked for the field. The iframe holding it highlighted it, while the top frame announced "I couldn't find X" about 8 s later.
3. *Missing fields got a false "Here is".* The "not found" note still said "Here is **X**." above "I couldn't find **X**".
4. *Record pages without a record dead-ended.* The user was sent to the list with "open one, then ask again", and picking a record did nothing.

**Fixes:**
- `background.ts`
  - *Delivery:* the waiting highlight records the URL path it was sent to (origin + path, not the template, because the pack doesn't carry discovery's `templateRules`). It is delivered only when the tab reaches that path, and expires after 90 s. It listens to full loads and SPA route changes, debounced.
  - *Already on the page:* if the tab is already there (same URL, or same path when the target has no query), it highlights without reloading, so filters in the query aren't lost.
  - *Record follow-up:* the side panel now sends the question along. When the field needs a record, the question is kept for 10 minutes. On the user's next navigation away from the list, it is asked again, and if the answer now has a URL for the same field, the extension goes there and highlights it.
  - *`deliverPoint`:* asks each frame individually (`webNavigation.getAllFrames`) with `phase: "find"`. Frames answer whether they found the field. Only when none did does the top frame show the note (`phase: "missing"`).
- `doc-guides.ts` / `content.ts`: `pointAt` returns whether it found the field (an asynchronous response) and waits up to 15 s, not 8 s, for slow SPAs. Exact label match only; a prefix match was considered and rejected because it could highlight "Close Date Override" for "Close Date". The not-found note drops the "Here is" line.

**Also:** a unit test from 2026-11-11 (table-layout captions) failed because `visualLabel` was changed in parallel work. Fields in table cells now take only the column header, since neighbouring cells can be record values. The test was updated to that rule; label-value tables without a header row get no caption.

**Verification:**
- Extension end-to-end test 14/14. Four of those tests are new; run against the previous `background.ts`, `content.ts` and `doc-guides.ts`, all four fail.
- Unit tests 175/175. Typecheck clean.
- Not tried on a customer app.
- Nothing committed.


---

## 2026-11-12 — Assist bridge: a reviewer works alongside discovery; label hints; reviewed labels; resume --rescan

**What:** the owner asked for the reviewer (Claude in a session) to act as a bridge for the tool: name the fields the tool can't, live, and do by hand what the tool skipped, with the tool reading every page that opens.
- **Label hints (scanner):** for a field with no label (511 visible fields on the customer sandbox), look the way a person does: a caption on the same line to the left, or just above, with no other field between (geometry, up to 12 wrappers up), a deeper DOM caption search, placeholder, tooltip, aria-describedby, and the column header in a table. A left/above caption becomes the field's label; every candidate is kept on the element (`labelHints`) for review. Table cells are never captions: their text may be a record's value (only the column header names a field in a table).
- **Live gap queue (`--assist`):** every unlabeled field, as it is found, goes to `tenant-data/<t>/<app>/live/gaps.jsonl` with hints and the labelled fields before and after it.
- **Reviewed labels:** `pnpm stories label --element el_… --label "…"` (or `--file`) stores them in `element_labels` (migration 004), keyed by the stable element ID. They are applied when a run ends (before digests and knowledge) and by `pnpm stories digest`. A reviewed label wins over everything, including a "name" that is really the field's current value.
- **Assist bridge:** after the tool's own pass the browser stays open. `live/handoff.md` lists what the tool skipped (failed clicks, lists with no record opened, refused form openers, stopped scenario steps, unlabeled fields per page). The reviewer appends commands to `live/commands.jsonl` (goto, scan, click / fill / choose / lookup by element ID or role + label, click-text, press, open-record, inspect with a crop, shot, handoff, done); results go to `live/results.jsonl`. Every action goes through `act()` (recorded as source "assisted", page scanned before and after). Hard rules: destructive actions only on records named with the test-data prefix that the reviewer opened, never "external" actions, only safe clicks on pages matching `--assist-read-only <regex>` (passed on the command line, so tenant paths stay out of the code). Screenshots are deleted at "done".
- **`--resume --rescan`:** re-reads every known page with the current scanner before probing (known elements keep their IDs and gain captions, hints and options), so improvements apply without a fresh run that would replace the previous one.

**Alternatives considered:** pausing discovery for an answer on every unlabeled field (slow: hundreds of round trips); labels applied only after the run (works, but the bridge lets the reviewer also open what the tool skipped while the session is alive); hot-reloading scanner code mid-run (fragile; rescan does the same safely).

**Verification:** typecheck clean; unit 176/176; e2e 24/24 (with the extension work of the other session). Bridge driven end to end on the demo app (navigate, fill, a refused destructive text click, screenshot, done → screenshots removed). Resume + rescan on the demo re-read 11/11 pages with the same 134 elements.


---

## 2026-11-12 — Label hints are for review only; runs survive a logout (--wait-login)

**Label hints:** the first re-read of the customer sandbox (resume --rescan) showed that using a caption left of / above a field as its label is wrong too often: the text above a list's search box is the page's tab or navigation link ("Contacts", "Invoicing Assistant"). 93 visible fields (130 counting hidden ones) were named that way and went into knowledge version 11. Fixes: hints are collected but never used as the label automatically (a reviewer, or the API later, picks); links, tabs, navigation, headers and headings are never candidates. The saved run was cleaned (those 130 automatic names removed, hints kept) and the knowledge republished as version 12.

**Logouts:** the sandbox ends the session about 17 minutes after login, which stopped the run in the middle of probing (and before scenarios and the assist bridge). `--wait-login <min>` opens the run's browser visibly; when the app shows its login page (crawl, probes, record opening, scenarios, bridge), the run pauses and waits for the user to log in in that window. It then saves the renewed session (cookies, localStorage, sessionStorage), skips only the interrupted action, and continues; when nobody logs in in time it stops and saves as before. Passwords are never stored or typed by the tool.

**Alternatives considered:** storing credentials and logging in automatically (rejected: no passwords in the tool); asking the customer to lengthen the sandbox session (still worth asking, it would make runs unattended); restarting with --resume after every logout (works, but each restart costs the session's first minutes and loses the bridge).

**Verification:** a local app that logs out after a few page loads, with a login page that logs in again after 3 s (standing in for the user): the crawl paused, resumed, and reached all 4 pages (it stopped at 2 before). Typecheck clean; unit 176/176; e2e 24/24.


---

## 2026-11-12 — First bridge session on the customer sandbox: totals rows, forms reached, field names

**Run:** resumed with `--wait-login` and `--assist`; 40 pages (was 37), 9,283 elements (was 7,740), knowledge version 13 with 73 reviewed labels applied (25 list search boxes, 48 number fields on the property forms, from captions directly above them).

**What the reviewer found by driving the browser:**
- **Why lists never opened a record:** the first row under the column headings of most lists is a **totals row** ("$25,663,769 · 87%"). The row finder clicked it every time. Clicking the record's name opens it (Opportunity details, Work Ticket details reached for the first time). Fix: rows without the per-row checkbox (when the record rows have one) and rows of numbers only are skipped; within a row, name-like cells are clicked before status badges ("N/A", "Open"), dates and numbers.
- **Forms reached:** New Purchase Receipt (also Add Purchase Credit) with all its fields; New Payment and New Credit Memo open a "who is it for" dialog (Company / Contact / Invoice Number, Apply), cancelled without recording anything.
- **Companies:** the Company field on a new contact lists existing companies only (no "add new"), and no app-wide New menu item creates a company. Where companies are created is still open; the test scenarios need it or an existing company as the parent.
- **Scenario labels:** the event form's fields are "Branch", "Start Date/Time" and "End Date/Time" (the scenario used names from the field IDs); fixed in the stored scenarios.
- **Bridge text clicks** are classified as links (navigation), so opening a record from a read-only list (Payments) is allowed; risky words still refuse the click.

**Also:** `pnpm knowledge` applies reviewed labels, so a rebuild never drops them.

**Stories:** purchase receipt and payment stories completed (back to draft for approval, since they changed); new drafts for opening and editing opportunities, opening work tickets and scheduling them, and page stories for the purchase receipt form, opportunity details and work ticket details.

**Verification:** row finder checked under tsx on a grid with a totals row and a status badge (it picks the name); typecheck clean; unit 176/176; e2e 24/24.


---

## 2026-11-12 — Balloons hide when the app covers the target; arrow towards the target

**Why:** studying the reference DAP player's balloon showed two techniques worth having.
- *Hiding when covered:* a 3×3 grid of `elementsFromPoint` hit-tests hides the balloon when something covers the target.
- *An arrow:* the card points at its target.

It also showed a flaw to avoid. That player hides the balloon but keeps drawing the highlight or spotlight, so when an app modal opens over the target, the coloured box sits on top of the modal.

**What (`overlay.ts`):**
- *`exposure()`:* samples a 3×3 grid over the *visible* part of the target (after clipping by scroll containers and the viewport). If less than 70% of the points that could be judged hit the target, it counts as covered, and the ring, the dim, the card and its arrow all hide together (`data-covered`). They come back when the cover goes away. This runs every 200 ms, not every frame.
- *What counts as the target being hit:* the target itself, something inside it, an ancestor (shadow-host retargeting), or one of the field's own parts.
  - "Own part" means inside the field's wrapper *and* within the field's bounds (±8px): floating labels, calendar buttons.
  - The bounds check matters: a modal appended to `<body>` is never "part of" a button whose parent is `<body>`.
- *What is never treated as cover:* our own `adap-guide` hosts, and points inside the field's own open popup (its dropdown or calendar), which are skipped.
- *If nothing could be judged, nothing is hidden.*
- *Arrow:* a 12px rotated square on the card edge facing the target (all four sides), clamped to stay within the card's edges and level with the target's centre. It follows the warning colour and dark mode. It is hidden for the corner fallback, for off-screen targets and for covered targets.

**Alternatives considered:**
- Hiding the card only, like the reference player: rejected because of the flaw above.
- Lowering our z-index under app modals: rejected, because we can't know the app's stacking contexts, and the card must stay above normal content.
- An `IntersectionObserver`: rejected, because it reports clipping, not overlap by other elements.

**Reference player (not changed here):** the same fix for that player is a one-file patch, made with its own Prettier and checked with `git apply --check`, and kept outside both repos. It renders `HighlightElement` in `AttachedWorkflowStep.tsx` only while `isVisible !== false`, which is the same flag that already hides the balloon. Only the player's attached step passes that flag. Studio, the admin theme previews and the read-only renderers don't pass it, so they are unaffected, and steps with "show when outside viewport" always pass `true`.

**Verification:**
- Browser harness 51/51. The new checks cover:
  - an app modal over the target hides the card, ring, dim and arrow, the modal's button stays clickable, and everything returns when the modal closes;
  - a body-level target under a body-level modal;
  - a sticky header over the target;
  - a floating label is not cover; the field's own dropdown over it is not cover; a target in a shadow root;
  - the arrow is on the card side facing the field and level with it.
- Unit tests 176/176. Extension end-to-end test 14/14. Typecheck clean.
- Nothing committed.


---

## 2026-11-12 — Second bridge session: records open on every list; list-tool fields named by rule

**Run:** resumed with `--wait-login`, the event scenarios only (`--only`), and `--assist`. With the totals-row fix, records opened automatically on Opportunities, Work Tickets, Invoice Batches, Payments (a credit memo) and Deposits. Knowledge version 14: 43 pages, 10,467 elements.

**Field names:** of the ~407 visible fields with no usable label, about 95% were the same controls in each list's tool panels. The reviewer checked the Display panel on screen (each column row has a Display caption box, then a Format box) and named them by rule: Column display name / Column format, Add a column, Filter field / Filter value, Sort by, Group by (396 fields). A live check of the property form showed that the stored "above" hint of its last field was wrong ("Snow Revenue: Option 2" for Mow Sqft), which is why last-of-form hints are confirmed on screen before use. 473 reviewed labels in all; 12 visible fields remain unnamed.

**Still open:** the event form's Branch picker didn't offer the branch the scenario names when opened (a multi-select?); the reviewer couldn't look because the run's `--assist-read-only` pattern covered every page under the invoicing path, including Log Event. Next run: limit the pattern to payments, invoices, batches, deposits and receivables. Where companies are created is still unknown.

**Stories:** drafts for opening an invoice batch, a payment or credit memo, and a deposit.


---

## 2026-11-12 — Viewer shows stories, coverage and field names; readiness check

**What:** `pnpm viewer --tenant <id> --app <appId>` now serves, from the database: the app's stories (status, steps with their on-screen targets, how each target is found, open questions), the coverage matrix, and the reviewed field names with their evidence plus the fields still unnamed. Elements show the name guidance uses (a "named by review" chip). The viewer listens on 127.0.0.1 only, and `--app` picks the app (it used to take whichever output folder came first).

**Readiness check (the served pack, answerQuestion on real questions):** 11 of 12 matched the right guide (purchase receipt, contact, edit property, delete company, payment, filter list, schedule work ticket, opportunity, task, event). Two limits:
- A question about something with no guide ("create a new company") is matched to the closest guide sharing its words instead of "no guide". The activity story's title mentioned companies; it was retitled (back to draft). The general fix is the optional AI intent step when the matcher is unsure.
- "Where do I change <field>" for a field that lives on a record page (Acreage) finds nothing.

**Alternatives considered:** a static HTML export of the stories (rejected: drifts from the database); a separate stories viewer (rejected: one viewer, with the run and what it became, side by side).


---

## 2026-11-12 — "Take me there", part 2: wording, records, tabs, hash/query pages, unsaved input, optional AI

**Asked for:**
- the four improvements from the review;
- record questions: "open location in Purchase receipt" should offer two options, (a) type the record's name/number or (b) pick it from the list, then highlight the field once the record is open;
- an opinion on whether an Anthropic key helps.

**Matching (`guide-core/fieldnav.ts`, rewritten):**
- Each known field is scored against the question:
  - *label words:* plural/stem, a shared ≥5-letter prefix ("purchase"/"purchasing"), one typo in 5+ letter words (two from 8+), generic synonyms plus the app's glossary aliases. A partial label ("location" for "Inventory Location") counts if at least half its words match.
  - *page words:* the question's other words matched against the field's page: page names, title (minus words in more than 30% of titles, i.e. the app's name), URL path segments (minus "app/new/edit/details…"), and labels of links into the page. An abbreviation of consecutive page words counts ("PR" = purchasing receipts).
  - The label must explain at least one question word the page doesn't.
- If any candidate is on a page the question names, candidates elsewhere are dropped. On the real app this keeps "location in PR-1042" from opening the generic Location field on the current page.
- One clear winner opens directly. Close candidates (within 1 point, max 4) come back as `navigateChoices`, and the side panel shows one button each. A lone partial match with no page words behind it is only a suggestion ("which date…" → "Close Date?").
- A long label named in full (3+ words) beats a process matched only by a verb in the same words ("emails about new opportunities").
- Definition questions ("what is an opportunity?") stay definitions.
- Page-by-name also matches address words ("purchase receipts" → `/app/purchasing/receipts`). A "New …" form wins a page-name match only for create questions.

**Records (`Navigate.record`):** when the field's page needs a record the user isn't on, the answer asks which record.
- *When it asks:*
  - the field is on a `{id}` page that can't be filled from the current URL; or
  - the field was only seen on a "New …" form, the question names that object and isn't about creating ("location in purchase receipt").
- *What it carries:* the record kind in the user's words ("Purchase Receipt"; abbreviations stay upper-case), the list page, and a name/number from the question if any (quoted text, "named …", or a token with a digit: "PR-1042").
- *Side panel:* "<Kind> name or number [Find it]" or "Pick it from <list>"; with a name already in the question, it searches straight away.
- *Background:* opens the list and arms a 10-minute follow-up.
- *Content script:* looks for the name among visible links (exact text first), then cells/rows. If it isn't there, it uses the list's own search box (not one in the header or navigation): types with the native setter plus input/change/Enter. One match opens the record (a cell match clicks its row's link); several match → "N match, open the one you want"; none → it says so.
- *Follow-up after the record opens:* ask again (the record now fills the field's page URL), or, if that record page was never discovered (only its list and New form were), highlight the field by label on the opened page when it looks like a record (under the list's path, or an ID in the URL).

**Tabs/sections (`revealedBy`, `Navigate.reveal`):**
- *Knowledge builder:* fields hidden on arrival are now indexed when a click on the same page revealed them during discovery (`newlyVisibleElementIds`, no navigation). The revealer must be a tab or a disclosure (`aria-expanded`/`aria-controls`), not a combobox, menu, `aria-haspopup` popup or form opener. Labels go through `fieldLabel()`, so reviewed names apply.
- *Extension:* `pointAt` waits ~2 s, then clicks the revealer once and keeps waiting. It now only accepts a visible field; before this, a hidden field in a closed tab panel counted as "found" and was pointed at invisibly.

**Hash and query pages (`shared/url-template.ts`):**
- `toUrlTemplate` keeps hash routes ("/#/contacts/{id}"; only `#/` and `#!/`, plain anchors unchanged).
- It takes an optional `UrlRules` object: the existing `templateRules` plus a new per-app `pageQueryKeys`, whose values name the page ("index.php?module=Accounts&action=EditView&record={id}").
- `rawRoute()` gives the raw route in the same shape, and `buildUrl` fills placeholders from it, including query placeholders.
- The pack carries `urlRules` (only when set), and `templateOf`/`buildUrl` use them. Discovery passes its config.
- *Pinned:* for apps without hash routes or query keys, templates are unchanged. All 206 URLs in the saved runs gave identical templates before and after, because element IDs and reviewed labels are keyed by them. A unit test pins the outputs.
- *Extension:* "arrived" keys include the hash route, and it listens to `onReferenceFragmentUpdated`.

**Unsaved input (`extension/page-state.ts`):**
- *What counts:* trusted input/change events on fields (not passwords; our own scripted typing never counts). A field is unsaved while its value differs from when the user started editing. A save-like button click or a form submit clears the state.
- *When the user is about to be taken away:* the background asks first, and a warning balloon names the fields with "Stay here" / "Leave". "Leave" repeats the request with `confirmed`.

**Optional AI (`server/ai`, operation `findField`):** used only when the deterministic match is unsettled (choices, or nothing matched and no process or document answer).
- *The ask:* the question plus a closed, numbered candidate list (label + pages): the choices, or all known fields (max 300). Claude returns an id or null, plus a record name. Unknown ids are ignored.
- *Building the answer:* `navigationToField` + `answerForNavigation` build the answer exactly as the deterministic path does.
- *Configuration:* Haiku by default (`ADAP_MODEL_INTENT`), effort low, structured output; refusals and errors fall back to the deterministic answer. Process intent is skipped when field choices exist. It is off until `ANTHROPIC_API_KEY` is set.
- *Data sent:* the question text and field/page names, never field values.

**Verification:**
- Unit tests 206/206. New: URL templates (pinned outputs, hash, query keys); fieldnav (page words, typos, partial-only suggestions, choices, record question/name/abbreviation, New-form handling, tab reveal, hash/query packs); the server's AI field step with a stand-in provider (picks among choices, picks from all fields, ignores an unknown id).
- Extension end-to-end test on the demo CRM: 17/17. New: a record found by name in the list then highlighted on its edit page; a field behind the Notifications tab; unsaved input asks first, Stay keeps the typed value, Leave goes and highlights.
- Browser harness: record lookup 6/6, covering:
  - in the list;
  - via the list's search box, with the header search untouched;
  - name in a plain cell → opens the row's link;
  - several matches → asks;
  - not found → says so.
  The balloon harness is still 51/51.
- On the real app's pack, by reading the answers only:
  - "open location in Purchase receipt" → choice of the receipt's Inventory Location / Location Name;
  - "…in PR-1042" → the same choice, with PR-1042 kept for the search;
  - "take me to purchase receipts" → opens the list;
  - "vendor on a purchase receipt" → record question.
- Not tried live on the customer app. Nothing committed.
- Note on e2e timing: two full runs stalled for about 15 minutes (once in the suite setup, once in the iframe test) and then passed when rerun alone. Each setup step timed separately was normal: discovery 49 s, extension build 0.1 s, browser launch 3.4 s. Most likely another test or discovery run was competing for the machine at the time, so don't run e2e suites from two sessions at once.

**Known limits:**
- A record opened in a new tab, or in a drawer without a URL change, doesn't trigger the follow-up.
- The record lookup searches the top frame only.
- Lists that need a filter panel (not a search box) to find a record report "couldn't find".
- `pageQueryKeys` must be set per app before discovery for query-routed apps (changing it changes templates and so element IDs).


---

## 2026-11-12 — AI field step switched on and tuned on live calls

**What:** the user added `ANTHROPIC_API_KEY` to the git-ignored `.env`. Live tests ran the answer server in file mode on a scratch port, against the real app's pack and the demo pack: 13 calls in total over two rounds, about $0.002.

**Problems the live calls showed:**
- *A weak process match blocked the field step.* "Where is the deal phase field" matched "Create an opportunity" via the alias "deal" (medium confidence), so the field step never ran. Now a "where/open/take me/show me/find/locate/highlight" question tries the field step first: when the matcher offered choices, or found nothing, or matched a process at less than high confidence. Process intent runs only if the field step didn't settle it.
- *Far-off wording was refused.* The first instruction told Claude to return null "if genuinely unclear", and it did so for "when a receipt is expected to arrive". The instruction now gives examples of distant wording and keeps null for "nothing plausible / two equally good".
- *Similar fields elsewhere won.* With all 260 fields offered, Claude picked a "Due Date" on the current page over the receipt's "Est. Delivery Date". `fieldCandidates(pack, max, question)` now applies the matcher's named-page rule first: if the question's words name pages, only fields on the best-matching pages are offered (about 700 tokens instead of 9,000 per call).
- *A record kind came out in capitals.* "DEAL" was treated as an abbreviation. Abbreviations are now ≤4 letters and typed in capitals or without vowels after the first letter ("PR", "po", "GRN").

**Live results:**
- "open location in Purchase receipt" → Inventory Location (or the two choices when the model doesn't pick).
- "…in PR-1042" → Inventory Location, searching for PR-1042.
- "…when a receipt is expected to arrive" → Est. Delivery Date, asking which receipt.
- "supplier on a purchase receipt" → Vendor (deterministic, no call).
- "which date do I fill in?" → Close Date.
- "where is the deal phase field" → Stage.
- "how do I create an opportunity" → the create guide.
Calls take 1.2 to 3 s; one round of six calls cost $0.0009.

**Verification:** unit tests 209/209, including new tests for the weak-process case and the narrowed candidates. Nothing committed.


---

## 2026-11-12 — Application-neutral code: per-app UI profile in the database

**Why:** the owner asked whether the tool's code was becoming specific to the customer sandbox. An audit of all tool code (93 source files) found no paths, business terms or tenant names, but six behaviours tuned to that app: clicking a component library's menu-item content (`.p-menuitem-content`), skipping its "dropdown trigger" buttons, coverage's list detection (worked only because the app's search boxes read "Search..."), coverage's "press" exclusion (its sort chips say "Press DELETE to remove"), the assist bridge's read-only paths (kept only on a command line), and fixed status-badge words for row opening.

**What:** `DiscoveryConfig.ui` (`UiProfile`, stored with each app in `app_configs`): `menuItemClickSelectors`, `skipControlNames`, `rowStatusWords`, `listPageMarkers`, `notRecordDeleteWords`, `readOnlyPathPatterns`. Code keeps the generic rules and adds the profile's values; nothing app-specific remains in code.
- Menu items: the profile's selectors first, then a link or button, else the item itself.
- Coverage: a list page has a visible Filter control or a visible search box (a text field, not a header's Search button), plus the profile's markers. Coverage reads the profile in `pnpm stories coverage` and the viewer.
- Assist read-only pages: `--assist-read-only` wins, else the profile's patterns. The customer sandbox's patterns now exclude Log Event, which the earlier command-line pattern wrongly covered.
- A guard test (`apps/discovery/test/no-app-specifics.test.ts`) fails when library- or app-specific names appear in tool code outside comments; it catches the old code.
- The customer sandbox's values were moved into its tenant's config in the database.

**Verification:** the customer sandbox's coverage is identical before and after (105 cells: 47 approved, 5 without story, 53 not reached); a menu whose click handler sits on an inner element is clicked with the profile selector, and only the item itself without it; typecheck clean; unit 210/210; discovery e2e 10/10.

**Alternatives considered:** a built-in library of "known component libraries" in code (rejected: still guesses per app, and grows with every customer); auto-detecting the library from the DOM (possible later, writing its guesses into the profile for review).


---

## 2026-11-26 — Balloons hold on to a field's wrapper, not its deepest input

**Why:** on lookup fields the balloon was attached to the inner input, which the app removes or swaps when the user clicks (a display element becomes an input, a hidden `<select>` sits behind a widget, inline-edit cells re-create their input). The ring then lost its target at exactly the moment the user engaged. The owner asked for a wide, reliable anchor for every field, without drilling too deep, except for buttons and navigation links.

**What:** `fieldAnchor(target)` in `packages/dom-engine/src/field-anchor.ts`, used by the balloon (`overlay.ts`) in `show`, `showInfo` and `retarget`, so step balloons, field tips and "Take me there" all get it.
- Fields (inputs, selects, textareas, editable areas, and the roles textbox, combobox, searchbox, spinbutton, listbox, checkbox, radio, switch and slider): the balloon climbs to the outermost ancestor that still holds only this one visible field and stays about the field's size (height up to 2.5× or +72 px, width up to 1.6× or +260 px). The climb crosses shadow roots and looks past `display: contents` hosts. It stops at forms, fieldsets, dialogs, tables and rows, lists, landmarks, radio groups and tab panels. A table cell is the widest it goes.
- A hidden field (behind a widget) starts from its first visible ancestor.
- Buttons, links, tabs, menu items, options and anything that isn't a field are anchored exactly as found.
- Popup lists (listbox, options) inside the wrapper don't count as another field, so an open dropdown never stops the climb.
- The balloon keeps the named element (`target`) apart from the ring's `anchor`. "Is this a field" (card goes beside) reads the target. `retarget` with a swapped input in the same wrapper changes nothing.
- Engagement (lifting the dim), popup detection (`aria-controls` inside the wrapper) and the cover check all work on the wider anchor unchanged.

**Verification:** a browser check of 14 cases, all passing. Covered: a label-above form group; an autocomplete wrapper with an open button; a lookup whose display element is replaced by an input on click (the ring stays, before and after); a hidden select behind a widget; two inputs in one row (each stays on itself); a checkbox and a radio (their own labels); a table cell; a textarea inside a shadow root; a button and a nav link (unchanged); the card beside the field. Unit tests for field/action classification; unit 130/130 in the touched packages; typecheck clean.

**Limits:** a block-level wrapper much wider than its field (a full-width form row with a 200 px input) is not taken, so the anchor stays on the innermost wrapper of field size. If the app replaces the whole wrapper too, the existing re-find (`retarget`) still applies.

**Alternatives considered:** a list of known wrapper classes per component library (rejected: app-neutral code rule; could go into the per-app UI profile later if a layout needs it); hugging the union of the wrapper's visible content (would handle wide block wrappers, but every rect, scroll and cover check would need it; not worth it yet).


---

## 2026-11-26 — Live check of every story with the real extension; guidance fixes

**Why:** the owner reported that the extension couldn't guide on many pages. The stored stories looked fine offline: every step that names a control had selectors or an on-screen name. So the failures had to be at run time. We drove the built extension in Chromium on the customer sandbox through every approved story, step by step, the way a user would. The run stops before anything that saves, deletes or sends.

**What the live run found, and the fixes:**
- **"Open the record" steps pointed at nothing.** Stories often say "Find the X and click its name to open it" as a read step. The guide showed a text balloon and waited for Done, so it never noticed that a record was opened. `storyToProcess` (guide-core) now turns a read step on a list page that says click/open into a **record pick**. It takes the record page from the navigation graph: the next step's record page, else the list's only kind of record, else the one under the list's own path. The guide then highlights the list and moves on when a record page opens.
- **Lists whose rows open records on click have no record links.** These are data grids with no `<a href>`. `findRecordList` (content script) now falls back to the largest visible grid or table with rows.
- **Wrong highlights from loose label matching.** A story's "New" matched "NEW CONTACT" on a list page. `LabelIndex.locate` now accepts a longer label only if the extra is a plural, a count, an ellipsis or a colon/asterisk ("Filters", "Filter (2)", "Search..."), unless the story asks for prefix/contains. A wrong highlight is worse than none.
- **Steps searched on the wrong page.** After a record pick that didn't happen, "More" anchored on an unrelated More on the list. The background now marks a step as *elsewhere* when its page isn't the plan's current page (the server's page template, with the app's URL rules). The content script then doesn't search, and shows "This step is on another page: open the right record or page first".
- **Dropdown picks didn't complete the step.** Custom selects keep focus after a pick, and completion waited for focus to leave. Now a new value counts as the pick when the list is closed and the value is unchanged for a moment (non-typed widgets), or when an option is clicked or chosen with Enter/Tab (comboboxes, autocompletes).
- **Routing:** error pages (`/error`, `/404`, …) and links to them are left out of the knowledge pack. A row click from one record page to another page of the *same* record (overview → details) is no longer a "pick a record" edge. The route search adds cost to a pick from a page that opens three or more kinds of record (a recent-activity feed), so the record's own list is preferred.
- **Story data (database):** "add an activity to a contact or property" now starts on a contact page (it was "any page", so its "New" had nothing to match). The delete-contact story notes that Delete Contact appears only for contacts that can be deleted.
- **Viewer:** the Stories tab shows a *Live check* per step (✓ found, ✓ list, ✗ not found, text only, not reached) and a per-story chip, from `output/<app>/latest/guide-check.json` (git-ignored, written from the live run).

**Verification:** live, 132 story steps checked across 36 stories (plus navigation steps). Every step that names a control is found, except three. The Filter operator appears only after a field is picked. Delete Contact isn't offered on the contact used. The payments list was empty without a search. Directly checked:
- an autocomplete pick (Property Status) now moves the guide on by itself;
- work-ticket and opportunity edit steps are found on an open record;
- Delete is found in the More menu of a company and an event (never clicked).

Knowledge v15 (42 pages, no `/error`). Typecheck clean; unit 213/213 (+1 test for record picks); extension e2e 17/17 (run by the other session on this working tree).

**Limits:** the live run is a local script (it needs the tenant's login and data), so it isn't part of the repository. Dependent choices (the Filter operator after a field) were checked only up to the first choice.

**Alternatives considered:** marking stories by hand with record-pick steps (rejected: the navigation graph already knows the record page); checking the page in the content script with the default URL rules (rejected: the app's own URL rules live on the server, and the plan already carries the current template).


---

## 2026-11-26 — Menu options anchor to their list; no grey overlay; app-neutral extension

**Why:** a balloon on a dropdown option (a "New Activity" menu) sat on one option, and its card covered the other options. Workflow balloons also greyed out the application; the owner asked to drop that overlay. Finally the owner asked to re-check whether the extension was becoming application-specific and, if so, to move what belongs to an app into the database.

**What:**
- `listAnchor(target)` (`packages/dom-engine/src/field-anchor.ts`): for an option or menu item (or a link inside one), the list that holds it.
  - The list is the nearest menu, listbox or tree. For lists built without roles, it's the nearest floating box (absolute or fixed) of dropdown size that holds two or more clickable items.
  - Navigation bars, headers, side panels, menubars, tab strips and dialogs never count, so nav links and buttons stay exact.
  - The balloon frames the list, outlines the option with a thin border (`.mark`, no fill, so the text stays readable) and puts the card beside the list. An option further down a scrolling list is scrolled into the list's view ("nearest", no page jump).
- The page dim is removed from all balloons (the `.ring.dim` style and the `dim` state are gone).
- App-specific code found by a scan of the extension, dom-engine, guide-core, shared and server, and where each item went:
  - **Library popup classes:** 22 component-library popup panel classes in `overlay.ts` (several widely used libraries). Code now finds popups by ARIA role and `[popover]:popover-open`; the app's own panels come from a new `UiProfile.popupSelectors`, stored with the app's config in the database. The server adds it to the pack when serving (`DbKnowledgeSource`, like approved stories); `/api/content` sends `ui.popupSelectors` to the extension, and `startDocGuides` calls `setPopupSelectors`. Invalid selectors are dropped.
  - **Business synonyms:** the field matcher had built-in pairs (deal/opportunity, vendor/supplier, po/purchase order). They are now the app's glossary aliases. Generic language pairs (phone/telephone, qty/quantity…) stay. The server also merges glossary terms added to the config since the pack was built, so they work without rebuilding the pack.
  - **AI prompt:** the field-finding prompt's examples used the customer app's terms ("purchase receipt", "PR"); they are now neutral ("notes in order", "SO").
- The customer sandbox's config, changed through `pnpm db app-config set` (the git-ignored mirror file is in sync): its 7 component-library panel selectors in `ui.popupSelectors`, and a Vendor glossary entry with the supplier aliases. Only `ui` and `content` changed.
- The guard test `no-app-specifics` now also denies those library classes and business synonym pairs in tool code.

**Verification:**
- Browser checks: 18 dropdown cases; 14 field cases (unchanged); the profile popup check (the card overlaps an unknown panel without a profile and avoids it once the profile names it).
- Live, from the database: the served sandbox pack has 7 popup selectors and the Vendor entry; "supplier on a purchase receipt" finds Vendor without AI.
- The AI field step on the real pack gives the same answers with the new prompt as with the old one: Est. Delivery Date, Inventory Location, Vendor. The same two low-confidence questions waver in both.
- Unit tests 216/216; typecheck clean; guard test passes.

**Alternatives considered:**
- Keeping a built-in list of "well-known libraries" in code. Rejected: it grows per customer, and the profile already exists.
- Detecting popups by scanning for any floating box near the field. Too costly every 200 ms, and fragile.


---

## 2026-11-26 — "Take me there" offers the related workflows in the same balloon

**Why:** asked to be taken to a field, the extension opened the page, highlighted the field and stopped there. The owner wants arriving to lead on: if a workflow works with that field, offer it right there.

**What:**
- `relatedProcesses(pack, target)` (new `packages/guide-core/src/related.ts`) ranks the pack's processes for a field or page:
  - a step works on this field on that page (10);
  - the same *entry* field on another page (6; a same-named button elsewhere such as "Save" or "Choose Date" doesn't count);
  - the process has steps on the field's page (+4) or starts there (+3);
  - the title shares a word with the field (+2).
  At most 3 are offered. "Any list page" processes (filter, sort) count only when a step names the field. Delete processes count only when a step names the field (or the target is a page).
- The server fills `Navigate.related` for `answer.navigate` and each of `navigateChoices` in `/api/ask`.
- The extension carries `related` into the "You're on …" balloon (`docs:point`). `pointAt` adds "Guided workflow(s) for this:" and one **Guide me: <title>** button per workflow; the first is primary unless the field has a tip ("Show guidance" stays first). A click sends `guide:start-here`. The background starts the guide in the sender's tab, from the current page, and the side panel follows the session as usual.

**Verification:**
- Unit: 3 new tests (same-page field first, page-only, nothing related → nothing offered); 216/216.
- Extension e2e: a new test asks "Where do I set the contact type?". The balloon lists Create an account and Add a contact, and "Guide me: Create an account" starts that guide. 18/18.
- On the customer sandbox's data: Probability → Edit an opportunity; Crew Leader → Schedule a work ticket; Contact Type → Create a contact; Vendor → Create a purchase receipt; Company Email → Edit a company, Add a contact or property to a company.

**Limits:** related workflows come from approved stories and discovered processes only; a field no workflow touches gets none (the balloon is as before). Some questions resolve to the wrong field before this step: "property status" → State, "invoices page" → Invoice #. That is field resolution, not this feature.

**Alternatives considered:** asking the AI to pick related workflows (rejected: the pack already says which steps touch the field, deterministic and free); a separate side-panel list (rejected: the owner asked for the same balloon).


---

## 2026-11-27 — Field matching: the field the user named, and pages asked for by name

**Why:** "Take me to …" often landed on the wrong field: "property status" → State, "property name" → a column called "Field Name". Page questions ("take me to the invoices page", "payments", "the opportunities list") were answered with field choices. Fields known only from stories (Scheduled Date on a work ticket) couldn't be found. Measured on the customer sandbox's pack ("where is the <label> field" for each of its 365 known fields): 313 resolved to the named field.

**What (`packages/guide-core/src/fieldnav.ts`, `answer.ts`, `stories.ts`):**
- **Exact beats near:** a label word typed exactly scores 3, a near miss (stem, typo, prefix) 2, a filler word ("field", "search", "open") 1.
- **The whole question in one label wins:** +3 when every non-filler question word is in the label. Such a field stays a candidate even when the question also names a page. Before, "property" naming the property form removed Property Status itself and left the fuzzy State.
- **Pages asked for by name:** when every non-filler question word is explained by a page's words (names, title, path, link labels), `answerQuestion` opens the page and doesn't look for fields (`pageIsTheWholeQuestion`). Not when the question says field, box, input, dropdown, checkbox or column. "list", "lists" and "tab" are filler words now.
- **Story fields:** entry fields named by approved stories (fill, choose, select or check steps on a known page) are added to the pack's fields for their page, with the step's element when the label isn't its accessible name.
- **Fix:** applying stories no longer mutates the shared pack's field objects. Page stories had the same bug.

**Verification:**
- On the sandbox pack: 348/365 fields resolve to the named field (was 313). Of the rest, the "New …" buttons start the create workflow, as they should. A few generic buttons ("View All", "Choose Date") go to a similar control.
- 14 hand questions all land right: Property Status, Scheduled Date and Property Name; the Invoices, Contacts, Opportunities and Payments pages.
- Unit: 3 new tests on a synthetic properties page (near miss, "Field Name" column, page by name); 219/219. e2e 28/28 (extension 18, discovery 10).

**Alternatives considered:** dropping filler words from matching entirely (rejected: labels like "Search help" consist of them; weighting them low does the job); asking the AI to pick the field every time (the deterministic pass is free and now right in most cases; the AI step still handles what it can't).


---

## 2026-11-27 — Quick menu (+ in the sidebar): guides for its tasks; any-page guides keep their selectors

**Why:** the owner reported that the tasks in the sidebar's quick menu couldn't be answered or guided. Discovery had opened some of those forms through other buttons, but never the + itself, which has no accessible name. Appointment, Task and Milestone had only discovered, unreviewed guides. "New Email" was answered with the add-an-activity-to-a-record guide. The issue guide started from the dashboard's New button and skipped choosing New Issue. Most fields in these forms have no accessible name.

**What:**
- A live probe (local script, not in the repository) opened each quick-menu form on the sandbox and cancelled it. It never saved and never applied payment selections. It read each field's label with the extension's own `liveFieldLabel`, then matched the fields to the discovered elements in order.
- Story data (database, approved):
  - Create an appointment, Create a task, Send an email and Create a milestone;
  - Create an issue reworked to start from the quick menu.
  Each starts on any page with **+** (stored selectors: the sidebar link holding the add icon, by structure rather than the build-hashed attribute), then the menu item, then the form's fields by their discovered elements, ending at Save or Send. 11 reviewed labels were added for unnamed fields (Attendees, Start/End/Due Date, Assigned To/Cc, Category, Date) as knowledge v16.
- `applyStories`: a story also replaces the discovered guide named `discovered-<story id>`.
- **Bug fix (`planWorkflow`):** guides that start on any page (`*`) dropped each step's element (selectors) and `expect`. Steps with an unnamed control could not be found at all, and the filter/sort guides relied on label search only. Both are now kept. Test added.

**Verification:** live with the real extension, Save/Send never clicked:
- appointment 9/9, task 10/10, milestone 8/8 and issue 10/10 steps found;
- email 7/7 plus one text-only step.

Questions such as "schedule a meeting", "assign a task to someone", "new email" and "how do I add a milestone" match the right guide, starting with the + from any page. Unit 220/220; e2e 28/28.

**Limits:** "New Misc. Invoice" is in the menu's markup but takes no space for this user (probably a permission), so it was not opened. New Payment and New Credit Memo open "Select Payment Account" and are answered by the existing payment guide, which starts from the Payments list. New Contact, New Property and New Purchase open the same forms as their list pages' New buttons, so their guides go through the list.


---

## 2026-11-27 — Balloon placement prefers empty space; dropdown and footer fixes from the live walk

**Why:** the live walk of the quick-menu forms showed two problems.
- A menu-item step rang the whole menu, and the arrow pointed at the menu's middle item, not the one to choose.
- A dialog footer's Save was ringed together with its footer row: a regression from the role-free dropdown rule, which took any floating box of buttons for a dropdown.

The owner then asked for every balloon to look at its surroundings before placing the card: empty space first, else space without actionable elements, else the default position.

**What:**
- `listAnchor`: lists without ARIA roles are recognised only when the target sits in an `<li>` of the nearest floating box. That box decides: one without the target's list entry (a dialog footer, a toolbar, a flyout of buttons inside a menu entry, a dialog rendered inside a list row) leaves the button exact.
- The chosen option is marked more strongly: a tinted fill and a thicker outline, text still readable. The card lines up with it and the arrow points at it, using only the part of the option visible in the list.
- Card placement (`overlay.ts`, `crowding`):
  - **Candidates:** 8 spots, each side in two alignments, in the default order (fields and options: beside first; others: below first).
  - **Sampling:** each spot that fits is sampled with 12 hit-tests. A point is actionable when it lands on a control (links, buttons, fields, labels, options, tabs, elements with click handlers), busy when it lands on content (its own text, images, cells, list entries, small boxes), and empty on the page or a large background panel.
  - **Choice:** the first empty spot; else the spot with nothing actionable and the least content; else the default order.
  - **Cost and stability:** re-checked every 400 ms, not every frame. The current spot is kept while it is as good as the best, so the card doesn't jump between equal spots.
  - **Fallback:** when no spot fits at all, the existing corner fallback.
- Unit tests for `listAnchor` (jsdom with stubbed boxes): menu roles, role-free lists, an ordinary page list, navigation, a footer Save in a library button wrapper, a dialog inside a list row, a flyout inside a menu entry.

**Verification:**
- Browser checks:
  - placement: an empty side beats a busy default side; a text-only side beats sides with buttons; all sides actionable gives the default; nothing around gives the default;
  - dropdowns: 27 cases, including a scrolled-out option and the reviewer's two layouts;
  - fields: 14 cases;
  - an unknown popup panel is avoided even without a profile, because it counts as busy.
- Extension e2e 18/18; unit 224/224; typecheck clean.
- A review round found the two must-fix items above (nearest floating box; aim clipped to the visible part); both are fixed and covered.
- A second review round found placement issues, all fixed:
  - **Must fix:** the card jumped while the page scrolled over text and gaps (14 jumps in 6 s). Now a chosen spot is kept while it fits and covers nothing actionable; a new target is ranked afresh.
  - A large clickable container (a page-wide click handler, a big label or tile) made every spot "actionable". Now only real controls (fields, buttons, links) count at any size; larger containers are background.
  - Iframes count as content, so the card is never placed over an embedded editor.
  - Below a field (where its dropdown or calendar opens) is never chosen as free space, only as the default.
  - A hit on a modal's backdrop counts as empty.
  - The placement browser check now uses a fresh page per scenario. It adds a page-wide click wrapper, iframes, a field with a busy right side, and 6 s of scrolling (0 jumps).
- A final review round: a large rich-text editor (contenteditable or a textbox role) is actionable even when the hit lands on a paragraph inside it; it was being taken for background. The placement check adds a filled and an empty editor; unit tests add a nested submenu and a target in a shadow root.

**Alternatives considered:**
- Ringing the option itself instead of the list: rejected, because the owner asked for the list so the card never covers the other options. The option's mark and the aimed arrow solve "which one".
- A layout heuristic for menus made of bare links (no roles, no `<li>`): not added. The owner chose the placement check instead, which keeps the card off neighbouring options in any layout.


---

## 2026-11-27 — Voice mode in the side panel's search bar

**Why:** the owner asked for a proper voice mode in the search bar, for a better user experience.

**What:**
- **Microphone button** in the question bar (`sidepanel.html`, `voice.ts`):
  - pressing it listens for one question, and the words appear in the box while the user speaks;
  - the question is sent when they pause;
  - it pulses red while listening (no animation under reduced motion);
  - pressing it again, or Esc, stops it;
  - it is hidden in browsers without speech recognition.
- **Where speech is processed:** on the computer when Chrome offers on-device recognition for the user's language (`processLocally`; a downloadable model is fetched for next time). Otherwise Chrome's online speech service. The status line says which, so nobody is surprised.
- **Answers read aloud:** answers to spoken questions are read aloud, preferring the computer's own voices (the browser's default voice when none matches): the explanation, then the steps, numbered (the first six; "and N more on screen" beyond that). Then what to do next: "Say guide me…", "I'm opening Close Date for you", or "Which one do you mean…". Typed questions stay silent. A setting turns reading off, and "Stop speaking" or Esc silences it.
- **Voice commands**, recognised only when they are the whole utterance:
  - **On the last answer:** "guide me", "show me", "take me there".
  - **On the running guide:** "skip step", "stop the guide".
  - **On the speech:** "read that again", "stop".
  - Everything else is asked as a question. "how do I stop a recurring invoice" stays a question.
- **Microphone permission:** Chrome can't show the microphone prompt inside a side panel. The first time, a small extension page (`mic.html` and `mic.ts`) opens, asks once and closes. The permission belongs to the extension, so the panel can listen from then on. The page releases the microphone at once; nothing is recorded.

**Verification:**
- Unit tests for command matching and read-aloud text (`apps/extension/test/voice.test.ts`).
- A browser check of the real side panel page (12 checks), with a scripted recogniser and a recording speech synthesis:
  - interim words appear in the box;
  - "on this computer" is shown;
  - the spoken question is asked;
  - the answer is read with the next-step hint;
  - "guide me" starts the guide and asks no new question;
  - typed questions stay silent;
  - a microphone that isn't allowed opens the permission tab;
  - Esc stops listening.
- Typecheck clean. Not checkable headless: real microphone input and Chrome's permission prompt. Those need one manual try with the loaded extension.
- A review round fixed races and speech issues, each with a unit test (a fake recognizer whose on-device check can be held):
  - **Per-session words:** each listening session keeps its own words, so a stop and a quick restart can't lose or swap a question.
  - **Late ends:** an old recognizer's late end no longer resets a new session.
  - **Starting state:** the mic counts as listening while the on-device check runs, so a second press or Esc during start-up cancels it instead of starting two recognizers.
  - **Finished questions:** a final result ends the session at once. An answer that arrives while the user is asking the next question isn't read aloud, because the microphone would hear it.
  - **Stale speech:** a cancelled utterance's late error no longer ends the next one, and "read that again" goes through the normal speech path.
  - **Dark mode and screen readers:** "Listening…" has a readable dark-mode colour, and the mic button keeps one label (aria-pressed carries the state).

**Alternatives considered:**
- Continuous hands-free listening: rejected. It is always on and easy to trigger by accident; push-to-talk is clearer about when the microphone listens.
- Sending audio to the answer server (a server-side speech model): rejected for now. It would need a new service and would move voice data to our server. The browser's recognition is local where available.


---

## 2026-11-28 — Voice mode: reading answers aloud switched off

**Why:** the owner tried voice mode. Asking by voice works well enough to keep; reading answers aloud should stop for now. The owner asked to keep the code.

**What:** one switch in `sidepanel.ts`, `SPEECH_OUTPUT = false`.
- Answers to spoken questions are shown only, never read aloud.
- The "Read answers to spoken questions aloud" setting is hidden.
- "Read that again" is no longer a command, so it is asked as a question instead.
- A saved setting from earlier use is ignored.
- Voice questions, interim words, the on-device/online status, the voice commands ("guide me", "show me", "take me there", "skip step", "stop the guide") and the microphone permission tab are unchanged.
- To bring speech back, set the switch to `true`: the setting reappears and the speech code (`Speaker`, `speakAnswer`) works as before.

**Verification:** the side panel browser check (15 checks) shows the following. A spoken question is asked and its answer shown, nothing is read aloud, the setting is hidden, "guide me" still starts the guide, and Esc still stops listening. Unit tests 275/275 (the speech code's unit tests still pass, so it stays ready); typecheck clean.


---

## 2026-11-29 — AI agent for questions the matcher can't settle

**Why:** a review of how answers were decided showed the AI barely helped:
- The matcher answered first, then Claude was sometimes asked one narrow question ("which process id?" or "which field?"), chosen by English keyword regexes.
- The AI never saw the live page, earlier turns, or the matcher's candidates.
- Wrong field or page jumps skipped the AI entirely, and a low-confidence AI pick could still replace a high-confidence matcher answer.
- The label "Explained by AI" appeared even when the AI had changed nothing.
The owner asked for an agent instead: read the whole question with its context, call functions for what it needs (knowledge, the page's elements, routes between pages), then guide the user. ADR 0006 records the decision.

**What:**
- **When the agent runs** (`plannerSettled`, guide-core `agent.ts`): the matcher still answers first. Its answer stands when it found:
  - a high-confidence process;
  - document content;
  - one field or page whose name explains more than half of the question's own words (request words like "where", "change", "take me" don't count; a tie goes to the agent). A conceptual question ("what goes in …", "can I …") answered with a jump doesn't count, unless it also asks where.
  Anything else goes to the agent: nothing found, several close candidates, a weak guess, or a field that shares one word with a longer question ("rename a customer" → *Account*).
- **The brief** (`agentBrief`), sent as the first message:
  - the full question;
  - the current page (name, template, purpose);
  - the live page's tab title, headings, open windows and breadcrumb/selected tab;
  - the last three turns of the conversation;
  - the matcher's tentative result;
  - the process catalog (with "discovered, not yet verified" marks), the pages that open directly, document titles and glossary terms.
- **Functions** (`agentTools`), all pure, over the knowledge pack and the snapshot:
  - `search_knowledge`: words and word starts, across processes, pages, fields, checklists, tips, rules and terms;
  - `get_process`: steps, start page, route from here;
  - `get_page`: fields, New buttons, processes starting there, links out;
  - `find_route`;
  - `read_current_page`: live controls, optionally filtered;
  - `get_document`.
- **The final call** `give_answer` takes one action: guide, go_to_field, go_to_page (optionally a New button), explain (optionally opening a checklist, tip or rule), clarify (2–4 choices), or not_supported. `answerFromAgent` checks every id, label and template against the pack, and refuses a record page the user isn't on. A refusal goes back to the agent as a tool error so it corrects itself. Steps, navigation, highlighting and record lookups come from the same planner code as deterministic answers; the agent never writes steps or selectors.
- **The loop** (`AnthropicProvider.agent`): a manual Messages API tool loop.
  - At most 6 model turns, with a "call give_answer now" note on the last one.
  - A 20 s overall deadline, after which the matcher's answer is shown. Each call gets at most 8 s, and one retry only when both attempts still fit the time left.
  - Prompt caching on the growing prefix.
  - Usage is summed over turns, with cache reads and writes weighted for the cost log.
  - Only the last turn's text is kept, and it replaces "couldn't match" only when the model finished normally (`end_turn`). It's never shown after a refusal, a cut-off, the turn limit or the deadline, which would show partial text or a preamble.
  - The provider port gained a provider-neutral `agent` operation. `askAgent` (`apps/server/src/agent-answer.ts`) is shared by the server and the evaluation.
- **Server** (`/api/ask`): accepts `page` (the snapshot; a malformed one is dropped) and `history` (up to 5 turns).
  - With an agent-capable provider, the older `intent`/`findField` calls no longer run: a settled answer stays deterministic and everything else goes to the agent.
  - Any agent failure keeps the matcher's answer.
  - The unused `apps/server/src/ai.ts` was removed.
- **Extension:** `page-snapshot.ts` reads the top frame when a question is asked: headings, open windows (`openPopups`), breadcrumb and selected tab, and up to 200 visible controls by role and accessible name.
  - Never values, never fields that look sensitive, nothing of ours.
  - The background asks for it with an 800 ms cap, so a page without the content script sends no snapshot.
  - The side panel keeps the last three turns per tab and sends them with each question.
  - The answer label now says who decided: "From this app's guide library", "AI assistant chose this · steps from the app's discovered behaviour", or "AI assistant · from what it knows about this app".
- **Config:** `ADAP_MODEL_AGENT` (default Claude Haiku 5.5, kept by measurement) and `ADAP_AGENT_EFFORT` (default low).
- **Evaluation:** `pnpm agent:eval --cases <file>` scores the matcher alone and the full path against expected outcomes (guide/field/page/doc/none/clarify). It reports what the agent fixed or broke, latency and cost, and simulates the live page from what discovery saw there.
  - The demo app's cases are in `apps/server/eval/demo-crm.cases.json`.
  - Tenant applications' cases live in the git-ignored `tenant-data/` folder.

**Results (Claude Haiku 5.5, effort low):**
- Demo app, 20 questions (synonyms, typos, descriptions instead of labels, a follow-up, unsupported asks, a vague one): matcher alone 9/20, with the agent **20/20**. The agent ran on 15, fixed 11 and broke none; it averaged 2.7 s (max 4.1 s) and cost $0.009 in total.
- The first run found two things, both fixed:
  - Settled field jumps that were wrong. That led to the explains-the-question rule.
  - The agent choosing go_to_page while naming a field. The prompt now says go_to_field opens the page itself.
- Slow API calls once took up to 100 s with retries, which is why the deadline exists.
- The customer sandbox, 30 questions framed from what discovery found (its create processes, fields on its forms and record pages, its list pages, its document content, a follow-up, two unsupported asks): matcher alone 12/30, with the agent **29/30**. The agent ran on 21, fixed 17 and broke none; it averaged 3.2 s (max 5.4 s) and cost $0.018 in total. The cases live in `tenant-data/`, not the repo.
  - The one miss was a matcher jump to a field that explained exactly half the question's words. A tie now goes to the agent, which picked the right field: **30/30**. The demo set and the matcher's correct answers were rechecked and are unchanged.

**Alternatives considered:**
- Keeping the single calls and adding context: rejected. The AI still couldn't look anything up or read the page, and the regex routing would stay.
- Running the AI on every question: rejected. It's slower and costlier where the matcher is right, and the label would stop telling users whether a library guide or the AI decided.
- A hosted agent runtime: rejected. The functions need the tenant's knowledge from our database and the browser's snapshot within one request, in a few seconds.
- A round trip to the browser per live-page read: not needed yet. The snapshot sent with the question covers what the agent reads.
- Sonnet/Opus as the agent model: not needed. Haiku scored 20/20 on the demo set; the evaluation can compare models with `--model`.

**Verification:** unit tests for the functions, the brief, the final-answer checks and the settled rule (guide-core `agent.test.ts`, 16). Server tests with a scripted agent (5): whole question, page and history in the brief; an invalid field corrected after an error; settled questions not calling the agent; failure or no answer keeping the matcher's answer; a malformed snapshot dropped. Live evaluation as above. Typecheck clean, unit tests 323/323. The extension builds, with no zod in its bundles.


---

## 2026-11-29 — Starting a guide partway through on the same page

**Why:** a user already partway through a process (the form open, some fields filled) asked for that process and was sent back to step 1. The planner resumed by page only: on a page with several steps, or a process that runs in a dialog on any page, it always started at that page's first step. The modal-closing change made it worse: the first step ("Click +") was hidden by the form the user was filling in, so that form was closed. The owner chose: keep the user's form open, resume from the open window, skip filled fields only when resuming, fall back to what's on screen for menus, and ask in a balloon when a window name matches only loosely.

**What:**
- **The page reports what it shows** (`page:ui-state`, content script, top frame): the titles of the open windows (`windowTitle`: accessible name, else labelled-by text, else first heading) and which of the guide's steps on this page have their element inside an open window or menu (`openContainers`: windows plus `[role=menu]`). Only steps inside something the user opened count; a field lying on the page proves nothing.
- **The planner decides** (`uiResume` in `plan.ts`, `ui` on `POST /api/plan`), so the side panel's steps and the balloons agree:
  1. the step the user picked when asked (`ui.startAt`), if it's on the current page;
  2. the earliest step on the current page whose recorded screen area (`target.area`) surely names an open window: every word is in the title, and a one-word area starts it ("Task details");
  3. a one-word area elsewhere in a title ("Delete task?") is only a maybe: the plan starts at the beginning and returns `resumeChoices`, and the extension asks on the page (below);
  4. else an open menu: the first step with no area of its own whose element is inside an open window or menu, right after the click that opens it (that click no longer on screen);
  5. else from the start.
  Only steps on the page the user is on (or "*") are passed over, never a step of another page. A step with an area found in another window is a look-alike ("Save" in an unrelated dialog) and doesn't count.
- **Asking where to start** (owner's choice for loose matches): a balloon on the window, "Continue: <step>" buttons plus "Start from the beginning". Nothing is closed while it waits. The pick re-plans with `ui.startAt`. Moving to another page instead drops the question.
- **Background `start()`**: plan, ask the page, re-plan with the report. Steps passed over go into the session's completed list, so a later re-plan doesn't bring them back.
- **Closing windows**: a window holding one of the guide's steps on this page is kept when that step has no area or its area surely names the window, so the form the user is filling in is never closed by Guide me.
- **Filled fields** (owner's choice: only when resuming): after a resume or a pick, fill and choose steps of the current page are passed over when filled. Not selects (a default isn't the user's choice), not processes that edit a record (edit, update, change, modify, rename, correct, adjust, assign, reassign, set, close, mark, move, convert, transfer). A fresh start shows every field, including app defaults.
- One label index of the page is built for all steps, not one per step.

**Verification:** planner unit tests (sure and loose window matches, choices, the pick, menus after their opener, look-alikes in other windows, re-plan with passed steps, other page, skip rules); popup helper tests (titles, menus vs plain lists, name matching); extension e2e 23/23, including the open New Contact form with First Name filled (starts at Last Name, the form stays open) and the "where do you want to start?" balloon (the pick is where it starts). Code review: approved after one round of fixes.

**Alternatives considered:**
- Deciding in the extension alone (probe the remaining steps, start at the furthest found): rejected. The panel's step list and the balloons would disagree, and "furthest" picks a visible Save.
- Step preconditions written into each story: rejected for now. Authoring effort for every story; the recorded screen areas already say which window a step is in.
- Asking every time: rejected. One extra click on every start; the question is only asked when the window name matches loosely.


---

## 2026-11-30 — AI agent always on; the extension is built per tenant and locked to its applications

**Why:** two decisions by the owner.
- The AI agent landed behind an `ADAP_AI_AGENT` switch that defaulted to off. The owner chose to remove the switch, so the agent runs whenever the server has an API key, as reviewed.
- The extension must be tenant-specific. Only the application URLs configured for the tenant may use it, and even the toolbar button must do nothing elsewhere. The config lives in the code (no dashboard yet) and in the database, because a dashboard may provide it later. This replaces the earlier rule that application URLs never enter the repository. ADR 0007 records the decision.

**What:**
- **Agent switch removed:** `apps/extension/src/features.ts`, the build's `__ADAP_AI_AGENT__` define, `agentEnabled`/`aiAgent`, the `ADAP_AI_AGENT` line in `.env.example`, and the off-switch server test. The extension always sends the page snapshot and history. `.env.example` now lists `ADAP_MODEL_AGENT` and `ADAP_AGENT_EFFORT`.
- **Tenant config in code:** `packages/shared/src/tenants.ts` (also `@adap/shared/tenants`) lists the tenants with their applications (id, name, environment) and the URLs each runs on. `urlAllowed` matches on scheme and host, ignoring ports, with `*.` for subdomains; `siteOf` reduces a URL to that form. Hosts are parsed like the browser does (IPv6, punycode), and URLs with a user name are rejected.
- **Per-tenant build:** `pnpm ext:build --tenant <id>` builds for one tenant; the default `local` is localhost for development and the e2e test.
  - The sites are the config's URLs plus the tenant's database origins, when `DATABASE_URL` can be read. Otherwise it warns and uses the code only. An unknown tenant, or one with no URLs, fails the build.
  - The manifest's host permissions and content-script matches list only those sites. The global `side_panel` entry is gone.
  - The sites are fixed into the bundles (`__ADAP_SITES__`).
- **Lock** (`apps/extension/src/site-gate.ts`, started by the background):
  - At start, the toolbar button and the side panel are disabled for all tabs. Each open tab is then checked.
  - On every navigation and tab switch, a tab on an allowed site gets the button and panel back; any other tab has them disabled, so a click does nothing.
  - The background also refuses side-panel requests about a tab outside the list ("Adap Guide isn't enabled for this site.").
  - A tab swapped in under a new id (prerender) is checked too, and a stale check that finishes after a newer one doesn't apply its result.
  - The side panel is now per tab: opening it on one tab doesn't show it on another, which needs its own click.
- **Database:** `pnpm db tenants sync [id]` creates missing tenants and upserts their applications (origin = the first URL). It has been run: the database matches the code config. It overwrites each listed application's name, origin and environment. The local demo's origin is now the documented port 4310.

**Verification:**
- Unit tests: tenant config sanity and URL matching, including look-alike hosts, other schemes and non-URLs (`packages/shared/test/tenants.test.ts`). The site gate with a fake `chrome` (everything off at start, allowed tab on, others off, navigation in and out) and `tenantSites` (`apps/extension/test/site-gate.test.ts`).
- Built for the sandbox tenant: the manifest lists only its host, has no side-panel default, its URL is fixed into the bundle, and no zod is in the bundles.

**Alternatives considered:**
- Database only: rejected. There is no way to edit it without a dashboard.
- A git-ignored config file: rejected. The owner chose a committed file.
- One build for all tenants, gated at runtime: rejected. Scripts would still be injected into every host, and the button would stay clickable.
- `declarativeContent` rules for the button: not used. The side panel needs per-tab options anyway, and one listener handles both.


---

## 2026-11-29 — Balloons on dropdown options: the named option, or the whole list, never both

**Why:** on an open dropdown the balloon drew two highlights: a ring around the whole list and an outline on one option. The owner asked for one decision per step:
- if the balloon's words (or the process) name the option, point straight at it;
- if the user has to choose and the process doesn't fix one option, frame the whole list;
- no overlay on the application.
The decision should be generic (roles, list structure, the balloon's words), not tied to any application.

**What:** a new function `balloonFocus(target, text)` in `packages/dom-engine/src/field-anchor.ts`. The balloon calls it for every step, every tip and every re-render (`overlay.ts` `anchorFor`). It returns `{ anchor, list }`:
- **Option named:** the found element is an option in an open list (`listAnchor`) and its label appears in the words as whole words. The ring frames that option, and `list` is the list, which the card keeps clear of so the other options stay readable.
- **Another option named:** the words name a different option of the same list, or the guide found only the list itself. That option is pointed at. A label contained in another named label yields to it ("New Task" over "Task"). Two independent named options ("Choose Medium or High") mean the user chooses, so the whole list is framed.
- **Nothing fixed:** the whole list is framed, with no option highlight.
- **Not in a list:** unchanged. Fields get their wrapper (`fieldAnchor`), buttons and links stay exact. A list that is itself a page field (a listbox in a form) falls back to its wrapper.
- **The words, in priority order:** the step's instruction and detail first, then the process title; for tips, their lines then their title. The first that names any option decides, so a title such as "Create a task" can't override an instruction that names another option. An option's names are its aria-label, its aria-labelledby text, its whole text and its first line of text, so a result with a subtitle ("Acme Corp" above "Account, Boston") is still named by "Acme Corp". Matching uses letters and digits only, case-insensitive, whole words ("printer" doesn't name "Print").
- **Removed:** the `.mark` option outline and its positioning code. One ring per balloon.
- **Card placement:** the keep-clear area is the target plus the list's visible box plus any open popup. The card prefers the side of the list, lines up with the pointed-at option, and its arrow points at it.
- An option further down a scrolling list is scrolled into the list's view (nearest) before the usual bring-into-view.
- The host element carries `data-focus` (`option`, `container` or `exact`) for tests.

**Verification:** unit test with menus, role-free floating lists, named and unnamed options, the list itself as target, whole-word matching, buttons and fields. Typecheck clean.

**Alternatives considered:**
- Keeping both highlights with a fainter list ring: rejected. The owner asked for one highlight.
- Deciding from the step's stored element alone (a recorded click on an option means "that option"): rejected. Recordings often catch an arbitrary option of a free choice; the words say what the process really fixes.
- Matching labels by substring: rejected. "Print" would match "printer"; whole words avoid that.




---

## 2026-12-01 — Self-healing steps and step scores (ADR 0008)

**Why:** the owner asked for an automatic element and page healer that works for any configured application. When
a step's element isn't found:
- search the page by the stored label or text;
- if several elements match, ask the AI, sending every candidate's metadata, the process goal, the current step's
  context and the broken step;
- update the database on every error and learn from mistakes;
- use the AI for unclear decisions.

Separately, score every guided step from user behaviour in its own table, to learn which steps matter and the
other ways people do them.

**What:**
- **Page search** (`packages/dom-engine/src/healer.ts`):
  - `stepLabels` collects the stored name, the story label, the instruction's bold words and the names people
    used before.
  - `healCandidates` matches every interactive element's names (accessible name, caption, placeholder, title, key)
    as exact, near, prefix, contains or shared words. It scores label quality, role fit, visibility, area and
    nearby text, and returns up to 12 candidates with metadata. The extension's own UI is skipped.
  - `liveSelectors` (in `analyze.ts`) builds selectors for a live element, keeping only those that find exactly it.
- **Extension** (`apps/extension/src/heal.ts`):
  - `healStep` runs once, about 2 s into the usual 8 s search. It sends the candidates through the background
    (`heal:ask`, with goal, step n of m and the neighbouring steps) to `/api/heal`.
  - On a pick, the balloon anchors to that element, says the screen changed, and carries `data-healed`.
  - `StepTracker` watches each shown step and reports events through the background in batches. It also sends
    the verdict on a healed element (`heal:outcome`). The events are:
    - found or healed;
    - completed (with ms), or Done pressed;
    - skipped;
    - other way: the control used instead before Done, labels only, never sensitive fields.
  - The background reports "shown" (once per step per guide), "not found", and skips pressed in the side panel.
- **Server** (`apps/server/src/learning/healer.ts`, `server.ts`):
  - `decideHeal` decides in order: learned fix present; one clear exact or near match (score ≥ 78, ≥ 18 ahead);
    then the AI for anything unclear (`healElement`, recovery model, structured output, pick used at confidence
    ≥ 0.55); else none.
  - Elements picked wrongly before are removed first, and other ways rank up.
  - Routes: `/api/heal` (decides, records the attempt), `/api/heal/outcome` and `/api/steps/events`.
  - `/api/plan` runs `applyLearning`: an active fix's selectors go first, the step is marked `healed`, and every
    step gets `stats`.
- **Storage:** `005_learning.sql` adds `step_heals`, `heal_events` and `step_element_scores`. `learning.ts` holds
  `PgLearning` (`store.learning`) and `MemoryLearning` (file mode), with the same rules: a confirmed element
  becomes the fix or adds a hit; a rejection or a fix no longer found adds a miss; misses beating hits retire it;
  rejected keys aren't picked again until confirmed more often. `statsFromRows` computes importance (Beta(1,1)
  posterior of done versus skipped), rates, the average time and up to 3 weighted other ways.
- **Shared types:** `packages/shared/src/healing.ts` (requests, decisions, outcomes, events, stats).
  `WorkflowStep` gains optional `healed` and `stats`.
- **Docs:** ADR 0008. The learning README is updated.

**Verification:**
- Unit tests:
  - label matching and the page search, plus `liveSelectors` resolving to the element (jsdom);
  - the learning rules in both stores (embedded Postgres and memory, 10 tests);
  - the decision order with an AI double, checking what the AI is sent, wrong-pick exclusion and other-way
    ranking;
  - plan merging;
  - an HTTP flow in database mode: decide, confirm, the next plan carries the fix and stats, and the next break is
    decided "learned" without the AI.
- Extension e2e: on the demo app, the "New Account" link is replaced by a button the stored selectors can't find.
  The guide heals it (deterministic), anchors the balloon, the user clicks, and the next plan carries the fix and
  the step's scores.
- Full e2e: 36/36. Unit: all passing. Typecheck clean.

**Alternatives considered:**
- AI on every not-found step: rejected. It is slower and costs more, and most breaks have one clear match.
- Writing fixes into new knowledge versions: rejected. Packs are immutable and built by discovery; a serve-time
  overlay lets a wrong fix retire on its own.
- Activating a fix as soon as it's picked: rejected. A wrong highlight would reach everyone; a fix serves others
  only after a user completes the step with it.
- Hiding or auto-skipping steps people often skip: not done yet. The scores need traffic first; they're served for
  the healer, the AI and future authoring.

**Review round 1 (10 fixes, 2 owner decisions):**
- **Once per step:** found, healed and not-found count once per step per guide; re-shown steps don't re-ask
  (decisions cached per candidate set) and no longer pile up AI calls, heal records or stale misses.
- **Frames:** a heal is refused once another frame has found the step (labels-only steps inside a frame).
- **Latency:** the heal runs beside the search for the original (which wins if it turns up); the page waits at most
  7 s; the AI call has an 8 s timeout and no retry.
- **Trust:** the server takes the step from the knowledge pack (unknown steps: 400) and accepts a verdict only for
  the element it picked.
- **Shifting ids:** fixes and wrong picks carry a step signature (instruction and element name hash); a fix for
  whatever step had the id before isn't applied.
- **Privacy:** other ways never come from rows, grids, list boxes or trees, and a field is named by its caption;
  candidate attributes keep identity attributes only.
- **Numbered labels:** "Line 1" no longer matches "Line 10".
- **Duplicate keys:** a learned key decides only when one candidate has it; a wrong key excludes only a unique one.
- Also: a healed element is followed through re-renders by its identity; learning routes have their own rate
  budget; a cheap pre-filter speeds up the page search; the unused key helper is gone.
- **Owner decisions:** a skip rejects a healed pick only on a required step. Healing still starts at about 2 s, but a
  dialog or dropdown that opens meanwhile, with the pick outside it, rules the pick out and healing runs once more.
- Tests added: verdict for another element refused; signatures; duplicate learned and wrong keys; AI failing or
  answering an unknown id; unknown step 400; numbered labels; no data attributes in candidates; StepTracker
  (verdicts once, other ways never from rows or values, skips on optional steps give no verdict).

---

## 2026-12-01 — Voice questions start their guide; "Take me to X" without "you're here"

**Why:** the owner asked for two changes:
- a question asked by voice should start its workflow on the page straight away, with no "Guide me" click;
- "Take me to X" should stop showing the balloon that says where the user is ("You're on …", "Here is …", the path).

**What:**
- **Voice** (`autoGuide` in `voice.ts`, used by `ask` in `sidepanel.ts`): when a spoken question's answer matches a workflow that can be guided, the side panel starts it on the question's tab. It is skipped when:
  - the answer opens a field or page (that happens by itself) or asks which field was meant;
  - the user switched tabs while the answer was loading (the guide would start on a page they didn't ask about);
  - that same guide is already running (its progress is kept; a different guide replaces it, as a "Guide me" click does).
  Typed questions are unchanged. The spoken hint says "I'm starting it on the page" when speech output is on.
- **Take me to X** (`pointMessage` in `background.ts`):
  - A page just opens, with no balloon (`goAndDo` accepts no message: open only). Its workflows are offered as "Guide me" buttons in the side panel answer instead, and there is no "Show again".
  - A field is still pointed at, with a balloon named after it. It carries only what helps act on it: an instruction ("To create an invoice, click New."), its tip and its workflows. There is no "You're on", "Here is", "Path from" or "Also on".
  - Unchanged: the unsaved-changes prompt, the "Pick a record" note (now without the path line) and the "couldn't find" note.

**Verification:**
- Unit tests for `autoGuide`: matched, navigation, field choices, tab changed, same or another guide running.
- Extension e2e 25/25. A field balloon must be anchored and must not be the missing-field note. A page opens with no balloon. A page the user is already on gets no balloon and no reload.
- Code review: approved after one round of fixes (stale tab, restarting a running guide, weak e2e checks).

**Alternatives considered:**
- No balloon for fields either: rejected. The user still needs to see where the field is, and the field's workflows were asked for in the same balloon earlier.
- Auto-starting on every matched answer, typed ones too: rejected. The owner asked for voice; typed questions keep the explicit click.

---

## 2026-12-01 — The highlight steps aside where a field's dropdown opens over it

**Why:** a select, lookup, search or date field opens its list or calendar right against the field. The highlight ring is drawn above the page, so its bottom edge (or a side) cut a line through the list's first row, or the list slid under it. The owner asked for the ring to be split into four edges and for an edge to become transparent where something of the field's lies on it.

**What:**
- `ring.ts` (`ringEdges`, pure geometry): given the ring's outer box and the open popups' boxes, it returns each edge's part to draw. A popup on an edge's line or glow cuts that edge, with room for the glow; the longest part left is kept, and a part shorter than 12 px is dropped. It also returns which edges were cut.
- `overlay.ts` (`Balloon.drawRing`): while nothing lies on the ring it is drawn whole, as before, with rounded corners. Once a popup touches it, the ring is drawn as four edges (`.edge` divs, the same colour and glow), each one left out where the popup is. The host's `data-ring-cut` lists the cut edges (tests, diagnostics).
- "Related to the field" is what the balloon already took as the field's popup: what its `aria-controls`/`aria-owns` name, else an open listbox, menu, tree, non-modal dialog, calendar grid or open popover near it once the user is working in the field, plus the app's own popup selectors from its UI profile. They are now kept one by one, so an edge is cut only where a popup really is, not where their union would be. Anything else over the field still counts as cover (the balloon hides, as before).
- Effects, by where the popup opens: below drops the bottom edge and the sides stop above it; to the right drops the right edge and shortens top and bottom; above (near the bottom of the screen) drops the top edge.

**Verification:**
- Unit tests for `ringEdges`: no popup, a list below, a calendar to the right, a narrow panel under part of an edge, a list above.
- Extension e2e: the demo's Lead source dropdown, styled to float over the page. The ring is whole, the bottom edge goes when the list opens (the top edge stays, and nothing of ours lies over the first option), and the ring is whole again once an option is picked.
- Unit 385/385, e2e 37/37, typecheck clean.
- Code review round 1 fixes:
  - the popups are found every 200 ms but measured every frame, so the gaps move with the ring when the page scrolls, and a popup that closed stops cutting at once;
  - `data-ring-cut` is written only when it changes (the host is in the page's DOM, and an app's observers would otherwise get a record every frame; the e2e checks it);
  - when every edge is cut to a sliver, the longest part is still drawn;
  - the whole ring reappears in place instead of sliding in.

**Alternatives considered:**
- Hiding the whole ring while a popup is open: rejected. The user would lose which field the list belongs to.
- Drawing the ring below the app's popups (a lower stacking order): not possible from outside the app's stacking contexts, and the ring would still show through gaps.
- Cutting a whole side whenever a popup touches any of it: rejected. A list below would then remove both sides too, leaving only the top line.
- A native `<select>`'s list is drawn by the browser outside the page and can't be measured: unchanged.

**Follow-up (same day): the panel around the list, not just the list.** On a real application the ring still went through the open dropdown. Its field names the inner list with `aria-controls`, and the list sits inside a padded floating panel (padding, sometimes a search box) whose top lies on the ring. The list itself starts well below the ring's glow band, so nothing was cut, and the nearby-popup search was skipped because `aria-controls` had already found something. `panelOf(list, field)` in `overlay.ts` now climbs from a found popup to the first floating (absolute/fixed) box, or app popup panel (UI profile), that holds it. The list itself is taken only when it floats. The climb never goes into anything that holds the field itself, and the result is used only when it encloses the list and isn't page-sized; otherwise the list is used. That rule rejects, for example, a zero-height portal wrapper. Both the `aria-controls` and the nearby-search paths use it, duplicates are dropped, and the nearby search skips far-away popups before climbing. The e2e tests "a dropdown whose list sits inside a padded floating panel…" (failed before this change, passes after) and "…zero-height floating wrapper…" cover it. Alternative considered: always running the nearby search as well. Rejected: it would add unrelated popups when the field already says which one is its own.

## 2026-12-01 — Discovery results in the database only; knowledge used only on its own application
**What:** (1) Tenant discovery runs are stored in a new `discovery_runs` table (migration 006): the crawl evidence, the story, the validation report and the knowledge pack built from them. `pnpm discover`, `--resume`, `pnpm knowledge`, `pnpm stories` (digest, put, coverage) and `pnpm viewer` read and write runs there. Nothing about a tenant application is written to `output/` any more; page digests are written only on request (`--digest`, `pnpm stories digest`), and `stories coverage` prints unless given `--out`. `pnpm db import-runs <tenant> <appId> [--delete-files]` moves old file runs into the database (it replaces `pnpm db import`, which read a knowledge file). `pnpm agent:eval --tenant` reads the pack from the database. (2) The answer server picks an application's knowledge strictly by the page URL: the page must be on one of the app's sites (its pack origin plus its URLs in the tenant config, scheme + host as the extension matches). An app ID sent by the client must agree with the page; it is never used to pick knowledge on its own. In file mode (no database) only the local development tenant's apps (localhost) are served.
**How:** `Store.discoveryRuns` (`save`, `latest`, `setKnowledge`, `list`; validated with the shared schemas; removed with the app by `applications.delete`). `apps/discovery/src/store.ts` has a `RunPlace`: `{ tenant }` → database, `{ outDir }` → files (demo only). `packFor` and `appSites` in `apps/server/src/knowledge-source.ts`; `FileKnowledgeSource` filters by the local tenant's sites. Tests: `packages/persistence/test/store.test.ts` (discovery runs), `apps/server/test/pack-for.test.ts` (two apps, each only on its own site), `apps/server/test/server.test.ts` (off-site plan refused).
**Why:** Application information belongs to the customer and must not live in the repository or loose files; the database already held configs, stories, labels and knowledge, and the run was the last piece outside it (knowledge rebuilds, stories and resume all depended on `output/` files). The old lookup fell back to the app ID when the page origin didn't match, so a client could get one application's guide planned while on another application's pages, and file mode served every pack in `output/` to everyone. The extension is already locked to its tenant's sites; the server now enforces the same per application.
**Alternatives considered:** Object storage for run files with only an index in the database: more infrastructure for data of a few MB per run; JSONB in Postgres is enough now and keeps one backup/retention story. Keeping the app-ID fallback for "open the app first" re-plans: it was from before the extension was locked to tenant sites (it can no longer run off-site), and it is exactly the cross-application use we want to forbid.
**Why no alternative / why not build one:** n/a.
**Limits & follow-ups:** Runs are kept forever (no retention yet). The demo CRM still uses `output/` so tests and local development need no database. Tenant URLs stay in code too (`packages/shared/src/tenants.ts`), because the extension build needs them; everything else about an app is database-only. A guide whose app redirects to another host mid-flow (e.g. a separate login domain) will not re-plan there until that host is added to the app's URLs.

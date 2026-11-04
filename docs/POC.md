# POC — AI-Powered Digital Adoption Platform (working name: "Adap AI")

> Status: **Draft v0.2** · 2026-10-19 (open questions answered, see §15) · For refinement before any implementation starts.
> Companion docs: [DEV_NOTES.md](DEV_NOTES.md) (running implementation journal), [decisions/](decisions/) (one record per architectural decision), [schemas/](schemas/) (data model examples).

---

## 1. What we are building (one paragraph)

A browser extension that **learns an application by itself** and then **guides users through any process in it**.
Phase 1 ("Learn"): the extension walks the application — every frame, cross-origin iframe, shadow root — finds interactive elements, safely interacts with them, observes what happens, and writes a structured **Application Story**: pages, elements, transitions, and processes like "Create an Opportunity in Salesforce".
Phase 2 ("Guide"): a user opens the side panel and types what they want. The AI maps the request to a known process, builds a **dynamic workflow from the page the user is on right now**, and guides them step by step with on-screen highlights.
Phase 3 ("Improve"): every guided session is observed. Steps users skip without failing get demoted, alternative paths users discover get promoted, and selectors that break get repaired. Guidance gets better with use.

### Why this is different from existing DAPs
WalkMe, Whatfix, Pendo, Userlane, Apty all require a **human author** to record each walkthrough by hand, and walkthroughs break when the UI changes. Our bet:

| | Traditional DAP | This project |
|---|---|---|
| Content creation | Manual authoring per flow | Auto-discovered, AI-written stories (human review optional) |
| Flow shape | Fixed linear script | Dynamic plan from the user's *current* state |
| Breakage on UI change | Author re-records | Multi-signal fingerprint self-heals; learning loop repairs |
| Improvement | Manual analytics review | Automatic step-necessity + path scoring |

---

## 2. System overview

```
┌──────────────────────────── Browser (Chrome MV3 extension) ─────────────────────────────┐
│                                                                                          │
│  Side Panel (chat UI) ◄──────────►  Background Service Worker  ◄──────► Backend API      │
│                                      • Frame registry (frame tree)        (HTTPS)        │
│                                      • Message hub                                       │
│                                      • Explorer orchestrator                             │
│                                      • Guide session runner                              │
│                                          ▲      ▲      ▲                                 │
│                    ┌─────────────────────┘      │      └─────────────────────┐           │
│           Content agent (top frame)   Content agent (iframe A)   Content agent (iframe B,│
│           • Deep DOM scanner          • same code, own frame     cross-origin)           │
│           • Fingerprinter / matcher                                                      │
│           • Action executor                                                              │
│           • Mutation / event observer                                                    │
│           • Guidance overlay (in its own shadow root)                                    │
└──────────────────────────────────────────────────────────────────────────────────────────┘

┌──────────────────────────────── Backend (Node + TypeScript) ────────────────────────────┐
│  Story Store (Postgres + pgvector)   AI services (Claude)          Learning service      │
│  • Apps, PageStates, Elements        • Element labeling (batch)     • Event ingestion     │
│  • Transitions (state graph)         • Process synthesis            • Scoring (Bayesian)  │
│  • Processes (stories), Steps        • Intent → plan (runtime)      • Path mining         │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

Four engines, each independently testable:

1. **DOM Engine** — see everything, identify everything stably. (Pure library, no AI.)
2. **Explorer** — safely interact, observe transitions, build the state graph.
3. **Story Engine** — AI turns raw graph + elements into human-meaningful processes.
4. **Guide + Learning** — plan, overlay, detect progress, re-plan, score.

---

## 3. Hard problem #1 — Seeing the whole DOM

### 3.1 What makes it hard
| Obstacle | Why page JavaScript can't handle it | What an extension can do |
|---|---|---|
| Same-origin iframes | Fine (`contentDocument`) | Fine |
| **Cross-origin iframes** | Blocked by Same-Origin Policy | Inject a content script **into every frame** (`all_frames: true`). Each frame scans itself; the background stitches results together. |
| `about:blank` / `srcdoc` / sandboxed iframes | Inconsistent | `match_about_blank: true` + `match_origin_as_fallback: true` |
| **Open shadow roots** | `el.shadowRoot` | Same; recurse |
| **Closed shadow roots** | Invisible (`shadowRoot === null`) | `chrome.dom.openOrClosedShadowRoot(el)` — a Chrome API available only to content scripts. Fallback: hook `Element.prototype.attachShadow` at `document_start` in the MAIN world. |
| Slots / light-DOM projection | Visual order ≠ DOM order | Use `assignedNodes()` to compute visual order |
| Lazy / virtualized lists | Elements don't exist until scrolled | Explorer scrolls containers and rescans |
| Canvas-rendered UIs | No DOM at all | **Out of scope** for POC (would need vision models) |

### 3.2 Options considered
| Option | How | Pros | Cons | Verdict |
|---|---|---|---|---|
| **A. Content script per frame** | Recursive walker over `document` + shadow roots in each frame | No scary permissions, fast, works while user browses, same code for Explore and Guide | Synthetic events are `isTrusted=false`; must compute accessible names ourselves | **Primary** |
| B. Chrome DevTools Protocol via `chrome.debugger` | `DOMSnapshot.captureSnapshot`, `Accessibility.getFullAXTree`, auto-attach to out-of-process iframes | Browser-computed accessible names, trusted input events, pierces everything in one call | Yellow "is debugging this browser" bar, `debugger` permission hurts Web Store review and enterprise trust | **Optional, Explore mode only** |
| C. Headless Playwright on a server | Server-side crawler | Scales, unattended | Needs user credentials + SSO/MFA handling; big security/legal burden | **Later** (enterprise) |

**Decision:** A for everything, B as an opt-in "deep explore" accelerator. See `decisions/0002-dom-access-strategy.md`.

### 3.3 Stitching frames together
Each frame's content agent only knows its own DOM. To build one logical tree:
1. Background calls `chrome.webNavigation.getAllFrames(tabId)` to get `frameId`, `parentFrameId`, `url`.
2. The parent frame needs to know **which `<iframe>` element** is which child `frameId`. Handshake: parent posts a random nonce into `iframe.contentWindow.postMessage`; the child's agent reports `{nonce, myFrameId}` to the background. Now `iframe element ↔ frameId` is known.
3. Each element's **frame path** is recorded as a chain of iframe fingerprints (not frame IDs, which change per load).

---

## 4. Hard problem #2 — A selector that survives reloads

Salesforce Lightning is the canonical worst case: IDs like `input-347` change every load, classes are framework-generated, components are nested inside shadow roots and sometimes iframes. **No single selector is reliable.** So we store a **fingerprint** — many weak signals — and *match* instead of *query*.

### 4.1 Fingerprint contents
```jsonc
{
  "id": "el_9c1e…",                         // our ID (hash of the stable signals)
  "pageStateId": "ps_opportunity_new_modal",
  "semantic": {                              // filled by AI (§7)
    "label": "Opportunity Name",
    "role": "textbox",
    "kind": "input.text",
    "intent": "Name for the new opportunity",
    "group": "Opportunity Information",
    "required": true,
    "risk": "safe"                           // safe | mutating | destructive
  },
  "locators": [                              // ordered, each with a learned weight
    { "s": "testid",  "v": "[data-testid='opp-name']",                         "w": 0.95 },
    { "s": "aria",    "role": "textbox", "name": "Opportunity Name",           "w": 0.90 },
    { "s": "label",   "text": "Opportunity Name",                              "w": 0.85 },
    { "s": "attr",    "v": "input[name='Name']",                               "w": 0.80 },
    { "s": "css",     "v": "records-record-layout-item[field-label='Opportunity Name'] input", "w": 0.70 },
    { "s": "textpath","v": "dialog 'New Opportunity' > section 'Opportunity Information' > textbox", "w": 0.65 }
  ],
  "framePath":  [ { "iframe": { "title": "accessibility title", "srcPattern": "/lightning/*" } } ],
  "shadowPath": [ "one-record-action-flexipage", "records-record-layout-item", "lightning-input" ],
  "ancestry": [                              // up to the nearest landmark / dialog / form, stable attrs only
    { "tag": "lightning-input", "attrs": { "data-field": "Name" } },
    { "tag": "records-record-layout-section", "text": "Opportunity Information" },
    { "role": "dialog", "name": "New Opportunity" }
  ],
  "neighbors": {
    "prevText": "*Opportunity Name", "nextText": "Account Name",
    "prevInteractive": "el_51ab…",   "nextInteractive": "el_77de…"
  },
  "geometry": { "relX": 0.31, "relY": 0.22, "w": 320, "h": 32 },   // relative to dialog/viewport
  "stability": { "unstableAttrs": ["id", "aria-describedby"] }      // learned (see 4.3)
}
```

### 4.2 Matching at runtime (self-healing)
1. **Fast path:** try locators in weight order; accept the first that returns exactly one visible element whose role matches.
2. **Scored path:** if the fast path fails or is ambiguous, gather candidates of the same role in the expected frame/shadow scope and score each:
   `score = Σ wᵢ · simᵢ` across label text (fuzzy), accessible name, stable attributes, ancestry overlap, neighbor text, and geometry.
   Accept if `score ≥ threshold` **and** `best − secondBest ≥ margin` (guards against picking the wrong one of two similar buttons).
3. **AI fallback:** send a compact list of the top candidates plus the fingerprint to the model, ask it to choose or answer "not present". Rare, slow, logged.
4. Every outcome feeds back into locator weights (§9).

This is the same idea as research tools like *Similo* and *Healenium*, adapted to frames + shadow DOM.

### 4.3 Learning which attributes are unstable
During exploration, **load each page state twice** and diff the attributes of matched elements. Anything that changed (`id="input-347"` → `id="input-512"`) is marked unstable *for this app*. We also apply generic heuristics up front: reject values matching patterns like long digit runs, hex hashes, `ember123`, React `:r1:`, `input-\d+`, `aura-pos-…`.

---

## 5. Hard problem #3 — "Which page am I on?"

URLs are not enough. SPA routes change without reloads, the same URL can show a list or a modal, and record IDs differ per record.

**PageState identity = URL template + state landmarks.**
- **URL template:** normalize volatile parts. Salesforce `/lightning/r/Opportunity/006Ht00000A1b2cXYZ/view` becomes `/lightning/r/Opportunity/{recordId}/view` (15/18-char Salesforce IDs, UUIDs, numeric IDs, dates).
- **Landmarks:** visible dialog title, active tab, main heading, breadcrumb, form name.
- **Structural hash:** SimHash of the tag/role skeleton of the main region. Tolerates small differences, distinguishes different layouts.
- `pageStateId = hash(urlTemplate + sorted(landmarks))`; structural hash is the tie-breaker.

SPA navigation is detected with `chrome.webNavigation.onHistoryStateUpdated` plus a debounced `MutationObserver` "DOM settled" signal.

---

## 6. Hard problem #4 — Exploring without breaking anything

### 6.1 The danger
Clicking every button in a production CRM will **create, edit, delete records and send emails**. An autonomous crawler must be safe by design.

### 6.2 Safety model
| Risk class | Examples | Explorer behavior |
|---|---|---|
| `safe` | links, tabs, accordions, "New" (opens modal), dropdown open, search | Click freely |
| `input` | text fields, picklists, checkboxes | Fill with dummy values to reveal dependent fields; **never persisted** |
| `mutating` | Save, Submit, Create, Update, Convert | Allowed **only when the app instance is registered as a sandbox** (decided, Q3). The explorer refuses to start on an instance not marked as sandbox. |
| `destructive` | Delete, Remove, Send, Approve, Pay, Log out, Deactivate | **Never** clicked; recorded only |

Classification = keyword rules (multilingual list) **+** AI label (`semantic.risk`) **+** admin overrides. Always conservative: when unsure, treat as `mutating`.

### 6.3 Exploration algorithm (state graph)
```
frontier ← [current PageState]
while frontier not empty and budget left:
    state ← pick(frontier)            # prioritize unexplored, high-value (nav menus, "New" buttons)
    restore(state)                    # navigate by URL, or replay shortest known path
    elements ← deepScan()
    for action in candidateActions(elements) filtered by safety policy:
        before ← snapshot()
        perform(action)
        waitForSettle()               # network idle + DOM quiet
        after ← snapshot()
        diff ← compare(before, after) # navigated? dialog opened? fields revealed? toast?
        record Transition(state, action, resultState, diff)
        if resultState is new: frontier.push(resultState)
        undo(action)                  # back, Escape, Cancel — or restore(state)
```
The **before/after diff** is how we learn what an action *means* (e.g. "Clicking 'New' on Opportunities opens dialog 'New Opportunity' with 14 fields").

### 6.4 Three ways to learn, used together
| Mode | Coverage | Risk | Role |
|---|---|---|---|
| **Autonomous explore** (in the user's browser, using their existing session) | High | Controlled by safety model | Main learning engine |
| **Demonstration record** (admin performs a process once, we record it) | One process at a time, perfect accuracy | None | Fast bootstrap + ground truth to validate autonomous results |
| **Passive learning** (observe real users during normal use) | Grows over time | None | Fills gaps, discovers real-world paths |

Running inside the user's browser means **SSO, MFA, and permissions come for free**, and we only learn what that user is allowed to see.

---

## 7. The Application Story — data model

This answers your list (page identity, element semantics, reliable selector, DOM hierarchy, before/after, skipping).

```
Application ─┬─ PageState ── Element (fingerprint, §4)
             ├─ Transition  (PageState --Action on Element--> PageState, with diff)
             └─ Process (the "story") ── Step ── references Element + expected Transition
```

### 7.1 Process (story) and Step
```jsonc
{
  "id": "proc_create_opportunity",
  "title": "Create an Opportunity",
  "goal": "A new Opportunity record exists",
  "aliases": ["new deal", "add opportunity", "log a sale"],   // for intent matching
  "entryStates": ["ps_opportunities_list", "ps_account_record"],
  "successSignal": { "type": "toast", "text~": "Opportunity .* was created" },
  "steps": [
    { "id": "s1", "element": "el_nav_opportunities", "action": "click",
      "expect": { "state": "ps_opportunities_list" }, "order": "sequence" },
    { "id": "s2", "element": "el_btn_new", "action": "click",
      "expect": { "state": "ps_opportunity_new_modal" }, "order": "sequence", "after": ["s1"] },
    { "id": "s3", "element": "el_opp_name",  "action": "fill", "order": "group:form", "required": true,
      "skipIf": { "valueNonEmpty": true } },
    { "id": "s4", "element": "el_close_date","action": "fill", "order": "group:form", "required": true,
      "skipIf": { "valueNonEmpty": true } },
    { "id": "s5", "element": "el_stage",     "action": "select", "order": "group:form", "required": true,
      "revealsOrSets": ["el_probability"] },
    { "id": "s6", "element": "el_probability","action": "fill", "order": "group:form", "required": false,
      "skipIf": { "autoFilledBy": "s5" } },
    { "id": "s7", "element": "el_btn_save",  "action": "click", "order": "sequence", "after": ["group:form"],
      "expect": { "successSignal": true } }
  ],
  "scores": { "completionRate": 0.0, "medianSeconds": null, "samples": 0 }
}
```

### 7.2 Your question: "Do before & after need to be in order? Can we skip already-filled inputs?"
**Recommendation:** Steps are a **dependency graph**, not a strict list.
- `order: "sequence"` for steps that change state (navigate, open modal, Save). These must happen in order.
- `order: "group:<name>"` for form fields. **Any order inside the group.** The guide suggests the visual order but accepts whatever the user does.
- `after: [...]` for real dependencies (e.g. *State* depends on *Country*; Save after all required fields).
- **Skipping** is evaluated live before each step, using `skipIf`:
  - input already has a value (prefilled, default, or user filled it early) → skip, mark "satisfied";
  - value auto-set by another field (`autoFilledBy`) → skip;
  - optional field and user's goal doesn't mention it → collapse into "optional fields" hint;
  - user is already past the step (current state is later in the graph) → jump ahead.
- We still record **prev/next interactive elements** on each Element (§4.1) — useful for matching and for visual ordering, but **not** used to enforce order.

---

## 8. Guidance at runtime

```
User types "create an opportunity for Acme closing next month"
   │
   ├─1. Detect current PageState (§5)
   ├─2. Retrieve candidate Processes (embedding search over title + aliases + goal)
   ├─3. AI picks the process, extracts slots: { Account: "Acme", CloseDate: "+1 month" }
   ├─4. Path planning: shortest weighted path in the state graph from CURRENT state
   │       to one of the process's entryStates (deterministic Dijkstra; weights = 1/reliability)
   ├─5. Build Workflow = navigation path + process steps, pre-evaluating skipIf
   ├─6. Execute: for each step → find element (§4.2) in the right frame → overlay
   │       (highlight + tooltip, rendered in our own shadow root so page CSS can't break it)
   ├─7. Detect completion: listen for the expected event / transition / value change
   └─8. Deviation? user went elsewhere → re-detect state → re-plan from there (back to 4)
```
**Design principle:** the AI chooses *what* (intent, process, slot values); deterministic code decides *how* (pathfinding, matching, completion detection). This keeps runtime fast, cheap, and predictable. The model is called 1–2 times per request, not per step.

Future mode: **"Do it for me"** — same workflow, the extension performs the steps and pauses for confirmation before any `mutating` action.

---

## 9. Learning loop and scoring

### 9.1 What we record (privacy-safe)
Per guided step: `shown`, `elementFound(strategyUsed, score)`, `completed`, `skippedByUser`, `skippedAuto`, `timeOnStep`, `validationErrorAfter`, `deviationTo(stateId)`, and session `goalReached`.
**Never** recorded: typed values, record contents, page text beyond labels. Only "filled / empty" and field type.

### 9.2 Scores
All rates use a **Beta(α, β) posterior**, so a step seen 3 times isn't judged as confidently as one seen 3,000 times. Old evidence decays (half-life, e.g. 30 days) so UI changes are picked up.

| Score | Meaning | Used for |
|---|---|---|
| `locatorWeight[strategy]` | How often this locator found the right element | Ordering locators; triggering self-heal |
| `stepNecessity` | P(goal reached \| step skipped) — low means the step really is needed | Demoting optional steps to hints |
| `stepFriction` | Time + error rate on this step | Adding richer tips where users struggle |
| `pathScore` | Completion rate × speed for each path to a goal | Choosing between alternative routes |
| `processHealth` | End-to-end success rate | Alerting that a process broke (UI changed) |

### 9.3 Discovering alternative paths
When a user deviates **and still reaches the goal**, the sequence of states they went through is stored as a *candidate path*. After N independent confirmations it becomes a real alternative and competes on `pathScore`.

---

## 10. Where the AI is used

| Task | When | Latency need | Approach |
|---|---|---|---|
| Element labeling (meaning, intent, risk, group) | During explore | Low (batch) | One call **per page state** with a compact accessibility-style snapshot; JSON output against a strict schema; Message Batches API (≈50% cheaper) |
| Process synthesis (stories) | After explore | Low | Feed the state graph + labeled elements; model proposes processes; each is then **verified by replay** before publishing |
| Intent → process + slots | Runtime | High (< 2 s) | Small prompt over the top-k retrieved processes; streaming |
| Matching fallback | Runtime, rare | Medium | Top candidates + fingerprint → choose or "not present" |
| Analytics summaries ("why does step 4 fail?") | Admin dashboard | Low | Later |

**Models (cost-first, per your answer to Q6):**
| Task | Model | Why |
|---|---|---|
| Element labeling (bulk) | **Claude Haiku 5.5** (`claude-haiku-5-5`) | Simple classification at high volume; cheapest Claude model |
| Intent → process + slots (runtime) | **Claude Haiku 5.5** | Small prompt, needs speed; choosing from a short retrieved list is easy |
| Matching fallback (rare) | Claude Haiku 5.5 | Choosing one of a few candidates |
| Process synthesis (once per app) | **Claude Opus 5.5** (`claude-opus-5-5`) | Hardest reasoning, runs rarely, so cost is small; quality here drives everything downstream |

Rule: start every task on Haiku 5.5, and move a task to Opus 5.5 only if a measured evaluation shows Haiku isn't good enough. Model names live in one config file so switching is a one-line change.

**Rough cost estimate** (assumes 500 page states for an app, about 8K input + 2K output tokens each; runtime request about 3K in + 300 out; Batch API discount applied to crawl work):

| Work | Haiku 5.5 | Opus 5.5 |
|---|---|---|
| Label a whole app once (batch) | ≈ $0.45 | ≈ $18 |
| One user guidance request | ≈ $0.0005 | ≈ $0.02 |
| 10,000 guidance requests / month | ≈ $5 | ≈ $180 |

Prices from Anthropic's list price table (Oct 2026): Haiku 5.5 $0.10 / $0.50, Opus 5.5 $4 / $20 per million input / output tokens.

**Cost controls:** prompt caching on the stable system prompt + app context; Batch API (≈50% off) for all crawl-time work; the model is never called per DOM node; deterministic code does pathfinding, matching, and completion detection.

**Free options:**
- **Development:** an `LlmProvider` interface in `apps/server/src/ai/` lets us plug in a free local model (e.g. via Ollama) for offline development and tests. Claude stays the production provider. Local models are noticeably weaker at structured output, so they are not the default.
- **Embeddings:** free. For the POC, use Postgres full-text search plus a small local embedding model running on the server (stored in pgvector). No paid embeddings API needed.
- **On-device AI in the browser** (Chrome's built-in Prompt API, Edge's equivalent) is free but varies by browser, device, and rollout. Tracked as a future option for intent matching, not used in the POC.

**Security:** API keys live on the backend only, never in the extension. Page text sent to the model is minimized and scrubbed of values.
**Embeddings:** Anthropic does not provide an embeddings endpoint. Options are Voyage AI, or a local open model with pgvector. Decide in POC milestone 6.

---

## 11. Tech stack (proposed)

| Layer | Choice | Why | Alternatives and why not (for now) |
|---|---|---|---|
| Extension | **Chrome MV3, TypeScript, WXT** | WXT gives Vite builds, HMR, multi-browser output, typed manifest | Plasmo (heavier, slower updates), CRXJS (less complete), raw (lots of boilerplate) |
| Chat UI | **Chrome Side Panel API** + Preact | Stays open across page navigations, which is exactly "stays on the application" | Injected floating widget (fights page CSS, lost on navigation) — kept as fallback for Edge/Firefox |
| Overlay | Vanilla TS in a closed shadow root per frame | Isolated from page styles; tiny | React inside every frame — too heavy |
| Shared types | **zod** schemas in a shared package | One source of truth for extension ↔ server messages and the story model | Protobuf (overkill now) |
| Backend | **Node 22 + TypeScript + Fastify** | Same language as extension; shared schemas | Python/FastAPI — better ML libs, but we use hosted models; can add a Python analytics service later |
| Storage | **Postgres + pgvector**, Drizzle ORM | Relational + vectors in one DB; graph is small (≈10³–10⁴ nodes per app) | Neo4j (extra infra for little gain at this size), MongoDB (weak relations) |
| Jobs | BullMQ + Redis (after POC) | Crawl/labeling pipelines | — |
| Tests | Vitest, **Playwright with the extension loaded** | Real Chromium, real frames | Puppeteer (fine, Playwright has better tooling) |
| Monorepo | pnpm workspaces + Turborepo | Fast, simple | Nx (more setup) |

---

## 12. Security, privacy, compliance (must be designed in, not bolted on)
- **Least privilege:** host permissions are requested per application (`optional_host_permissions`), not `<all_urls>` by default.
- **No secrets or values leave the browser.** Field values are masked at capture.
- **Explorer safety model** (§6.2) with a hard kill switch and per-app allow/deny lists.
- **Strict org isolation (decided, Q7):** all data is scoped to one org. Every table has an `orgId`, and Postgres Row-Level Security enforces it even if application code has a bug. Locator weights, scores, embeddings, and caches are all per org. No cross-org templates, no cross-org learning, no shared prompt context. AI requests carry only one org's data. Deleting an org deletes all of its data.
- **Audit log** of everything the explorer clicked.
- Later: SOC 2, data residency, on-prem backend option for regulated customers.

---

## 13. Risks and unknowns
| Risk | Impact | Mitigation |
|---|---|---|
| Explorer triggers a real side effect | High | Safety model; default to sandbox orgs; destructive never clicked |
| Synthetic events ignored by some frameworks | Medium | Native value setters + full event sequence; CDP trusted input as fallback |
| State explosion (infinite lists, many records) | Medium | URL templating, record-ID normalization, per-template caps, budget |
| AI mislabels an element | Medium | Verification by replay; confidence scores; admin review queue |
| Canvas / heavy virtualization apps | Low for CRM targets | Out of scope; flag in docs |
| Chrome Web Store review of broad permissions | Medium | Optional permissions; `debugger` only in a separate "admin" build |

---

## 14. POC scope and milestones

**POC target:** one real app (**Salesforce Developer Edition**, free sandbox) plus a local **"Gauntlet" fixture app** that contains every hard case (nested + cross-origin iframes, open + closed shadow roots, dynamic IDs, SPA routing, modals, dependent picklists).

**POC success = one sentence:** *A user on any Salesforce page types "create an opportunity", and the extension correctly guides them to a saved Opportunity using a story it learned without anyone authoring it.*

| # | Milestone | Proves | Exit criteria |
|---|---|---|---|
| M0 | Repo, tooling, Gauntlet fixture app | Foundation | `pnpm dev` loads extension; Gauntlet served on 2 origins |
| M1 | Deep DOM scanner | We can see everything | Lists 100% of interactive elements in Gauntlet across all frames/shadow roots; debug overlay draws boxes |
| M2 | Fingerprint + matcher | Stable identity | ≥ 95% re-find after reload on Gauntlet and Salesforce; 0 wrong matches |
| M3 | PageState identity | We know where we are | Same state recognized across records; different modals distinguished |
| M4 | Demonstration recorder | First story fast | Record "Create Opportunity" once → valid Process JSON |
| M5 | Safe explorer | Autonomous learning | Builds state graph of Salesforce Sales app with zero mutating clicks |
| M6 | AI labeling + process synthesis | Auto-written stories | ≥ 80% of synthesized processes validated by replay; matches M4 recording |
| M7 | Side panel + planner + overlay | End-to-end guidance | The success sentence above works from 3 different starting pages |
| M8 | Telemetry + scoring v1 | Learning loop | Pre-filled field auto-skipped; a repeatedly skipped optional step gets demoted |

---

## 15. Decisions (answered 2026-10-19)

| # | Question | Decision | Impact on design |
|---|---|---|---|
| 1 | Browsers | **Chrome and Edge** | Both are Chromium, one build. Side Panel API works in both. Firefox/Safari out of scope. |
| 2 | First target app | **Salesforce** | POC targets a Salesforce Developer Edition org plus the Gauntlet fixture. |
| 3 | Crawl environment | **Sandbox only** | Explorer runs only on instances registered as sandbox, so mutating clicks (Save, Create) are allowed there. Production users only get guidance, never exploration. Passive learning still runs in production (read-only observation). |
| 4 | Story review | **Admin approves** | Add a review queue: synthesized processes are `draft` until an admin publishes them. Admin can edit titles, steps, and risk labels. |
| 5 | Guide vs "do it for me" | **Guide only for now** | No action execution in the Guide runtime. The workflow format already supports execution, so the upgrade is additive. |
| 6 | AI provider | **Claude, cheapest that works** | Haiku 5.5 by default, Opus 5.5 only for process synthesis; free local models for dev; free embeddings. See §10. |
| 7 | Cross-org sharing | **No. Org data stays in its org.** | Strict isolation with Row-Level Security. See §12. |

**Consequence of 3 + 7:** a story learned in a customer's sandbox is published to *that same customer's* production users. Sandbox and production are two instances of one org, linked by the admin.

**New open question:** Salesforce sandboxes can differ from production (fields or layouts added later). Plan: the guide's self-healing matcher plus passive learning in production detect drift, and the admin is alerted when `processHealth` drops.

---

## 16. Name suggestions
"Adap AI" reads like a typo of *adapt*. Ideas that say *guide + map*:

| Name | Idea | Note |
|---|---|---|
| **Waymark** | Trail markers that guide hikers along a route | Recommended: short, maps to "steps on a path" |
| Pathlight | Lights the path through the app | Friendly, clear |
| Cartograph | It maps the application first | Speaks to the auto-discovery differentiator |
| Trailwise | Knows the trail, gets wiser with use | Hints at the learning loop |
| Stepwise | Step-by-step guidance | Common word, harder to trademark |

Check trademark and domain availability before committing. The folder can stay "Adap AI" until then.

---

## 17. File structure
See [../README.md](../README.md) for the annotated tree. Each folder also has a short README describing its responsibility.

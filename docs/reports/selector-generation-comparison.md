# Element selector generation: before vs. after the Studio picker spec

Date: 2026-10-28 · Spec: [docs/specs/ELEMENT_SELECTOR_GENERATION.md](../specs/ELEMENT_SELECTOR_GENERATION.md) · Code: `packages/dom-engine/src/picker/`

## 1. Summary

The Studio picker algorithm is now implemented as specified and is the **primary selector** for every element the discovery engine inventories. It covers target choice, the five-step climb, two-stage simplification, CSS/XPath/jQuery writing, shadow-host selectors and iframe paths. All eight worked examples in spec section 11 are reproduced exactly by unit tests.

Headline results on the demo app (74 elements, real Chromium, page reloaded to check stability):

| | Before (old `css-path`) | After: spec as written | After: spec + dynamic-value filter (opt-in) |
|---|---|---|---|
| Unique and points at the right element | 100% | 100% | 100% |
| Broke after a page reload | 0 of 66 | **2 of 73** | 0 of 73 |
| Average selector length | 30 chars | 19 chars | 19 chars |
| Selectors that depend on position (`nth-…`) | **59%** | 4% | 4% |
| Generation time per page scan | not measured | ≈ 5 ms | ≈ 5 ms |

What this means:
- The spec's selectors are **shorter and far less position-dependent**, so they survive layout changes better than our old structural paths.
- Followed literally, the spec **anchors on random IDs** when an app generates them, because its default attribute order starts with `id` and it has no dynamic-value filter. On the demo app, "Opportunity Name" became `input[id="input-8346"]`, which breaks on every reload. Our opt-in filter fixes this. Section 6 recommends enabling it.
- **Not yet measured on the CRM test org:** the saved login expired before the comparison crawl could run (section 5.3).

## 2. How selection worked before this change

Before this change, the analyzer (`packages/dom-engine/src/selectors.ts`) produced **several independent candidates** per element, validated each one, and ranked them.

| Candidate | How it was built |
|---|---|
| `test-id` | `[data-testid="…"]` (also `data-test`, `data-qa`, `data-cy`) when the value didn't look generated |
| `id` | `[id="…"]` when the ID didn't look generated |
| `name` | `tag[name="…"]` |
| `aria-label` | `tag[aria-label="…"]` |
| `role-name` | Role + accessible name, e.g. `{role: "button", name: "Save"}` |
| `css-path` | A structural path climbing from the element: each step is `tag`, plus `[name]` if present, plus `:nth-of-type(n)` when siblings share the tag. It stops at the first ancestor with a stable test ID or ID. |

Key properties of the old approach:
- **A dynamic-value filter on everything.** Values like `input-4821`, `ember123`, React `:r1:` IDs, hashes and UUIDs were never used.
- **No simplification.** `css-path` was as long as the climb, e.g. `body > main > table > tbody > tr:nth-of-type(2) > td:nth-of-type(1) > a`.
- **Shadow DOM.** Host selectors were structural paths such as `body > header > crm-theme-toggle`, validated inside each shadow root.
- **iframes.** The frame chain stored URL template, name and title, but no selector for the `<iframe>` element.
- **Formats.** CSS-like strings only. No XPath or jQuery output.
- **Ranking.** test-id, id, name, aria-label, role-name, css-path, with unique and correct candidates first.
- **Validation.** Every candidate recorded its match count, whether it hit the right element, and whether it still worked after a reload.

## 3. What was implemented, section by section

| Spec section | Implementation | Status |
|---|---|---|
| 2 Inputs: search root, format, attribute priority list (default `id, class, href, src`; `[]` = natural order) | `generatePickerSelectors(el, opts)` in `picker/generate.ts`; per-app `selectorAttributePriority` in the discovery config | As specified |
| 3 Pattern / path / relationship / global and local uniqueness | `Pattern` type in `picker/pattern.ts`; `isUnique(…, "global" \| "local")` | As specified |
| 4 Target choice: deepest event-path element, input-only mode, slots, genuine clicks only, related-element moves | `pickTarget`, `adjustTarget`, `resolveSlot`, `relatedElement` in `picker/target.ts` | As specified. Library only: there is no Studio picker UI yet. |
| 5.1 Per-element decision order (attributes global → tag global → attributes local → tag local → position) | `climb()` | As specified |
| 5.2 Attribute pattern: priority order, then natural order; presence-only for line breaks or ≥ 500 chars; class split; stop at first unique; discard if never unique | `attributePattern()` | As specified, with one interpretation (see 4.5) |
| 5.3 Tag pattern / 5.4 position pattern (`> :nth-child(n)`, none under a document or shadow root) | `climb()` | As specified |
| 5.5 Text patterns (XPath) and descendant predicate (XPath, picked element only, skip paths with nth-child) | `textPattern()`, `descendantPattern()` | As specified, with a cap of 20 descendants (see 4.6) |
| 6.1 Remove redundant ancestors (position-last first, inside-out, then first and last again) | `simplify()` | As specified |
| 6.2 Per-pattern simplification: texts → strip values → remove attributes → `>` to descendant → descendant predicates → nth-child to nth-of-type → classes (sort, drop longest, tag replacement when > 2 remain) | `simplifyPattern()` | As specified. Each pass stops at its first failure. |
| 6 One-second trial limit | `QueryEngine` times every query; a slow trial counts as a failure | As specified |
| 7.1 CSS writing, escape set, `[class~=…]` for invalid identifiers | `writeCss()`, `cssEscape()` | As specified, plus attribute-name escaping (4.7) |
| 7.2 XPath writing | `writeXpath()` | As specified, plus quote-safe literals (4.8) |
| 7.3 / 8.2 jQuery: text lines only, parent-scoped, empty if never unique | `generateJquery()` | As specified |
| 8.3 XPath empty inside shadow DOM | `generatePath()` | As specified |
| 9.1 Selector relative to nearest shadow root; host selectors generated where each host lives; document-based trials mean no simplification inside shadow DOM | `generatePickerSelectors()` | As specified by default; opt-in alternative (4.1) |
| 9.2 iframe chain as selectors of the `<iframe>` elements, outermost first | `FrameHop.selector`, filled by `framePathOf()` in `apps/discovery/src/browser.ts` | As specified |
| 10 Outputs: CSS (identifying), XPath, jQuery, host selectors, iframe path | Stored as `picker-css` (rank 1), `picker-xpath`, `picker-jquery` candidates plus `shadowHostPath` and `framePath` | As specified. The custom-script template is not produced (nothing consumes it yet). |
| 11 Worked examples | `packages/dom-engine/test/picker.test.ts`: all 8 reproduce exactly | Verified |

## 4. Decisions and deviations (please confirm)

These were open decisions. Each was implemented under the stated assumption and is a **reversible switch**.

1. **Shadow DOM search root: spec behaviour kept as default.** The spec judges uniqueness against the page document, which can't see into shadow roots. So for shadow-DOM elements, global tests never pass and nothing is simplified (spec 9.1). That is implemented as written. Opt-in `shadowSearchRoot: "shadow-root"` judges uniqueness inside the element's own shadow root instead, which allows simplification. Example: "Stage" becomes `select` instead of `select[id="stage"]`.
2. **Dynamic values: not filtered by default, matching the spec.** Opt-in `excludeDynamicSelectorValues: true` skips attribute values and class names that look generated. **Recommended on** (section 6).
3. **Other candidates kept as ranked fallbacks.** The spec stores only the CSS selector. We still store and validate `test-id`, `id`, `name`, `aria-label` and `role-name` after the spec's selectors. The old `css-path` is no longer generated, since the spec's CSS replaces it; the enum value remains so older runs still load. The fallbacks are why the demo scenarios still pass when the spec's selector breaks on reload.
4. **Target selection is a library for now.** Discovery scans enumerate elements directly, so section 4 is ready for the Studio picker but not exercised by scans.
5. **The `class` attribute is always split.** Even when it contains line breaks, common in templated HTML, it is split into class names instead of becoming presence-only `[class]`. Presence-only applies to `class` only at ≥ 500 characters. The spec lists both rules without saying which wins.
6. **XPath descendant test capped at 20 descendants**, and not nested (a descendant's own selector doesn't run the descendant test again). The spec sets no limit, and an uncapped version would be very slow on CRM-sized DOMs.
7. **Attribute names are escaped too** (the spec mentions values and class names only). This prevents invalid CSS for names like Vue's `:class`.
8. **XPath literals pick a safe quote style**, or `concat()` when a value contains both quote types. XPath 1.0 has no escape syntax.
9. **How stored selectors are executed** is outside the spec ("does not describe how a stored selector is later used"). We found that Playwright's CSS engine **looks inside open shadow roots**, while the spec's uniqueness test does not. The demo "Account" field got the spec selector `select`, which is unique in the light DOM, and Playwright matched a second `<select>` inside the Stage component. The executor now resolves elements in the page with the spec's own semantics (document query plus shadow-host chain) and acts on that exact element.
10. **No whole-selector re-test during generation**, as in spec 6.3. Our separate validation (match count, right element, reload stability) is recorded alongside, and never changes the selector.

## 5. Comparison

### 5.1 Rule by rule

| Aspect | Before | After (spec) |
|---|---|---|
| Primary selector | Ranked among six independent candidates | The spec's CSS selector (rank 1) |
| Attribute choice | Fixed set (test IDs, id, name, aria-label) | Per-app priority list, then every attribute in natural order |
| Dynamic values | Always filtered | Not filtered (spec); opt-in filter |
| Structure | Full climb to an anchor, positional `nth-of-type` at every ambiguous step | Climb stops at the first globally unique ancestor; local attributes or tags before position |
| Simplification | None | Drops redundant ancestors, strips values, relaxes `>`, prefers `nth-of-type`, shrinks class lists |
| Value stripping | Never | Yes, e.g. `button[data-testid]` when only one button has that attribute |
| Shadow DOM | Host path structural; element selector simplified implicitly by anchors | Hosts generated by the spec in their own root; element selector not simplified (spec 9.1) |
| iframes | URL/name/title only | Also the `<iframe>` element's selector |
| Formats | CSS only | CSS, XPath (empty in shadow DOM), jQuery (text-only) |
| Generation cost | Few queries per element | Many trial queries, memoised per scan; ≈ 5 ms per demo page |

### 5.2 Measured on the demo app

Four runs of the same app, all scenarios passing in each.

| Variant | Strategy | Unique and correct | Broke on reload | Avg length | Uses position |
|---|---|---|---|---|---|
| Before | `css-path` | 66/66 | 0/66 | 30 | 59% |
| Spec as written | `picker-css` | 74/74 | **2/73** | 19 | 4% |
| | `picker-xpath` | 66/66 (8 empty: shadow DOM) | 2/65 | 29 | 0% |
| | `picker-jquery` | 62/62 (12 empty: no unique text) | 0/61 | 27 | 0% |
| Spec + dynamic filter | `picker-css` | 74/74 | 0/73 | 19 | 4% |
| Spec + shadow-root search | `picker-css` | 74/74 | 2/73 | 18 | 4% |
| Spec + both opt-ins | `picker-css` | 74/74 | 0/73 | 17 | 4% |

The two reload breaks are "Opportunity Name" and "Close Date", whose IDs are randomised on every load.

### 5.3 CRM

**Before** (crawl of 2026-10-28 08:23, old generator, 928 elements on 7 pages):

| Strategy | Unique and correct | Broke on reload | Avg length |
|---|---|---|---|
| `css-path` | 676/928 (73%) | 129 of 608 checked (21%) | 305 chars |
| `role-name` | 699/889 (79%) | 109 of 594 checked (18%) | 40 chars |
| All candidates | 852 of 928 elements had a usable, reload-stable rank-1 selector | | |

**After: not measured.** Both comparison crawls stopped at the login check because the saved session had expired. They stopped before touching the org. To produce the numbers, with no records created:

```bash
pnpm app:login --tenant <id> --app <appId>
npx tsx apps/discovery/src/cli/discover.ts --tenant <id> --app <appId> --provider deterministic --skip-scenarios --out output-compare/sf-spec
npx tsx apps/discovery/src/cli/discover.ts --tenant <id> --app <appId> --provider deterministic --skip-scenarios --selector-exclude-dynamic --selector-shadow-root --out output-compare/sf-optin
```

What to expect, from the spec's rules and the earlier CRM data:
- CRM uses native shadow DOM almost everywhere, so most elements get **no simplification** under spec 9.1. Their selectors will be full local climbs inside each component.
- CRM generates IDs like `input-347`, so with the default priority list many selectors will anchor on them. Expect substantial reload breakage unless the dynamic filter is on.
- Generation cost per page is unknown at the CRM test org scale (900+ elements). The scan notes now record it.

### 5.4 Same elements, before and after (demo)

| Element | Before (`css-path`) | After (spec) | After (spec + both opt-ins) |
|---|---|---|---|
| Opportunity Name | `form[id="opp-form"] > div:nth-of-type(2) > input[name="opportunityName"]` | `input[id="input-2742"]` (**breaks on reload**) | `input[name="opportunityName"]` |
| Account (select) | `select[id="acct"]` | `select` (unique only because the other select is in shadow DOM) | `select` |
| Stage (in shadow DOM) | host `form[id="opp-form"] > div:nth-of-type(5) > crm-stage-picker[name="stage"]` ›› `select[id="stage"]` | host `crm-stage-picker` ›› `select[id="stage"]` | host `crm-stage-picker` ›› `select` |
| Save | `form[id="opp-form"] > div:nth-of-type(8) > button` | `button[type="submit"]` | same |
| Delete account | `button[data-testid="delete-account"]` | `button.danger` (class beats the test ID in the default priority) | same |
| Nav link "Accounts" | `body > nav > a:nth-of-type(2)` | `a[href="\/accounts"]` | same |
| Accounts table "Globex" | `body > main > table > tbody > tr:nth-of-type(2) > td:nth-of-type(1) > a` | `a[href="\/accounts\/2"]` | same |
| Contact support (cross-origin iframe) | `body > button`; iframe path had no selector | `button[type="button"]`; iframe path `["iframe"]` | same |
| Toggle dark theme (closed shadow root) | host `body > header > crm-theme-toggle` ›› `button` | host `crm-theme-toggle` ›› `button[type="button"]` | host `crm-theme-toggle` ›› `button` |

## 6. Risks found, and recommendations

| Finding | Why it matters | Recommendation |
|---|---|---|
| Spec anchors on random IDs (default priority starts with `id`, no filter) | Breaks on reload for apps like CRM and the demo | **Enable `excludeDynamicSelectorValues` per app**, or add an equivalent rule to the spec |
| Short selectors depend on what is absent at pick time (`select`, `button.danger`, `:nth-of-type(3)`) | A second matching element added later silently changes what the selector finds | Keep the semantic fallbacks and the reload/self-healing checks; consider requiring a minimum anchor |
| Value stripping (`button[data-testid]`, `button[id]`) | Loses the meaningful value; any second element with that attribute breaks it | Consider exempting test-ID attributes from stripping |
| Default priority ignores `data-testid` (`button.danger` was chosen) | Developer-provided test hooks are the most stable signal | Per-app priority list, e.g. `["data-testid", "name", "aria-label", "id", "class", "href", "src"]` |
| No simplification inside shadow DOM (spec 9.1) | Long, layout-sensitive selectors inside every the CRM UI component | Evaluate `shadowSearchRoot: "shadow-root"` on the CRM test org once the crawl can run |
| Uniqueness defined without piercing shadow DOM; Playwright pierces | The same string means different things to different engines | Already handled: the executor resolves with spec semantics (4.9) |
| jQuery on `<select>` joins all option text into one "line" | Selectors like `select:contains("-- Select --ProspectingQualification…")` are long and data-dependent | Acceptable for an alternate format; don't rank it above CSS |

## 7. How to verify

```bash
pnpm test                       # 73 unit tests, including the 8 spec examples (packages/dom-engine/test/picker.test.ts)
pnpm test:e2e                   # demo pipeline with spec selectors (6 tests)
pnpm discover                   # demo run; rank-1 selector of every element is picker-css
pnpm discover --selector-exclude-dynamic --selector-shadow-root   # opt-in variant
pnpm viewer                     # Elements & selectors tab shows all candidates with uniqueness and reload results
```

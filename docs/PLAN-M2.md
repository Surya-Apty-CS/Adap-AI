# Milestone 2 plan: from story to guidance

**Goal:** a browser extension on top of the client's app. The user asks "how do I create / edit my opportunity?" from any page and gets three things:
1. **Explanation:** what the thing is, or what their issue means (for example, what an opportunity is).
2. **Written steps:** numbered, starting from the page the user is on now.
3. **Guide me:** a button that starts on-screen balloons, which lead the user step by step until the task is done, re-planning when they wander off.

## Architecture

```
 Discovery (M1)                Knowledge pack                    Answer server              Extension (MV3)
 Playwright run  ──build──►  knowledge.json per app  ──load──►  /api/ask  /api/plan  ◄──►  side panel (chat, 3-part answer)
 + catalog (human text)       pages · nav graph ·                intent → process          background (guide session,
                              processes · glossary               planner (from current      re-plans on navigation)
                                                                 page) · optional Claude    content script in every frame
                                                                                            (find element, balloon,
                                                                                             detect step completion)
```

| Piece | Where | What it does |
|---|---|---|
| Knowledge pack schema | `packages/shared/src/knowledge.ts` | The structured story: page graph, process guides with user-facing step text, element references (validated selectors), glossary, evidence |
| Knowledge builder | `apps/discovery/src/knowledge.ts`, `pnpm knowledge` | Run + story + human catalog → `knowledge.json` |
| Guide core | `packages/guide-core` | Intent matching, path planning from the current page, step text, the three-part answer. Pure TypeScript, unit-tested |
| Answer server | `apps/server` | `/api/ask`, `/api/plan`. Holds the Claude key; works without one (deterministic) |
| Extension | `apps/extension` | Side panel UI, background session, content script with balloons. Chrome and Edge, MV3 |

## Phases

| # | Deliverable | Status |
|---|---|---|
| 2.1 | Knowledge pack schema + builder; demo app gains "edit opportunity" and an edit scenario | Done |
| 2.2 | Guide core: intent match, planner from any page, three-part answer | Done |
| 2.3 | Answer server (deterministic + optional Claude Haiku 5.5) | Done |
| 2.4 | Extension: side panel, background guide session, balloons, completion detection, re-plan on navigation | Done |
| 2.5 | End-to-end test with the extension loaded in Chromium on the demo app | Done |
| 2.6 | CRM: create + edit scenarios, catalog, knowledge pack, manual test in your Chrome | Config and draft catalog ready; needs your `pnpm app:login --tenant <id> --app <appId>`, then `pnpm discover --tenant <id> --app <appId>` |
| 2.7 | Learning loop: record skipped / repeated steps, re-rank paths | Later |

## What I need from you

| # | Item | Why | Blocking? |
|---|---|---|---|
| 1 | **Your process list:** the 5–10 tasks your users ask about most (beyond create/edit opportunity) | Each needs an approved scenario so its steps are observed, not guessed | Only for coverage beyond create/edit |
| 2 | **Business text:** your definitions (what an opportunity, stage or account means *in your company*), field rules, tips | Explanations should match your process, not generic CRM docs. I've drafted generic text marked "draft" | No; draft text works until replaced |
| 3 | **`pnpm app:login --tenant <id> --app <appId>`** again (the session expired) | Discovery must observe the edit flow in your org | Blocks 2.6 |
| 4 | **Permission to edit a test record** in the dev org during discovery | The edit scenario changes one field on an "Adap Test Opportunity" record | Blocks 2.6 |
| 5 | **Anthropic API key** (optional) | Better intent matching and natural explanations; without it, answers come from the catalog | No |
| 6 | **Install and try the extension** in Chrome/Edge (load unpacked, steps in README) | Real-user check: balloon placement, wording, speed | For sign-off |
| 7 | **Name** (Waymark or other) | Extension title and icon | No |

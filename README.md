# Adap AI (working name — see docs/POC.md §16 for alternatives)

AI-powered Digital Adoption Platform: a browser extension that learns an application on its own, writes a structured "story" of its processes, and guides users through any of them from wherever they are.

**Start here:** [docs/POC.md](docs/POC.md) · Journal: [docs/DEV_NOTES.md](docs/DEV_NOTES.md) · Decisions: [docs/decisions/](docs/decisions/)

Status: **Milestone 1 implemented**: discovery and story generation against the demo CRM.

## Quick start (Milestone 1)
```bash
pnpm install
pnpm --filter @adap/discovery exec playwright install chromium   # once
pnpm discover          # starts the demo CRM in-process, discovers, observes, writes output/app_demo-crm/latest/
pnpm viewer            # developer view at http://localhost:4400
pnpm demo              # (optional) run the demo CRM yourself at http://localhost:4310
pnpm test              # unit tests
pnpm test:e2e          # end-to-end test with real Chromium
pnpm typecheck
```

### Try the guide (Milestone 2, demo app)
```bash
pnpm demo              # terminal 1: demo CRM at http://localhost:4310
pnpm discover          # once: learns the app and writes output/app_demo-crm/latest/knowledge.json
pnpm server            # terminal 2: answer server at http://localhost:4500
pnpm ext:build         # "local" tenant (localhost); then chrome://extensions → Developer mode → Load unpacked → apps/extension/dist
```
Open http://localhost:4500 to check the answer server (it lists the apps and guides it has loaded). After pulling code changes, restart `pnpm demo`: `pnpm discover` reuses a demo app that's already running.

Open http://localhost:4310, click the extension icon to open the side panel, and ask *"How do I create an opportunity?"* or *"How do I edit my opportunity?"*, then press **Guide me**. Edit catalog text in `apps/discovery/src/demo.config.ts` and run `pnpm knowledge` to refresh the pack without re-crawling.

### Customer applications (configs live in the database)
Application information (URL, login pattern, crawl scope, approved scenarios, the customer's document content) is stored per tenant in Postgres, **never in this repository**. Only the built-in demo config is code.
```bash
pnpm db create-tenant <tenant> "<name>"
pnpm db create-key <tenant>                                   # API key for the extension (shown once)
pnpm db app-config set <tenant> --file tenant-data/<tenant>/<app>.config.json   # local file, git-ignored
pnpm db app-config get <tenant> <appId> --out tenant-data/<tenant>/<app>.config.json  # edit, then set again
pnpm app:login --tenant <tenant> --app <appId>                # visible browser: log in yourself, press Enter
pnpm discover  --tenant <tenant> --app <appId> [--resume] [--wait-login 20]   # --resume continues after a sandbox logout; --wait-login pauses for you to log in
pnpm knowledge --tenant <tenant> --app <appId> [--content-only]
pnpm ext:build --tenant <tenant>                              # extension works only on that tenant's app URLs (packages/shared/src/tenants.ts)
pnpm db tenants sync [<tenant>]                               # copy the tenant config in code to the database (overwrites each app's name, origin, environment)
```
The config schema is `DiscoveryConfig` in `packages/shared/src/app-config.ts`. Keep local copies of tenant files in `tenant-data/` (git-ignored).

Everything discovery learns about a tenant application is stored in the database, never in code or files: the run (pages, elements, selectors, interactions, observations), its story, validation report and knowledge pack (`discovery_runs`), knowledge versions, stories and labels. `pnpm viewer --tenant <tenant> --app <appId>` reads it from there; page digests for story writing are working files written on demand (`pnpm stories digest`, or `pnpm discover --digest`). Only the built-in demo CRM writes to `output/`. The answer server uses an application's knowledge only on that application's own sites (its origin and the URLs in `packages/shared/src/tenants.ts`): never on another application's pages, even when a client names the app.

Selector generation follows the Studio picker spec (docs/specs/ELEMENT_SELECTOR_GENERATION.md). Opt-ins for comparison: `--selector-exclude-dynamic`, `--selector-shadow-root`. Use `--skip-scenarios` for a crawl that creates no records. Report: docs/reports/selector-generation-comparison.md.

Records created by approved scenarios are listed at the end of the run for manual cleanup.
Optional AI suggestions: `export ANTHROPIC_API_KEY=…` before `pnpm discover` (model override: `ADAP_LLM_MODEL=claude-haiku-5-5`). `pnpm discover --provider deterministic` skips AI, and `--headed` shows the browser.

```
Adap AI/
├── README.md                     ← you are here
├── docs/
│   ├── POC.md                    ← what, how, why; milestones; open questions
│   ├── DEV_NOTES.md              ← running journal: what was built, how, why, alternatives
│   ├── decisions/                ← one Architecture Decision Record per major choice
│   └── schemas/                  ← example JSON for the story model
├── apps/
│   ├── extension/                ← Chrome MV3 extension (WXT + TypeScript)
│   │   └── src/
│   │       ├── background/       ← service worker: frame registry, message hub, explorer, guide runner
│   │       ├── content/          ← per-frame agent: scan, fingerprint, act, observe, overlay
│   │       ├── main-world/       ← document_start shim for closed shadow roots (fallback)
│   │       ├── sidepanel/        ← chat UI (Chrome Side Panel)
│   │       └── options/          ← per-app settings, safety policy, kill switch
│       └── src/
│           ├── api/              ← HTTP routes
│           ├── ai/               ← Claude prompts + calls (labeling, synthesis, planning)
│           ├── graph/            ← state graph + path planning
│           ├── learning/         ← telemetry → scores → better guidance
│           └── db/               ← Postgres + pgvector schema/migrations
├── packages/
│   ├── shared/                   ← zod schemas + types shared by extension and server
│   ├── dom-engine/               ← deep traversal, fingerprinting, matching, page identity
│   └── guide-ui/                 ← overlay components (highlight, tooltip, beacon)
├── fixtures/
│   ├── demo-crm/                 ← M1 demo app (dynamic IDs, shadow DOM, cross-origin iframe, validation)
│   └── gauntlet/                 ← (later) exhaustive DOM edge cases
├── tests/
│   └── e2e/                      ← Playwright with the extension loaded
└── tools/                        ← dev scripts
```

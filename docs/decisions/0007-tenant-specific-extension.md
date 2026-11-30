# ADR 0007: The extension is built per tenant and works only on that tenant's applications
- **Status:** accepted
- **Date:** 2026-11-30

## Context
The extension's button opened the side panel on any website, and a build could combine several tenants' hosts. The
product owner asked for the extension to be tenant-specific: only the application URLs configured for the tenant may
use it, and even clicking the toolbar icon must do nothing elsewhere. There is no admin dashboard yet, so the
configuration should live in the codebase, and also in the database, because a dashboard (ours or a linked one) may
later provide it. This replaces the earlier rule that application URLs never enter the repository (tenant names and
their application URLs now do; everything else about an application still lives only in the database).

## Decision
- **Config in code:** `packages/shared/src/tenants.ts` lists the tenants, their applications (id, name, environment)
  and the URLs each runs on. Plain data, so the extension can import it without the validation library.
- **One tenant per build:** `pnpm ext:build --tenant <id>` (default `local`, localhost, for development and tests). The
  allowed sites are the config's URLs plus that tenant's application origins in the database (when it can be read),
  reduced to scheme + host (ports ignored; `*.` covers subdomains).
- **Locked to those sites:**
  - The manifest's host permissions and content-script matches list only them, so nothing runs on other pages.
  - The manifest has no global side panel.
  - The background disables the toolbar button and the side panel for every tab, then enables both per tab when its URL is allowed, following navigation and tab switches.
  - Side-panel requests about any other tab are refused.
- **Database:** `pnpm db tenants sync [id]` writes the config's tenants and applications to the database
  (`tenants`, `applications`; origin = the first URL).

## Alternatives
- *Database only (the earlier rule):* no way to configure without a dashboard or a CLI that edits rows; the owner
  wants the URLs visible and editable in the code for now.
- *A git-ignored config file:* keeps URLs out of git but is easy to lose and differs per machine; the owner chose a
  committed file.
- *One build for all tenants, gating at runtime by the server's answer:* the extension would still be injected into
  every listed host and its button clickable while it asks; a per-tenant build blocks it in the manifest itself.
- *`declarativeContent` rules for the button:* enables/disables the button by URL without code, but the side panel
  still needs per-tab options; one listener handles both.

## Consequences
The side panel is per tab now (no global panel): opening it on one tab doesn't show it on another, which needs its
own click; a tab's panel comes back when the user returns to it. That is what keeps it off non-tenant tabs.
`pnpm db tenants sync` overwrites each listed application's name, origin and environment in the database.
Every customer gets its own extension build. A new application URL means editing the config, rebuilding, and
re-syncing the database. The extension's e2e tests build the `local` tenant. When a dashboard arrives, it becomes the
source and the code config a seed.

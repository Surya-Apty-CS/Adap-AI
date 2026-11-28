# Adap Guide extension (Chrome / Edge, Manifest V3)

Stays on top of the client's application. The side panel answers "how do I…?" in three parts (explanation, written steps from the current page, **Guide me**). Guide me shows balloons on the page until the task is done.

| File | Role |
|---|---|
| `src/manifest.json` | Permissions: side panel, storage, tabs, webNavigation. Hosts: localhost in the source; `pnpm ext:build --tenant <id>` adds that tenant's application origins from the database. Content script in **all frames** |
| `src/background.ts` | Guide session per tab (in `chrome.storage.session`), calls the answer server, re-plans after every navigation (including SPA route changes), detects completion |
| `src/content.ts` | Finds the step's element with the stored selectors (spec semantics, plus a synthetic-shadow fallback), auto-skips filled fields, shows the balloon, detects when the step is done |
| `src/overlay.ts` | Balloon: highlight ring + card (Done / Skip / Stop) in its own shadow root |
| `src/sidepanel.*` | Chat UI, three-part answer, live progress, "Take me there", server URL setting |
| `build.ts` | esbuild → `dist/` (`pnpm ext:build`) |

Load it: `pnpm ext:build`, then `chrome://extensions` (or `edge://extensions`) → Developer mode → **Load unpacked** → `apps/extension/dist`.

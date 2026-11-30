/**
 * The extension works only on its tenant's application URLs (packages/shared/src/tenants.ts, fixed into the build
 * by `pnpm ext:build --tenant <id>`). Everywhere else the toolbar button is disabled (clicking it does nothing) and
 * the side panel can't open; content scripts aren't injected there either (the manifest lists only these sites).
 */
import { urlAllowed } from "@adap/shared/tenants"; // not the index: that pulls in zod

declare const __ADAP_SITES__: string[] | undefined;
/** The tenant's sites ("https://app.example.com"); empty when the bundler didn't set them (then nothing is allowed). */
export const SITES: readonly string[] = typeof __ADAP_SITES__ !== "undefined" ? __ADAP_SITES__ : [];

export const allowedUrl = (url: string | undefined) => urlAllowed(url, SITES);

export const NOT_ALLOWED = "Adap Guide isn't enabled for this site.";

/** Latest gate call per tab: an older call that finishes later (a stale URL) doesn't apply its result. */
const latest = new Map<number, number>();
let seq = 0;

/** Button and side panel on (allowed site) or off (anything else) for one tab. */
async function gate(tabId: number, url: string | undefined): Promise<void> {
  const mine = ++seq;
  latest.set(tabId, mine);
  const ok = allowedUrl(url);
  await chrome.sidePanel.setOptions(ok ? { tabId, path: "sidepanel.html", enabled: true } : { tabId, enabled: false }).catch(() => {});
  if (latest.get(tabId) !== mine) return; // a newer navigation took over: it sets both itself
  await (ok ? chrome.action.enable(tabId) : chrome.action.disable(tabId)).catch(() => {});
}
const regate = (tabId: number) => void chrome.tabs.get(tabId).then((t) => gate(tabId, t.url)).catch(() => {});

/**
 * Side-panel requests name the tab they are about; refuse those for a tab outside the tenant's sites. Messages from
 * content scripts (sender.tab set: only injected on allowed sites) and ones without a tab pass.
 */
export async function panelRequestAllowed(msg: unknown, sender: { tab?: unknown }, urlOf: (tabId: number) => Promise<string | undefined>): Promise<boolean> {
  if (sender.tab || typeof msg !== "object" || msg === null || !("tabId" in msg)) return true;
  const tabId = (msg as { tabId?: unknown }).tabId;
  if (typeof tabId !== "number") return true;
  return allowedUrl(await urlOf(tabId).catch(() => undefined));
}

export function startSiteGate(): void {
  // Off by default for every tab, including ones opened before the worker started; allowed tabs are switched on.
  void chrome.action.disable().catch(() => {});
  void chrome.sidePanel.setOptions({ enabled: false }).catch(() => {});
  void chrome.tabs.query({}).then((tabs) => { for (const t of tabs) if (t.id !== undefined) void gate(t.id, t.url); }).catch(() => {});
  chrome.tabs.onUpdated.addListener((tabId, info, tab) => { if (info.url || info.status) void gate(tabId, tab.url); });
  chrome.tabs.onActivated.addListener(({ tabId }) => regate(tabId));
  chrome.tabs.onReplaced.addListener((added) => regate(added)); // a prerendered page swapped in under a new tab id
}

/**
 * Page discovery: visit known routes, follow same-origin links (bounded), scan every frame,
 * reload once to check selector stability, and compare two examples of each URL template.
 * It does NOT assume the app can be fully explored: everything outside budget or behind
 * deny patterns is recorded as an unexplored link, not silently ignored.
 */
import type { Page as PwPage } from "playwright";
import { checkSelectorsInFrame, scanAllFrames, scanOptionsOf, settle } from "./browser.js";
import { observed, type RunState } from "./state.js";
import { toUrlTemplate } from "./url-template.js";
import type { DiscoveryConfig } from "./config.js";

const STOP_TERMS = new Set(["the", "and", "for", "with", "from", "that", "this", "only", "added", "set", "matches", "screen", "multiple", "details", "contract", "name", "type", "date"]);
/** Crawl-priority terms: config priorityTerms, else words from the documents' screens, field labels and titles. */
export function priorityTerms(cfg: DiscoveryConfig): string[] {
  if (cfg.priorityTerms.length) return cfg.priorityTerms.map((t) => t.toLowerCase());
  const c = cfg.content;
  const text = [
    ...c.checklists.flatMap((x) => x.parts.flatMap((p) => p.sections.flatMap((s) => [s.screen ?? "", s.title, ...s.items.map((i) => i.anchor?.label ?? "")]))),
    ...c.tips.flatMap((t) => [t.title, t.anchor.label, t.anchor.screen ?? ""]),
    ...c.rules.flatMap((r) => [r.title, r.anchor.label]),
  ].join(" ").toLowerCase();
  const words = text.split(/[^a-z]+/).filter((w) => w.length > 3 && !STOP_TERMS.has(w));
  // Singular stems so "opportunities" matches "opportunity".
  return [...new Set(words.map((w) => w.replace(/(ies)$/, "y").replace(/s$/, "")))];
}

export async function discoverPages(state: RunState, page: PwPage, log: (s: string) => void): Promise<void> {
  const cfg = state.config;
  const base = new URL(cfg.baseUrl);
  // Seeds: known routes; in scoped mode also every scenario's start page (the documented use cases).
  const seeds = [...new Set([...cfg.knownRoutes, ...(cfg.crawl === "scoped" ? cfg.scenarios.map((s) => s.startPath) : [])])];
  const queue: { url: string; via: "config-route" | "link"; depth: number; priority: number }[] = seeds.map((r) => ({ url: new URL(r, base).href, via: "config-route", depth: 0, priority: Infinity }));
  // Documents are context, not scope: links mentioning what the documents talk about are visited first,
  // so they fit in the page budget; everything else is still crawled after them.
  const terms = priorityTerms(cfg);
  const priorityOf = (text: string) => terms.filter((t) => text.toLowerCase().includes(t)).length;
  const maxDepth = cfg.crawl === "scoped" ? cfg.relatedDepth : Infinity;
  const visited = new Set<string>();
  const examplesPerTemplate = new Map<string, number>();
  const firstExampleIds = new Map<string, Set<string>>(); // pageId → element IDs seen on first example
  const deny = cfg.denyUrlPatterns.map((p) => new RegExp(p, "i"));
  const allow = cfg.allowUrlPatterns.map((p) => new RegExp(p));
  const inScope = (path: string) => !deny.some((d) => d.test(path)) && (!allow.length || allow.some((a) => a.test(path)));
  const overBudget = new Set<string>();

  while (queue.length) {
    let pick = 0;
    for (let i = 1; i < queue.length; i++) if (queue[i]!.priority > queue[pick]!.priority) pick = i;
    const { url, via, depth } = queue.splice(pick, 1)[0]!;
    if (state.sessionExpired) { log(`  ✗ session expired: stopping discovery and saving what was collected (${state.pages.size} pages). Log in again to continue.`); break; }
    if (visited.has(url)) continue;
    visited.add(url);
    const { template } = toUrlTemplate(url, cfg.templateRules);
    const count = examplesPerTemplate.get(template) ?? 0;
    const knownTemplates = new Set([...state.pages.values()].map((p) => p.urlTemplate));
    if (count >= cfg.maxExamplesPerTemplate) continue;
    if (!knownTemplates.has(template) && knownTemplates.size >= cfg.maxPages) {
      if (!overBudget.has(template)) log(`  budget reached, not visiting ${template}`);
      overBudget.add(template);
      continue;
    }
    examplesPerTemplate.set(template, count + 1);

    const resp = await page.goto(url, { waitUntil: "domcontentloaded" }).catch(() => null);
    if (!resp || resp.status() >= 400) { log(`  skip ${url} (HTTP ${resp?.status() ?? "error"})`); continue; }
    await settle(page, cfg.busySelectors);
    if (new URL(page.url()).origin !== base.origin) { log(`  skip ${url}: redirected off-app to ${new URL(page.url()).origin} (session expired?)`); continue; }
    const onLogin = () => !!cfg.auth?.loginPathPattern && new RegExp(cfg.auth.loginPathPattern, "i").test(new URL(page.url()).pathname);
    // --wait-login: the user logs in again in the browser window, then this page is loaded again.
    if (onLogin() && state.recoverSession && await state.recoverSession(page)) {
      await page.goto(url, { waitUntil: "domcontentloaded" }).catch(() => null);
      await settle(page, cfg.busySelectors);
    }
    if (onLogin()) {
      // The session expired (sandboxes may log out after a few minutes): stop and keep what we have.
      state.sessionExpired = true;
      log(`  ✗ session expired at ${template}: stopping discovery and saving what was collected (${state.pages.size} pages). Log in again to continue.`);
      break;
    }
    const { page: pg } = state.pageFor(page.url(), via);
    // Redirect (requested template ≠ landed template on the same origin): remember it as an alias,
    // so links pointing at the requested URL resolve to the page they actually open.
    const landed = toUrlTemplate(page.url(), cfg.templateRules);
    if (landed.template !== template && landed.origin === base.origin && !pg.aliases.includes(template)) pg.aliases.push(template);
    const scans = await scanAllFrames(page, scanOptionsOf(cfg));
    const obsId = state.newObservationId();
    const { ids } = state.register(pg.id, scans, observed([obsId]));
    const notes = scans.flatMap((s) => s.scan.notes);
    state.observations.push({ id: obsId, kind: "page-scan", at: new Date().toISOString(), pageId: pg.id, url: pg.exampleUrls.at(-1)!, elementIds: ids, frameCount: scans.length, reloadCheck: false, notes });
    pg.scanObservationIds.push(obsId);
    log(`  scanned ${pg.urlTemplate} (${ids.length} elements, ${scans.length} frame(s))`);
    state.onPageUpdated?.(pg.id);

    if (count === 0) {
      firstExampleIds.set(pg.id, new Set(ids));
      pg.templateCheck = { examplesCompared: 1, similarity: null, note: "Only one example URL scanned; other URLs of this template are assumed to be the same page." };
      await reloadCheck(state, page, pg.id, ids);
    } else {
      // Same template, different URL: are they really the same page?
      const a = firstExampleIds.get(pg.id)!;
      const b = new Set(ids);
      const inter = [...a].filter((x) => b.has(x)).length;
      const sim = Math.round((inter / new Set([...a, ...b]).size) * 100) / 100;
      pg.templateCheck = {
        examplesCompared: count + 1, similarity: sim,
        note: sim >= 0.8 ? "Examples share most elements: treated as one page."
          : "Examples differ substantially: the URL template may be merging different pages. Needs review.",
      };
    }

    // Links → page relationships and new crawl targets.
    for (const id of ids) {
      const el = state.elements.get(id)!;
      const href = state.navigateHrefs.get(id);
      if (!href || el.framePath.length) continue; // links inside iframes are not crawled in M1
      const target = new URL(href);
      if (target.protocol !== "http:" && target.protocol !== "https:") continue; // javascript:, mailto:, …
      const t = toUrlTemplate(href, cfg.templateRules).template;
      const sameOrigin = target.origin === base.origin;
      if (!pg.outgoingLinks.some((l) => l.viaElementId === id)) {
        pg.outgoingLinks.push({
          fromPageId: pg.id, toPageId: null, toUrlTemplate: sameOrigin ? t : target.origin + t, viaElementId: id, kind: "link-href",
          evidence: observed([obsId], "href attribute; navigation not executed"),
        });
      }
      // Scoped mode: related pages only up to relatedDepth hops from a use-case page.
      if (sameOrigin && inScope(target.pathname) && depth < maxDepth) queue.push({ url: target.href.split("#")[0]!, via: "link", depth: depth + 1, priority: priorityOf(`${el.accessibleName} ${target.pathname.replace(/[\/_-]+/g, " ")}`) });
    }
  }
  resolveLinkTargets(state);
}

/** After crawling, point link records at the pages they lead to (when that page was scanned). */
export function resolveLinkTargets(state: RunState): void {
  const byTemplate = new Map([...state.pages.values()].flatMap((p) => [[p.urlTemplate, p.id] as const, ...p.aliases.map((a) => [a, p.id] as const)]));
  for (const p of state.pages.values()) for (const l of p.outgoingLinks) l.toPageId ??= byTemplate.get(l.toUrlTemplate) ?? null;
}

/** Reload the page and re-validate every selector: does it still find the same element? */
async function reloadCheck(state: RunState, page: PwPage, pageId: string, firstIds: string[]): Promise<void> {
  await page.reload({ waitUntil: "domcontentloaded" });
  await settle(page, state.config.busySelectors);
  if (state.isLoginUrl(page.url())) {
    // Logged in again (--wait-login): skip this page's reload check; otherwise the crawl loop stops at its next page.
    if (!(state.recoverSession && await state.recoverSession(page))) state.sessionExpired = true;
    return;
  }
  const scans = await scanAllFrames(page, scanOptionsOf(state.config));
  const { ids } = state.identify(pageId, scans);
  const stableIds = firstIds.filter((id) => ids.includes(id)).length;
  const obs = state.addScanObservation({
    pageId, url: state.pages.get(pageId)!.exampleUrls[0]!, elementIds: ids, frameCount: scans.length, reloadCheck: true,
    notes: [`${stableIds}/${firstIds.length} element IDs reproduced after reload.`],
  });
  // Group this page's selectors by frame and re-check them in the reloaded frame.
  const sigById = new Map<string, string>();
  for (const fs of scans) {
    const { raw } = state.identify(pageId, [fs]);
    for (const [id, r] of raw) sigById.set(id, r.raw.signature);
  }
  for (const fs of scans) {
    const els = firstIds.map((id) => state.elements.get(id)!).filter((e) => JSON.stringify(e.framePath) === JSON.stringify(fs.framePath));
    const sels = els.flatMap((e) => e.selectorIds.map((s) => state.selectors.get(s)!));
    if (!sels.length) continue;
    const checks = await checkSelectorsInFrame(fs.frame, sels, scanOptionsOf(state.config));
    sels.forEach((s, i) => {
      const c = checks[i]!;
      const expected = sigById.get(s.elementId);
      s.validation.stableAcrossReload = c.matchCount === 1 && c.matchedSignature != null && c.matchedSignature === expected;
    });
  }
  void obs;
}

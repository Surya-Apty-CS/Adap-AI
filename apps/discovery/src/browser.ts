/**
 * Playwright helpers: inject the analyzer into every frame, scan, wait for the UI to settle,
 * and turn a stored element into a Playwright locator.
 */
import type { BrowserContext, Frame, Page } from "playwright";
import { installClosedShadowRootCapture, type ScanOptions, type ScanResult, type SelectorCheck } from "@adap/dom-engine";
import type { DiscoveryConfig } from "./config.js";
import type { FrameHop, SelectorCandidate, UIElement } from "@adap/shared";
import { analyzerBundle } from "./bundle.js";
import { toUrlTemplate } from "./url-template.js";

export interface FrameScan { framePath: FrameHop[]; frame: Frame; scan: ScanResult }

/** Selector-generation inputs from the app config (Studio picker spec + our opt-ins). */
export function scanOptionsOf(cfg: DiscoveryConfig): ScanOptions {
  return {
    ...(cfg.selectorAttributePriority ? { selectorAttributePriority: cfg.selectorAttributePriority } : {}),
    excludeDynamicSelectorValues: cfg.excludeDynamicSelectorValues,
    shadowSearchRoot: cfg.shadowSearchRoot,
  };
}

export async function prepareContext(ctx: BrowserContext): Promise<void> {
  // Runs before page scripts in every frame, so closed shadow roots get captured.
  await ctx.addInitScript(installClosedShadowRootCapture);
}

export async function framePathOf(frame: Frame, opts: ScanOptions = {}): Promise<FrameHop[]> {
  const hops: FrameHop[] = [];
  for (let f: Frame | null = frame; f && f.parentFrame(); f = f.parentFrame()) {
    const el = await f.frameElement().catch(() => null);
    const title = (await el?.getAttribute("title").catch(() => null)) ?? undefined;
    // Spec 9.2: the <iframe>'s own selector, generated in the document that contains it.
    let selector: string | undefined;
    if (el) {
      await ensureAnalyzer(f.parentFrame()!).catch(() => {});
      selector = await el
        .evaluate((node, o) => (window as unknown as { __adap: { pick(e: Element, o: unknown): { css: string } } }).__adap.pick(node as Element, o).css, opts)
        .catch(() => undefined);
    }
    const { template, origin } = toUrlTemplate(f.url());
    hops.unshift({ urlTemplate: origin + template, origin, ...(selector ? { selector } : {}), ...(f.name() ? { iframeName: f.name() } : {}), ...(title ? { iframeTitle: title } : {}) });
  }
  return hops;
}

export const frameKey = (path: FrameHop[]) => path.map((h) => `${h.urlTemplate}#${h.iframeName ?? ""}`).join(">");

async function ensureAnalyzer(frame: Frame): Promise<void> {
  const has = await frame.evaluate(() => !!(window as unknown as { __adap?: unknown }).__adap);
  if (!has) await frame.evaluate(await analyzerBundle());
}

/** Scan every frame of the page (main + same-origin + cross-origin iframes). */
export async function scanAllFrames(page: Page, opts: ScanOptions = {}): Promise<FrameScan[]> {
  const out: FrameScan[] = [];
  for (const frame of page.frames()) {
    if (frame.isDetached() || frame.url() === "about:blank" || !frame.url().startsWith("http")) continue;
    try {
      await ensureAnalyzer(frame);
      const scan = (await frame.evaluate((o) => (window as unknown as { __adap: { scan(o: unknown): unknown } }).__adap.scan(o), opts)) as ScanResult;
      out.push({ framePath: await framePathOf(frame, opts), frame, scan });
    } catch (e) {
      console.warn(`  ! could not scan frame ${frame.url()}: ${(e as Error).message.split("\n")[0]}`);
    }
  }
  return out;
}

export async function checkSelectorsInFrame(frame: Frame, cands: Pick<SelectorCandidate, "strategy" | "value" | "shadowHostPath">[], opts: ScanOptions = {}): Promise<SelectorCheck[]> {
  await ensureAnalyzer(frame);
  return (await frame.evaluate(
    ([c, o]) => (window as unknown as { __adap: { checkSelectors(c: unknown, o: unknown): unknown } }).__adap.checkSelectors(c, o),
    [cands, opts] as const,
  )) as SelectorCheck[];
}

/** Wait until network and DOM are quiet (bounded), so "after" snapshots are complete. */
export async function settle(page: Page, busySelectors: string[] = []): Promise<void> {
  await page.waitForLoadState("domcontentloaded").catch(() => {});
  // Apps with long-polling (e.g. Salesforce) never reach true network idle; the cap keeps us moving.
  await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
  if (busySelectors.length) {
    await page
      .waitForFunction(
        (sels) => !sels.some((s) => Array.from(document.querySelectorAll(s)).some((el) => (el as HTMLElement).checkVisibility?.() ?? true)),
        busySelectors,
        { timeout: 15000, polling: 250 },
      )
      .catch(() => {});
  }
  await page
    .evaluate(
      () =>
        new Promise<void>((resolve) => {
          let t = setTimeout(done, 300);
          const hard = setTimeout(done, 3000);
          const mo = new MutationObserver(() => { clearTimeout(t); t = setTimeout(done, 300); });
          mo.observe(document, { subtree: true, childList: true, attributes: true });
          function done() { mo.disconnect(); clearTimeout(hard); resolve(); }
        }),
    )
    .catch(() => {}); // page navigated mid-wait: fine
}

/** What the observer needs to act on an element (implemented by both Locator and ElementHandle). */
export interface ActTarget {
  click(o: { timeout: number }): Promise<void>;
  fill(v: string, o: { timeout: number }): Promise<void>;
  selectOption(v: { label: string }, o: { timeout: number }): Promise<unknown>;
  check(o: { timeout: number }): Promise<void>;
  typeSlowly(v: string, delay: number): Promise<void>;
  /** Click in the page without scrolling or actionability checks (floating menus that close on scroll). */
  domClick(): Promise<void>;
  /** The resolved node, for inspection (box, structure). */
  node: { boundingBox(): Promise<{ x: number; y: number; width: number; height: number } | null>; scrollIntoViewIfNeeded(): Promise<void>; evaluate(fn: string): Promise<unknown> };
}

/**
 * Find the element to act on. Candidates are tried in rank order and resolved IN THE PAGE with the
 * exact semantics they were validated with (document query + shadow-host chain). We deliberately do
 * not hand CSS strings to Playwright: its CSS engine pierces open shadow roots, so a spec selector
 * like `select` (unique in the light DOM) can match a second <select> inside a component.
 * role-name falls back to Playwright's getByRole (its accessible-name computation may differ from ours).
 */
export async function targetFor(page: Page, el: UIElement, selectors: SelectorCandidate[]): Promise<{ target: ActTarget; selector: SelectorCandidate } | null> {
  const frame = findFrame(page, el.framePath);
  if (!frame) return null;
  const valid = selectors
    .filter((s) => s.elementId === el.id && s.validation.unique && s.validation.resolvesToTarget && s.validation.stableAcrossReload !== false)
    .sort((a, b) => a.rank - b.rank);
  await ensureAnalyzer(frame);
  for (const s of valid.filter((x) => x.strategy !== "role-name")) {
    const handle = await frame
      .evaluateHandle((c) => (window as unknown as { __adap: { resolve(c: unknown): Element | null } }).__adap.resolve(c), {
        strategy: s.strategy, value: s.value, shadowHostPath: s.shadowHostPath,
      })
      .then((h) => h.asElement())
      .catch(() => null);
    if (handle) {
      return {
        selector: s,
        target: {
          click: (o) => handle.click(o),
          domClick: () => handle.evaluate((n) => (n as HTMLElement).click()),
          node: { boundingBox: () => handle.boundingBox(), scrollIntoViewIfNeeded: () => handle.scrollIntoViewIfNeeded(), evaluate: (fn: string) => handle.evaluate(fn) },
          fill: (v, o) => handle.fill(v, o),
          selectOption: (v, o) => handle.selectOption(v, o),
          check: (o) => handle.check(o),
          typeSlowly: (v, delay) => handle.type(v, { delay }),
        },
      };
    }
  }
  let rn = valid.find((s) => s.strategy === "role-name");
  if (!rn) {
    // Last resort, for controls that exist only while a menu or panel is open ("New Appointment" in a New
    // menu): their selectors can't survive the reload check, because a reload closes the menu. Use role + exact
    // on-screen label, and only when exactly one visible element matches right now.
    const name = el.accessibleName.trim();
    if (!name || !el.role) return null;
    const live = frame.getByRole(el.role as Parameters<Frame["getByRole"]>[0], { name, exact: true }).filter({ visible: true });
    if ((await live.count().catch(() => 0)) !== 1) return null;
    rn = { id: `sel_live${el.id.replace(/[^a-z0-9]/g, "")}`, elementId: el.id, strategy: "role-name", value: JSON.stringify({ role: el.role, name }), shadowHostPath: [],
      validation: { matchCount: 1, unique: true, resolvesToTarget: true, stableAcrossReload: null }, rank: 99 };
  }
  const { role, name } = JSON.parse(rn.value) as { role: string; name: string };
  const loc = frame.getByRole(role as Parameters<Frame["getByRole"]>[0], { name, exact: true }).filter({ visible: true });
  return { selector: rn, target: { click: (o) => loc.click(o), domClick: () => loc.evaluate((n) => (n as HTMLElement).click()),
    node: { boundingBox: () => loc.boundingBox(), scrollIntoViewIfNeeded: () => loc.scrollIntoViewIfNeeded(), evaluate: (fn: string) => loc.evaluate(fn) }, fill: (v, o) => loc.fill(v, o), selectOption: (v, o) => loc.selectOption(v, o), check: (o) => loc.check(o), typeSlowly: (v, delay) => loc.pressSequentially(v, { delay }) } };
}

function findFrame(page: Page, path: FrameHop[]): Frame | null {
  if (path.length === 0) return page.mainFrame();
  const want = frameKey(path);
  for (const f of page.frames()) {
    if (!f.parentFrame()) continue;
    // Recompute the key synchronously from URL + name (frameElement title is async; name is enough here).
    const hops: FrameHop[] = [];
    for (let cur: Frame | null = f; cur && cur.parentFrame(); cur = cur.parentFrame()) {
      const { template, origin } = toUrlTemplate(cur.url());
      hops.unshift({ urlTemplate: origin + template, origin, ...(cur.name() ? { iframeName: cur.name() } : {}) });
    }
    if (frameKey(hops) === want) return f;
  }
  return null;
}

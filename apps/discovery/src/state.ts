/**
 * RunState: the in-memory record of one discovery run. Turns raw browser scans into
 * Pages, UIElements (with stable IDs) and SelectorCandidates, and holds observations.
 */
import {
  type Application, type DiscoveryRun, type Evidence, type InteractionObservation, type Observation, type Page,
  type PageScanObservation, type SelectorCandidate, type UIElement, type UserInteraction, pageIdFor, selectorIdFor, shortHash,
} from "@adap/shared";
import type { RawElement } from "@adap/dom-engine";
import { type FrameScan, frameKey } from "./browser.js";
import type { DiscoveryConfig } from "./config.js";
import { sanitizedUrl, toUrlTemplate } from "./url-template.js";

/**
 * Preference order when several candidates are unique and correct. Developer-provided hooks
 * (test IDs, stable IDs, form field names) beat user-visible text, which beats DOM structure.
 */
const STRATEGY_PRIORITY = ["picker-css", "test-id", "id", "name", "aria-label", "role-name", "picker-xpath", "picker-jquery", "css-path"] as const;

export class RunState {
  readonly runId = new Date().toISOString().replace(/[:.]/g, "-");
  readonly pages = new Map<string, Page>(); // by pageId
  readonly elements = new Map<string, UIElement>();
  readonly selectors = new Map<string, SelectorCandidate>();
  /** Raw navigate hrefs by element ID. In memory only: may contain query values. */
  readonly navigateHrefs = new Map<string, string>();
  readonly interactions: UserInteraction[] = [];
  readonly observations: Observation[] = [];
  private obsCounter = 0;
  /** Set by a scenario step with acceptDialog; read by the page's dialog handler. */
  acceptNextDialog = false;
  /** Set when the app redirected to its login page mid-run; later phases are skipped. */
  sessionExpired = false;
  /** Called whenever a page's knowledge changes (scanned, or a probe on it finished): live digests. */
  onPageUpdated: ((pageId: string) => void) | null = null;
  /** Called with the elements a scan found for the first time (the assist bridge's gap queue). */
  onNewElements: ((pageId: string, ids: string[]) => void) | null = null;
  /**
   * --wait-login: called when the app shows its login page mid-run. Resolves true once the user has logged in
   * again in the run's own (visible) browser window; false when nobody did in time (the run then stops as before).
   */
  recoverSession: ((page: import("playwright").Page) => Promise<boolean>) | null = null;
  /** Pages the previous run already had (--resume): the crawl is skipped for them. */
  resumedFrom: string | null = null;

  constructor(readonly config: DiscoveryConfig) {}

  /** True when the URL is the app's login page (the session expired, or never existed). */
  isLoginUrl(rawUrl: string): boolean {
    const re = this.config.auth?.loginPathPattern;
    if (!re) return false;
    try { return new RegExp(re, "i").test(new URL(rawUrl).pathname); } catch { return false; }
  }

  /**
   * --resume: start from a previous run's pages, elements, selectors and interactions, so this run only
   * does what the previous one didn't get to (sandbox sessions that expire every few minutes).
   * Anything recorded on a login page (a previous run that missed the logout) is dropped.
   */
  seed(prev: DiscoveryRun): void {
    const loginPages = new Set(prev.pages.filter((p) => this.isLoginUrl(new URL(p.urlTemplate, this.config.baseUrl).href)).map((p) => p.id));
    for (const p of prev.pages) if (!loginPages.has(p.id)) this.pages.set(p.id, { ...p, outgoingLinks: p.outgoingLinks.filter((l) => !l.toPageId || !loginPages.has(l.toPageId)) });
    for (const e of prev.elements) if (!loginPages.has(e.pageId)) this.elements.set(e.id, e);
    for (const s of prev.selectors) if (this.elements.has(s.elementId)) this.selectors.set(s.id, s);
    const keptInt = new Set<string>();
    for (const i of prev.interactions) {
      if (loginPages.has(i.pageId)) continue;
      this.interactions.push(i);
      keptInt.add(i.id);
    }
    for (const o of prev.observations) {
      if (o.kind === "interaction" ? !keptInt.has(o.interactionId) : !!o.pageId && loginPages.has(o.pageId)) continue;
      this.observations.push(o.kind === "interaction" && o.after?.pageId && loginPages.has(o.after.pageId) ? { ...o, after: null, navigatedToPageId: null } : o);
    }
    this.obsCounter = Math.max(0, ...this.observations.map((o) => parseInt(o.id.replace(/^obs_/, ""), 36) || 0));
  }

  newObservationId(): string {
    return `obs_${(++this.obsCounter).toString(36).padStart(4, "0")}`;
  }

  pageFor(rawUrl: string, via: Page["discoveredVia"]): { page: Page; isNew: boolean } {
    const t = toUrlTemplate(rawUrl, this.config.templateRules);
    const { queryKeys } = t;
    // Pages on another origin (login page, help site) must not collide with app pages of the same path.
    const template = t.origin === new URL(this.config.baseUrl).origin ? t.template : t.origin + t.template;
    const id = pageIdFor(this.config.appId, template);
    const existing = this.pages.get(id);
    const example = sanitizedUrl(rawUrl);
    if (existing) {
      if (!existing.exampleUrls.includes(example)) existing.exampleUrls.push(example);
      existing.queryKeys = [...new Set([...existing.queryKeys, ...queryKeys])].sort();
      return { page: existing, isNew: false };
    }
    const page: Page = {
      id, appId: this.config.appId, urlTemplate: template, exampleUrls: [example], queryKeys, title: "", headings: [], landmarks: [],
      frames: [], discoveredVia: via, aliases: [], templateCheck: { examplesCompared: 0, similarity: null, note: "not scanned yet" },
      elementIds: [], outgoingLinks: [], scanObservationIds: [],
    };
    this.pages.set(id, page);
    return { page, isNew: true };
  }

  /**
   * Assign stable element IDs for one scan of a page. Identity = hash(page, frame, signature).
   * Elements with identical signatures (two "View" links) get an ordinal suffix in DOM order:
   * that part is position-dependent, a known limitation.
   * Returns the element IDs in this scan, and which of them are visible.
   */
  identify(pageId: string, scans: FrameScan[]): { ids: string[]; visible: Set<string>; raw: Map<string, { raw: RawElement; fs: FrameScan }> } {
    const ids: string[] = [];
    const visible = new Set<string>();
    const raw = new Map<string, { raw: RawElement; fs: FrameScan }>();
    for (const fs of scans) {
      const seen = new Map<string, number>();
      const fk = frameKey(fs.framePath);
      for (const r of fs.scan.elements) {
        const base = `el_${shortHash(`${pageId}|${fk}|${r.signature}`)}`;
        const n = (seen.get(base) ?? 0) + 1;
        seen.set(base, n);
        const id = n === 1 ? base : `${base}_${n}`;
        ids.push(id);
        if (r.state.visible) visible.add(id);
        raw.set(id, { raw: r, fs });
      }
    }
    return { ids, visible, raw };
  }

  /** Create UIElement + SelectorCandidate records for elements not seen before. */
  register(pageId: string, scans: FrameScan[], evidence: Evidence): { ids: string[]; visible: Set<string> } {
    const page = this.pages.get(pageId)!;
    const { ids, visible, raw } = this.identify(pageId, scans);
    const fresh: string[] = [];
    for (const id of ids) {
      const known = this.elements.get(id);
      if (known) {
        // Options often render only once a dropdown is open: keep the richest list seen.
        const o = raw.get(id)!.raw.options;
        if (o && o.length > (known.options?.length ?? 0)) known.options = o;
        // Captions can render late (lazy form sections): keep the first one seen.
        const v = raw.get(id)!.raw.visualLabel;
        if (v && !known.visualLabel) known.visualLabel = v;
        const h = raw.get(id)!.raw.labelHints;
        if (h?.length && !known.labelHints?.length) known.labelHints = h;
        continue;
      }
      const { raw: r, fs } = raw.get(id)!;
      const ranked = [...r.candidates].sort((a, b) => {
        const good = (c: typeof a) => (c.unique && c.resolvesToTarget ? 0 : 1);
        return good(a) - good(b) || STRATEGY_PRIORITY.indexOf(a.strategy) - STRATEGY_PRIORITY.indexOf(b.strategy);
      });
      const selectorIds: string[] = [];
      ranked.forEach((c, i) => {
        const sid = selectorIdFor(id, c.strategy, c.value);
        selectorIds.push(sid);
        this.selectors.set(sid, {
          id: sid, elementId: id, strategy: c.strategy, value: c.value, shadowHostPath: c.shadowHostPath,
          validation: { matchCount: c.matchCount, unique: c.unique, resolvesToTarget: c.resolvesToTarget, stableAcrossReload: null },
          rank: i + 1,
        });
      });
      if (r.navigateHref) this.navigateHrefs.set(id, r.navigateHref);
      this.elements.set(id, {
        id, pageId, framePath: fs.framePath, tag: r.tag, role: r.role, accessibleName: r.accessibleName, nameSource: r.nameSource,
        ...(r.visualLabel ? { visualLabel: r.visualLabel } : {}),
        ...(r.labelHints?.length ? { labelHints: r.labelHints } : {}),
        ...(r.inputType ? { inputType: r.inputType } : {}), aria: r.aria, stableAttributes: r.stableAttributes,
        unstableAttributes: r.unstableAttributes, ...(r.href ? { href: r.href } : {}), context: r.context, state: r.state,
        sensitive: r.sensitive, ...(r.options ? { options: r.options } : {}), selectorIds, evidence,
      });
      page.elementIds.push(id);
      fresh.push(id);
    }
    if (fresh.length) this.onNewElements?.(pageId, fresh);
    // Frames and page-level facts
    for (const fs of scans) {
      if (fs.framePath.length && !page.frames.some((f) => frameKey(f) === frameKey(fs.framePath))) page.frames.push(fs.framePath);
      if (fs.framePath.length === 0) {
        page.title ||= fs.scan.title;
        page.headings = [...new Set([...page.headings, ...fs.scan.headings])].slice(0, 15);
        page.landmarks = [...new Set([...page.landmarks, ...fs.scan.landmarks])];
      }
    }
    return { ids, visible };
  }

  addScanObservation(o: Omit<PageScanObservation, "id" | "kind" | "at">): PageScanObservation {
    const obs: PageScanObservation = { id: this.newObservationId(), kind: "page-scan", at: new Date().toISOString(), ...o };
    this.observations.push(obs);
    this.pages.get(o.pageId)?.scanObservationIds.push(obs.id);
    return obs;
  }

  addInteractionObservation(o: Omit<InteractionObservation, "id" | "kind" | "at">): InteractionObservation {
    const obs: InteractionObservation = { id: this.newObservationId(), kind: "interaction", at: new Date().toISOString(), ...o };
    this.observations.push(obs);
    return obs;
  }

  toRun(): DiscoveryRun {
    const application: Application = {
      id: this.config.appId, name: this.config.appName, baseUrl: this.config.baseUrl, environment: this.config.environment,
      discoveredAt: new Date().toISOString(), pageIds: [...this.pages.keys()],
    };
    return {
      runId: this.runId, application, pages: [...this.pages.values()], elements: [...this.elements.values()],
      selectors: [...this.selectors.values()], interactions: this.interactions, observations: this.observations,
    };
  }
}

/** Thrown when the browser lands on the login page mid-run: everything stops, what was collected is kept. */
export class SessionExpiredError extends Error {
  constructor(where: string) { super(`session expired (redirected to the login page from ${where})`); }
}

export const observed = (observationIds: string[], note?: string): Evidence => ({
  provenance: "browser-observed", status: "observed", confidence: "high", observationIds, ...(note ? { note } : {}),
});

/** The session ended but the user logged in again: the interrupted action is skipped, the run continues. */
export class SessionRecoveredError extends Error {
  constructor() { super("The session ended and was renewed by logging in again; this action was skipped."); }
}

/**
 * The DOM analyzer: scans ONE document (one frame) and returns a JSON inventory of its
 * interactive elements. Runs in a real browser (via Playwright today, the extension later)
 * and in jsdom for unit tests. Never returns input values or the raw DOM.
 */
import { accessibleName } from "./accessible-name.js";
import { isPlaceholderName } from "./field-label.js";
import { labelHints, visualLabel } from "./visual-label.js";
import { LANDMARK_ROLES, isInteractive, roleOf } from "./roles.js";
import { QueryEngine } from "./picker/index.js";
import { buildCandidates, resolveCandidate, type RoleNameIndex } from "./selectors.js";
import { collectAttributes, isDynamicValue, isSensitive, TEST_ID_ATTRS } from "./stability.js";
import { clean, sanitizeUrl } from "./text.js";
import { composedParent, shadowHostsOf, shadowRootOf, walkDeep } from "./traverse.js";
import type { RawElement, ScanOptions, ScanResult, SelectorCheck } from "./types.js";

const KEPT_ARIA = ["aria-expanded", "aria-selected", "aria-checked", "aria-pressed", "aria-haspopup", "aria-required",
  "aria-invalid", "aria-disabled", "aria-current", "aria-readonly", "aria-controls", "aria-autocomplete"];

/** Roles whose guide text names the field ("Enter **Start Date**"): worth looking for a visible caption. */
const FIELD_ROLES = new Set(["textbox", "searchbox", "combobox", "listbox", "spinbutton", "checkbox", "radio", "switch", "slider"]);

function isVisible(el: Element, useLayout: boolean): boolean {
  if (useLayout && typeof (el as HTMLElement).checkVisibility === "function") {
    if (!(el as HTMLElement).checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  // No layout (jsdom): walk ancestors for hidden/display/visibility.
  for (let cur: Element | null = el; cur; cur = composedParent(cur)) {
    if (cur.hasAttribute("hidden")) return false;
    const st = cur.ownerDocument.defaultView?.getComputedStyle(cur);
    if (st && (st.display === "none" || st.visibility === "hidden")) return false;
  }
  return true;
}

function landmarkLabel(el: Element): string {
  const role = roleOf(el);
  const { name } = accessibleName(el);
  return name ? `${role} '${name}'` : role;
}

function firstHeading(container: Element): string | undefined {
  const h = container.querySelector("h1,h2,h3,h4,h5,h6,[role=heading]");
  return h ? clean(h.textContent) || undefined : undefined;
}

function contextOf(el: Element): RawElement["context"] {
  const ctx: RawElement["context"] = { ancestors: [], shadowHosts: [], inClosedShadowRoot: false };
  let depth = 0;
  for (let cur = composedParent(el); cur; cur = composedParent(cur)) {
    const role = roleOf(cur);
    const tag = cur.tagName.toLowerCase();
    if (!ctx.landmark && LANDMARK_ROLES.has(role)) ctx.landmark = landmarkLabel(cur);
    if (!ctx.form && role === "form") ctx.form = accessibleName(cur).name || cur.getAttribute("name") || firstHeading(cur) || "form";
    if (!ctx.dialog && (role === "dialog" || role === "alertdialog")) ctx.dialog = accessibleName(cur).name || firstHeading(cur) || "dialog";
    if (!ctx.fieldset && tag === "fieldset") ctx.fieldset = clean(cur.querySelector("legend")?.textContent) || undefined;
    if (!ctx.heading && /^(section|form|dialog|main|article|fieldset|aside|nav)$/.test(tag)) ctx.heading = firstHeading(cur);
    if (depth < 4) {
      const attrs: Record<string, string> = {};
      for (const a of [...TEST_ID_ATTRS, "id", "name", "aria-label", "role"]) {
        const v = cur.getAttribute(a);
        if (v && !isDynamicValue(v)) attrs[a] = v.slice(0, 60);
      }
      ctx.ancestors.push({ tag, ...(role !== "generic" ? { role } : {}), attrs });
      depth++;
    }
  }
  const hosts = shadowHostsOf(el);
  ctx.shadowHosts = hosts.map((h) => h.tagName.toLowerCase());
  ctx.inClosedShadowRoot = hosts.some((h) => shadowRootOf(h)?.closed === true);
  return ctx;
}

/** Option labels a control offers: <select> options, or the listbox it controls/owns (when rendered). */
function optionsOf(el: Element): string[] | undefined {
  const texts: string[] = [];
  const push = (t: string | null | undefined) => { const c = clean(t, 60); if (c && !texts.includes(c) && texts.length < 40) texts.push(c); };
  if (el instanceof HTMLSelectElement) {
    for (const o of Array.from(el.options)) push(o.label || o.textContent);
  } else {
    const ids = [el.getAttribute("aria-controls"), el.getAttribute("aria-owns")].join(" ").split(/\s+/).filter(Boolean);
    const root = el.getRootNode() as Document | ShadowRoot;
    const lists = ids.map((id) => { try { return root.querySelector?.(`[id="${id.replace(/"/g, '\\"')}"]`) ?? null; } catch { return null; } }).filter((x): x is Element => !!x);
    if (roleOf(el) === "listbox") lists.push(el);
    for (const l of lists) for (const o of Array.from(l.querySelectorAll('[role="option"], option'))) push(o.textContent);
  }
  return texts.length ? texts : undefined;
}

function hasValue(el: Element, sensitive: boolean): boolean | null {
  if (sensitive) return null; // don't even look
  if (el instanceof HTMLInputElement) {
    if (["checkbox", "radio"].includes(el.type)) return el.checked;
    if (["submit", "button", "reset", "image", "file"].includes(el.type)) return null;
    return el.value !== "";
  }
  if (el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) return el.value !== "";
  return null;
}

export function signatureOf(el: RawElement): string {
  const s = el.stableAttributes;
  const stableKey = TEST_ID_ATTRS.map((a) => s[a]).find(Boolean) ?? s.id ?? s.name ?? "";
  const ctx = el.context.dialog ?? el.context.form ?? el.context.landmark ?? "";
  return [el.role, el.accessibleName.toLowerCase(), stableKey, ctx, el.context.shadowHosts.join("/")].join("|");
}

/** Collect interactive elements + role/name index (needed to validate role-name selectors). */
function collect(doc: Document) {
  const els: Element[] = [];
  walkDeep(doc, (el) => { if (isInteractive(el)) els.push(el); });
  const named = els.map((el) => {
    let n: ReturnType<typeof accessibleName> = { name: "", source: "none" };
    try { n = accessibleName(el); } catch { /* hostile DOM API: keep the element, unnamed */ }
    return { el, role: roleOf(el), ...n };
  });
  const counts = new Map<string, { n: number; first: Element }>();
  for (const x of named) {
    const k = `${x.role}|${x.name}`;
    const e = counts.get(k);
    if (e) e.n++; else counts.set(k, { n: 1, first: x.el });
  }
  const index: RoleNameIndex = {
    count: (r, n) => counts.get(`${r}|${n}`)?.n ?? 0,
    first: (r, n) => counts.get(`${r}|${n}`)?.first,
  };
  return { named, index };
}

function liveMessages(doc: Document, useLayout: boolean) {
  const alerts = new Set<string>();
  const status = new Set<string>();
  walkDeep(doc, (el) => {
    const role = el.getAttribute("role");
    const live = el.getAttribute("aria-live");
    const text = clean(el.textContent, 160);
    if (!text || !isVisible(el, useLayout)) return;
    if (role === "alert" || live === "assertive") alerts.add(text);
    else if (role === "status" || live === "polite") status.add(text);
  });
  // Native constraint validation, only for fields the user already interacted with.
  walkDeep(doc, (el) => {
    try {
      // Skip forms marked novalidate: the browser never shows these messages to the user there.
      if ((el as HTMLInputElement).form?.noValidate) return;
      if ((el as HTMLInputElement).validationMessage && el.matches(":user-invalid")) alerts.add(clean((el as HTMLInputElement).validationMessage, 160));
    } catch { /* :user-invalid unsupported (jsdom) */ }
  });
  return { alerts: [...alerts], statusMessages: [...status] };
}

export function scanDocument(doc: Document = document, opts: ScanOptions = {}): ScanResult {
  const useLayout = opts.useLayout ?? true;
  const max = opts.maxNameLength ?? 80;
  const notes: string[] = [];
  const { named, index } = collect(doc);
  const base = doc.location?.href ?? doc.URL;

  let failed = 0;
  const q = new QueryEngine(); // shared memo for all selector trials in this scan
  const t0 = performance.now();
  const elements: RawElement[] = named.map(({ el, role, name, source }, domIndex): RawElement | null => {
   try {
    const { stable, unstable } = collectAttributes(el);
    const sensitive = isSensitive(el, name);
    const aria: Record<string, string> = {};
    for (const a of KEPT_ARIA) {
      const v = el.getAttribute(a);
      if (v != null && !isDynamicValue(v)) aria[a] = v.slice(0, 40);
    }
    const tag = el.tagName.toLowerCase();
    const rawHref = tag === "a" ? el.getAttribute("href") : null;
    const raw: RawElement = {
      domIndex,
      tag,
      role,
      accessibleName: name.slice(0, max),
      nameSource: source,
      ...(FIELD_ROLES.has(role) && isPlaceholderName(name) ? (() => {
        const v = visualLabel(el);
        if (v) return { visualLabel: v };
        // No caption by structure: collect candidates the way a person looks (left / above, DOM, placeholder,
        // column header) for review. Not used as the label automatically: nearby text can be a page title,
        // a tab or a nav link above a search box ("Contacts"), which would name the field wrongly.
        const hints = labelHints(el);
        return hints.length ? { labelHints: hints } : {};
      })() : {}),
      ...(tag === "input" ? { inputType: (el as HTMLInputElement).type } : {}),
      aria,
      stableAttributes: stable,
      unstableAttributes: unstable,
      ...(rawHref ? { href: sanitizeUrl(rawHref, base), navigateHref: new URL(rawHref, base).href } : {}),
      context: contextOf(el),
      state: {
        visible: isVisible(el, useLayout),
        enabled: !el.matches(":disabled") && el.getAttribute("aria-disabled") !== "true",
        required: (el as HTMLInputElement).required === true || el.getAttribute("aria-required") === "true",
        readonly: (el as HTMLInputElement).readOnly === true || el.getAttribute("aria-readonly") === "true",
        hasValue: hasValue(el, sensitive),
      },
      sensitive,
      ...(!sensitive && ["combobox", "listbox"].includes(role) ? (() => { const o = optionsOf(el); return o ? { options: o } : {}; })() : {}),
      signature: "",
      candidates: buildCandidates(el, role, name, doc, index, opts, q),
    };
    raw.signature = signatureOf(raw);
    return raw;
   } catch {
    // One element whose DOM APIs throw must not abort the whole frame scan.
    failed++;
    return null;
   }
  }).filter((e): e is RawElement => e !== null);
  if (failed) notes.push(`${failed} element(s) could not be analysed (a DOM API threw) and were skipped.`);
  notes.push(`selector-generation: ${Math.round(performance.now() - t0)} ms, ${q.queries} queries, ${q.timeouts} trial timeouts, ${elements.length} elements`);

  const landmarks: string[] = [];
  const headings: string[] = [];
  let closedShadowRootCount = 0;
  walkDeep(doc, (el) => {
    if (LANDMARK_ROLES.has(roleOf(el)) && landmarks.length < 30) landmarks.push(landmarkLabel(el));
    if (/^H[1-3]$/.test(el.tagName) && headings.length < 15) { const t = clean(el.textContent); if (t) headings.push(t); }
    if (shadowRootOf(el)?.closed) closedShadowRootCount++;
  });
  const hasClosedShim = !!doc.defaultView?.__adapClosedRoots;
  if (!hasClosedShim) notes.push("Closed-shadow-root capture not installed: contents of closed shadow roots (if any) were not inspected.");
  if (closedShadowRootCount) notes.push(`${closedShadowRootCount} closed shadow root(s) inspected via capture shim.`);

  return {
    url: sanitizeUrl(base),
    title: clean(doc.title, 120),
    headings,
    landmarks: [...new Set(landmarks)],
    elements,
    ...liveMessages(doc, useLayout),
    closedShadowRootCount,
    notes,
  };
}

/** Resolve one candidate with the same semantics used to validate it; null unless exactly one match. */
export function resolveOne(doc: Document, c: { strategy: RawElement["candidates"][number]["strategy"]; value: string; shadowHostPath: string[] }): Element | null {
  const index = c.strategy === "role-name" ? collect(doc).index : { count: () => 0, first: () => undefined };
  const m = resolveCandidate(doc, c, index);
  return m.length === 1 ? m[0]! : null;
}

/**
 * Selectors for a live element, built and checked on the page as it is now (self-healing stores these once a
 * re-found element is confirmed). Only candidates that match exactly this element are kept, best first.
 */
export function liveSelectors(doc: Document, el: Element, max = 6): { strategy: RawElement["candidates"][number]["strategy"]; value: string; shadowHostPath: string[] }[] {
  const { index } = collect(doc);
  let name = "";
  try { name = accessibleName(el).name; } catch { /* unnamed */ }
  let raw: ReturnType<typeof buildCandidates> = [];
  try { raw = buildCandidates(el, roleOf(el), name, doc, index); } catch { return []; }
  return raw.filter((c) => c.resolvesToTarget).slice(0, max).map(({ strategy, value, shadowHostPath }) => ({ strategy, value, shadowHostPath }));
}

/** Re-validate selectors (e.g. after a reload): match count + identity signature of a unique match. */
export function checkSelectors(
  doc: Document,
  candidates: { strategy: RawElement["candidates"][number]["strategy"]; value: string; shadowHostPath: string[] }[],
  opts: ScanOptions = {},
): SelectorCheck[] {
  const scan = scanDocument(doc, opts);
  const { named, index } = collect(doc);
  // domIndex points into `named` (elements that failed analysis are absent from scan.elements).
  const sigOf = new Map<Element, string>(scan.elements.flatMap((e) => (named[e.domIndex] ? [[named[e.domIndex]!.el, e.signature] as const] : [])));
  return candidates.map((c) => {
    const m = resolveCandidate(doc, c, index);
    return { matchCount: m.length, matchedSignature: m.length === 1 ? sigOf.get(m[0]!) ?? null : null };
  });
}

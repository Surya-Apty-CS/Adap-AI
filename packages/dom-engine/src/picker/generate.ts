/**
 * Selector generation per the Studio element-picker spec (docs/specs/ELEMENT_SELECTOR_GENERATION.md).
 * One acceptance test drives everything: run the candidate against the search root and check it
 * returns exactly the picked element. Build = add description until it passes (spec 5).
 * Simplify = remove/loosen parts while it still passes (spec 6).
 */
import { isDynamicValue } from "../stability.js";
import { isShadowRoot, shadowHostsOf } from "../traverse.js";
import { cssEscape, emptyPattern, isValidCssIdent, jqString, type Format, type Pattern, write } from "./pattern.js";

export const DEFAULT_ATTRIBUTE_PRIORITY = ["id", "class", "href", "src"];
const TRIAL_TIME_LIMIT_MS = 1000; // spec 6: a trial slower than this abandons that simplification
const MAX_VALUE_LENGTH = 500; // spec 5.2: values this long become presence-only
const MAX_DESCENDANTS = 20; // our cap on the XPath descendant test (spec sets none); keeps scans bounded

export interface PickerOptions {
  /** Spec input "attribute priority list". undefined → default [id, class, href, src]. [] → natural order. */
  attributePriority?: string[];
  /**
   * NOT in the spec (opt-in, default false): skip attribute values / class names that look generated
   * (input-4821, ember123, hashes). The spec would happily anchor on them.
   */
  excludeDynamicValues?: boolean;
  /**
   * Spec 9.1 judges uniqueness for shadow-DOM elements against the page document, which cannot see
   * into shadow roots ("document", default = spec behaviour). "shadow-root" judges it inside the
   * element's own shadow root instead (NOT in the spec, opt-in).
   */
  shadowSearchRoot?: "document" | "shadow-root";
  formats?: Format[];
}

export interface PickerResult {
  css: string;
  xpath: string; // "" inside shadow DOM (spec 8.3)
  jquery: string; // "" when text never made it unique (spec 8.2)
  shadowHosts: string[]; // CSS selector per host, outermost first (spec 9.1)
}

// ------------------------------------------------------------------ query engine
type Root = Document | ShadowRoot | Element;
type QueryResult = Element[] | "timeout" | "error";

/** Per-scan memo. The DOM doesn't change during a scan, and ancestors repeat across many elements. */
export class QueryEngine {
  private memo = new WeakMap<Node, Map<string, QueryResult>>();
  queries = 0;
  timeouts = 0;

  run(fmt: Format, root: Root, selector: string): QueryResult {
    let m = this.memo.get(root);
    if (!m) this.memo.set(root, (m = new Map()));
    const key = fmt + "\u0000" + selector;
    const hit = m.get(key);
    if (hit) return hit;
    const t0 = performance.now();
    let r: QueryResult;
    try {
      r = fmt === "xpath" ? xpathAll(root, selector) : fmt === "jquery" ? jqueryAll(root, selector) : Array.from(root.querySelectorAll(selector));
    } catch {
      r = "error"; // invalid selector (e.g. an attribute name the engine can't parse) counts as "not unique"
    }
    this.queries++;
    if (performance.now() - t0 > TRIAL_TIME_LIMIT_MS) { r = "timeout"; this.timeouts++; }
    m.set(key, r);
    return r;
  }

  isExactly(fmt: Format, root: Root, selector: string, el: Element): boolean {
    const r = this.run(fmt, root, selector);
    return Array.isArray(r) && r.length === 1 && r[0] === el;
  }
}

function xpathAll(root: Root, xpath: string): Element[] {
  const doc = (root.nodeType === Node.DOCUMENT_NODE ? root : root.ownerDocument) as Document;
  const snap = doc.evaluate(xpath, root, null, 7 /* ORDERED_NODE_SNAPSHOT_TYPE */, null);
  const out: Element[] = [];
  for (let i = 0; i < snap.snapshotLength; i++) { const n = snap.snapshotItem(i); if (n instanceof Element || (n && n.nodeType === 1)) out.push(n as Element); }
  return out;
}

/** Minimal evaluator for the jQuery selectors this module writes: tag:contains("a"):contains("b"). */
export function jqueryAll(root: Root, sel: string): Element[] {
  const m = sel.match(/^([a-z0-9-]*)((?::contains\("(?:[^"\\]|\\.)*"\))*)$/i);
  if (!m) throw new Error(`unsupported jQuery selector: ${sel}`);
  const texts = [...m[2]!.matchAll(/:contains\("((?:[^"\\]|\\.)*)"\)/g)].map((x) => x[1]!.replace(/\\(.)/g, "$1"));
  return Array.from(root.querySelectorAll(m[1] || "*")).filter((el) => texts.every((t) => (el.textContent ?? "").includes(t)));
}

// ------------------------------------------------------------------ build (spec 5)
interface Ctx { q: QueryEngine; fmt: "css" | "xpath"; searchRoot: Root; target: Element; opts: PickerOptions; allowDescendant: boolean }

const tagOf = (el: Element) => el.localName.toLowerCase();
const writeOne = (p: Pattern, fmt: "css" | "xpath") => write([{ ...p, relation: "descendant" }], fmt);

function isUnique(ctx: Ctx, p: Pattern, el: Element, scope: "global" | "local"): boolean {
  const root = scope === "global" ? ctx.searchRoot : (el.parentNode as Root | null);
  if (!root) return false;
  return ctx.q.isExactly(ctx.fmt, root, writeOne(p, ctx.fmt), el);
}

/** Spec 5.2: priority attributes present on the element first, then the rest in natural order. */
function orderedAttributeNames(el: Element, opts: PickerOptions): string[] {
  const priority = opts.attributePriority ?? DEFAULT_ATTRIBUTE_PRIORITY;
  const present = priority.filter((n) => el.hasAttribute(n));
  const rest = Array.from(el.attributes).map((a) => a.name).filter((n) => !present.includes(n));
  return [...present, ...rest];
}

/** Spec 5.2: add attributes one by one; stop at the first unique combination; discard if never unique. */
function attributePattern(ctx: Ctx, el: Element, scope: "global" | "local"): Pattern | null {
  const names = orderedAttributeNames(el, ctx.opts);
  if (!names.length) return null;
  const p = emptyPattern(tagOf(el));
  let added = 0;
  for (const name of names) {
    const raw = el.getAttribute(name) ?? "";
    if (name === "class" && raw.length < MAX_VALUE_LENGTH) {
      // class is split into class names (line breaks are whitespace here, so the class list survives)
      let classes = raw.split(/\s+/).filter(Boolean);
      if (ctx.opts.excludeDynamicValues) classes = classes.filter((c) => !isDynamicValue(c));
      if (!classes.length) continue;
      p.classes.push(...classes);
    } else {
      if (ctx.opts.excludeDynamicValues && raw && isDynamicValue(raw)) continue;
      const presenceOnly = /[\r\n]/.test(raw) || raw.length >= MAX_VALUE_LENGTH;
      p.attrs.push({ name, value: presenceOnly ? null : raw });
    }
    added++;
    if (isUnique(ctx, p, el, scope)) return p;
  }
  void added;
  return null; // never unique → discard the whole attribute pattern (spec 5.2 step 6)
}

/** Spec 5.5 (XPath/jQuery): add text lines until unique within the parent. */
function textPattern(ctx: Ctx, el: Element): Pattern | null {
  const lines = (el.textContent ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  const p = emptyPattern(tagOf(el));
  for (const line of lines) {
    p.texts.push(line);
    if (isUnique(ctx, p, el, "local")) return p;
  }
  return null;
}

/** Spec 5.5 (XPath, picked element only): "has a descendant that is …" predicate. */
function descendantPattern(ctx: Ctx, el: Element): Pattern | null {
  const descendants = Array.from(el.querySelectorAll("*")).slice(0, MAX_DESCENDANTS);
  for (const d of descendants) {
    const rel = generatePath(d, el, "xpath", ctx.opts, ctx.q, false); // selector of d relative to el (no nested descendant tests)
    if (!rel || !rel.length) continue;
    const written = write(rel, "xpath");
    if (written.includes("count(preceding-sibling::*)")) continue; // spec: skip paths containing nth-child
    const p = emptyPattern(tagOf(el));
    p.descendants.push(written);
    if (isUnique(ctx, p, el, "local")) return p;
  }
  return null;
}

/** Spec 5.1: climb from the target, at most one pattern per element, prepending to the path. */
function climb(ctx: Ctx): Pattern[] {
  const path: Pattern[] = [];
  let el: Element = ctx.target;
  for (;;) {
    const parent = el.parentNode;
    let p: Pattern | null = null;
    let stop = false;
    const tag = emptyPattern(tagOf(el));
    if ((p = attributePattern(ctx, el, "global"))) stop = true; // 1
    else if (isUnique(ctx, tag, el, "global")) { p = tag; stop = true; } // 2
    else if ((p = attributePattern(ctx, el, "local"))) { /* 3 */ }
    else if (isUnique(ctx, tag, el, "local")) p = tag; // 4
    else if (ctx.fmt === "xpath" && el === ctx.target && ctx.allowDescendant && (p = descendantPattern(ctx, el))) { /* 5.5 descendant */ }
    else if (ctx.fmt === "xpath" && (p = textPattern(ctx, el))) { /* 5.5 text */ }
    else if (parent && parent.nodeType === Node.ELEMENT_NODE) {
      // 5: position, no tag, direct child, nth-child among element children
      const n = Array.from((parent as Element).children).indexOf(el) + 1;
      p = { ...emptyPattern(), relation: "child", position: { kind: "nth-child", n } };
    } // parent is a document or shadow root → no position pattern; the element adds nothing
    if (p) path.unshift(p);
    if (stop || el === ctx.searchRoot || !parent || parent.nodeType !== Node.ELEMENT_NODE || parent === ctx.searchRoot) break;
    el = parent as Element;
  }
  return path;
}

// ------------------------------------------------------------------ simplify (spec 6)
function simplifyPattern(ctx: Ctx, path: Pattern[], i: number): Pattern {
  let p: Pattern = structuredClone(path[i]!);
  const last = i === path.length - 1;
  const ok = (cand: Pattern) => ctx.q.isExactly(ctx.fmt, ctx.searchRoot, write(path.map((x, k) => (k === i ? cand : x)), ctx.fmt), ctx.target);
  const attempt = (cand: Pattern) => { if (ok(cand)) { p = cand; return true; } return false; };

  // 1. trailing text conditions (only when something follows)
  if (!last) while (p.texts.length && attempt({ ...p, texts: p.texts.slice(0, -1) })) { /* keep removing */ }
  // 2a. strip values, last attribute first; stop at the first failure
  for (let j = p.attrs.length - 1; j >= 0; j--) {
    if (p.attrs[j]!.value === null) continue;
    const attrs = p.attrs.map((a, k) => (k === j ? { ...a, value: null } : a));
    if (!attempt({ ...p, attrs })) break;
  }
  // 2b. remove attributes from the end; the tag is never removed
  while (p.attrs.length && attempt({ ...p, attrs: p.attrs.slice(0, -1) })) { /* keep removing */ }
  // 3. child → descendant
  if (p.relation === "child") attempt({ ...p, relation: "descendant" });
  // 4. trailing descendant predicates (XPath, only when something follows)
  if (!last) while (p.descendants.length && attempt({ ...p, descendants: p.descendants.slice(0, -1) })) { /* keep removing */ }
  // 5. nth-child → nth-of-type (same n)
  if (p.position?.kind === "nth-child") attempt({ ...p, position: { kind: "nth-of-type", n: p.position.n } });
  // 6. classes: shortest first, drop the longest while unique, never below one
  if (p.classes.length > 1) {
    p = { ...p, classes: [...p.classes].sort((a, b) => a.length - b.length) };
    while (p.classes.length > 1 && attempt({ ...p, classes: p.classes.slice(0, -1) })) { /* keep removing */ }
    if (p.classes.length > 2) {
      const classSel = p.classes.map((c) => (isValidCssIdent(c) ? `.${cssEscape(c)}` : `[class~="${cssEscape(c)}"]`)).join("");
      let container: Element | undefined;
      try { container = Array.from(ctx.searchRoot.querySelectorAll(classSel)).find((e) => e.contains(ctx.target)); } catch { /* ignore */ }
      if (container) attempt({ ...p, tag: tagOf(container), classes: [] });
    }
  }
  return p;
}

function simplify(ctx: Ctx, built: Pattern[]): Pattern[] {
  if (!built.length) return built;
  const P = built.map((p) => structuredClone(p));
  const lastIdx = P.length - 1;
  // 6.1 step 1: a trailing position pattern is simplified first, in the full path
  if (P[lastIdx]!.position) P[lastIdx] = simplifyPattern(ctx, P, lastIdx);
  // 6.1 step 2: from the second-to-last back to the first, drop redundant ancestors
  let kept: Pattern[] = [P[lastIdx]!];
  for (let i = lastIdx - 1; i >= 0; i--) {
    const without = [...P.slice(0, i), ...kept];
    if (ctx.q.isExactly(ctx.fmt, ctx.searchRoot, write(without, ctx.fmt), ctx.target)) continue; // redundant
    const withIt = [...P.slice(0, i), P[i]!, ...kept];
    kept = [simplifyPattern(ctx, withIt, i), ...kept];
  }
  // 6.1 step 3: first and last patterns once more against the final path
  kept[0] = simplifyPattern(ctx, kept, 0);
  if (kept.length > 1) kept[kept.length - 1] = simplifyPattern(ctx, kept, kept.length - 1);
  return kept;
}

/** Build + simplify for one element in one format. Returns null for XPath inside shadow DOM. */
export function generatePath(target: Element, searchRoot: Root, fmt: "css" | "xpath", opts: PickerOptions, q = new QueryEngine(), allowDescendant = true): Pattern[] | null {
  if (fmt === "xpath" && isShadowRoot(target.getRootNode())) return null; // spec 8.3: XPath can't cross shadow roots
  const ctx: Ctx = { q, fmt, searchRoot, target, opts, allowDescendant };
  return simplify(ctx, climb(ctx));
}

// ------------------------------------------------------------------ jQuery (spec 8.2)
export function generateJquery(target: Element, q = new QueryEngine()): string {
  const parent = target.parentNode as Root | null;
  const lines = (target.textContent ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!parent || !lines.length) return "";
  const tag = tagOf(target);
  const texts: string[] = [];
  for (const line of lines) {
    texts.push(line);
    const sel = tag + texts.map((t) => `:contains(${jqString(t)})`).join("");
    const r = q.run("jquery", parent, sel);
    if (!Array.isArray(r) || r.length === 0) return ""; // no match: give up
    if (r.length === 1) return sel; // exactly one (parent-scoped, spec 8.2)
  }
  return "";
}

// ------------------------------------------------------------------ public API (spec 10)
export function generatePickerSelectors(target: Element, opts: PickerOptions = {}, q = new QueryEngine()): PickerResult {
  const formats = opts.formats ?? ["css", "xpath", "jquery"];
  const doc = target.ownerDocument;
  const ownRoot = target.getRootNode();
  // Spec 9.1: the picked element's trials run against the page document (even inside shadow DOM).
  const searchRoot: Root = opts.shadowSearchRoot === "shadow-root" && isShadowRoot(ownRoot) ? ownRoot : doc;
  const css = formats.includes("css") ? write(generatePath(target, searchRoot, "css", opts, q) ?? [], "css") : "";
  const xp = formats.includes("xpath") ? generatePath(target, doc, "xpath", opts, q) : null;
  const jquery = formats.includes("jquery") ? generateJquery(target, q) : "";
  // Each host gets its own selector, generated in the root where that host lives.
  const shadowHosts = shadowHostsOf(target).map((h) => write(generatePath(h, h.getRootNode() as Root, "css", opts, q) ?? [], "css"));
  return { css, xpath: xp ? write(xp, "xpath") : "", jquery, shadowHosts };
}

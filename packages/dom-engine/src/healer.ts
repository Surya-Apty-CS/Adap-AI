/**
 * Self-healing, page side: when a step's stored selectors find nothing, look for the element by what people
 * see. The step's labels (its stored name, its story label, the bold words of its instruction, elements people
 * used instead) are matched against every interactive element's accessible name, visible caption, placeholder
 * and key; each hit is scored (label quality, role, visibility, screen area, nearby text) and described with
 * metadata the server (and the AI, for an unclear choice) decides from.
 *
 * Pure DOM, no application knowledge: roles, names and layout only. Values are never read.
 */
import { accessibleName } from "./accessible-name.js";
import { areaText, nearText, ROLE_FAMILY } from "./doc-runtime/index.js";
import { isPlaceholderName } from "./field-label.js";
import { isInteractive, roleOf } from "./roles.js";
import { collectAttributes, TEST_ID_ATTRS } from "./stability.js";
import { composedParent, walkDeep } from "./traverse.js";
import { keyLabel, visualLabel } from "./visual-label.js";

export type HealMatchKind = "exact" | "near" | "prefix" | "contains" | "words";

export interface HealWant {
  /** Labels to look for, most trusted first (the stored name, the story label, the instruction's bold words). */
  labels: string[];
  /** The role the step expects (button, textbox…): same-family roles count, others score lower. */
  role?: string | undefined;
  /** Screen area / nearby text from the step's description. */
  area?: string | undefined;
  near?: string | undefined;
}

export interface HealHit {
  el: Element;
  key: string;
  role: string;
  name: string;
  label?: string;
  tag: string;
  area: string;
  near: string;
  match: HealMatchKind;
  matchedLabel: string;
  visible: boolean;
  inView: boolean;
  rect: { x: number; y: number; w: number; h: number };
  attrs: Record<string, string>;
  score: number;
}

const FIELDISH = /^(textbox|combobox|searchbox|spinbutton|listbox|checkbox|radio|switch|slider)$/;
export const normLabel = (s: string): string => s.replace(/\s+/g, " ").replace(/\s*[*:]\s*$/, "").trim().toLowerCase();
const words = (s: string) => new Set(normLabel(s).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1));
/**
 * A plural, a count or an ellipsis after the label is the same control ("Filters", "Filter (2)", "Search...").
 * A bare number only after a space and never after a label ending in a digit: "Line 1" is not "Line 10".
 */
const NEAR_SUFFIX = /^(e?s|\s*\(\d+\)|\s+\d+|\s*(\.{3}|…))$/;
const nearSuffix = (short: string, rest: string) => NEAR_SUFFIX.test(rest) && !(/\d$/.test(short) && /^\d/.test(rest));

/** How well `have` (an element's name) matches `want` (a step label): 0 when it doesn't. */
export function labelMatch(want: string, have: string): { kind: HealMatchKind; quality: number } | null {
  const w = normLabel(want), h = normLabel(have);
  if (!w || !h) return null;
  if (w === h) return { kind: "exact", quality: 1 };
  if ((h.startsWith(w) && nearSuffix(w, h.slice(w.length))) || (w.startsWith(h) && nearSuffix(h, w.slice(h.length)))) return { kind: "near", quality: 0.85 };
  // Different numbers on the same words ("Line 1" / "Line 10", "Address Line 1" / "Address Line 2") are different controls.
  if (/\d/.test(w) && /\d/.test(h) && w.replace(/\d+/g, "#") === h.replace(/\d+/g, "#")) return null;
  const short = Math.min(w.length, h.length);
  if (short >= 3 && (h.startsWith(w) || w.startsWith(h))) return { kind: "prefix", quality: 0.6 };
  if (short >= 3 && (h.includes(w) || w.includes(h))) return { kind: "contains", quality: 0.45 };
  const a = words(w), b = words(h);
  if (!a.size || !b.size) return null;
  let both = 0;
  for (const x of a) if (b.has(x)) both++;
  const j = both / (a.size + b.size - both);
  return j >= 0.5 ? { kind: "words", quality: 0.25 + 0.3 * j } : null;
}

function shown(el: Element): boolean {
  const h = el as HTMLElement;
  if (typeof h.checkVisibility === "function") {
    if (!h.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  for (let c: Element | null = el; c; c = c.parentElement) if (c.hasAttribute("hidden") || (c as HTMLElement).style?.display === "none") return false;
  return true; // jsdom: no layout
}

/** The names a person would call this element by: accessible name, caption, placeholder/title, its key. */
function namesOf(el: Element, name: string): string[] {
  const out = [name];
  const fieldish = FIELDISH.test(roleOf(el));
  if (fieldish || isPlaceholderName(name)) {
    try { const v = visualLabel(el); if (v) out.push(v); } catch { /* hostile DOM */ }
    const k = keyLabel(el);
    if (k) out.push(k);
  }
  for (const a of ["placeholder", "title", "aria-label"]) { const v = el.getAttribute(a); if (v) out.push(v); }
  return [...new Set(out.map((x) => x.trim()).filter((x) => x && x.length <= 200))];
}

/**
 * Elements on the page that may be the step's target, best first (at most `max`). `skip` leaves out the
 * extension's own UI. An element matched by several labels keeps its best match.
 */
export function healCandidates(doc: Document, want: HealWant, opts: { max?: number; skip?: (el: Element) => boolean } = {}): HealHit[] {
  const labels = [...new Set(want.labels.map((l) => l.trim()).filter((l) => l.length >= 2 && l.length <= 200))];
  if (!labels.length) return [];
  const family = want.role ? ROLE_FAMILY[want.role] ?? [want.role] : null;
  const area = want.area ? normLabel(want.area) : "";
  const near = want.near ? normLabel(want.near) : "";
  const vw = doc.defaultView?.innerWidth ?? 1280, vh = doc.defaultView?.innerHeight ?? 800;
  // Cheap pre-filter: the words of the labels (a name is computed only for elements that may carry one of them).
  const labelWords = [...new Set(labels.flatMap((l) => [...words(l)]))];
  const hits: HealHit[] = [];
  walkDeep(doc, (el) => {
    if (!isInteractive(el) || opts.skip?.(el)) return;
    // Fields are named by captions outside them: always checked. Anything else must carry a label word somewhere.
    if (!FIELDISH.test(roleOf(el))) {
      // A button's caption may be its value (<input type=submit value=Save>) or an image's alt text (icon buttons).
      const caption = el instanceof HTMLInputElement && /^(submit|button|reset|image)$/.test(el.type) ? el.value : "";
      const icons = [...el.querySelectorAll("img[alt], svg title")].slice(0, 5).map((n) => n.getAttribute("alt") ?? n.textContent ?? "").join(" ");
      const cheap = `${el.textContent ?? ""} ${caption} ${icons} ${el.getAttribute("alt") ?? ""} ${el.getAttribute("aria-label") ?? ""} ${el.getAttribute("title") ?? ""} ${el.getAttribute("placeholder") ?? ""} ${el.getAttribute("aria-labelledby") ? "\u0001" : ""}`.toLowerCase();
      if (!cheap.includes("\u0001") && !labelWords.some((w) => cheap.includes(w))) return;
    }
    let name = "";
    try { name = accessibleName(el, 200).name; } catch { return; }
    const names = namesOf(el, name);
    let best: { kind: HealMatchKind; quality: number; label: string; index: number } | null = null;
    labels.forEach((l, index) => {
      for (const n of names) {
        const m = labelMatch(l, n);
        // Earlier labels are more trusted: a small edge for them on equal quality.
        if (m && (!best || m.quality - index * 0.02 > best.quality - best.index * 0.02)) best = { ...m, label: l, index };
      }
    });
    if (!best) return;
    const b = best as { kind: HealMatchKind; quality: number; label: string; index: number };
    const role = roleOf(el);
    const roleFit = !family ? 0 : role === family[0] ? 15 : family.includes(role) ? 8 : -12;
    const visible = shown(el);
    const r = el.getBoundingClientRect();
    const inView = visible && r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw;
    const areaT = areaText(el), nearT = normLabel(nearText(el)).slice(0, 2000);
    let score = b.quality * 60 + roleFit + (visible ? 15 : -30) + (inView ? 5 : 0) - b.index * 2;
    if (area && areaT.includes(area)) score += 10;
    if (near && nearT.includes(near)) score += 5;
    const label = names.find((n) => n !== name);
    hits.push({
      el, key: `${role}|${normLabel(name)}`.slice(0, 240), role, name: name.slice(0, 200), ...(label ? { label: label.slice(0, 200) } : {}),
      tag: el.localName.slice(0, 30), area: areaT.slice(0, 300), near: nearT.slice(0, 200), match: b.kind, matchedLabel: b.label.slice(0, 200),
      visible, inView, rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
      // Identity attributes only: other data-* attributes often carry record values.
      attrs: Object.fromEntries(Object.entries(collectAttributes(el).stable).filter(([k]) => !k.startsWith("data-") || TEST_ID_ATTRS.includes(k)).slice(0, 8).map(([k, v]) => [k, v.slice(0, 120)])),
      score: Math.round(score * 10) / 10,
    });
  });
  // The same control reached twice (a label element wrapping an input): keep the better one.
  const seen = new Set<Element>();
  return hits.sort((a, b) => b.score - a.score).filter((h) => {
    for (let c: Element | null = h.el; c; c = composedParent(c)) if (seen.has(c)) return false;
    seen.add(h.el);
    return true;
  }).slice(0, opts.max ?? 12);
}

/**
 * The labels a step can be found by, most trusted first: its stored element name, its story label, the bold
 * words of its instruction, then other names people used for it. Placeholder names ("Select One") are dropped.
 */
export function stepLabels(step: { element?: { name: string } | undefined; target?: { label: string } | undefined; instruction: string }, extra: string[] = []): string[] {
  const bold = [...step.instruction.matchAll(/\*\*(.+?)\*\*/g)].map((m) => m[1]!);
  const all = [step.element?.name ?? "", step.target?.label ?? "", ...bold, ...extra];
  return [...new Set(all.map((x) => x.trim()).filter((x) => x && !isPlaceholderName(x)))];
}

/**
 * DOM side of document-sourced guidance (field tips, validation rules, "show me"):
 * find fields by their visible label, read values, evaluate conditions, append templates,
 * block/unblock buttons. Pure DOM: runs in the extension's content script and in jsdom tests.
 */
import { accessibleName } from "../accessible-name.js";
import { resolveOne } from "../analyze.js";
import { isInteractive, roleOf } from "../roles.js";
import { composedParent, walkDeep } from "../traverse.js";
import { isPlaceholderName } from "../field-label.js";
import { keyLabel, visualLabel } from "../visual-label.js";

export interface Anchor {
  label: string;
  role?: string | undefined;
  match?: "exact" | "prefix" | "contains" | undefined;
  element?: { selectors: { strategy: string; value: string; shadowHostPath: string[] }[] } | undefined;
}
export interface Cond { field: Anchor; op: string; value?: string | undefined }

/** A human description of where an element is (from a story): label, role, screen area, nearby text. */
export interface Locator {
  label: string;
  role?: string | undefined;
  area?: string | undefined;
  near?: string | undefined;
  match?: "exact" | "prefix" | "contains" | undefined;
  nth?: number | undefined;
}

/** Roles a person would call by the same word ("click X" works for a button, a link or a menu item). */
export const ROLE_FAMILY: Record<string, string[]> = {
  button: ["button", "link", "menuitem", "tab", "option"], link: ["link", "button", "menuitem", "tab"],
  menuitem: ["menuitem", "option", "button", "link"], tab: ["tab", "button", "link"], option: ["option", "menuitem", "button", "checkbox", "radio"],
  combobox: ["combobox", "listbox", "textbox", "searchbox"], listbox: ["listbox", "combobox"], textbox: ["textbox", "searchbox", "combobox"],
  searchbox: ["searchbox", "textbox", "combobox"], checkbox: ["checkbox", "switch", "menuitemcheckbox"], radio: ["radio", "menuitemradio", "option"],
};

/** Titles of the containers around an element (dialog, form, section, panel, landmark), nearest first. */
export function areaText(el: Element): string {
  const parts: string[] = [];
  let depth = 0;
  for (let c = composedParent(el); c && depth < 12; c = composedParent(c), depth++) {
    const label = c.getAttribute("aria-label") ?? "";
    const labelledBy = c.getAttribute("aria-labelledby");
    let byText = "";
    if (labelledBy) { try { byText = labelledBy.split(/\s+/).map((id) => (c!.getRootNode() as Document).getElementById?.(id)?.textContent ?? "").join(" "); } catch { /* ignore */ } }
    const h = c.querySelector?.(":scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > header, :scope > legend, :scope > [role=heading], :scope > * > h2, :scope > * > h3");
    parts.push(label, byText, h?.textContent ?? "");
  }
  return norm(parts.join(" | "));
}
export function nearText(el: Element): string {
  let c: Element | null = el;
  for (let i = 0; i < 3 && c; i++) c = composedParent(c);
  return norm((c ?? el).textContent ?? "").slice(0, 2000);
}

const NEAR_EXACT = /^(e?s|\s*\(\d+\)|\s*\d+|\s*(\.{3}|…)|\s*[:*])$/;
const norm = (s: string) => s.replace(/\s+/g, " ").replace(/\s*\*\s*$/, "").trim().toLowerCase();

const visible = (el: Element) => {
  const h = el as HTMLElement;
  if (typeof h.checkVisibility === "function" && !h.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  if (typeof h.checkVisibility !== "function") { // jsdom: no layout
    for (let c: Element | null = el; c; c = c.parentElement) if (c.hasAttribute("hidden") || (c as HTMLElement).style?.display === "none") return false;
    return true;
  }
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
};

/** A placeholder-named field's other names: the caption shown next to it, its id/name key ("contactType" → "Contact Type"). */
function derivedLabels(el: Element): string[] {
  let caption: string | null = null;
  try { caption = visualLabel(el); } catch { /* hostile DOM */ }
  return [caption, keyLabel(el)].filter((x): x is string => !!x);
}

/** One pass over the page: accessible name → interactive elements. Rebuild after DOM changes. */
export class LabelIndex {
  private byName = new Map<string, { el: Element; role: string }[]>();
  constructor(private doc: Document = document) {
    walkDeep(doc, (el) => {
      if (!isInteractive(el)) return;
      let name = "";
      try { name = accessibleName(el, 200).name; } catch { return; }
      // Placeholder-only names ("Select One"): also index the field by its caption and its wrapper's id/name.
      const derived = isPlaceholderName(name) ? derivedLabels(el) : [];
      for (const k of new Set([norm(name), ...derived.map(norm)])) {
        if (k) (this.byName.get(k) ?? this.byName.set(k, []).get(k)!).push({ el, role: roleOf(el) });
      }
    });
  }

  /**
   * Find an element from a human description: label (exact, then prefix, then contains), a compatible
   * role, the screen area it is in, nearby text. Visible elements first; ties broken by reading order
   * (nth). Used when a step's selectors no longer match, or the step only has a description.
   */
  locate(loc: Locator): Element | null {
    const want = norm(loc.label);
    if (!want) return null;
    const family = loc.role ? ROLE_FAMILY[loc.role] ?? [loc.role] : null;
    const area = loc.area ? norm(loc.area) : "";
    const near = loc.near ? norm(loc.near) : "";
    const scored: { el: Element; score: number }[] = [];
    for (const [name, list] of this.byName) {
      // Exact beats prefix beats contains; "exact" in the story is a preference, not a filter, so a renamed
      // "Filters" button still matches a story that says "Filter".
      // But a longer label is another control ("New" is not "New Contact"): beyond the exact name, only a
      // plural, a count or an ellipsis ("Filters", "Filter (2)", "Search...") unless the story allows more.
      const loose = loc.match === "prefix" || loc.match === "contains";
      const how = name === want ? 3
        : name.startsWith(want) && (loose || NEAR_EXACT.test(name.slice(want.length))) ? 2
        : loc.match === "contains" && name.includes(want) ? 1 : 0;
      if (!how) continue;
      for (const x of list) {
        const roleRank = !family ? 0 : x.role === family[0] ? 3 : family.includes(x.role) ? 1 : -1;
        if (roleRank < 0) continue;
        let score = how * 4 + roleRank + (visible(x.el) ? 20 : 0);
        if (area && areaText(x.el).includes(area)) score += 6;
        if (near && nearText(x.el).includes(near)) score += 3;
        scored.push({ el: x.el, score });
      }
    }
    if (!scored.length) return null;
    // Reading order matters for nth: sort by DOM position, then keep the best-scoring group.
    scored.sort((a, b) => (a.el === b.el ? 0 : a.el.compareDocumentPosition(b.el) & 4 ? -1 : 1));
    const top = Math.max(...scored.map((s) => s.score));
    const best = scored.filter((s) => s.score === top);
    return (best[(loc.nth ?? 1) - 1] ?? best[0])!.el;
  }

  /** Verified selectors first (from discovery), then the label. Visible elements win. */
  find(a: Anchor): Element | null {
    for (const s of a.element?.selectors ?? []) {
      try {
        const el = resolveOne(this.doc, s as Parameters<typeof resolveOne>[1]);
        if (el && visible(el)) return el;
      } catch { /* try next */ }
    }
    const want = norm(a.label);
    const cands: Element[] = [];
    for (const [name, list] of this.byName) {
      const ok = a.match === "prefix" ? name.startsWith(want) : a.match === "contains" ? name.includes(want) : name === want;
      if (!ok) continue;
      for (const x of list) if (!a.role || x.role === a.role) cands.push(x.el);
    }
    return cands.find(visible) ?? cands[0] ?? null;
  }
}

/** The value a user sees in a field (option text for selects, not the option's internal value). */
export function readValue(el: Element): string {
  if (el instanceof HTMLSelectElement) return (el.selectedOptions[0]?.textContent ?? "").trim();
  if (el instanceof HTMLInputElement) return el.type === "checkbox" || el.type === "radio" ? String(el.checked) : el.value.trim();
  if (el instanceof HTMLTextAreaElement) return el.value;
  const inner = el.querySelector?.("input, textarea") as HTMLInputElement | null;
  if (inner) return inner.value.trim();
  return (el.textContent ?? "").replace(/\s+/g, " ").trim();
}

export function testValue(value: string | null, op: string, expected = ""): boolean {
  if (value === null) return false; // field not on the page → condition can't be confirmed
  const v = value.trim().toLowerCase(), e = expected.trim().toLowerCase();
  const num = (s: string) => Number(s.replace(/[^0-9.\-]/g, ""));
  switch (op) {
    case "equals": return v === e;
    case "not-equals": return v !== e;
    case "contains": return v.includes(e);
    case "starts-with": return v.startsWith(e);
    case "matches": try { return new RegExp(expected, "im").test(value); } catch { return false; }
    case "number-equals": return value.trim() !== "" && num(value) === num(expected);
    case "number-not-equals": return value.trim() !== "" && !Number.isNaN(num(value)) && num(value) !== num(expected);
    case "empty": return v === "";
    case "not-empty": return v !== "";
    default: return false;
  }
}

export function evaluate(index: LabelIndex, conds: Cond[]): boolean {
  return conds.every((c) => {
    const el = index.find(c.field);
    return testValue(el ? readValue(el) : null, c.op, c.value ?? "");
  });
}

/**
 * Is the field complete? With a pattern: the pattern matches. With a numbered template
 * ("1. Current scope: …"): every numbered item has an answer after its label (a bare inserted
 * template is NOT complete). Otherwise: not empty.
 */
export function isComplete(value: string, pattern?: string, template?: string): boolean {
  if (pattern) { try { return new RegExp(pattern, "im").test(value); } catch { return false; } }
  if (template) {
    const lines = value.split(/\r?\n/);
    return template.split(/\r?\n/).every((tl) => {
      const n = tl.match(/^\s*(\d+)\./)?.[1];
      if (!n) return true;
      const label = tl.replace(/^\s*\d+\.\s*/, "").replace(/:\s*$/, "").trim().toLowerCase();
      return lines.some((l) => {
        if (!new RegExp(`^\\s*${n}\\.`).test(l)) return false;
        let rest = l.replace(/^\s*\d+\.\s*/, "");
        if (rest.toLowerCase().startsWith(label)) rest = rest.slice(label.length);
        return rest.replace(/^[\s:\-–—]+/, "").trim().length > 0;
      });
    });
  }
  return value.trim() !== "";
}

/** Append text to a field, keeping what's there (framework-safe native setter + input/change events). */
export function appendText(el: Element, text: string): boolean {
  const target = (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el : el.querySelector?.("textarea, input")) as HTMLTextAreaElement | HTMLInputElement | null;
  if (target) {
    const next = target.value ? `${target.value.replace(/\s+$/, "")}\n${text}` : text;
    const proto = Object.getPrototypeOf(target) as object;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(target, next); else target.value = next;
    target.dispatchEvent(new Event("input", { bubbles: true }));
    target.dispatchEvent(new Event("change", { bubbles: true }));
    target.focus();
    return true;
  }
  if ((el as HTMLElement).isContentEditable) {
    (el as HTMLElement).append(document.createElement("br"), document.createTextNode(text));
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }
  return false;
}

/**
 * Block/unblock a button for a rule. Native buttons are disabled; every button also gets a
 * capture-phase click guard and aria-disabled, so custom widgets are covered too. Fully reversible.
 */
const blocked = new Map<Element, { rules: Set<string>; wasDisabled: boolean; opacity: string }>();
let guardInstalled = false;
function installGuard(doc: Document, onBlockedClick: (el: Element, ruleIds: string[]) => void) {
  if (guardInstalled) return;
  guardInstalled = true;
  doc.addEventListener("click", (e) => {
    for (const [el, st] of blocked) {
      if (e.composedPath().includes(el)) { e.preventDefault(); e.stopImmediatePropagation(); onBlockedClick(el, [...st.rules]); return; }
    }
  }, true);
}
export function setBlocked(el: Element, ruleId: string, on: boolean, onBlockedClick: (el: Element, ruleIds: string[]) => void = () => {}): void {
  installGuard(el.ownerDocument, onBlockedClick);
  const h = el as HTMLElement & { disabled?: boolean };
  let st = blocked.get(el);
  if (on) {
    if (!st) {
      st = { rules: new Set(), wasDisabled: !!h.disabled, opacity: h.style.opacity };
      blocked.set(el, st);
      if ("disabled" in h) h.disabled = true;
      h.setAttribute("aria-disabled", "true");
      h.style.opacity = "0.5";
    }
    st.rules.add(ruleId);
  } else if (st) {
    st.rules.delete(ruleId);
    if (!st.rules.size) {
      blocked.delete(el);
      if ("disabled" in h) h.disabled = st.wasDisabled;
      h.removeAttribute("aria-disabled");
      h.style.opacity = st.opacity;
    }
  }
}
export const isBlocked = (el: Element) => blocked.has(el);

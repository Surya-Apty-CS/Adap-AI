/**
 * Simplified accessible-name computation (a subset of W3C "AccName 1.2").
 * Covers what real forms use: aria-labelledby, aria-label, <label>, title, placeholder,
 * text content, alt, and button value attributes. Never reads what a user typed.
 * Limits: no CSS ::before/::after content, no recursive embedded-control rules.
 */
import { clean } from "./text.js";
import { roleOf } from "./roles.js";
import type { RawElement } from "./types.js";

type NameSource = RawElement["nameSource"];
const NAME_FROM_CONTENT = new Set(["button", "link", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "treeitem", "switch", "checkbox", "radio"]);

function byId(el: Element, id: string): Element | null {
  const root = el.getRootNode() as Document | ShadowRoot;
  // Emulated ("synthetic") shadow roots THROW "Disallowed method getElementById on ShadowRoot".
  // So: try it, and fall back to an attribute query (seen in a real org run, 2026-10-27).
  try {
    if (typeof root.getElementById === "function") return root.getElementById(id);
  } catch { /* fall through */ }
  try {
    return (root as ParentNode).querySelector?.(`[id="${id.replace(/"/g, '\\"')}"]`) ?? null;
  } catch {
    return null;
  }
}

function visibleText(el: Element): string {
  // textContent (not innerText) so it works in jsdom; skip <script>/<style>, include img alt.
  let out = "";
  const walk = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) out += n.textContent ?? "";
    else if (n instanceof Element) {
      const tag = n.tagName.toLowerCase();
      if (tag === "script" || tag === "style" || n.getAttribute("aria-hidden") === "true") return;
      if (tag === "img") out += " " + (n.getAttribute("alt") ?? "") + " ";
      n.childNodes.forEach(walk);
      if (/^(div|p|li|br|td|th)$/.test(tag)) out += " ";
    }
  };
  walk(el);
  return out;
}

/** "To Do ListTo Do List" → "To Do List" (some apps repeat text for assistive tech). */
export function collapseRepeats(s: string): string {
  const m = s.match(/^(.{2,}?)(?:\s*\1)+$/);
  return m ? m[1]! : s;
}

export function accessibleName(el: Element, max = 80): { name: string; source: NameSource } {
  const r = computeName(el, max);
  return { ...r, name: collapseRepeats(r.name) };
}

function computeName(el: Element, max: number): { name: string; source: NameSource } {
  const labelledby = el.getAttribute("aria-labelledby");
  if (labelledby) {
    const text = labelledby.split(/\s+/).map((id) => byId(el, id)).filter(Boolean).map((n) => visibleText(n!)).join(" ");
    if (clean(text)) return { name: clean(text, max), source: "aria-labelledby" };
  }
  const aria = el.getAttribute("aria-label");
  if (aria && clean(aria)) return { name: clean(aria, max), source: "aria-label" };

  const labels = (el as HTMLInputElement).labels;
  if (labels && labels.length) {
    const text = Array.from(labels).map((l) => visibleText(l)).join(" ");
    if (clean(text)) return { name: clean(text.replace(/\*/g, ""), max), source: "label" };
  }

  const tag = el.tagName.toLowerCase();
  const type = (el.getAttribute("type") ?? "").toLowerCase();
  if (tag === "input" && ["submit", "button", "reset"].includes(type)) {
    const v = el.getAttribute("value") ?? (type === "submit" ? "Submit" : type === "reset" ? "Reset" : "");
    if (v) return { name: clean(v, max), source: "value-attr" };
  }
  if ((tag === "input" && type === "image") || tag === "img") {
    const alt = el.getAttribute("alt");
    if (alt) return { name: clean(alt, max), source: "alt" };
  }
  if (NAME_FROM_CONTENT.has(roleOf(el)) || tag === "summary") {
    const text = clean(visibleText(el), max);
    if (text) return { name: text, source: "content" };
  }
  const title = el.getAttribute("title");
  if (title && clean(title)) return { name: clean(title, max), source: "title" };
  const placeholder = el.getAttribute("placeholder");
  if (placeholder && clean(placeholder)) return { name: clean(placeholder, max), source: "placeholder" };
  return { name: "", source: "none" };
}

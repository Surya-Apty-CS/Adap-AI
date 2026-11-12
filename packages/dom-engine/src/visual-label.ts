/**
 * The caption a person sees next to a form control that has no programmatic label.
 * Many component libraries (PrimeNG calendars and dropdowns, custom grids) render
 *   <div class="field"><span>Start Date *</span><p-calendar><input …></p-calendar></div>
 * with no <label for>, aria-label or aria-labelledby, so the accessible name is empty or a
 * placeholder ("Select One"). Guides must still say "Pick a date for **Start Date**", never
 * "this field". Used by discovery (stored on the element) and by the extension (live page).
 */
import { accessibleName } from "./accessible-name.js";
import { isPlaceholderName, labelFromKeys } from "./field-label.js";
import { clean } from "./text.js";
import { composedParent } from "./traverse.js";

/** Data-entry controls: a sibling containing one is another field's territory. */
const FIELD = 'input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=reset]), select, textarea, [role=combobox], [role=textbox], [role=searchbox], [role=listbox], [role=spinbutton], [role=checkbox], [role=radio], [role=switch], [contenteditable=""], [contenteditable=true]';
/** Buttons (a widget's own trigger, "Clear", "Today"): their text is never a caption, but they don't end the search. */
const BUTTON = 'button, [role=button], input[type=button], input[type=submit], input[type=reset]';
const TOGGLES = new Set(["checkbox", "radio", "switch"]);
/** Section titles, not field captions. */
const HEADING = /^(h[1-6]|legend|header|nav|table|thead|ul|ol)$/;
/** Where a field's own wrapper ends: never borrow captions from beyond these. */
const BOUNDARY = /^(form|fieldset|dialog|body|html|main|section|article|aside)$/;

/** "Start Date *" / "* Start Date:" / "Start Date (required)" → "Start Date". */
function tidy(s: string): string {
  return clean(s, 120).replace(/\s*\((required|optional)\)\s*$/i, "").replace(/^[\s*:]+|[\s*:]+$/g, "").trim();
}

/** A short caption: has a letter, at most 8 words / 60 characters, not a placeholder. */
function caption(text: string): string | null {
  const t = tidy(text);
  if (!t || t.length > 60 || t.split(/\s+/).length > 8 || !/\p{L}/u.test(t) || isPlaceholderName(t)) return null;
  return t;
}

function textOf(n: Node): string {
  if (n.nodeType === 3) return n.textContent ?? "";
  if (!(n instanceof Element)) return "";
  const tag = n.localName;
  if (tag === "script" || tag === "style" || tag === "template" || n.getAttribute("aria-hidden") === "true" || n.hasAttribute("hidden")) return "";
  let out = "";
  n.childNodes.forEach((c) => { out += textOf(c) + " "; });
  return out;
}

const hasField = (n: Node, self: Element) =>
  n instanceof Element && ((n !== self && n.matches(FIELD)) || [...n.querySelectorAll(FIELD)].some((x) => x !== self));

/**
 * Scan siblings in one direction for a caption. "stop" = another field or a section title ends
 * the search; "none" = nothing usable here, climb a level.
 */
function scan(start: Node | null, next: (n: Node) => Node | null, self: Element): string | "stop" | "none" {
  let checked = 0;
  for (let s = start; s && checked < 4; s = next(s)) {
    if (s.nodeType === 8) continue; // comment (Angular anchors)
    if (s instanceof Element) {
      if (HEADING.test(s.localName) || s.getAttribute("role") === "heading") return "stop";
      if (hasField(s, self)) return "stop";
      if (s.matches(BUTTON)) continue;
    }
    const t = textOf(s);
    if (!t.trim()) continue;
    checked++;
    const cap = caption(t);
    if (cap) return cap;
  }
  return "none";
}

/**
 * Nearest caption for the control: earlier siblings at each level (later ones first for
 * checkboxes/radios, whose text follows the box), climbing through the field's own wrappers,
 * stopping at another field, a section title, or a container that holds other fields too
 * (its earlier text is a section's, not this field's).
 */
export function visualLabel(el: Element): string | null {
  // In a table/grid row the neighbouring cells may be a record's values, never captions: use the column header only.
  const cell = dataCellOf(el);
  if (cell) return columnHeader(cell);
  const toggle = TOGGLES.has(el.getAttribute("role") ?? "") || (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio"));
  let c: Element = el;
  for (let depth = 0; depth < 6; depth++) {
    if (toggle) {
      const after = scan(c.nextSibling, (n) => n.nextSibling, el);
      if (after !== "none" && after !== "stop") return after;
    }
    const before = scan(c.previousSibling, (n) => n.previousSibling, el);
    if (before === "stop") return null;
    if (before !== "none") return before;
    const p = composedParent(c);
    if (!p || BOUNDARY.test(p.localName) || ["form", "dialog", "group", "radiogroup", "grid", "row"].includes(p.getAttribute("role") ?? "")) return null;
    // A container with other fields after us: its earlier text belongs to the section, not this field.
    for (let s = c.nextSibling; s; s = s.nextSibling) if (hasField(s, el)) return null;
    c = p;
  }
  return null;
}

/** The element's own name/id, then up to four ancestors' (nearest first), as a readable label. */
export function keyLabel(el: Element): string | null {
  const keys: (string | null)[] = [];
  for (let c: Element | null = el, i = 0; c && i < 5; c = c.parentElement, i++) keys.push(c.getAttribute("name"), c.id || null);
  return labelFromKeys(keys);
}

/** What to call a live control in guidance: its accessible name, else its caption, else its id/name key. Null if nothing usable. */
export function liveFieldLabel(el: Element): string | null {
  let name = "";
  try { name = accessibleName(el, 80).name; } catch { /* hostile DOM API */ }
  name = name.replace(/\s*\*\s*$/, "").trim();
  if (!isPlaceholderName(name)) return name;
  return visualLabel(el) ?? keyLabel(el);
}

/** The table/grid cell holding this node, if any. */
function dataCellOf(n: Element): Element | null {
  const cell = n.closest('td, [role="gridcell"], [role="cell"]');
  const table = cell?.closest('table, [role="grid"], [role="table"], [role="treegrid"]');
  // Any table cell: neighbouring cells may be record values, so only a column header may name the field.
  return cell && table ? cell : null;
}

/** The header text of a table/grid cell's column. */
function columnHeader(cell: Element): string | null {
  const row = cell.parentElement;
  const table = cell.closest('table, [role="grid"], [role="table"], [role="treegrid"]');
  if (!row || !table) return null;
  const idx = [...row.children].indexOf(cell);
  const head = table.querySelectorAll('th, [role="columnheader"]')[idx];
  return head ? caption(textOf(head)) : null;
}

export interface LabelHint { text: string; how: "left" | "above" | "nearby" | "placeholder" | "title" | "described-by" | "column" }

const FIELD_SEL = FIELD;
const rectOf = (e: Element) => e.getBoundingClientRect();
/** Visible elements with their own short, caption-like text (not inside a field or button). */
function captionLeaves(root: Element, self: Element, limit = 400): { el: Element; text: string; r: DOMRect }[] {
  const out: { el: Element; text: string; r: DOMRect }[] = [];
  const all = root.querySelectorAll("*");
  for (let i = 0; i < all.length && out.length < limit; i++) {
    const e = all[i]!;
    if (e === self || e.contains(self) || e.closest(`${FIELD_SEL}, ${BUTTON}, [role=option], [role=menuitem], script, style, template`)) continue;
    // Navigation, tabs, links and headings are page structure, not field captions.
    if (e.closest('a, [role=link], [role=tab], [role=tablist], nav, [role=navigation], [role=banner], header, h1, h2, h3, h4, h5, h6, [role=heading]')) continue;
    // Cell text in a table or grid is data (a record's values), not a caption.
    if (dataCellOf(e) || e.closest('[role="row"]')) continue;
    let own = "";
    e.childNodes.forEach((c) => { if (c.nodeType === 3) own += c.textContent ?? ""; });
    const cap = caption(own);
    if (!cap) continue;
    const r = rectOf(e);
    if (r.width <= 0 || r.height <= 0) continue;
    out.push({ el: e, text: cap, r });
  }
  return out;
}

/**
 * Candidate captions for a field with no usable label, for a reviewer (or a later rule) to pick from.
 * Geometry first, the way a person reads a form: a caption on the same line to the left, or just above,
 * with no other field in between. Then the nearest caption in the DOM (deeper than visualLabel looks,
 * and across sibling containers), placeholder, tooltip, aria-describedby text and a grid column header.
 * Short UI captions only (≤ 60 chars, ≤ 8 words): never a field's value.
 */
export function labelHints(el: Element): LabelHint[] {
  const hints: LabelHint[] = [];
  const add = (text: string | null | undefined, how: LabelHint["how"]) => {
    const t = text ? caption(text) : null;
    if (t && !hints.some((h) => h.text.toLowerCase() === t.toLowerCase())) hints.push({ text: t, how });
  };
  const f = rectOf(el);
  if (f.width > 0 && f.height > 0) {
    // Smallest ancestor (up to 12 levels, stopping at a dialog/form boundary's parent) holding a caption beside or above the field.
    let c: Element | null = composedParent(el);
    for (let depth = 0; c && depth < 12 && hints.length === 0; depth++, c = composedParent(c)) {
      const leaves = captionLeaves(c, el);
      const fields = [...c.querySelectorAll(FIELD_SEL)].filter((x) => x !== el && !x.contains(el) && !el.contains(x)).map(rectOf).filter((r) => r.width > 0);
      const cy = f.top + f.height / 2;
      let best: { text: string; how: "left" | "above"; d: number } | null = null;
      for (const l of leaves) {
        const ly = l.r.top + l.r.height / 2;
        // Left, same line.
        if (l.r.right <= f.left + 4 && Math.abs(ly - cy) <= Math.max(14, f.height / 2) && f.left - l.r.right < 420) {
          const between = fields.some((r) => Math.abs(r.top + r.height / 2 - cy) < f.height && r.left >= l.r.right - 2 && r.right <= f.left + 2);
          const d = f.left - l.r.right;
          if (!between && (!best || d < best.d)) best = { text: l.text, how: "left", d };
        }
        // Above, overlapping columns.
        if (l.r.bottom <= f.top + 4 && f.top - l.r.bottom < 48 && l.r.left < f.right && l.r.right > f.left - 8) {
          const between = fields.some((r) => r.top >= l.r.bottom - 2 && r.bottom <= f.top + 2 && r.left < f.right && r.right > f.left);
          const d = (f.top - l.r.bottom) + Math.abs(l.r.left - f.left) / 10;
          if (!between && (!best || d < best.d)) best = { text: l.text, how: "above", d };
        }
      }
      if (best) add(best.text, best.how);
      if (BOUNDARY.test(c.localName) || ["dialog", "form"].includes(c.getAttribute("role") ?? "")) break;
    }
  }
  // Nearest DOM caption, deeper than visualLabel (component wrappers such as p-calendar > app-calendar > ng-component).
  let c: Element = el;
  for (let depth = 0; depth < 10; depth++) {
    const before = scan(c.previousSibling, (n) => n.previousSibling, el);
    if (before === "stop") break;
    if (before !== "none") { add(before, "nearby"); break; }
    const p = composedParent(c);
    if (!p || BOUNDARY.test(p.localName)) break;
    c = p;
  }
  add(el.getAttribute("placeholder"), "placeholder");
  add(el.getAttribute("title"), "title");
  for (const id of (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean)) add(el.ownerDocument.getElementById(id)?.textContent, "described-by");
  // A field inside a grid/table cell: the column header.
  const cell = dataCellOf(el);
  if (cell) add(columnHeader(cell), "column");
  return hints.slice(0, 4);
}

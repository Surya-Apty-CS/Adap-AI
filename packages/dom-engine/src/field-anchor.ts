/**
 * What a balloon should hold on to for a field: the field's own wrapper, not the deepest input.
 *
 * Lookups, comboboxes, date pickers and inline-edit cells often swap or re-create their inner input when
 * the user clicks (a display span becomes an input, a hidden <select> sits behind a widget, the input is
 * re-rendered on every keystroke). A balloon tied to that input loses its target the moment the user
 * engages. The wrapper around the field survives those swaps, so the balloon anchors there instead.
 *
 * The wrapper is the outermost ancestor that still holds only this one field and is about the field's
 * size (its label, icons, clear/calendar buttons and help text may be inside; another field may not).
 * Buttons, links, tabs, menu items and anything that isn't a field are returned unchanged: they are the
 * thing to click, and a wider box would point at the wrong control.
 */
import { composedParent, shadowRootOf } from "./traverse.js";

const FIELD_ROLES = /^(textbox|combobox|searchbox|spinbutton|listbox|checkbox|radio|switch|slider)$/;
const ACTION_ROLES = /^(button|link|tab|menuitem|menuitemcheckbox|menuitemradio|option|treeitem)$/;
/** Containers a field's wrapper never reaches past: forms, rows, lists, dialogs, page landmarks. */
const STOP_TAGS = /^(html|body|form|fieldset|dialog|table|thead|tbody|tfoot|tr|ul|ol|nav|header|footer|main|aside|section)$/;
const STOP_ROLES = /^(dialog|alertdialog|grid|treegrid|table|rowgroup|row|list|listbox|navigation|toolbar|tablist|menu|menubar|radiogroup|form|region|banner|main|tabpanel)$/;
/** A table cell is as wide as a field's wrapper goes (inline-edit grids replace the input, never the cell). */
const CELL = (el: Element) => /^(td|th)$/.test(el.localName) || /^(gridcell|cell)$/.test(el.getAttribute("role") ?? "");

/** An input-like control: something the user types into, picks from or ticks. */
export function isFieldControl(el: Element): boolean {
  const role = el.getAttribute("role");
  if (role && FIELD_ROLES.test(role)) return true;
  if (role && ACTION_ROLES.test(role)) return false;
  if (el.localName === "input") return !/^(button|submit|reset|image|hidden)$/i.test(el.getAttribute("type") ?? "");
  if (el.localName === "select" || el.localName === "textarea") return true;
  const ce = el.getAttribute("contenteditable");
  return ce === "" || ce === "true" || ce === "plaintext-only";
}

const hasBox = (el: Element) => {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
};

const shown = (el: Element) => {
  const h = el as HTMLElement;
  if (typeof h.checkVisibility === "function" && !h.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  return hasBox(el);
};

/** Composed containment (across shadow roots). */
function inside(node: Element, container: Element): boolean {
  for (let n: Element | null = node; n; n = composedParent(n)) if (n === container) return true;
  return false;
}

/**
 * Whether `scope` holds a visible field other than `target` (or the field's own parts around it).
 * Popup lists (listbox, options) don't count: an open dropdown inside the wrapper belongs to the field.
 * Past `limit` elements the scope is too big to be one field's wrapper.
 */
function holdsOtherField(scope: Element, target: Element, limit = 400): boolean {
  const stack: Element[] = [scope];
  let seen = 0;
  while (stack.length) {
    const el = stack.pop()!;
    if (++seen > limit) return true;
    if (el !== scope && isFieldControl(el) && el.getAttribute("role") !== "listbox"
      && !inside(target, el) && !inside(el, target) && shown(el)) return true;
    const sr = shadowRootOf(el);
    if (sr) stack.push(...Array.from(sr.root.children));
    stack.push(...Array.from(el.children));
  }
  return false;
}

/**
 * The element to anchor a balloon to for `target`: the field's stable wrapper for fields, `target`
 * itself for buttons, links and everything else.
 */
export function fieldAnchor(target: Element): Element {
  if (!isFieldControl(target)) return target;
  // A hidden field (a <select> behind a widget, an input that only renders on click): start from the
  // first ancestor that is on screen.
  let base: Element | null = target;
  while (base && !hasBox(base)) {
    base = composedParent(base);
    if (!base || STOP_TAGS.test(base.localName) || STOP_ROLES.test(base.getAttribute("role") ?? "")) return target;
  }
  if (!base) return target;
  const fr = base.getBoundingClientRect();
  // Room for a label above or beside it, icons, help text and an error line; not a whole form row.
  const maxH = Math.max(fr.height * 2.5, fr.height + 72);
  const maxW = Math.max(fr.width * 1.6, fr.width + 260);
  let best: Element = base;
  if (CELL(best)) return best;
  for (let p = composedParent(base); p; p = composedParent(p)) {
    if (STOP_TAGS.test(p.localName) || STOP_ROLES.test(p.getAttribute("role") ?? "")) break;
    if (!hasBox(p)) continue; // display: contents (custom-element hosts often are): look past it
    const r = p.getBoundingClientRect();
    if (r.height > maxH || r.width > maxW) break;
    if (holdsOtherField(p, target)) break;
    best = p;
    if (CELL(p)) break;
  }
  return best;
}

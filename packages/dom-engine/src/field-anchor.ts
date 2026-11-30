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

const ITEM_ROLES = /^(option|menuitem|menuitemcheckbox|menuitemradio|treeitem)$/;
const LIST_ROLES = /^(menu|listbox|tree)$/;
/** Never a dropdown: page navigation, headers, side panels and tab strips stay exact (their links are the target). */
const NOT_POPUP = /^(nav|header|footer|aside|main|body|html|form|dialog)$/;
const NOT_POPUP_ROLES = /^(navigation|banner|contentinfo|complementary|main|menubar|tablist|toolbar|dialog|alertdialog)$/;
const clickable = (el: Element) => /^(a|button)$/.test(el.localName) || ITEM_ROLES.test(el.getAttribute("role") ?? "");

/**
 * For an option in an open dropdown (a "New Activity" menu, a picklist, a lookup's results): the list that
 * holds it, so the balloon frames the list and its card sits beside it instead of over the other options.
 * Anything else comes back unchanged.
 *
 * The list is the nearest menu / listbox / tree, or, for lists built without roles, the nearest floating
 * box (position absolute or fixed) around the item's <li> that holds two or more clickable items and is
 * dropdown-sized. Buttons not in a list entry (a dialog footer's Save) are never widened. Navigation bars, headers, side panels, tab strips and dialogs never count.
 */
export function listAnchor(target: Element): Element {
  const view = target.ownerDocument.defaultView;
  // The item itself, or the option/menu item around a link or label inside it.
  let item: Element | null = null;
  for (let n: Element | null = target, i = 0; n && i < 4; n = composedParent(n), i++) {
    if (ITEM_ROLES.test(n.getAttribute("role") ?? "")) { item = n; break; }
  }
  if (!item && !clickable(target)) return target;
  // Without roles, a dropdown is a list of entries: the target sits in an <li> of a list inside the box.
  const entry = target.closest("li");
  for (let n = composedParent(item ?? target), depth = 0; n && depth < 8; n = composedParent(n), depth++) {
    const role = n.getAttribute("role") ?? "";
    if (NOT_POPUP.test(n.localName) || NOT_POPUP_ROLES.test(role)) return target;
    if (LIST_ROLES.test(role)) return hasBox(n) ? n : target;
    if (item) continue; // a role-built item: only its role-built list counts
    let pos = "";
    try { pos = view?.getComputedStyle(n).position ?? ""; } catch { /* detached */ }
    if (pos !== "absolute" && pos !== "fixed") continue;
    // The nearest floating box decides: one without the target's list entry (a dialog footer, a toolbar,
    // a flyout of buttons inside a menu entry) is not a dropdown, and its buttons stay exact.
    if (!entry || !n.contains(entry)) return target;
    const r = n.getBoundingClientRect();
    const vh = view?.innerHeight ?? 800;
    if (!hasBox(n) || r.width > 640 || r.height > vh * 0.8) return target;
    let items = 0;
    for (const x of n.querySelectorAll("a, button, [role]")) if (clickable(x) && hasBox(x) && ++items >= 2) break;
    if (items < 2) return target;
    // Inside a navigation area or a header after all (a fixed side menu): not a dropdown.
    for (let up = composedParent(n); up; up = composedParent(up)) {
      if (NOT_POPUP.test(up.localName) && !/^(body|html|form)$/.test(up.localName)) return target;
      if (NOT_POPUP_ROLES.test(up.getAttribute("role") ?? "") && !/^(dialog|alertdialog)$/.test(up.getAttribute("role") ?? "")) return target;
    }
    return n;
  }
  return target;
}

/** Where a balloon points for one step, and what its card must stay off. */
export interface BalloonFocus {
  /** What the ring frames and the arrow points at. */
  anchor: Element;
  /** The open list around a pointed-at option: the card sits beside it, never over the other options. */
  list: Element | null;
}

/** Lower case, letters and digits only, single spaces: "New  Activity…" → "new activity". */
const words = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * The names an option shows the user: its aria-label, its aria-labelledby text, its whole text, and its
 * first line of text (lookup results add a subtitle: "Acme Corp" over "Account, Boston"). Only the first
 * line, never every line: a subtitle like "Account" would otherwise match "select the account".
 */
function optionLabels(el: Element): string[] {
  const out = [el.getAttribute("aria-label") ?? ""];
  const ids = (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean);
  if (ids.length) {
    const root = el.getRootNode() as Document | ShadowRoot;
    out.push(ids.map((id) => (root.getElementById?.(id) ?? el.ownerDocument.getElementById(id))?.textContent ?? "").join(" "));
  }
  out.push(el.textContent ?? "");
  const first = Array.from(el.querySelectorAll("*")).find((x) => !x.firstElementChild && (x.textContent ?? "").trim());
  if (first) out.push(first.textContent ?? "");
  return [...new Set(out.map(words).filter(Boolean))];
}

/** Whether the step's words name this label (as whole words). */
const names = (text: string, label: string) => label.length >= 2 && label.length <= 80 && ` ${text} `.includes(` ${label} `);

/** The option element around `target` (a role-built item, or the link/button itself). */
function optionOf(target: Element): Element {
  for (let n: Element | null = target, i = 0; n && i < 4; n = composedParent(n), i++) {
    if (ITEM_ROLES.test(n.getAttribute("role") ?? "")) return n;
  }
  return target.closest("a, button") ?? target;
}

/** The options of a list: role-built items, else the links and buttons in its entries. */
function optionsIn(list: Element): Element[] {
  const roled = Array.from(list.querySelectorAll("[role]")).filter((x) => ITEM_ROLES.test(x.getAttribute("role") ?? ""));
  return (roled.length ? roled : Array.from(list.querySelectorAll("li a, li button"))).filter(hasBox);
}

/**
 * The decision for every balloon (workflow steps and tips alike): where to point, given the element the
 * guide found and the words the balloon shows. `text` is one string, or several in priority order
 * (the instruction and detail first, the process title after): the first that names any option decides.
 *
 *  - The words name exactly one option of the open list ("Choose **Log a Call**"): point at that option
 *    directly, whether the guide found that option, another one, or only the list. The card still keeps
 *    clear of the whole list so the other options stay readable.
 *  - A label contained in another named label yields to it ("New Task" over "Task").
 *  - The words name no option ("Choose the activity type") or several ("Choose Medium or High"): the user
 *    picks, so the whole list is framed.
 *  - A field: its stable wrapper (fieldAnchor). Anything else: the element itself.
 * Never both: one highlight per balloon. Nothing here knows about any application; it reads only roles,
 * list structure and the balloon's own words.
 */
export function balloonFocus(target: Element, text: string | string[] = ""): BalloonFocus {
  const ownList = LIST_ROLES.test(target.getAttribute("role") ?? "") && hasBox(target) ? target : null;
  const list = ownList ?? (() => { const l = listAnchor(target); return l === target ? null : l; })();
  if (!list) return { anchor: fieldAnchor(target), list: null };
  const options = optionsIn(list);
  if (!ownList) { const own = optionOf(target); if (!options.includes(own)) options.push(own); }
  const labelled = options.map((o) => ({ o, ls: optionLabels(o) }));
  for (const t of typeof text === "string" ? [text] : text) {
    const said = words(t);
    if (!said) continue;
    const named = labelled.flatMap(({ o, ls }) => { const l = ls.find((x) => names(said, x)); return l ? [{ o, l }] : []; });
    if (!named.length) continue;
    const kept = named.filter((x) => !named.some((y) => y.l !== x.l && names(y.l, x.l)));
    if (kept.length === 1) return { anchor: kept[0]!.o, list };
    break; // several options named: a choice
  }
  // Nothing fixed: the user chooses from the whole list (a list on the page that is a field: its wrapper).
  return { anchor: ownList ? fieldAnchor(target) : list, list: null };
}

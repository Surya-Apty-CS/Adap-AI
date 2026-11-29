/**
 * Before a guide starts: close the app's open modals and pop-ups that hide the guide's first target (only those).
 * Application-neutral:
 * dialogs by ARIA role (dialog, alertdialog, aria-modal) and the native <dialog>, plus the app's own popup panels from
 * its UI profile (database).
 *
 * Safety:
 *  - A window that holds the guide's first step stays open (the guide is about it).
 *  - A window with input the user typed and hasn't saved stays open (nothing typed is thrown away).
 *  - Only "close"-type controls are pressed (Close, Cancel, ×, Dismiss), then Escape, then the native close. A
 *    confirmation's Yes/OK/Delete is never clicked: a window that only closes that way is left for the user.
 */
import { composedParent, walkDeep } from "@adap/dom-engine";

/** `win` holds `el`, also through web components' shadow roots (Node.contains stops at a shadow boundary). */
export function holds(win: Element, el: Element): boolean {
  for (let c: Element | null = el; c; c = composedParent(c)) if (c === win) return true;
  return false;
}
/** A window with an embedded frame: what's inside (a step, typed input) can't be checked from here, so it stays. */
const hasFrame = (win: Element) => !!win.querySelector("iframe, frame, object, embed");

const MODAL = "[role=dialog], [role=alertdialog], dialog[open], [aria-modal=true]";
/** Controls that close a window without deciding anything. */
const CLOSE_WORDS = /^(close|cancel|dismiss|not now|no thanks|×|✕|✖|x)$/i;
/** A label that only means "close this window" ("Close", "Close dialog"), never an action ("Close ticket"). */
const CLOSE_LABEL = /^(close|dismiss)(\s+(this\s+)?(dialog|window|modal|pop-?up|panel|message|notification|banner))?$/i;

export interface ClearResult { closed: number; keptForGuide: number; keptUnsaved: number; left: number }

const shown = (el: Element) => {
  const h = el as HTMLElement;
  if (typeof h.checkVisibility === "function" && !h.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  if (typeof h.checkVisibility !== "function") { // jsdom: no layout
    for (let c: Element | null = el; c; c = c.parentElement) if (c.hasAttribute("hidden") || (c as HTMLElement).style?.display === "none") return false;
    return true;
  }
  const r = el.getBoundingClientRect();
  return r.width > 4 && r.height > 4;
};
const ours = (el: Element) => !!el.closest("adap-guide") || el.localName === "adap-guide";

/** Open windows, outermost only (a dialog inside another counts once), last opened first. */
export function openPopups(extra: string[] = []): Element[] {
  const sel = [MODAL, ...extra.filter((s) => { try { document.createDocumentFragment().querySelector(s); return true; } catch { return false; } })].join(",");
  const found: Element[] = [];
  walkDeep(document, (el) => { if (!ours(el) && el.matches(sel) && shown(el)) found.push(el); });
  return found.filter((el) => !found.some((o) => o !== el && holds(o, el))).reverse();
}

/** Open menus (an app's dropdown or quick menu): steps inside one show the menu is already open. */
const MENU = "[role=menu]";
/** Open windows and menus, for "is this step's element inside something the user opened?". */
export const openContainers = (extra: string[] = []): Element[] => openPopups([...extra, MENU]);

const textOf = (el: Element | null | undefined) => (el ? ((el as HTMLElement).innerText ?? el.textContent ?? "") : "").replace(/\s+/g, " ").trim();
/** A window's title, as the user reads it: its accessible name, else its first heading. */
export function windowTitle(win: Element): string {
  const ids = (win.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean);
  const byId = ids.map((id) => textOf(win.ownerDocument.getElementById(id))).filter(Boolean).join(" ");
  const heading = win.querySelector("h1, h2, h3, h4, [role=heading], .modal-title, .dialog-title");
  return (win.getAttribute("aria-label")?.trim() || byId || textOf(heading)).slice(0, 120);
}

const words = (t: string) => t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/**
 * A step's recorded screen area ("New Task") surely names this window title ("New Task – Details"): every word of
 * the area is in the title, and a one-word area starts it ("Task details", not "Delete task?"). The same rule as the
 * planner's "sure" match (guide-core plan.ts, areaOpen).
 */
export function areaNames(area: string | undefined, title: string): boolean {
  const a = words(area ?? ""), t = words(title);
  return a.length > 0 && t.length > 0 && a.every((x) => t.includes(x)) && (a.length > 1 || t[0] === a[0]);
}

function closeControl(win: Element): HTMLElement | null {
  const cands: HTMLElement[] = [];
  const roots: (Element | ShadowRoot)[] = [win, ...(win.shadowRoot ? [win.shadowRoot] : [])];
  // Links only when they don't go anywhere: a "Cancel" link to another page would navigate away.
  for (const root of roots) for (const el of root.querySelectorAll<HTMLElement>('button, [role=button], a:not([href]), a[href^="#"], a[href^="javascript:"]')) {
    if (!shown(el)) continue;
    const label = (el.getAttribute("aria-label") || el.getAttribute("title") || "").trim();
    const text = (el.innerText ?? el.textContent ?? "").trim();
    if (CLOSE_WORDS.test(text) || CLOSE_LABEL.test(label) || (!text && /close/i.test(el.className.toString()))) cands.push(el);
  }
  // A header "×"/Close before a footer Cancel: closing, not cancelling something half done.
  const closes = (c: HTMLElement) => CLOSE_LABEL.test((c.getAttribute("aria-label") || c.getAttribute("title") || "").trim()) || /^(close|×|✕|✖|x)$/i.test((c.innerText ?? c.textContent ?? "").trim());
  return cands.find(closes) ?? cands[0] ?? null;
}

const escape = (target: EventTarget) => {
  for (const type of ["keydown", "keyup"]) target.dispatchEvent(new KeyboardEvent(type, { key: "Escape", code: "Escape", keyCode: 27, bubbles: true, cancelable: true } as KeyboardEventInit));
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A blocking window: aria-modal, or a native <dialog> opened as modal. Its backdrop covers the whole page. */
const isModal = (win: Element) => win.getAttribute("aria-modal") === "true" || (() => { try { return win.matches(":modal"); } catch { return false; } })();

/** The element drawn at a point, through shadow roots. */
function hitAt(x: number, y: number): Element | null {
  // Our own balloon is never what covers the target (its shadow root would hide that from `closest`).
  let hit = document.elementsFromPoint(x, y).find((e) => e.localName !== "adap-guide") ?? null;
  for (let i = 0; hit?.shadowRoot && hit.localName !== "adap-guide" && i < 20; i++) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  return hit;
}

/**
 * Is the guide's target hidden, and by which windows? Hidden: what's drawn at the target's centre isn't the target
 * (or inside it). A window hides it when that point is inside the window, when the window overlaps the target, or
 * when it blocks the whole page (a modal, or a full-screen overlay). A target scrolled out of view counts as hidden
 * only behind such a window: scrolling won't get past it.
 */
/** Covers (nearly) the whole viewport: a full-page overlay, modal-flagged or not. */
const coversViewport = (w: Element) => { const r = w.getBoundingClientRect(); return r.width >= innerWidth * 0.9 && r.height >= innerHeight * 0.9; };
/** A window that blocks the whole page: a modal, or a full-screen overlay. */
const blocking = (w: Element) => isModal(w) || coversViewport(w);

export function targetCover(target: Element, extra: string[] = []) {
  const point = () => {
    const r = target.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    return x >= 0 && y >= 0 && x <= innerWidth && y <= innerHeight ? { x, y, r } : { x: NaN, y: NaN, r };
  };
  const coveringHit = () => {
    const p = point();
    if (!p || Number.isNaN(p.x)) return null;
    const hit = hitAt(p.x, p.y);
    return hit && !holds(target, hit) && !ours(hit) ? hit : null;
  };
  return {
    hidden: () => {
      const p = point();
      if (!p) return false;
      if (Number.isNaN(p.x)) return openPopups(extra).some(blocking);
      return !!coveringHit();
    },
    hides: (win: Element) => {
      const p = point();
      if (!p) return false;
      if (Number.isNaN(p.x)) return blocking(win);
      const hit = coveringHit();
      if (!hit) return false;
      const w = win.getBoundingClientRect();
      const overlaps = w.left < p.r.right && p.r.left < w.right && w.top < p.r.bottom && p.r.top < w.bottom;
      return holds(win, hit) || overlaps || blocking(win);
    },
  };
}

/**
 * Close only the windows that hide the guide's target (`targetHidden` / `hidesTarget`), and none of those `keep`
 * says the guide needs or that hold unsaved input. Stops as soon as the target can be seen. A few rounds:
 * closing one can uncover another (a menu behind a dialog).
 */
export async function closePopups(opts: {
  keep: (win: Element) => boolean; unsaved: (win: Element) => boolean;
  targetHidden: () => boolean; hidesTarget: (win: Element) => boolean; extra?: string[]; settleMs?: number;
}): Promise<ClearResult> {
  const settle = opts.settleMs ?? 350;
  const res: ClearResult = { closed: 0, keptForGuide: 0, keptUnsaved: 0, left: 0 };
  const skip = new Set<Element>();
  // Windows kept open (the guide needs it, or it has unsaved input). Escape is global in most apps (it closes the
  // topmost window), so it's never sent while one of these is still showing.
  const protectedWins = new Set<Element>();
  const protectedShowing = () => [...protectedWins].some((w) => w.isConnected && shown(w));
  // Windows that don't hide the target (a help panel beside it) are left alone, so they are protected too.
  if (!opts.targetHidden()) return res;
  for (const w of openPopups(opts.extra)) if (opts.keep(w) || opts.unsaved(w) || hasFrame(w) || !opts.hidesTarget(w)) protectedWins.add(w); // before anything is closed
  for (let round = 0; round < 4; round++) {
    const open = openPopups(opts.extra).filter((w) => !skip.has(w));
    if (!open.length) break;
    let progressed = false;
    for (const win of open) {
      if (!opts.targetHidden()) break; // visible now: nothing more to close
      if (!opts.hidesTarget(win)) { skip.add(win); protectedWins.add(win); continue; }
      if (opts.keep(win)) { skip.add(win); protectedWins.add(win); res.keptForGuide++; continue; }
      if (opts.unsaved(win)) { skip.add(win); protectedWins.add(win); res.keptUnsaved++; continue; }
      if (hasFrame(win)) { skip.add(win); protectedWins.add(win); continue; } // counted in `left`
      const btn = win.getAttribute("role") === "alertdialog" ? null : closeControl(win); // a confirmation: no buttons, Escape only
      if (btn) btn.click();
      await wait(settle);
      if (win.isConnected && shown(win) && !protectedShowing()) { escape(win); await wait(settle); } // bubbles to the document
      if (win.isConnected && shown(win) && win instanceof HTMLDialogElement) { try { win.close(); } catch { /* not closable */ } await wait(50); }
      if (!win.isConnected || !shown(win)) { res.closed++; progressed = true; } else skip.add(win);
    }
    if (!progressed || !opts.targetHidden()) break;
  }
  res.left = opts.targetHidden() ? openPopups(opts.extra).filter((w) => !opts.keep(w) && opts.hidesTarget(w)).length : 0;
  return res;
}

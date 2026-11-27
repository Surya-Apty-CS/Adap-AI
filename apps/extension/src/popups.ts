/**
 * Before a guide starts: close the app's open modals and pop-ups that would hide its balloon. Application-neutral:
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

/**
 * Close what's open, except windows `keep` says the guide needs and windows with unsaved input. A few rounds:
 * closing one can uncover another (a menu behind a dialog).
 */
export async function closePopups(opts: { keep: (win: Element) => boolean; unsaved: (win: Element) => boolean; extra?: string[]; settleMs?: number }): Promise<ClearResult> {
  const settle = opts.settleMs ?? 350;
  const res: ClearResult = { closed: 0, keptForGuide: 0, keptUnsaved: 0, left: 0 };
  const skip = new Set<Element>();
  // Windows kept open (the guide needs it, or it has unsaved input). Escape is global in most apps (it closes the
  // topmost window), so it's never sent while one of these is still showing.
  const protectedWins = new Set<Element>();
  const protectedShowing = () => [...protectedWins].some((w) => w.isConnected && shown(w));
  for (const w of openPopups(opts.extra)) if (opts.keep(w) || opts.unsaved(w) || hasFrame(w)) protectedWins.add(w); // before anything is closed
  for (let round = 0; round < 4; round++) {
    const open = openPopups(opts.extra).filter((w) => !skip.has(w));
    if (!open.length) break;
    let progressed = false;
    for (const win of open) {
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
    if (!progressed) break;
  }
  res.left = openPopups(opts.extra).filter((w) => !opts.keep(w)).length;
  return res;
}

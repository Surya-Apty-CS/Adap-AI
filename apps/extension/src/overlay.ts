/**
 * The guidance balloon: a highlight ring around the target plus a card with the instruction.
 * Rendered inside its own shadow root so the host app's CSS can't break it (and ours can't break the app).
 * The root is "open" so automated tests can read it; the app's own scripts never look for it.
 *
 * Never in the way of the app:
 *  - No grey overlay over the application: the ring and card point, the page stays as it is.
 *  - The card is placed beside the target AND any open popup (listbox, menu, calendar), never over them.
 *  - Inside a modal <dialog> (top layer) the balloon moves into the dialog; otherwise it would render
 *    under the dialog and its buttons would be inert.
 *  - Where to point is decided for every balloon by balloonFocus (from the found element and the balloon's
 *    own words): an option the words name is pointed at directly, an open list the user picks from is
 *    framed whole, a field is held by its wrapper (lookups swap their input when clicked), buttons and
 *    links stay exact. One highlight per balloon, never a list and an option at once.
 *  - Pointing at an option, the card still keeps clear of its whole list so every option stays readable.
 *  - The target's own popup (a dropdown, lookup results, a calendar) opening over or under the ring: the ring
 *    is drawn as four edges and each edge is left out where the popup lies on it (ringEdges).
 */
import { balloonFocus, composedParent } from "@adap/dom-engine";
import { ringEdges, type Box, type Side } from "./ring.js";

const STYLE = `
:host { all: initial; }
.ring { position: fixed; pointer-events: none; border: 3px solid #2f6fed; border-radius: 8px; box-shadow: 0 0 0 4px rgba(47,111,237,.25); transition: top .12s ease, left .12s ease, width .12s ease, height .12s ease, box-shadow .2s ease; z-index: 2147483646; }
.edge { position: fixed; pointer-events: none; background: #2f6fed; border-radius: 2px; box-shadow: 0 0 0 4px rgba(47,111,237,.25); z-index: 2147483646; }
.edge[hidden] { display: none; }
.card { position: fixed; z-index: 2147483647; width: 300px; max-width: calc(100vw - 16px); box-sizing: border-box; background: #fff; color: #1d2433; border-radius: 10px; padding: 12px 14px; font: 14px/1.45 system-ui, -apple-system, Segoe UI, sans-serif; box-shadow: 0 10px 30px rgba(15,23,42,.25); border: 1px solid #dfe3ea; }
.card.warn { border-color: #d97706; }
.card.covered, .arrow.covered { visibility: hidden; pointer-events: none; }
.arrow { position: fixed; z-index: 2147483647; width: 12px; height: 12px; box-sizing: border-box; background: #fff; border: 0 solid #dfe3ea; transform: rotate(45deg); pointer-events: none; }
.arrow[hidden] { display: none; }
.arrow.up { border-top-width: 1px; border-left-width: 1px; }
.arrow.down { border-bottom-width: 1px; border-right-width: 1px; }
.arrow.left { border-left-width: 1px; border-bottom-width: 1px; }
.arrow.right { border-top-width: 1px; border-right-width: 1px; }
.arrow.warn { border-color: #d97706; }
.jump { position: fixed; z-index: 2147483647; left: 50%; transform: translateX(-50%); font: 600 13px system-ui, sans-serif; padding: 7px 14px; border-radius: 999px; border: none; background: #2f6fed; color: #fff; box-shadow: 0 6px 18px rgba(15,23,42,.3); cursor: pointer; }
.jump[hidden] { display: none; }
.meta { font-size: 12px; color: #5d6678; margin-bottom: 4px; display: flex; justify-content: space-between; gap: 8px; }
.instr { font-size: 15px; font-weight: 500; margin: 2px 0 6px; }
.opt { font-weight: 400; color: #5d6678; }
.detail { font-size: 13px; color: #48505f; margin-bottom: 8px; }
.row { display: flex; gap: 6px; justify-content: flex-end; flex-wrap: wrap; }
button { font: 13px system-ui, sans-serif; border-radius: 6px; padding: 5px 10px; cursor: pointer; border: 1px solid #c8cfda; background: #fff; color: #1d2433; }
button.primary { background: #2f6fed; border-color: #2f6fed; color: #fff; }
button.link { border: none; background: none; color: #5d6678; padding: 5px 4px; }
@media (prefers-color-scheme: dark) {
  .card { background: #1d222b; color: #e6e9ef; border-color: #333a46; }
  .card.warn { border-color: #d97706; }
  .arrow { background: #1d222b; border-color: #333a46; }
  .arrow.warn { border-color: #d97706; }
  .meta, .detail, .opt { color: #a6aebb; }
  button { background: #262c37; color: #e6e9ef; border-color: #3a4250; }
  button.link { background: none; color: #a6aebb; }
}`;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const md = (s: string) => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");

export interface BalloonContent {
  stepId: string; title: string; index: number; total: number;
  instruction: string; detail?: string; required: boolean; anchored: boolean;
}

export interface InfoContent {
  title: string;
  /** Lines of guidance; **bold** allowed. */
  lines: string[];
  tone?: "info" | "warn";
  buttons: { label: string; primary?: boolean; onClick(): void }[];
}

/** Popups apps open next to a field, by ARIA role (application-neutral). */
const POPUP_ROLES = ["[role=listbox]", "[role=menu]", "[role=tree]", "[role=dialog]:not([aria-modal=true])", "[role=grid][aria-label*=alendar i]", "[popover]:popover-open"];
/**
 * Plus the app's own popup panels (a component library's calendar or dropdown panel without ARIA roles),
 * from its UI profile in the database: set once the page's app content arrives.
 */
let POPUP = POPUP_ROLES.join(",");
export function setPopupSelectors(extra: string[]): void {
  const valid = extra.filter((sel) => { try { document.createDocumentFragment().querySelector(sel); return true; } catch { return false; } });
  POPUP = [...POPUP_ROLES, ...valid].join(",");
}
const GAP = 12;

function deepActive(): Element | null {
  let a: Element | null = document.activeElement;
  while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
  return a;
}
/** Composed (shadow-crossing) containment. */
function within(node: Element | null, container: Element): boolean {
  for (let n = node; n; n = composedParent(n)) if (n === container) return true;
  return false;
}
/**
 * The visible panel a popup sits in. A list named by `aria-controls` (or found by its role) is often only the
 * inner part of a floating panel whose padding, search box or header lies over the field first. Climbs from the
 * list to the first floating (absolute/fixed) box or app popup panel holding it; never to anything that holds
 * the field itself, never to a box that doesn't enclose the list, and never to a page-sized box.
 */
function panelOf(p: Element, field: Element): Element {
  let best = p;
  for (let n: Element | null = p; n && n !== document.body && n !== document.documentElement; n = composedParent(n)) {
    if (within(field, n)) break;
    const pos = getComputedStyle(n).position;
    // The list itself counts only when it floats (it matches the popup roles by definition).
    if (pos === "absolute" || pos === "fixed" || (n !== p && n.matches(POPUP))) { best = n; break; }
  }
  if (best === p) return p;
  // Only a real panel: it holds the list (not a zero-height portal wrapper, not smaller than what overflows it)
  // and isn't page-sized.
  const b = best.getBoundingClientRect(), pr = p.getBoundingClientRect();
  if (b.width < 1 || b.height < 1 || b.left > pr.left + 1 || b.top > pr.top + 1 || b.right < pr.right - 1 || b.bottom < pr.bottom - 1) return p;
  return b.width * b.height < window.innerWidth * window.innerHeight * 0.8 ? best : p;
}
const shown = (el: Element) => {
  const h = el as HTMLElement;
  if (typeof h.checkVisibility === "function" && !h.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  const r = el.getBoundingClientRect();
  return r.width > 4 && r.height > 4;
};
const box = (r: DOMRect | Box): Box => ({ top: r.top, left: r.left, bottom: r.bottom, right: r.right });
const union = (a: Box, b: Box): Box => ({ top: Math.min(a.top, b.top), left: Math.min(a.left, b.left), bottom: Math.max(a.bottom, b.bottom), right: Math.max(a.right, b.right) });
const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** The target's rect clipped by every scrolling/clipping ancestor and the viewport; null when nothing of it shows. */
const clipCache = new WeakMap<Element, { at: number; list: Element[] }>();
/** Ancestors that clip the element (overflow other than visible), up to a fixed-position one. Cached ~0.5 s: called every frame. */
function clippers(el: Element): Element[] {
  const now = performance.now();
  const c = clipCache.get(el);
  if (c && now - c.at < 500) return c.list;
  const list: Element[] = [];
  for (let n = composedParent(el); n && n !== document.documentElement; n = composedParent(n)) {
    let st: CSSStyleDeclaration;
    try { st = getComputedStyle(n); } catch { continue; }
    if (st.overflowX !== "visible" || st.overflowY !== "visible") list.push(n);
    if (st.position === "fixed") break; // fixed containers aren't clipped by the scrolled page above them
  }
  clipCache.set(el, { at: now, list });
  return list;
}

function visibleBox(el: Element, r: DOMRect = el.getBoundingClientRect()): Box | null {
  let b: Box = box(r);
  for (const n of clippers(el)) {
    const c = n.getBoundingClientRect();
    b = { top: Math.max(b.top, c.top), left: Math.max(b.left, c.left), bottom: Math.min(b.bottom, c.bottom), right: Math.min(b.right, c.right) };
  }
  b = { top: Math.max(b.top, 0), left: Math.max(b.left, 0), bottom: Math.min(b.bottom, window.innerHeight), right: Math.min(b.right, window.innerWidth) };
  return b.bottom - b.top >= 2 && b.right - b.left >= 2 ? b : null;
}

/**
 * How much of the target's visible part is really exposed: a 3×3 grid of hit-tests (elementsFromPoint)
 * over it, as a share of the points that could be judged. A point counts as exposed when the topmost
 * page element there is the target, inside it, one of its own parts (siblings in its wrapper: a floating
 * label, a calendar button) or an ancestor (shadow-host retargeting). Our balloons are skipped, and points
 * on the field's own open popup aren't judged. 1 when nothing could be judged (never hide on doubt).
 */
function exposure(el: Element, seen: Box, popup: Box | null): number {
  const root = el.getRootNode() as Document | ShadowRoot;
  const probe = typeof root.elementsFromPoint === "function" ? root : document;
  let judged = 0, exposed = 0;
  for (let i = 0; i < 9; i++) {
    const x = seen.left + ((seen.right - seen.left) * ((i % 3) + 0.5)) / 3;
    const y = seen.top + ((seen.bottom - seen.top) * (Math.floor(i / 3) + 0.5)) / 3;
    if (popup && x >= popup.left && x <= popup.right && y >= popup.top && y <= popup.bottom) continue;
    let stack: Element[] = [];
    try { stack = probe.elementsFromPoint(x, y); } catch { continue; }
    const top = stack.find((e) => e.localName !== "adap-guide");
    if (!top) continue;
    judged++;
    if (top === el || el.contains(top) || within(el, top) || ownPart(el, top)) exposed++;
  }
  return judged ? exposed / judged : 1;
}

/** A floating label or icon of the field itself: inside the field's wrapper and within the field's own bounds (a modal never is). */
function ownPart(el: Element, top: Element): boolean {
  const wrap = el.parentElement;
  if (!wrap || /^(body|html)$/.test(wrap.localName) || !wrap.contains(top)) return false;
  const a = el.getBoundingClientRect(), b = top.getBoundingClientRect();
  return b.left >= a.left - 8 && b.right <= a.right + 8 && b.top >= a.top - 8 && b.bottom <= a.bottom + 8;
}

/** Comfortably visible: most of it shows (for targets taller/wider than the viewport, a viewport's worth). */
function inView(el: Element): boolean {
  const r = el.getBoundingClientRect();
  const b = visibleBox(el, r);
  if (!b) return false;
  const needH = Math.min(r.height, window.innerHeight * 0.5) * 0.9, needW = Math.min(r.width, window.innerWidth * 0.5) * 0.9;
  return b.bottom - b.top >= needH && b.right - b.left >= needW;
}

/** Things a user acts on: a card over them would hide or block them. */
const ACTIONABLE = 'a[href],button,input:not([type=hidden]),select,textarea,summary,label,[contenteditable=""],[contenteditable=true],[onclick],'
  + "[role=button],[role=link],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=tab],[role=checkbox],[role=radio],[role=switch],[role=combobox],[role=textbox],[role=searchbox],[role=slider],[role=treeitem]";

/** Editable controls: what the user types into, reached through the text inside them. */
const EDITOR = 'textarea,[contenteditable=""],[contenteditable=true],[role=textbox],[role=searchbox],[role=combobox]';
/** Controls in their own right, whatever their size. */
const CONTROL = 'input:not([type=hidden]),select,textarea,button,a[href],[contenteditable=""],[contenteditable=true],[role=textbox],[role=combobox],[role=searchbox],[role=slider],[role=button],[role=link]';

/**
 * What a card at `b` would cover: a 4×3 grid of hit-tests (our own balloons skipped, shadow roots entered).
 * A point is actionable when the app element there is (or is inside) a control, busy when it is content
 * (has its own text, is an image/cell/list entry, or is a box not much larger than the card), and empty
 * when it is the page or a large background panel.
 */
function crowding(b: Box): { actionable: number; busy: number } {
  const w = b.right - b.left, h = b.bottom - b.top, area = w * h;
  let actionable = 0, busy = 0;
  for (let i = 0; i < 12; i++) {
    const x = b.left + (w * ((i % 4) + 0.5)) / 4, y = b.top + (h * (Math.floor(i / 4) + 0.5)) / 3;
    let stack: Element[] = [];
    try { stack = document.elementsFromPoint(x, y); } catch { continue; }
    let el = stack.find((e) => e.localName !== "adap-guide");
    if (!el || el === document.body || el === document.documentElement) continue;
    for (let d = 0; d < 8 && el.shadowRoot; d++) {
      const inner: Element | null = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    let hit = false;
    for (let n: Element | null = el; n && !hit; n = composedParent(n)) {
      if (n === document.body) break;
      // A clickable container much larger than the card (a page wrapper with a click handler, a tile, a tree
      // item holding a subtree), hit directly or as an ancestor, is background. Real controls count at any size
      // when hit directly (a wide button); editors count also through their content (a rich-text editor's <p>).
      const q = n.getBoundingClientRect();
      if (q.width * q.height > area * 4 && !(n.matches(CONTROL) && (n === el || n.matches(EDITOR)))) continue;
      try { hit = n.matches(ACTIONABLE); } catch { /* odd element */ }
    }
    if (hit) { actionable++; continue; }
    const r = el.getBoundingClientRect();
    // A hit whose box doesn't contain the point is a backdrop or pseudo-element (a modal's ::backdrop): empty.
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
    const ownText = Array.from(el.childNodes).some((c) => c.nodeType === 3 && !!c.textContent?.trim());
    if (ownText || /^(img|svg|video|canvas|picture|iframe|embed|object|td|th|li|p|h[1-6]|hr)$/.test(el.localName) || r.width * r.height < area * 4) busy++;
  }
  return { actionable, busy };
}

/** A modal <dialog> or open popover (top layer) that contains the anchor: the balloon must live inside it. */
function topLayerOf(anchor: Element | null): Element | null {
  for (let n = anchor; n; n = composedParent(n)) {
    try {
      if (n.localName === "dialog" && (n as HTMLDialogElement).open && n.matches(":modal")) return n;
      if (n.hasAttribute("popover") && n.matches(":popover-open")) return n;
    } catch { /* selector unsupported */ }
  }
  return null;
}

export class Balloon {
  private host: HTMLElement;
  private root: ShadowRoot;
  private ring: HTMLDivElement;
  private card: HTMLDivElement;
  private raf = 0;
  /** What the ring holds on to: the field's wrapper, or the button/link itself. */
  private anchor: Element | null = null;
  /** The element the guide named (the input, the button); the anchor is derived from it. */
  private target: Element | null = null;
  /** The open list around a pointed-at option: the card keeps clear of all of it. */
  private list: Element | null = null;
  /** The balloon's words, most telling first (instruction and detail, then the title): they decide between an option and its whole list. */
  private text: string[] = [];
  private engaged = false;
  private popup: Box | null = null;
  /**
   * The open popups one by one (the ring's edges are cut where each lies, not where their union would). Found
   * every 200 ms, measured every frame: the ring and its gaps move together when the page scrolls.
   */
  private popups: Element[] = [];
  private edges = {} as Record<Side, HTMLDivElement>;
  private lastPopupCheck = 0;
  private lastAdopt = 0;
  private jump: HTMLButtonElement;
  private arrow: HTMLDivElement;
  /** Something of the app's (a modal, a menu, a sticky header) lies over the target: hide ring and card. */
  private covered = false;
  private lastCoverCheck = 0;
  /** The placement chosen by the last crowding check (re-checked every 400 ms, not every frame). */
  private placeKey = "";
  private lastPlaceCheck = 0;
  private userScrolled = false;
  private scrollTimer: ReturnType<typeof setTimeout> | undefined;
  private offs: (() => void)[] = [];

  constructor(private handlers: { done(): void; skip(): void; stop(): void }, id = "adap-guide-root") {
    this.host = document.createElement("adap-guide");
    this.host.id = id;
    this.root = this.host.attachShadow({ mode: "open" });
    this.root.innerHTML = `<style>${STYLE}</style><div class="ring" hidden></div><div class="edge" data-edge="top" hidden></div><div class="edge" data-edge="right" hidden></div><div class="edge" data-edge="bottom" hidden></div><div class="edge" data-edge="left" hidden></div><div class="card" data-adap-card></div><div class="arrow" hidden></div><button class="jump" data-adap-jump hidden></button>`;
    this.ring = this.root.querySelector(".ring")!;
    for (const e of this.root.querySelectorAll<HTMLDivElement>(".edge")) this.edges[e.dataset.edge as Side] = e;
    this.card = this.root.querySelector(".card")!;
    this.jump = this.root.querySelector(".jump")!;
    this.arrow = this.root.querySelector(".arrow")!;
    this.jump.addEventListener("click", (e) => { e.stopPropagation(); this.bringIntoView(true); });
    document.documentElement.append(this.host);
    // Engagement: a press or focus inside the target (its popup is looked for from then on).
    const engage = (e: Event) => { if (this.anchor && e.composedPath().includes(this.anchor)) this.engaged = true; };
    document.addEventListener("pointerdown", engage, true);
    document.addEventListener("focusin", engage, true);
    // The user scrolling by hand: stop auto-scrolling for this target (never fight the user).
    const manual = (e: Event) => {
      if (e.type === "keydown") {
        if (!/^(PageUp|PageDown|Home|End|ArrowUp|ArrowDown|Space| )$/.test((e as KeyboardEvent).key)) return;
        const t = e.composedPath()[0] as Element | undefined;
        // Keys typed into a field or list (spaces, arrows through options) aren't page scrolling.
        if (t instanceof Element && (t.matches("input, textarea, select, [contenteditable], [contenteditable] *") || /^(combobox|listbox|option|menu|menuitem|grid|textbox|spinbutton|slider)$/.test(t.getAttribute("role") ?? ""))) return;
      }
      if (e.composedPath().includes(this.host)) return;
      this.userScrolled = true;
    };
    for (const t of ["wheel", "touchmove", "keydown"]) document.addEventListener(t, manual, { capture: true, passive: true });
    this.offs.push(() => {
      document.removeEventListener("pointerdown", engage, true); document.removeEventListener("focusin", engage, true);
      for (const t of ["wheel", "touchmove", "keydown"]) document.removeEventListener(t, manual, { capture: true });
      clearTimeout(this.scrollTimer);
    });
  }

  show(anchor: Element | null, c: BalloonContent): void {
    this.host.dataset.kind = "step";
    this.text = [`${c.instruction}\n${c.detail ?? ""}`, c.title];
    this.host.dataset.stepId = c.stepId;
    this.host.dataset.anchored = String(!!anchor);
    this.card.classList.remove("warn");
    this.arrow.classList.remove("warn");
    this.card.innerHTML = `
      <div class="meta"><span>${esc(c.title)}</span><span>Step ${c.index + 1} of ${c.total}</span></div>
      <div class="instr" data-adap-instruction>${md(c.instruction)}${c.required ? "" : ' <span class="opt">(optional)</span>'}</div>
      ${c.detail ? `<div class="detail">${md(c.detail)}</div>` : ""}
      ${c.anchored ? "" : `<div class="detail">I can't point at it on this page. Do it yourself, then press Done.</div>`}
      <div class="row">
        <button class="link" data-act="stop">Stop guide</button>
        ${c.required ? "" : `<button data-act="skip">Skip</button>`}
        <button class="primary" data-act="done">Done</button>
      </div>`;
    this.card.querySelectorAll("button").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      const act = (b as HTMLElement).dataset.act as "done" | "skip" | "stop";
      this.handlers[act]();
    }));
    this.start(anchor);
  }

  /** A general balloon (field tip, rule message, "here it is"), not a workflow step. */
  showInfo(anchor: Element | null, c: InfoContent): void {
    this.host.dataset.kind = "info";
    this.text = [c.lines.join("\n"), c.title];
    this.host.dataset.anchored = String(!!anchor);
    this.card.classList.toggle("warn", c.tone === "warn");
    this.arrow.classList.toggle("warn", c.tone === "warn");
    this.card.innerHTML = `
      <div class="meta"><span>${esc(c.title)}</span></div>
      ${c.lines.map((l, i) => `<div class="${i === 0 ? "instr" : "detail"}" ${i === 0 ? "data-adap-instruction" : ""}>${md(l)}</div>`).join("")}
      <div class="row">${c.buttons.map((b, i) => `<button class="${b.primary ? "primary" : ""}" data-i="${i}">${esc(b.label)}</button>`).join("")}</div>`;
    this.card.querySelectorAll<HTMLButtonElement>("button[data-i]").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      c.buttons[Number(b.dataset.i)]!.onClick();
    }));
    this.start(anchor);
  }

  /** A data attribute on the balloon's host (tests and diagnostics read it). */
  mark(name: string, value: string): void { this.host.dataset[name] = value; }

  /** Point at a new element (the app re-rendered the target) without rebuilding the card. */
  retarget(target: Element): void {
    this.target = target;
    const anchor = this.anchorFor(target);
    if (anchor === this.anchor) return; // the input was swapped inside the same wrapper: nothing moves
    this.anchor = anchor;
    this.host.dataset.anchored = "true";
    this.adopt();
    this.bringIntoView();
  }

  /**
   * Scroll the target into view (every scrolling ancestor, centred) and make sure it got there:
   * smooth first; if the app or late layout left it out of view, retry instantly (up to 3 times).
   * Stops once the user scrolls by hand. `force` (the "scroll to it" button) always scrolls.
   */
  bringIntoView(force = false): void {
    clearTimeout(this.scrollTimer);
    const a = this.anchor;
    if (!a?.isConnected) return;
    if (force) this.userScrolled = false;
    let attempt = 0;
    const go = () => {
      if (!a.isConnected || a !== this.anchor || this.userScrolled || inView(a)) return;
      try { a.scrollIntoView({ block: "center", inline: "center", behavior: attempt === 0 ? "smooth" : "auto" }); } catch { /* detached */ }
      if (++attempt <= 3) this.scrollTimer = setTimeout(go, attempt === 1 ? 700 : 300);
    };
    go();
  }

  /** Where to point for the found element, decided afresh for every step (and every re-render). */
  private anchorFor(target: Element): Element {
    const f = balloonFocus(target, this.text);
    this.list = f.list;
    this.host.dataset.focus = f.list ? "option" : f.anchor === target ? "exact" : "container";
    return f.anchor;
  }

  private start(target: Element | null): void {
    this.target = target;
    const anchor = target && this.anchorFor(target);
    const same = anchor === this.anchor;
    this.anchor = anchor;
    if (!same) { this.engaged = false; this.popup = null; this.popups = []; this.userScrolled = false; this.placeKey = ""; }
    // Already working in the field (e.g. a tip shown on focus).
    if (anchor && within(deepActive(), anchor)) this.engaged = true;
    this.adopt();
    // An option further down a scrolling list: bring it into the list's view first (nearest: no page jump).
    if (anchor && this.list && !same) try { anchor.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch { /* detached */ }
    // Below the fold, inside a scrolled panel, or off to the side: scroll it into view (no-op when already visible).
    if (anchor && !same) this.bringIntoView();
    cancelAnimationFrame(this.raf);
    const tick = () => { try { this.position(); } catch { /* never break the page */ } this.raf = requestAnimationFrame(tick); };
    tick();
  }

  /** Live in the anchor's modal dialog / popover (top layer) when it has one, else under <html>. */
  private adopt(): void {
    const parent = topLayerOf(this.anchor) ?? document.documentElement;
    if (this.host.parentElement !== parent) parent.append(this.host);
  }

  /** The popup the user has open (dropdown list, calendar, menu), as one box; null when none. Throttled. */
  private openPopup(r: DOMRect): Box | null {
    const now = performance.now();
    if (now - this.lastPopupCheck < 200) return this.popup;
    this.lastPopupCheck = now;
    const a = this.anchor!;
    const found: Box[] = [];
    const els: Element[] = [];
    // 1. What the control says it controls.
    const ids = [a, ...a.querySelectorAll("[aria-controls],[aria-owns]")].flatMap((x) => `${x.getAttribute("aria-controls") ?? ""} ${x.getAttribute("aria-owns") ?? ""}`.split(/\s+/)).filter(Boolean);
    const root = a.getRootNode() as Document | ShadowRoot;
    for (const id of ids) {
      let p: Element | null = null;
      try { p = root.querySelector(`[id="${id.replace(/["\\]/g, "\\$&")}"]`) ?? document.getElementById(id); } catch { /* bad id */ }
      if (p && !within(a, p) && shown(p)) { p = panelOf(p, a); if (!els.includes(p)) { found.push(box(p.getBoundingClientRect())); els.push(p); } }
    }
    // 2. Popups near the field (component libraries often render them at the end of <body>).
    const expanded = a.getAttribute("aria-expanded") === "true" || !!a.querySelector('[aria-expanded="true"]');
    if (!found.length && (expanded || this.engaged || within(deepActive(), a))) {
      const near: Box = { top: r.top - 480, bottom: r.bottom + 480, left: r.left - 480, right: r.right + 480 };
      const scopes = new Set<Document | ShadowRoot>([document, root]);
      for (const s of scopes) for (const q of s.querySelectorAll(POPUP)) {
        if (within(a, q)) continue; // the field itself, or a container of it (a form dialog), isn't its popup
        if (!shown(q) || !overlaps(box(q.getBoundingClientRect()), near)) continue;
        const p = panelOf(q, a);
        if (els.includes(p)) continue;
        const b = box(p.getBoundingClientRect());
        if (overlaps(b, near) && (b.bottom - b.top) * (b.right - b.left) < window.innerWidth * window.innerHeight * 0.8) { found.push(b); els.push(p); }
      }
    }
    this.popups = els;
    this.popup = found.length ? found.reduce(union) : null;
    return this.popup;
  }

  private position(): void {
    const now = performance.now();
    if (now - this.lastAdopt > 250) { this.lastAdopt = now; this.adopt(); } // a modal may have opened/closed since show()
    const vw = window.innerWidth, vh = window.innerHeight;
    const cw = this.card.offsetWidth || 300, ch = this.card.offsetHeight || 120;
    const r = this.anchor?.isConnected ? this.anchor.getBoundingClientRect() : null;
    this.arrow.hidden = true; // shown below only when the card sits beside a visible target
    this.setCovered(false);
    if (!r || (r.width === 0 && r.height === 0)) {
      this.hideRing();
      this.jump.hidden = true;
      this.place(16, vw - cw - 16, vw, vh, cw, ch);
      return;
    }
    // The part of the target the user can actually see (scroll containers clip it).
    const seen = visibleBox(this.anchor!, r);
    this.host.dataset.inView = String(!!seen);
    if (!seen) {
      // Out of view (the user scrolled away, or the page wouldn't scroll): no ring over unrelated content,
      // the card waits at the edge it's beyond, with a button that brings it back.
      this.hideRing();
      const down = r.top >= vh || (r.top > 0 && r.left >= vw);
      this.jump.textContent = down ? "↓ Scroll to the highlighted item" : "↑ Scroll to the highlighted item";
      this.jump.hidden = false;
      this.jump.style.top = down ? "" : "12px";
      this.jump.style.bottom = down ? "12px" : "";
      this.place(down ? vh - ch - 60 : 60, vw - cw - 16, vw, vh, cw, ch);
      return;
    }
    this.jump.hidden = true;
    if (!this.engaged && within(deepActive(), this.anchor!)) this.engaged = true;
    const popup = this.openPopup(r);
    // Covered by the app (a modal over the page, a menu, a sticky header): show nothing over it.
    // Checked every 200 ms (9 hit-tests); the field's own popup and our own balloons never count as cover.
    if (now - this.lastCoverCheck > 200) { this.lastCoverCheck = now; this.covered = exposure(this.anchor!, seen, popup) < 0.7; }
    if (this.covered) {
      this.hideRing();
      this.setCovered(true);
      return;
    }
    this.drawRing({ top: seen.top - 4, left: seen.left - 4, bottom: seen.bottom + 4, right: seen.right + 4 });

    // Keep clear of the target, the list around a pointed-at option (every option stays readable) and any
    // open popup; prefer the side when a popup is open (it usually drops below).
    const listBox = this.list?.isConnected ? visibleBox(this.list, this.list.getBoundingClientRect()) : null;
    const around = listBox ? union(seen, listBox) : seen;
    const avoid = popup ? union(around, popup) : around;
    // The card lines up with the target (an option: that option, not the list's middle); the arrow points at it.
    const aim = seen;
    const midTop = Math.min(Math.max(8, this.list ? aim.top - 16 : r.top), vh - ch - 8);
    const midLeft = Math.min(Math.max(8, r.left), vw - cw - 8);
    const alignRight = Math.min(Math.max(8, r.right - cw), vw - cw - 8);
    const alignBottom = Math.min(Math.max(8, aim.bottom - ch + 16), vh - ch - 8);
    type Spot = { key: string; side: "up" | "down" | "left" | "right"; top: number; left: number };
    const sides: Record<string, Spot[]> = {
      right: [{ key: "right", side: "left", top: midTop, left: avoid.right + GAP }, { key: "right-b", side: "left", top: alignBottom, left: avoid.right + GAP }],
      left: [{ key: "left", side: "right", top: midTop, left: avoid.left - GAP - cw }, { key: "left-b", side: "right", top: alignBottom, left: avoid.left - GAP - cw }],
      above: [{ key: "above", side: "down", top: avoid.top - GAP - ch, left: midLeft }, { key: "above-r", side: "down", top: avoid.top - GAP - ch, left: alignRight }],
      below: [{ key: "below", side: "up", top: avoid.bottom + GAP, left: midLeft }, { key: "below-r", side: "up", top: avoid.bottom + GAP, left: alignRight }],
    };
    // Default order. Fields go beside: below a field is where its dropdown/calendar opens and where the next
    // field is. Lists go beside too: above or below would cover the button that opened them, or the options.
    const order = (popup || this.isField() || this.list ? ["right", "left", "above", "below"] : ["below", "above", "right", "left"]).flatMap((k) => sides[k]!);
    const rectOf = (p: { top: number; left: number }): Box => ({ top: p.top, left: p.left, bottom: p.top + ch, right: p.left + cw });
    const fits = (p: { top: number; left: number }) => p.top >= 8 && p.left >= 8 && p.top + ch <= vh - 8 && p.left + cw <= vw - 8 && !overlaps(rectOf(p), avoid);
    const fitting = order.filter(fits);
    // Where the card covers least: empty space first, else a spot with nothing actionable under it (least
    // content), else the default order. Checked every 400 ms; in between the chosen spot is kept while it fits.
    let spot = fitting.find((p) => p.key === this.placeKey);
    if (fitting.length && (!spot || now - this.lastPlaceCheck > 400)) {
      this.lastPlaceCheck = now;
      const scored = fitting.map((p) => ({ p, ...crowding(rectOf(p)) }));
      const tier = (x: { actionable: number; busy: number }) => (x.actionable ? 2 : x.busy ? 1 : 0);
      // Below a field is where its dropdown or calendar opens: only as the default, never as "free space".
      const free = scored.filter((x) => !(this.isField() && x.p.side === "up"));
      const best = free.find((x) => tier(x) === 0) ?? [...free].filter((x) => tier(x) === 1).sort((a, b) => a.busy - b.busy)[0] ?? scored[0]!;
      const prev = scored.find((x) => x.p.key === this.placeKey);
      // Once placed, the card stays while its spot fits and covers nothing actionable (or nothing better exists):
      // scrolling over text and gaps must not make it jump. A new target is ranked afresh (placeKey resets).
      spot = prev && (tier(prev) < 2 || tier(best) === 2) ? prev.p : best.p;
      this.placeKey = spot.key;
    }
    const pick: { top: number; left: number } = spot
      // Nothing fits beside it (huge target, small window): a corner clear of it, else the bottom-right corner.
      ?? [{ top: 8, left: vw - cw - 8 }, { top: vh - ch - 8, left: vw - cw - 8 }, { top: vh - ch - 8, left: 8 }, { top: 8, left: 8 }].find(fits)
      ?? { top: vh - ch - 8, left: vw - cw - 8 };
    const at = this.place(pick.top, pick.left, vw, vh, cw, ch);
    // Arrow from the card's edge towards the target (not for the corner fallback).
    const side = spot?.side ?? null;
    if (side) {
      const cx = (aim.left + aim.right) / 2, cy = (aim.top + aim.bottom) / 2;
      const clampX = Math.min(Math.max(cx, at.left + 16), at.left + cw - 16), clampY = Math.min(Math.max(cy, at.top + 16), at.top + ch - 16);
      const [x, y] = side === "up" ? [clampX, at.top] : side === "down" ? [clampX, at.top + ch] : side === "left" ? [at.left, clampY] : [at.left + cw, clampY];
      this.arrow.className = `arrow ${side}${this.card.classList.contains("warn") ? " warn" : ""}`;
      Object.assign(this.arrow.style, { left: `${x - 6}px`, top: `${y - 6}px` });
      this.arrow.hidden = false;
    }
  }

  /**
   * The ring around `frame`: whole while nothing of the target's lies on it; four edges, each left out where
   * an open popup of the target lies (over it or under it), once one does.
   */
  private drawRing(frame: Box): void {
    // Measured now (a popup that closed since the last search no longer cuts anything).
    const open = this.popups.filter((p) => p.isConnected && shown(p)).map((p) => box(p.getBoundingClientRect()));
    const { edges, cut } = ringEdges(frame, open);
    this.setRingCut(cut.join(" "));
    if (!cut.length) {
      for (const e of Object.values(this.edges)) e.hidden = true;
      // Back from edges (or from hidden): in place at once, not sliding in from where it was last drawn.
      if (this.ring.hidden) { this.ring.style.transition = "none"; requestAnimationFrame(() => { this.ring.style.transition = ""; }); }
      this.ring.hidden = false;
      Object.assign(this.ring.style, { top: `${frame.top}px`, left: `${frame.left}px`, width: `${frame.right - frame.left}px`, height: `${frame.bottom - frame.top}px` });
      return;
    }
    this.ring.hidden = true;
    for (const side of ["top", "right", "bottom", "left"] as const) {
      const el = this.edges[side], e = edges[side];
      el.hidden = !e;
      if (!e) continue;
      const across = side === "top" ? frame.top : side === "bottom" ? frame.bottom - 3 : side === "left" ? frame.left : frame.right - 3;
      Object.assign(el.style, side === "top" || side === "bottom"
        ? { top: `${across}px`, left: `${e.from}px`, width: `${e.to - e.from}px`, height: "3px" }
        : { top: `${e.from}px`, left: `${across}px`, width: "3px", height: `${e.to - e.from}px` });
    }
  }

  private hideRing(): void {
    this.ring.hidden = true;
    for (const e of Object.values(this.edges)) e.hidden = true;
    this.setRingCut("");
  }

  /** Written only on change: the host is in the page's DOM, and the app's observers would see every write. */
  private setRingCut(v: string): void {
    if (this.host.dataset.ringCut !== v) this.host.dataset.ringCut = v;
  }

  private setCovered(on: boolean): void {
    this.card.classList.toggle("covered", on);
    this.arrow.classList.toggle("covered", on);
    this.host.dataset.covered = String(on);
  }

  private isField(): boolean {
    const a = this.target;
    if (!a) return false;
    if (/^(input|select|textarea)$/.test(a.localName)) return !/^(button|submit|reset|image)$/i.test(a.getAttribute("type") ?? "");
    return /^(combobox|textbox|searchbox|listbox|spinbutton)$/.test(a.getAttribute("role") ?? "") || a.getAttribute("contenteditable") === "true";
  }

  private place(top: number, left: number, vw: number, vh: number, cw: number, ch: number): { top: number; left: number } {
    const t = Math.max(8, Math.min(top, vh - ch - 8)), l = Math.max(8, Math.min(left, vw - cw - 8));
    Object.assign(this.card.style, { top: `${t}px`, left: `${l}px` });
    return { top: t, left: l };
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.offs.forEach((f) => f());
    this.offs = [];
    this.host.remove();
  }
}

/**
 * Document-sourced guidance on the page (no AI): validation rules, field tips with reminders, "Show me".
 * Runs in every frame; each frame handles the fields it contains. Checks run after DOM changes
 * (debounced) and on input/change, never in a tight loop.
 */
import { appendText, evaluate, isComplete, LabelIndex, readValue, setBlocked, testValue, walkDeep, type Anchor } from "@adap/dom-engine";
import type { AppContent, FieldTip, Reminder, ValidationRule } from "@adap/shared";
import type { ToContent } from "./messages.js";
import { Balloon, setPopupSelectors } from "./overlay.js";
/** "a receipt" / "an opportunity". */
const an = (w: string) => `${/^[aeiou]/i.test(w) ? "an" : "a"} ${w}`;

let content: AppContent | null = null;
const balloons = new Map<string, Balloon>();
const ruleBlocked = new Map<string, Set<Element>>(); // rule id → elements it disabled
const ruleShown = new Set<string>();
const valueFired = new Set<string>(); // on-value reminders already shown for the current value
const bypass = new Set<string>(); // before-click reminders the user chose to continue past (per page load)
const focusHooked = new WeakSet<Element>();

const NOOP = { done() {}, skip() {}, stop() {} };
function balloon(key: string): Balloon {
  let b = balloons.get(key);
  if (!b) { b = new Balloon(NOOP, `adap-doc-${key}`); balloons.set(key, b); }
  return b;
}
function hide(key: string): void { balloons.get(key)?.destroy(); balloons.delete(key); }

const tipApplies = (idx: LabelIndex, t: FieldTip) => evaluate(idx, t.appliesWhen as never);
const tipComplete = (idx: LabelIndex, t: FieldTip) => {
  const f = idx.find(t.anchor as Anchor);
  return f ? isComplete(readValue(f), t.completePattern, t.template) : true; // field not on this page: can't judge → don't nag
};

export function showTip(t: FieldTip, field: Element | null): void {
  const b = balloon(`tip-${t.id}`);
  b.showInfo(field, {
    title: t.title,
    lines: t.lines,
    buttons: [
      ...(t.template && field ? [{ label: "Insert template", primary: true, onClick: () => { appendText(field, t.template!); hide(`tip-${t.id}`); } }] : []),
      { label: "Close", onClick: () => hide(`tip-${t.id}`) },
    ],
  });
}

function onBlockedClick(_el: Element, ruleIds: string[]): void {
  const r = content?.rules.find((x) => ruleIds.includes(x.id));
  if (r) showRule(r, new LabelIndex(document));
}

function showRule(r: ValidationRule, idx: LabelIndex): void {
  balloon(`rule-${r.id}`).showInfo(idx.find(r.anchor as Anchor), {
    title: r.title, tone: "warn", lines: [r.message],
    buttons: [{ label: "OK", primary: true, onClick: () => hide(`rule-${r.id}`) }],
  });
}

function check(): void {
  if (!content) return;
  const idx = new LabelIndex(document);

  // Validation rules: block while firing, release when fixed.
  for (const r of content.rules) {
    const firing = evaluate(idx, r.when as never);
    const prev = ruleBlocked.get(r.id) ?? new Set<Element>();
    if (firing) {
      const now = new Set(r.block.map((a) => idx.find(a as Anchor)).filter((e): e is Element => !!e));
      for (const el of now) setBlocked(el, r.id, true, onBlockedClick);
      for (const el of prev) if (!now.has(el)) setBlocked(el, r.id, false);
      ruleBlocked.set(r.id, now);
      if (!ruleShown.has(r.id)) { ruleShown.add(r.id); showRule(r, idx); }
    } else if (prev.size || ruleShown.has(r.id)) {
      for (const el of prev) setBlocked(el, r.id, false);
      ruleBlocked.delete(r.id);
      ruleShown.delete(r.id);
      hide(`rule-${r.id}`);
    }
  }

  // Field tips: tooltip on focus; reminders when the trigger value is reached and the field is incomplete.
  for (const t of content.tips) {
    const field = idx.find(t.anchor as Anchor);
    if (field && !focusHooked.has(field)) {
      focusHooked.add(field);
      field.addEventListener("focusin", () => { const i = new LabelIndex(document); if (tipApplies(i, t)) showTip(t, field); });
    }
    for (const rem of t.reminders.filter((x): x is Extract<Reminder, { kind: "on-value" }> => x.kind === "on-value")) {
      const key = `${t.id}:${rem.id}`;
      const trig = idx.find(rem.field as Anchor);
      const reached = testValue(trig ? readValue(trig) : null, rem.op, rem.value);
      if (!reached) { valueFired.delete(key); continue; }
      if (valueFired.has(key) || !tipApplies(idx, t) || tipComplete(idx, t)) continue;
      valueFired.add(key);
      balloon(`rem-${key}`).showInfo(field ?? trig, {
        title: t.title, tone: "warn", lines: [rem.message],
        buttons: [
          ...(field ? [{ label: `Go to ${t.anchor.label}`, primary: true, onClick: () => { hide(`rem-${key}`); (field as HTMLElement).focus(); showTip(t, field); } }] : []),
          { label: "Later", onClick: () => hide(`rem-${key}`) },
        ],
      });
    }
  }
}

/** Before-click reminders (e.g. "Create Quote"): pause the click once, offer Go to field / Continue anyway. */
function onClickCapture(e: MouseEvent): void {
  if (!content?.tips.length) return;
  const path = e.composedPath();
  const idx = new LabelIndex(document);
  for (const t of content.tips) {
    for (const rem of t.reminders.filter((x): x is Extract<Reminder, { kind: "before-click" }> => x.kind === "before-click")) {
      const key = `${t.id}:${rem.id}`;
      if (bypass.has(key)) continue;
      const target = idx.find(rem.target as Anchor);
      if (!target || !path.includes(target)) continue;
      if (!tipApplies(idx, t) || tipComplete(idx, t)) continue;
      e.preventDefault();
      e.stopImmediatePropagation();
      const field = idx.find(t.anchor as Anchor);
      balloon(`rem-${key}`).showInfo(target, {
        title: t.title, tone: "warn", lines: [rem.message],
        buttons: [
          ...(field ? [{ label: `Go to ${t.anchor.label}`, primary: true, onClick: () => { hide(`rem-${key}`); (field as HTMLElement).focus(); showTip(t, field); } }] : []),
          { label: "Continue anyway", onClick: () => { bypass.add(key); hide(`rem-${key}`); (target as HTMLElement).click(); } },
        ],
      });
      return;
    }
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;
const schedule = () => { if (timer) return; timer = setTimeout(() => { timer = null; try { check(); } catch { /* never break the page */ } }, 300); };

export async function startDocGuides(): Promise<void> {
  content = (await chrome.runtime.sendMessage({ type: "content:get" }).catch(() => null)) as AppContent | null;
  // The app's own popup panels (from its UI profile), for every balloon on this page.
  setPopupSelectors(content?.ui?.popupSelectors ?? []);
  if (!content || (!content.rules.length && !content.tips.length)) return;
  document.addEventListener("click", onClickCapture, true);
  document.addEventListener("input", schedule, true);
  document.addEventListener("change", schedule, true);
  new MutationObserver(schedule).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["value", "aria-selected", "aria-checked", "hidden", "class"] });
  schedule();
}

/**
 * After direct navigation: point at the field with a balloon named after it (its instruction, tip, workflows).
 * Waits up to 15 s for the field to render (SPA pages, slow record pages).
 *  - phase "find" (sent to every frame): highlight if found and return true; otherwise stay silent.
 *  - phase "missing" (top frame, after no frame found it): show the note without the highlight.
 *  - no phase / no label: show the balloon here (a page or "pick a record" note).
 * Returns whether this frame shows the field.
 */
export async function pointAt(msg: Extract<ToContent, { type: "docs:point" }>): Promise<boolean> {
  let el: Element | null = null;
  if (msg.label && msg.phase !== "missing") {
    let revealed = false;
    for (let i = 0; i < 50; i++) {
      // Exact only: a prefix match could highlight a different field ("Close Date" vs "Close Date Override").
      el = new LabelIndex(document).find({ label: msg.label, match: "exact", element: msg.element });
      if (el && !shown(el)) el = null; // inside a closed tab/section: not "found" until it can be seen
      if (el) break;
      // Not there after a moment, and discovery saw it behind a tab/section: open that first (once).
      if (!revealed && msg.reveal && i >= 6) {
        const opener = new LabelIndex(document).find({ label: msg.reveal.label, role: msg.reveal.role, match: "exact", element: msg.reveal.element });
        if (opener) { revealed = true; (opener as HTMLElement).click(); }
      }
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  if (!el && msg.phase === "find") return false; // another frame may have it: the background decides who shows the note
  if (!el && msg.label && msg.phase !== "missing" && window.top !== window) return false;
  if (!content) content = (await chrome.runtime.sendMessage({ type: "content:get" }).catch(() => null)) as AppContent | null;
  const tip = msg.tipId ? content?.tips.find((t) => t.id === msg.tipId) : undefined;
  // Workflows done with this field or page: offered right here, so arriving isn't a dead end.
  const related = msg.related ?? [];
  const lines = el || !msg.label ? msg.lines : [...msg.lines.filter((l) => !l.startsWith("Here is ")), `I couldn't find **${msg.label}** on this page right now. It may be in a collapsed section or another tab, or you may not have access to it.`];
  const withTip = !!(tip && el);
  balloon("point").showInfo(el, {
    title: msg.title,
    lines: related.length ? [...lines, related.length === 1 ? "There's a guided workflow for this:" : "Guided workflows for this:"] : lines,
    buttons: [
      ...(withTip ? [{ label: "Show guidance", primary: true, onClick: () => { hide("point"); showTip(tip!, el!); } }] : []),
      ...related.map((r, i) => ({
        label: `Guide me: ${r.title}`, ...(!withTip && i === 0 ? { primary: true } : {}),
        onClick: () => { hide("point"); void chrome.runtime.sendMessage({ type: "guide:start-here", processId: r.processId }).catch(() => {}); },
      })),
      { label: "Close", ...(withTip || related.length ? {} : { primary: true }), onClick: () => hide("point") },
    ],
  });
  return !!el;
}

/** "Show me" from the side panel. Returns true when this frame found the field. */
export function handleDocMessage(msg: ToContent): boolean {
  const idx = new LabelIndex(document);
  if (msg.type === "docs:tip") {
    const t = content?.tips.find((x) => x.id === msg.tipId);
    const field = t ? idx.find(t.anchor as Anchor) : null;
    if (!t || !field) return false;
    showTip(t, field);
    return true;
  }
  if (msg.type === "docs:show") {
    const el = idx.find({ label: msg.anchorLabel, match: "exact" }) ?? idx.find({ label: msg.anchorLabel, match: "contains" });
    if (!el) return false;
    balloon("show").showInfo(el, { title: "Here it is", lines: [`**${msg.anchorLabel}**`], buttons: [{ label: "Close", primary: true, onClick: () => hide("show") }] });
    return true;
  }
  return false;
}

// ------------------------------------------------------------------ records by name

const words = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
const shown = (el: Element) => {
  const h = el as HTMLElement;
  if (typeof h.checkVisibility === "function" && !h.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
};

/** Visible links (else rows/cells) on this page whose text names the record; exact text first. */
function recordMatches(name: string): Element[] {
  const want = words(name);
  if (want.trim().length < 2) return [];
  const links: { el: Element; exact: boolean }[] = [];
  const cells: { el: Element; exact: boolean }[] = [];
  walkDeep(document, (el) => {
    if (el.closest("adap-guide")) return;
    const isLink = (el.localName === "a" && el.hasAttribute("href")) || el.getAttribute("role") === "link";
    const isCell = /^(td|th)$/.test(el.localName) || /^(gridcell|cell|rowheader|row|listitem)$/.test(el.getAttribute("role") ?? "") || el.localName === "li";
    if (!isLink && !isCell) return;
    const text = words(el.textContent ?? "");
    if (!text.includes(want) || !shown(el)) return;
    (isLink ? links : cells).push({ el, exact: text.trim() === want.trim() });
  });
  const order = (xs: { el: Element; exact: boolean }[]) => [...xs.filter((x) => x.exact), ...xs.filter((x) => !x.exact)].map((x) => x.el);
  if (links.length) return order(links);
  // No link: the smallest matching cells (a row contains its cells; prefer the cell itself).
  return order(cells.filter((c) => !cells.some((o) => o !== c && c.el.contains(o.el))));
}

/** The list's own search/filter box (not a site-wide search in the header or navigation). */
function listSearchBox(): HTMLInputElement | null {
  let best: HTMLInputElement | null = null;
  walkDeep(document, (el) => {
    if (best || !(el instanceof HTMLInputElement) || !shown(el) || el.disabled || el.readOnly) return;
    const hint = `${el.type} ${el.getAttribute("role") ?? ""} ${el.placeholder} ${el.getAttribute("aria-label") ?? ""} ${el.name} ${el.id}`.toLowerCase();
    if (!/search|filter|find|lookup/.test(hint)) return;
    if (el.closest("nav, header, [role=banner], [role=navigation], adap-guide")) return;
    best = el;
  });
  return best;
}

/** Type into a field the way frameworks notice (native setter + input/change), then press Enter. */
function typeInto(input: HTMLInputElement, text: string): void {
  input.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  for (const type of ["keydown", "keypress", "keyup"]) input.dispatchEvent(new KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true } as KeyboardEventInit));
  const form = input.form;
  if (form && form.getAttribute("role") === "search") { try { form.requestSubmit(); } catch { /* no submit button */ } }
}

async function waitFor<T>(get: () => T | null, ms: number): Promise<T | null> {
  for (let t = 0; t < ms; t += 300) { const v = get(); if (v) return v; await new Promise((r) => setTimeout(r, 300)); }
  return get();
}

/**
 * On a list page: find the record the user named and open it. Looks in the visible list first, then uses the
 * list's search box. One match: open it (the background then highlights the field on the record). Several:
 * point at the first and let the user choose. None: say so; the user can still open it themselves.
 */
export async function findRecord(msg: Extract<ToContent, { type: "docs:find-record" }>): Promise<void> {
  const say = (el: Element | null, lines: string[], title = `Find ${an(msg.object)}`) =>
    balloon("point").showInfo(el, { title, lines, buttons: [{ label: "Close", primary: true, onClick: () => hide("point") }] });
  let hits = await waitFor(() => { const m = recordMatches(msg.name); return m.length ? m : null; }, 4000);
  if (!hits) {
    const box = listSearchBox();
    if (box) {
      say(box, [`Searching this list for **${msg.name}**…`]);
      typeInto(box, msg.name);
      hits = await waitFor(() => { const m = recordMatches(msg.name).filter((e) => !box.contains(e)); return m.length ? m : null; }, 10_000);
    }
  }
  if (!hits) {
    say(null, [`I couldn't find **${msg.name}** in this list.`, `Open the ${msg.object} you want yourself, and I'll highlight **${msg.label}** there.`]);
    return;
  }
  const exact = hits.filter((e) => words(e.textContent ?? "").trim() === words(msg.name).trim());
  const pick = exact.length === 1 ? exact[0]! : hits.length === 1 ? hits[0]! : null;
  if (!pick) {
    say(hits[0]!, [`${hits.length} ${msg.object}s match **${msg.name}**.`, `Open the one you want, and I'll highlight **${msg.label}** there.`]);
    return;
  }
  say(pick, [`Opening **${msg.name}**…`]);
  await new Promise((r) => setTimeout(r, 700)); // let the user see which one
  // A matching cell: open its row's link (the record), else click the row/cell itself (grids with row handlers).
  const row = pick.closest("tr, [role=row], li") ?? pick;
  ((pick.matches("a, [role=link]") ? pick : pick.querySelector("a[href], [role=link]") ?? row.querySelector("a[href], [role=link]") ?? pick) as HTMLElement).click();
}

/** Unsaved input and a request to leave: ask first. "Leave" repeats the request without asking again. */
export function confirmLeave(msg: Extract<ToContent, { type: "nav:confirm-leave" }>, anchor: Element | null): void {
  const fields = msg.fields.slice(0, 3).map((f) => `**${f}**`).join(", ");
  balloon("leave").showInfo(anchor, {
    title: "Unsaved changes", tone: "warn",
    lines: [`You changed ${fields || "this page"} and haven't saved.`, "Leave this page anyway? What you typed will be lost."],
    buttons: [
      { label: "Stay here", primary: true, onClick: () => hide("leave") },
      { label: "Leave", onClick: () => { hide("leave"); void chrome.runtime.sendMessage({ type: "nav:confirmed", request: msg.request }).catch(() => {}); } },
    ],
  });
}

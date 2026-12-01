/**
 * Content script (every frame, including cross-origin iframes). For each "show step" message:
 *   1. Am I the frame this step lives in?  2. Find the element with the stored selectors.
 *   3. Already filled? → auto-skip.        4. Show the balloon.  5. Detect completion → tell background.
 */
import { LabelIndex, liveFieldLabel, resolveOne, walkDeep } from "@adap/dom-engine";
import type { WorkflowStep } from "@adap/shared";
import { toUrlTemplate } from "@adap/shared/url-template"; // not the index: that pulls in zod
import type { PageUi, ToBackground, ToContent } from "./messages.js";
import { Balloon } from "./overlay.js";
import { healStep, keyOf, refindHealed, StepTracker } from "./heal.js";
import { relabelInstruction } from "./relabel.js";
import { confirmLeave, findRecord, handleDocMessage, pointAt, startDocGuides } from "./doc-guides.js";
import { hasUnsavedIn, startPageState, unsavedFields } from "./page-state.js";
import { snapshotPage } from "./page-snapshot.js";
import { areaNames, closePopups, holds, openContainers, openPopups, targetCover, windowTitle } from "./popups.js";

let balloon: Balloon | null = null;
let cleanup: (() => void) | null = null;
let showToken = 0;

const send = (m: ToBackground) => void chrome.runtime.sendMessage(m).catch(() => {});

function clear(): void {
  cleanup?.();
  cleanup = null;
  balloon?.destroy();
  balloon = null;
}

function frameMatches(step: WorkflowStep): boolean {
  // Described only (a story step without a discovered element): any frame may find it.
  if (!step.element && step.target) return true;
  const path = step.element?.framePath ?? [];
  if (path.length === 0) return window.top === window;
  const hop = path.at(-1)!;
  try { return location.origin + toUrlTemplate(location.href).template === hop.urlTemplate; } catch { return false; }
}

const visible = (el: Element) => {
  const h = el as HTMLElement;
  if (typeof h.checkVisibility === "function" && !h.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
};

/**
 * Stored selectors in rank order (spec semantics); when none matches, the step's human description
 * (label, role, screen area, nearby text). Returns how it was found, so the balloon can say so.
 */
function findElement(step: WorkflowStep): Element | null {
  const bySelector = findBySelectors(step);
  if (bySelector) return bySelector;
  if (!step.target) return null;
  const el = new LabelIndex(document).locate(step.target);
  return el && visible(el) ? el : null;
}

function findBySelectors(step: WorkflowStep): Element | null {
  for (const sel of step.element?.selectors ?? []) {
    let el = resolveOne(document, sel);
    // Synthetic (emulated) shadow DOM is flat DOM in the extension's isolated world:
    // retry without the shadow-host chain.
    if (!el && sel.shadowHostPath.length && sel.strategy !== "role-name") el = resolveOne(document, { ...sel, shadowHostPath: [] });
    if (el && visible(el)) return el;
  }
  return null;
}

/** choose-record: highlight the list that contains links to records of this kind. */
function findRecordList(step: WorkflowStep): Element | null {
  const want = step.recordLinkTemplate;
  if (!want) return null;
  const links: Element[] = [];
  walkDeep(document, (el) => {
    if (el.localName !== "a") return;
    const href = el.getAttribute("href");
    if (!href) return;
    try { if (toUrlTemplate(new URL(href, location.href).href).template === want && visible(el)) links.push(el); } catch { /* ignore */ }
  });
  if (links.length) return links[0]!.closest("table, [role=grid], [role=table], ul, ol") ?? links[0]!;
  // Lists whose rows open records on click (no record links): the largest visible grid or table with rows.
  let best: Element | null = null, area = 0;
  walkDeep(document, (el) => {
    if (!(el.localName === "table" || /^(grid|table|treegrid)$/.test(el.getAttribute("role") ?? ""))) return;
    if (!visible(el) || !el.querySelector("tbody tr, [role=row] + [role=row], [role=rowgroup] [role=row]")) return;
    const r = el.getBoundingClientRect();
    if (r.width * r.height > area) { area = r.width * r.height; best = el; }
  });
  return best;
}

function valueOf(el: Element): string {
  if (el instanceof HTMLInputElement) return el.type === "checkbox" || el.type === "radio" ? String(el.checked) : el.value;
  if (el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) return el.value;
  return (el.textContent ?? "").trim(); // custom comboboxes show the chosen value as text
}
function isFilled(el: Element): boolean {
  if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) return el.checked;
  if (el instanceof HTMLSelectElement) return el.value !== "";
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value.trim() !== "";
  return false; // can't tell for custom widgets
}
function deepActive(): Element | null {
  let a: Element | null = document.activeElement;
  while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
  return a;
}

/** Completion detection. Returns a cleanup function. */
function watch(step: WorkflowStep, el: Element | null, done: (how: string) => void): () => void {
  const offs: (() => void)[] = [];
  if (!el || step.completion.kind === "manual") return () => {}; // "look at this" steps: the user presses Done
  if (step.action === "click" || step.kind === "choose-record") {
    const h = () => done("clicked");
    el.addEventListener("click", h, { capture: true });
    offs.push(() => el.removeEventListener("click", h, { capture: true }));
  } else {
    const initial = valueOf(el);
    // Native controls fire "change" when the user commits a value (blur for text, immediately for
    // selects, checkboxes and complete dates); never mid-typing.
    if (el instanceof HTMLSelectElement || el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      const h = () => { const v = valueOf(el); if (v !== initial && v.trim() !== "") done("changed"); };
      el.addEventListener("change", h);
      offs.push(() => el.removeEventListener("change", h));
    }
    // Text inputs, lookups and custom comboboxes: done once the value changed and the user moved on.
    // A dropdown that isn't typed into (a custom select) keeps focus after a pick: there, a new value with the
    // list closed, unchanged for a moment, is the pick.
    const typed = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el.getAttribute("contenteditable") === "true";
    // Autocompletes keep focus in their input after a pick: an option chosen from the list (click or Enter)
    // with a new value is the pick.
    if (el.getAttribute("role") === "combobox") {
      const check = () => setTimeout(() => { const v = valueOf(el); if (v !== initial && v.trim() !== "") done("picked"); }, 400);
      const onPick = (e: Event) => { if ((e.composedPath()[0] as Element | undefined)?.closest?.("[role=option]")) check(); };
      const onKey = (e: KeyboardEvent) => { if (e.key === "Enter" || e.key === "Tab") check(); };
      document.addEventListener("click", onPick, true);
      el.addEventListener("keydown", onKey as EventListener);
      offs.push(() => { document.removeEventListener("click", onPick, true); el.removeEventListener("keydown", onKey as EventListener); });
    }
    let last = initial, still = 0;
    const t = setInterval(() => {
      const v = valueOf(el);
      const closed = el.getAttribute("aria-expanded") !== "true";
      still = v === last ? still + 1 : 0;
      last = v;
      const moved = deepActive() !== el && closed;
      const picked = !typed && closed && still >= 1;
      if (v !== initial && v.trim() !== "" && (moved || picked)) done("value");
      if (!el.isConnected && valueOf(el) !== initial) done("replaced");
    }, 400);
    offs.push(() => clearInterval(t));
  }
  return () => offs.forEach((f) => f());
}

async function onShow(msg: Extract<ToContent, { type: "guide:show" }>): Promise<void> {
  clear();
  const token = ++showToken;
  const { step } = msg;
  if (step.kind === "goto") return;
  const isRecord = step.kind === "choose-record";
  if (isRecord ? window.top !== window : !frameMatches(step)) return;
  if (msg.elsewhere && window.top !== window) return;

  // Elements can render late (SPA, modals): poll for up to 8 s. After about 2 s without a match the page has
  // probably changed: the healer looks for the step's element by its labels, in the background, while polling for
  // the original goes on. The original turning up wins. A dialog or dropdown that opened meanwhile, with the pick
  // outside it, rules the pick out (it was a look-alike behind what the step is about): healing then runs again on
  // the page as it is now (once).
  let el: Element | null = null;
  let healed: Awaited<ReturnType<typeof healStep>> = null;
  // One frame heals: the step's own frame (the top frame for steps without a frame path). Process steps only.
  const mayHeal = !isRecord && !msg.elsewhere && step.source === "process" && (window.top === window || !!step.element?.framePath.length);
  const extra = mayHeal ? [...await popupSelectors(), "[role=listbox]"] : [];
  let healing: { opened: Element[]; result?: Awaited<ReturnType<typeof healStep>> } | null = null;
  let healTries = 0, nextHeal = 6;
  const startHeal = () => {
    const h: NonNullable<typeof healing> = { opened: openContainers(extra) };
    healing = h;
    healTries++;
    void healStep(step).catch(() => null).then((r) => { h.result = r; });
  };
  for (let i = 0; (i < (msg.elsewhere ? 0 : 27) || (healing && (healing as { result?: unknown }).result === undefined && i < 40)) && token === showToken; i++) {
    el = isRecord ? findRecordList(step) : findElement(step);
    if (el) break;
    if (mayHeal && !healing && healTries < 2 && i >= nextHeal) startHeal();
    const h = healing as { opened: Element[]; result?: Awaited<ReturnType<typeof healStep>> } | null;
    if (h && h.result !== undefined) {
      const pick = h.result;
      healing = null;
      nextHeal = Infinity; // no pick: the server (or the AI) couldn't tell; asking again on the same page won't help
      if (pick?.el.isConnected) {
        const appeared = openContainers(extra).filter((c) => !h.opened.includes(c));
        if (!appeared.length || appeared.some((c) => holds(c, pick.el))) { healed = pick; el = pick.el; break; }
        nextHeal = i + 4; // a window or list opened elsewhere: look again once it has settled
      }
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  if (token !== showToken) return;
  if (el && !isRecord && step.skipIfFilled && isFilled(el)) return send({ type: "guide:step-done", stepId: step.id, how: "already-filled" });
  // Only the top frame reports "not found" and shows an unanchored balloon (other frames stay silent).
  if (!el && window.top !== window && !step.element) return;
  if (!el && !msg.elsewhere) send({ type: "guide:not-found", stepId: step.id });

  let finished = false;
  // What the user does at this step (step scores), and the verdict on a healed element (learning).
  // Only the frame that found the element, or the top frame when none did, reports.
  const tracker = el || window.top === window ? new StepTracker(step, isRecord ? null : el, healed?.decision ?? null) : null;
  const done = (how: string) => { if (finished) return; finished = true; tracker?.finish(how); send({ type: "guide:step-done", stepId: step.id, how }); };
  balloon = new Balloon({
    done: () => done("manual"),
    skip: () => { finished = true; tracker?.finish("skip"); send({ type: "guide:skip", stepId: step.id }); },
    stop: () => { tracker?.stop(); send({ type: "guide:stop" }); clear(); },
  });
  // Name the field as the user sees it, when the stored text could only say "this field".
  const instruction = el && !isRecord ? relabelInstruction(step.instruction, liveFieldLabel(el)) : step.instruction;
  if (instruction !== step.instruction) send({ type: "guide:relabel", stepId: step.id, instruction });
  balloon.show(el, {
    stepId: step.id, title: msg.title, index: msg.index, total: msg.total, instruction,
    ...(msg.elsewhere ? { detail: "This step is on another page. Open the right record or page first: the guide carries on when you get there." }
      : healed ? { detail: [step.detail, "This screen has changed since the guide was made: I found it by its label."].filter(Boolean).join(" ") }
      : step.detail ? { detail: step.detail } : {}),
    required: step.required, anchored: !!el || !!msg.elsewhere,
  });
  let unwatch = watch(step, el, done);
  // Frameworks re-render fields: follow the replacement element so the
  // ring stays on it and completion is still detected.
  const healedKey = healed && el ? keyOf(el).key : null;
  let ticks = 0;
  const follow = el && !isRecord ? setInterval(() => {
    if (finished || el!.isConnected) return;
    // A healed element isn't known to the stored selectors: it is re-found by its identity (one match only).
    // That walks the page, so every 2 s, and not past a minute (the window it was in closed for good).
    ticks++;
    const refind = healedKey && ticks % 4 === 0 && ticks <= 120;
    const again = findElement(step) ?? (refind ? refindHealed(step, healedKey) : null);
    if (!again || again === el) return;
    el = again;
    tracker?.retarget(again);
    balloon?.retarget(again);
    unwatch();
    unwatch = watch(step, again, done);
  }, 500) : undefined;
  if (healed) balloon.mark("healed", healed.decision.decidedBy);
  cleanup = () => { clearInterval(follow); unwatch(); tracker?.stop(); };
}

/** The app's own popup panels (component-library overlays without ARIA roles), from its UI profile. */
async function popupSelectors(): Promise<string[]> {
  const content = (await chrome.runtime.sendMessage({ type: "content:get" }).catch(() => null)) as { ui?: { popupSelectors?: string[] } } | null;
  return content?.ui?.popupSelectors ?? [];
}
/** The guide's steps found on this page right now (no waiting), with their elements. */
function stepTargets(steps: WorkflowStep[]): [WorkflowStep, Element][] {
  const out: [WorkflowStep, Element][] = [];
  let idx: LabelIndex | null = null; // one index of the page for all steps (building it walks the whole page)
  for (const s of steps.slice(0, 20)) {
    if (s.kind !== "action" || !frameMatches(s)) continue;
    const el = findBySelectors(s) ?? (s.target ? (idx ??= new LabelIndex(document)).locate(s.target) : null);
    if (el && visible(el)) out.push([s, el]);
  }
  return out;
}

/**
 * An open window may be where the user is in this process, but its name matches loosely: ask where to start,
 * pointing at that window. One button per possible start, and the beginning.
 */
async function chooseStart(msg: Extract<ToContent, { type: "guide:choose-start" }>): Promise<void> {
  if (window.top !== window) return;
  clear();
  showToken++;
  const extra = await popupSelectors();
  const plain = (t: string) => t.replace(/\*\*/g, "").replace(/\.$/, "");
  const win = openPopups(extra).find((w) => windowTitle(w) === msg.choices[0]!.window) ?? null;
  const pick = (stepId: string | null) => { clear(); send({ type: "guide:start-at", stepId }); };
  balloon = new Balloon({ done: () => {}, skip: () => {}, stop: () => { send({ type: "guide:stop" }); clear(); } });
  balloon.showInfo(win, {
    title: msg.title,
    lines: [
      msg.choices.length === 1
        ? `Is **${msg.choices[0]!.window}** the window you're working in for this? If so, the guide continues there.`
        : "One of these open windows may be where you are in this. Where do you want to start?",
    ],
    buttons: [
      ...msg.choices.map((c, i) => ({ label: `Continue: ${plain(c.instruction)}${msg.choices.length > 1 ? ` (${c.window})` : ""}`, ...(i === 0 ? { primary: true } : {}), onClick: () => pick(c.stepId) })),
      { label: "Start from the beginning", onClick: () => pick(null) },
    ],
  });
}

chrome.runtime.onMessage.addListener((msg: ToContent, _sender, sendResponse) => {
  if (msg.type === "guide:show") void onShow(msg);
  else if (msg.type === "guide:choose-start") void chooseStart(msg);
  else if (msg.type === "guide:hide") { showToken++; clear(); }
  else if (msg.type === "docs:point") {
    void pointAt(msg).then((found) => sendResponse({ found }), () => sendResponse({ found: false }));
    return true; // answer asynchronously (the background waits to know whether any frame found the field)
  }
  else if (msg.type === "docs:find-record") void findRecord(msg);
  else if (msg.type === "page:ui-state") {
    void (async () => {
      const extra = await popupSelectors();
      const windows = openPopups(extra).map(windowTitle).filter(Boolean);
      const open = openContainers(extra);
      // Only steps found inside something the user opened: a field or button lying on the page proves nothing.
      const shown = open.length ? stepTargets(msg.steps).filter(([, el]) => open.some((w) => holds(w, el))).map(([s]) => s.id) : [];
      return { windows, shown } satisfies PageUi;
    })().then(sendResponse, () => sendResponse(null));
    return true;
  }
  else if (msg.type === "page:clear-popups") {
    void (async () => {
      // The app's own popup panels (component-library overlays without ARIA roles), from its profile.
      const extra = await popupSelectors();
      const target = msg.step && msg.step.kind !== "goto" ? (msg.step.kind === "choose-record" ? findRecordList(msg.step) : findElement(msg.step)) : null;
      // A window holding any of the guide's steps on this page is the form the user is working in: it stays. A later
      // step with a recorded window counts only in that window (a "Save" in an unrelated dialog is a look-alike).
      const later = stepTargets(msg.steps ?? []);
      const isNeeded = (win: Element) => (!!target && holds(win, target))
        || later.some(([st, el]) => holds(win, el) && (!st.target?.area || areaNames(st.target.area, windowTitle(win))));
      // No target found on this page: nothing is known to hide it, so nothing is closed.
      const cover = target ? targetCover(target, extra) : null;
      return closePopups({
        keep: isNeeded, unsaved: hasUnsavedIn, extra,
        targetHidden: () => !!cover?.hidden(), hidesTarget: (win) => !!cover?.hides(win),
      });
    })().then(sendResponse, () => sendResponse(null));
    return true; // answered asynchronously
  }
  else if (msg.type === "page:snapshot") {
    if (window.top !== window) return; // the top frame answers (the background asks frame 0)
    void popupSelectors().then((extra) => snapshotPage(extra)).then(sendResponse, () => sendResponse(null));
    return true;
  }
  else if (msg.type === "page:dirty?") {
    const fields = unsavedFields();
    sendResponse({ dirty: fields.length > 0, fields });
  }
  else if (msg.type === "nav:confirm-leave") confirmLeave(msg, null);
  else if (msg.type === "docs:show" || msg.type === "docs:tip") {
    // Only the frame that finds the field answers; the others stay silent.
    if (handleDocMessage(msg)) sendResponse({ found: true });
  }
});

// Document-sourced guidance (validation rules, field tips) for this app, on every page.
void startDocGuides();
// Unsaved input, so navigating away can ask first.
startPageState();

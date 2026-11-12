/**
 * Document-sourced guidance on the page (no AI): validation rules, field tips with reminders, "Show me".
 * Runs in every frame; each frame handles the fields it contains. Checks run after DOM changes
 * (debounced) and on input/change, never in a tight loop.
 */
import { appendText, evaluate, isComplete, LabelIndex, readValue, setBlocked, testValue, type Anchor } from "@adap/dom-engine";
import type { AppContent, FieldTip, Reminder, ValidationRule } from "@adap/shared";
import type { ToContent } from "./messages.js";
import { Balloon } from "./overlay.js";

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
  if (!content || (!content.rules.length && !content.tips.length)) return;
  document.addEventListener("click", onClickCapture, true);
  document.addEventListener("input", schedule, true);
  document.addEventListener("change", schedule, true);
  new MutationObserver(schedule).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["value", "aria-selected", "aria-checked", "hidden", "class"] });
  schedule();
}

/**
 * After direct navigation: highlight the field with a "where you are / how you got here" balloon.
 * Waits up to 15 s for the field to render (SPA pages, slow record pages).
 *  - phase "find" (sent to every frame): highlight if found and return true; otherwise stay silent.
 *  - phase "missing" (top frame, after no frame found it): show the note without the highlight.
 *  - no phase / no label: show the balloon here (a page or "pick a record" note).
 * Returns whether this frame shows the field.
 */
export async function pointAt(msg: Extract<ToContent, { type: "docs:point" }>): Promise<boolean> {
  let el: Element | null = null;
  if (msg.label && msg.phase !== "missing") {
    for (let i = 0; i < 50; i++) {
      // Exact only: a prefix match could highlight a different field ("Close Date" vs "Close Date Override").
      el = new LabelIndex(document).find({ label: msg.label, match: "exact", element: msg.element });
      if (el) break;
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  if (!el && msg.phase === "find") return false; // another frame may have it: the background decides who shows the note
  if (!el && msg.label && msg.phase !== "missing" && window.top !== window) return false;
  if (!content) content = (await chrome.runtime.sendMessage({ type: "content:get" }).catch(() => null)) as AppContent | null;
  const tip = msg.tipId ? content?.tips.find((t) => t.id === msg.tipId) : undefined;
  balloon("point").showInfo(el, {
    title: msg.title,
    lines: el || !msg.label ? msg.lines : [...msg.lines.filter((l) => !l.startsWith("Here is ")), `I couldn't find **${msg.label}** on this page right now. It may be in a collapsed section or another tab, or you may not have access to it.`],
    buttons: [
      ...(tip && el ? [{ label: "Show guidance", primary: true, onClick: () => { hide("point"); showTip(tip, el); } }] : []),
      { label: "Close", ...(tip && el ? {} : { primary: true }), onClick: () => hide("point") },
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

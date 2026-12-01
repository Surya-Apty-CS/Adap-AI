/**
 * Self-healing and step learning, in the page (content script). Works on any application: it reads roles,
 * labels and layout only, never field values.
 *
 *  - healStep: the step's stored selectors found nothing. Search the page for the step's labels (stored name,
 *    story label, the instruction's bold words, other elements people used for the step), send the candidates
 *    with their metadata to the server (through the background), and use the element it decides on.
 *  - StepTracker: what the user does while a step is shown: whether they used the guided element, which other
 *    control they used instead, how long it took. It reports step events and, for a healed element, the
 *    verdict (confirmed when the step was done with it, rejected when skipped or done another way).
 */
import { accessibleName, composedParent, healCandidates, isSensitive, liveFieldLabel, liveSelectors, normLabel, roleOf, stepLabels } from "@adap/dom-engine";
import type { HealCandidate, HealDecision, StepEvent, WorkflowStep } from "@adap/shared";
import type { ToBackground } from "./messages.js";

const send = (m: ToBackground) => void chrome.runtime.sendMessage(m).catch(() => {});

/** The extension's own UI (balloons, cards) is never a candidate or a "stray" click. */
export function ownUi(el: Element): boolean {
  for (let n: Element | null = el; n; n = composedParent(n)) if (n.localName === "adap-guide" || n.id?.startsWith("adap-")) return true;
  return false;
}

export const keyOf = (el: Element): { key: string; role: string; name: string } => {
  const role = roleOf(el);
  let name = "";
  try { name = accessibleName(el, 200).name; } catch { /* unnamed */ }
  return { key: `${role}|${normLabel(name)}`.slice(0, 240), role, name: name.slice(0, 200) };
};

/** Live elements that may be the step's element, with the metadata the server decides from. */
export function findCandidates(step: WorkflowStep, doc: Document = document): { candidates: HealCandidate[]; byId: Map<string, Element> } {
  const extra = (step.stats?.alternates ?? []).map((a) => a.name).filter(Boolean);
  const hits = healCandidates(doc, {
    labels: stepLabels(step, extra),
    role: step.element?.role ?? step.target?.role,
    area: step.target?.area,
    near: step.target?.near,
  }, { max: 12, skip: ownUi });
  const byId = new Map<string, Element>();
  const candidates = hits.map((h, i) => {
    const id = `c${i + 1}`;
    byId.set(id, h.el);
    const { el: _el, ...meta } = h;
    return { id, ...meta } satisfies HealCandidate;
  });
  return { candidates, byId };
}

export const HEAL_WAIT_MS = 7_000;

/** The healed element again after the app re-rendered it: the one candidate with the same identity, else null. */
export function refindHealed(step: WorkflowStep, key: string): Element | null {
  const { candidates, byId } = findCandidates(step);
  const same = candidates.filter((c) => c.key === key);
  return same.length === 1 ? byId.get(same[0]!.id) ?? null : null;
}

/**
 * Re-find the step's element on a changed page. Null when nothing on the page matches, or the server (and the
 * AI, for an unclear choice) can't tell which one it is.
 */
export async function healStep(step: WorkflowStep): Promise<{ el: Element; decision: HealDecision } | null> {
  const { candidates, byId } = findCandidates(step);
  if (!candidates.length) return null;
  let decision: HealDecision | null = null;
  try {
    // The page keeps looking for the original meanwhile; past 7 s the answer is no longer worth waiting for.
    const ask = chrome.runtime.sendMessage({ type: "heal:ask", stepId: step.id, candidates, pageTitle: document.title.slice(0, 300) } satisfies ToBackground) as Promise<HealDecision | null>;
    decision = await Promise.race([ask, new Promise<null>((r) => setTimeout(() => r(null), HEAL_WAIT_MS))]);
  } catch { return null; }
  const el = decision?.pick ? byId.get(decision.pick) : undefined;
  return el && el.isConnected && decision ? { el, decision } : null;
}

/**
 * The control under a click, for "other ways": buttons, links, menu items, tabs and fields. Never anything in a
 * row, grid, list box or tree: those names are record data (customer names, amounts), not the application's UI.
 */
const RECORD_AREA = "[role=row], tr, [role=grid], [role=treegrid], [role=listbox], [role=tree], table";
function controlOf(t: Element | null): Element | null {
  for (let n = t, i = 0; n && i < 6; n = composedParent(n), i++) {
    const r = roleOf(n);
    if (/^(button|link|menuitem|menuitemcheckbox|menuitemradio|tab|checkbox|radio|switch|combobox|textbox|searchbox)$/.test(r)) return n.closest(RECORD_AREA) ? null : n;
  }
  return null;
}
/** A field is named by its caption (its accessible name may be its value or a placeholder); other controls by their name. */
function identityOf(c: Element): { key: string; role: string; name: string } | null {
  const role = roleOf(c);
  if (/^(textbox|combobox|searchbox)$/.test(role)) {
    let label: string | null = null;
    try { label = liveFieldLabel(c); } catch { /* hostile DOM */ }
    return label ? { key: `${role}|${normLabel(label)}`.slice(0, 240), role, name: label.slice(0, 200) } : null;
  }
  return keyOf(c);
}

/** Watches one shown step: reports step events, and the verdict on a healed element. */
export class StepTracker {
  private shownAt = Date.now();
  private used = false;
  /** The last control the user used that isn't the step's element (another way of doing the step). */
  private other: { key: string; role: string; name: string } | null = null;
  private finished = false;
  private offs: (() => void)[] = [];

  constructor(private step: WorkflowStep, private el: Element | null, private heal: HealDecision | null) {
    const onPress = (e: Event) => {
      const t = e.composedPath()[0] as Element | undefined;
      if (!(t instanceof Element) || ownUi(t)) return;
      if (this.el && e.composedPath().includes(this.el)) { this.used = true; return; }
      const c = controlOf(t);
      if (!c || ownUi(c)) return;
      const k = identityOf(c);
      // Labels only, never values, and nothing about sensitive fields.
      if (k?.name && !isSensitive(c, k.name)) this.other = k;
    };
    document.addEventListener("pointerdown", onPress, true);
    document.addEventListener("focusin", onPress, true);
    this.offs.push(() => { document.removeEventListener("pointerdown", onPress, true); document.removeEventListener("focusin", onPress, true); });
    if (el) this.event(heal ? "healed" : "found", keyOf(el));
  }

  /** The step is done: `how` from completion detection, "manual" for the Done button, "skip" for Skip. */
  finish(how: string): void {
    if (this.finished) return;
    this.finished = true;
    const ms = Date.now() - this.shownAt;
    const target = this.el ? keyOf(this.el) : null;
    if (how === "skip") this.event("skipped");
    else if (how === "manual") {
      this.event("manual-done", target ?? undefined, ms);
      if (!this.used && this.other) this.event("other-way", this.other);
    } else if (how !== "already-filled") this.event("completed", target ?? undefined, ms);
    // Done with the healed element (detected, or Done after using it): right. Done another way: wrong. Skipped: wrong
    // only for a required step (an optional one is skipped for reasons that say nothing about the element).
    const noVerdict = how === "already-filled" || (how === "skip" && !this.step.required);
    if (this.heal && this.el && target && !noVerdict) {
      const confirmed = how !== "skip" && (how !== "manual" || this.used);
      const selectors = confirmed ? liveSelectorsSafe(this.el) : [];
      send({ type: "heal:outcome", outcome: { healId: this.heal.healId, stepId: this.step.id, outcome: confirmed ? "confirmed" : "rejected", ...target, selectors } });
    }
    this.stop();
  }

  /** The app re-rendered the element: follow the new one. */
  retarget(el: Element): void { this.el = el; }

  stop(): void { this.offs.forEach((f) => f()); this.offs = []; }

  private event(kind: StepEvent["kind"], k?: { key: string; role: string; name: string }, ms?: number): void {
    send({ type: "step:event", event: { stepId: this.step.id, kind, ...(k ? { key: k.key, role: k.role, name: k.name } : {}), ...(ms !== undefined ? { ms: Math.min(ms, 3_600_000) } : {}) } });
  }
}

function liveSelectorsSafe(el: Element): ReturnType<typeof liveSelectors> {
  try { return el.isConnected ? liveSelectors(el.ownerDocument, el) : []; } catch { return []; }
}

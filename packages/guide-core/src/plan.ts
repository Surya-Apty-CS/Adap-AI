/**
 * Workflow planning: from the page the user is on now to the end of a process.
 *   1. Drop completed steps. If the user is already on the page of a remaining step, start there.
 *   2. Otherwise find the cheapest route through the navigation graph to the first remaining step's page.
 *   3. If there is no route (unknown page, other app), open a page directly ("goto").
 * Pure function: the server calls it again after every navigation (re-planning).
 */
import { type KnowledgePack, type NavEdge, type Workflow, type WorkflowStep, toUrlTemplate } from "@adap/shared";

export function templateOf(pack: KnowledgePack, pageUrl: string | undefined): string | null {
  if (!pageUrl) return null;
  try {
    const u = new URL(pageUrl);
    if (u.origin !== pack.origin) return null;
    const t = toUrlTemplate(u.href, pack.urlRules ?? []).template; // the app's own URL rules, as discovery used them
    return pack.pages.some((p) => p.template === t) ? t : null;
  } catch {
    return null;
  }
}

const edgeCost = (e: NavEdge) => (e.kind === "choice" ? 3 : 1) - (e.inNavigation ? 0.3 : 0) + (e.observed ? 0 : 0.2);

/** Dijkstra over page templates. Returns the edges to follow, or null when unreachable. */
export function route(pack: KnowledgePack, from: string, to: string): NavEdge[] | null {
  if (from === to) return [];
  // A page that opens many kinds of record (a recent-activity feed) is a poor place to look for one kind:
  // prefer that record's own list.
  const kinds = new Map<string, Set<string>>();
  for (const e of pack.nav) if (e.kind === "choice") (kinds.get(e.from) ?? kinds.set(e.from, new Set()).get(e.from)!).add(e.to);
  const cost = (e: NavEdge) => edgeCost(e) + (e.kind === "choice" && (kinds.get(e.from)?.size ?? 0) >= 3 ? 2 : 0);
  const dist = new Map<string, number>([[from, 0]]);
  const prev = new Map<string, NavEdge>();
  const todo = new Set<string>([from]);
  while (todo.size) {
    const cur = [...todo].reduce((a, b) => (dist.get(a)! <= dist.get(b)! ? a : b));
    todo.delete(cur);
    if (cur === to) break;
    for (const e of pack.nav.filter((x) => x.from === cur)) {
      const d = dist.get(cur)! + cost(e);
      if (d < (dist.get(e.to) ?? Infinity)) { dist.set(e.to, d); prev.set(e.to, e); todo.add(e.to); }
    }
  }
  if (!prev.has(to)) return null;
  const path: NavEdge[] = [];
  for (let t = to; t !== from; t = prev.get(t)!.from) path.unshift(prev.get(t)!);
  return path;
}

function navStep(e: NavEdge, i: number): WorkflowStep {
  if (e.kind === "choice") {
    return {
      id: `nav-${i}-${e.to}`, kind: "choose-record", source: "navigation", instruction: `Open ${e.label}.`, pageTemplate: e.from,
      required: true, skipIfFilled: false, completion: { kind: "url", urlTemplate: e.to }, recordLinkTemplate: e.to,
    };
  }
  return {
    id: `nav-${i}-${e.to}`, kind: "action", source: "navigation", action: "click", ...(e.element ? { element: e.element } : {}),
    instruction: e.inNavigation ? `Click **${e.label}** in the navigation bar.` : `Click **${e.label}**.`,
    pageTemplate: e.from, required: true, skipIfFilled: false, completion: { kind: "url", urlTemplate: e.to },
  };
}

/**
 * Navigation-only plan to a page ("Take me there"): processId "page:<template>". Uses the same route
 * search as processes; complete when the user is on that page.
 */
export function planToPage(pack: KnowledgePack, target: string, pageUrl: string | undefined): Workflow {
  const page = pack.pages.find((p) => p.template === target);
  if (!page) throw new Error(`Unknown page ${target}`);
  const cur = templateOf(pack, pageUrl);
  const base = { processId: `page:${target}`, title: `Go to ${page.title}`, fromTemplate: cur };
  if (cur === target) return { ...base, steps: [], complete: true, notes: ["You're already there."] };
  const path = cur ? route(pack, cur, target) : null;
  if (path) return { ...base, steps: path.map(navStep), complete: false, notes: [] };
  const via = page.directPath ? null : route(pack, pack.homeTemplate, target);
  const gotoTemplate = page.directPath ? target : pack.homeTemplate;
  const gotoPage = pack.pages.find((x) => x.template === gotoTemplate);
  const goto: WorkflowStep = {
    id: `goto-${gotoTemplate}`, kind: "goto", source: "navigation", instruction: `Open **${gotoPage?.title ?? gotoTemplate}**.`,
    pageTemplate: cur ?? "", required: true, skipIfFilled: false, completion: { kind: "url", urlTemplate: gotoTemplate },
    url: new URL(gotoPage?.directPath ?? "/", pack.origin).href,
  };
  return { ...base, steps: [goto, ...(via ?? []).map(navStep)], complete: false, notes: [] };
}

/** A process step as the extension gets it: every field it needs, in one place for every kind of plan. */
function processStep(s: KnowledgePack["processes"][number]["steps"][number], pageTemplate: string, skipFilled = false): WorkflowStep {
  return {
    id: s.id, kind: s.kind, source: "process", action: s.action, ...(s.element ? { element: s.element } : {}),
    instruction: s.instruction, ...(s.detail ? { detail: s.detail } : {}), pageTemplate,
    required: s.required, skipIfFilled: s.skipIfFilled || skipFilled, completion: s.completion,
    ...(s.recordLinkTemplate ? { recordLinkTemplate: s.recordLinkTemplate } : {}),
    ...(s.target ? { target: s.target } : {}), ...(s.expect ? { expect: s.expect } : {}), ...(s.options ? { options: s.options } : {}),
    ...(s.repeatable ? { repeatable: true } : {}), ...(s.optional ? { optional: true } : {}),
  };
}

/**
 * What the page shows right now, reported by the extension when a guide starts: titles of the open windows
 * (dialogs, the app's popup panels) and the process steps whose element is inside an open window or menu.
 * `startAt`: the step the user picked when asked where to start (see Workflow.resumeChoices).
 */
export interface PageUi { windows: string[]; shown: string[]; startAt?: string }

const words = (t: string) => t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/**
 * Does a step's recorded screen area ("New Task") name an open window? "sure": every word of the area is in the
 * title ("New Task – Details"), and a one-word area starts the title ("Task details"). "maybe": a one-word area
 * elsewhere in the title ("Delete task?", "Account Details"): could be another window, so the user is asked.
 */
function areaOpen(area: string | undefined, windows: string[]): { how: "sure" | "maybe"; window: string } | null {
  const a = words(area ?? "");
  if (!a.length) return null;
  let maybe: string | null = null;
  for (const w of windows) {
    const t = words(w);
    if (!t.length || !a.every((x) => t.includes(x))) continue;
    if (a.length > 1 || t[0] === a[0]) return { how: "sure", window: w };
    maybe ??= w;
  }
  return maybe ? { how: "maybe", window: maybe } : null;
}

type ResumeStep = { id: string; pageTemplate: string; action?: string; instruction?: string; target?: { area?: string } };
export interface Resume { at: number; choices: { at: number; window: string }[] }

/**
 * Mid-page resume: the user already opened the form or menu a later step is in, so the steps that open it are
 * done. Only steps on the page the user is on are passed over (never a step of another page).
 *   0. The step the user picked when asked (`startAt`).
 *   1. The first step whose screen area surely names an open window (the form is open: start at its first step).
 *   2. A loose name match only: start at the beginning, with the first step of each such window as a choice.
 *   3. Else an open menu: the first step with no window of its own whose element is inside an open window or menu,
 *      right after the click that opens it (which itself is no longer on screen).
 * The earliest match is used, so a visible Save never becomes the start. Opener and window sharing a name ("New
 * Task" in the menu, the "New Task" window): the opener has no area, or one naming its menu, so it doesn't match.
 */
export function uiResume(steps: ResumeStep[], cur: string | null, ui: PageUi | undefined): Resume {
  const none: Resume = { at: 0, choices: [] };
  if (!ui) return none;
  let end = 0;
  while (end < steps.length && (steps[end]!.pageTemplate === "*" || steps[end]!.pageTemplate === cur)) end++;
  if (ui.startAt) {
    const k = steps.slice(0, end).findIndex((s) => s.id === ui.startAt);
    return k >= 0 ? { at: k, choices: [] } : none;
  }
  if (!ui.windows.length && !ui.shown.length) return none;
  const choices: Resume["choices"] = [];
  for (let k = 0; k < end; k++) {
    const m = areaOpen(steps[k]!.target?.area, ui.windows);
    if (m?.how === "sure") return { at: k, choices: [] };
    if (m && k > 0 && !choices.some((c) => c.window === m.window)) choices.push({ at: k, window: m.window });
  }
  if (choices.length) return { at: 0, choices };
  // An open menu. A step with an area belongs to its window (above): found in another window, it's a look-alike
  // ("Save" in an unrelated dialog).
  const shown = new Set(ui.shown);
  for (let k = 1; k < end; k++) {
    const s = steps[k]!, before = steps[k - 1]!;
    if (shown.has(s.id) && !s.target?.area && before.action === "click" && !shown.has(before.id)) return { at: k, choices: [] };
  }
  return none;
}
const RESUMED = "That's already open, so the guide continues from where you are.";
/** A process that changes an existing record: its fields are filled already, and changing them is the point. */
const EDITS = /\b(edit|update|change|modify|rename|correct|adjust|assign|reassign|set|close|mark|move|convert|transfer)\b/i;

/**
 * After a resume, the user may have filled some of the open form's fields: those fill and choose steps are passed
 * over when filled (not selects: a default isn't the user's choice; not when the process edits a record). Only the
 * steps on this page; a fresh start shows every field.
 */
function filledSkippable(p: KnowledgePack["processes"][number], steps: ResumeStep[], cur: string | null): Set<string> {
  if (EDITS.test(`${p.id.replace(/-/g, " ")} ${p.title}`)) return new Set();
  const out = new Set<string>();
  for (const s of steps) {
    if (s.pageTemplate !== "*" && s.pageTemplate !== cur) break;
    if (s.action === "fill" || s.action === "choose") out.add(s.id);
  }
  return out;
}
const choicesOf = (r: Resume, steps: ResumeStep[]): Workflow["resumeChoices"] =>
  r.choices.length ? r.choices.map((c) => ({ stepId: steps[c.at]!.id, instruction: steps[c.at]!.instruction ?? "", window: c.window })) : undefined;

export function planWorkflow(pack: KnowledgePack, processId: string, pageUrl: string | undefined, completedStepIds: string[] = [], ui?: PageUi): Workflow {
  const p = pack.processes.find((x) => x.id === processId);
  if (!p) throw new Error(`Unknown process ${processId}`);
  const done = new Set(completedStepIds);
  let remaining = p.steps.filter((s) => !done.has(s.id));
  const cur = templateOf(pack, pageUrl);
  // "*": the process works on whatever page the user is on (Filter, Sort, Display on any list): no route.
  if (p.startPageTemplate === "*") {
    const here = cur ?? pack.homeTemplate;
    if (!remaining.length) return { processId, title: p.title, fromTemplate: cur, steps: [], complete: true, notes: ["All steps are done."] };
    const r = cur ? uiResume(remaining, cur, ui) : { at: 0, choices: [] };
    if (r.at > 0) remaining = remaining.slice(r.at);
    const skip = r.at > 0 ? filledSkippable(p, remaining, cur) : new Set<string>();
    const resumeChoices = choicesOf(r, remaining);
    return {
      processId, title: p.title, fromTemplate: cur, complete: false, notes: [...(cur ? [] : ["Open the list you want to work on first."]), ...(r.at > 0 ? [RESUMED] : [])],
      steps: remaining.map((s) => processStep(s, s.pageTemplate === "*" ? here : s.pageTemplate, skip.has(s.id))),
      ...(resumeChoices ? { resumeChoices } : {}),
    };
  }
  const notes: string[] = [];
  const base = { processId, title: p.title, fromTemplate: cur };
  if (!remaining.length) return { ...base, steps: [], complete: true, notes: ["All steps are done."] };

  // Already on the page of a remaining step: earlier steps are satisfied (e.g. a record is already open).
  const here = cur ? remaining.findIndex((s) => s.pageTemplate === cur) : -1;
  if (here > 0) { remaining = remaining.slice(here); notes.push("You're already partway through, so earlier steps are skipped."); }
  // On that page, a form or menu of a later step may already be open.
  const r = here >= 0 ? uiResume(remaining, cur, ui) : { at: 0, choices: [] };
  if (r.at > 0) { remaining = remaining.slice(r.at); notes.push(RESUMED); }
  const skip = r.at > 0 ? filledSkippable(p, remaining, cur) : new Set<string>();
  const resumeChoices = choicesOf(r, remaining);

  const processSteps: WorkflowStep[] = remaining.map((s) => processStep(s, s.pageTemplate, skip.has(s.id)));
  const target = remaining[0]!.pageTemplate;
  if (cur === target) return { ...base, steps: processSteps, complete: false, notes, ...(resumeChoices ? { resumeChoices } : {}) };

  const path = cur ? route(pack, cur, target) : null;
  if (path) return { ...base, steps: [...path.map(navStep), ...processSteps], complete: false, notes };

  // No route from here (unknown page or another site): open a page directly.
  const targetPage = pack.pages.find((x) => x.template === target);
  const via = targetPage?.directPath ? null : route(pack, pack.homeTemplate, target);
  const gotoTemplate = targetPage?.directPath ? target : pack.homeTemplate;
  const gotoPage = pack.pages.find((x) => x.template === gotoTemplate);
  notes.push(cur ? "There is no known route from this page, so the guide opens the right page first." : "This page isn't part of the app, so the guide opens the app first.");
  const goto: WorkflowStep = {
    id: `goto-${gotoTemplate}`, kind: "goto", source: "navigation", instruction: `Open **${gotoPage?.title ?? gotoTemplate}**.`,
    pageTemplate: cur ?? "", required: true, skipIfFilled: false, completion: { kind: "url", urlTemplate: gotoTemplate },
    url: new URL(gotoPage?.directPath ?? "/", pack.origin).href,
  };
  return { ...base, steps: [goto, ...(via ?? []).map(navStep), ...processSteps], complete: false, notes };
}

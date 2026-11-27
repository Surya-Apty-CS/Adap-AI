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

export function planWorkflow(pack: KnowledgePack, processId: string, pageUrl: string | undefined, completedStepIds: string[] = []): Workflow {
  const p = pack.processes.find((x) => x.id === processId);
  if (!p) throw new Error(`Unknown process ${processId}`);
  const done = new Set(completedStepIds);
  let remaining = p.steps.filter((s) => !done.has(s.id));
  const cur = templateOf(pack, pageUrl);
  // "*": the process works on whatever page the user is on (Filter, Sort, Display on any list): no route.
  if (p.startPageTemplate === "*") {
    const here = cur ?? pack.homeTemplate;
    if (!remaining.length) return { processId, title: p.title, fromTemplate: cur, steps: [], complete: true, notes: ["All steps are done."] };
    return {
      processId, title: p.title, fromTemplate: cur, complete: false, notes: cur ? [] : ["Open the list you want to work on first."],
      steps: remaining.map((s) => ({
        id: s.id, kind: s.kind, source: "process" as const, action: s.action, instruction: s.instruction, ...(s.detail ? { detail: s.detail } : {}),
        pageTemplate: s.pageTemplate === "*" ? here : s.pageTemplate, required: s.required, skipIfFilled: s.skipIfFilled, completion: s.completion,
        ...(s.target ? { target: s.target } : {}), ...(s.options ? { options: s.options } : {}), ...(s.repeatable ? { repeatable: true } : {}), ...(s.optional ? { optional: true } : {}),
      })),
    };
  }
  const notes: string[] = [];
  const base = { processId, title: p.title, fromTemplate: cur };
  if (!remaining.length) return { ...base, steps: [], complete: true, notes: ["All steps are done."] };

  // Already on the page of a remaining step: earlier steps are satisfied (e.g. a record is already open).
  const here = cur ? remaining.findIndex((s) => s.pageTemplate === cur) : -1;
  if (here > 0) { remaining = remaining.slice(here); notes.push("You're already partway through, so earlier steps are skipped."); }

  const processSteps: WorkflowStep[] = remaining.map((s) => ({
    id: s.id, kind: s.kind, source: "process", action: s.action, ...(s.element ? { element: s.element } : {}),
    instruction: s.instruction, ...(s.detail ? { detail: s.detail } : {}), pageTemplate: s.pageTemplate,
    required: s.required, skipIfFilled: s.skipIfFilled, completion: s.completion,
    ...(s.recordLinkTemplate ? { recordLinkTemplate: s.recordLinkTemplate } : {}),
    ...(s.target ? { target: s.target } : {}), ...(s.expect ? { expect: s.expect } : {}), ...(s.options ? { options: s.options } : {}),
    ...(s.repeatable ? { repeatable: true } : {}), ...(s.optional ? { optional: true } : {}),
  }));
  const target = remaining[0]!.pageTemplate;
  if (cur === target) return { ...base, steps: processSteps, complete: false, notes };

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

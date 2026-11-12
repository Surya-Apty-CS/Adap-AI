/**
 * Deterministic baseline story. Built ONLY from observations, by fixed rules.
 * What it can honestly say: what is on each page, what was tried, what happened.
 * What it cannot say: what the page is FOR in business terms. It says so explicitly.
 */
import type { Claim, Evidence, InteractionObservation, Page, Process, ProcessStep, StorySection, UIElement, UserInteraction } from "@adap/shared";
import { classifyRisk } from "../risk.js";
import type { StoryInput } from "./provider.js";

export const BASELINE_LIMITATIONS = [
  "Describes page structure and observed behaviour only; it does not infer business purpose.",
  "Processes come only from executed scenarios; untested flows are listed as unknowns, not invented.",
  "Element meaning is taken from accessible names; unlabeled elements have unknown purpose.",
  "Only interactions in this run are evidence; behaviour with other data, roles or permissions is unknown.",
];

const ev = (provenance: Evidence["provenance"], status: Evidence["status"], confidence: Evidence["confidence"], observationIds: string[] = [], note?: string): Evidence =>
  ({ provenance, status, confidence, observationIds, ...(note ? { note } : {}) });
const claim = (text: string, evidence: Evidence): Claim => ({ text, evidence });
const VERB: Record<string, string> = { click: "Click", fill: "Fill in", select: "Choose a value in", check: "Check", choose: "Pick an option in", lookup: "Search and pick a record in", navigate: "Go to" };

export function generateBaseline(input: StoryInput): StorySection {
  const { run, scenarios } = input;
  const el = new Map(run.elements.map((e) => [e.id, e]));
  const pageById = new Map(run.pages.map((p) => [p.id, p]));
  const obsByInteraction = new Map(
    run.observations.filter((o): o is InteractionObservation => o.kind === "interaction").map((o) => [o.interactionId, o]),
  );
  const executedOk = (i: UserInteraction) => {
    const o = obsByInteraction.get(i.id);
    return !!o && (o.outcome === "expectation-met" || o.outcome === "no-expectation");
  };
  const verifiedOn = (elementId: string) => run.interactions.filter((i) => i.targetElementId === elementId && obsByInteraction.get(i.id)?.outcome === "expectation-met");
  const pageName = (p: Page) => `${p.title || p.urlTemplate} (${p.urlTemplate})`;

  // ---------------- Pages
  const pages = run.pages.map((p) => {
    const els = p.elementIds.map((id) => el.get(id)!).filter(Boolean);
    const visible = els.filter((e) => e.state.visible);
    const count = (pred: (e: UIElement) => boolean) => visible.filter(pred).length;
    const forms = [...new Set(els.map((e) => e.context.form).filter(Boolean))] as string[];
    const parts = [
      `${count((e) => e.role === "link")} links`,
      `${count((e) => e.role === "button" || e.role === "tab")} buttons/tabs`,
      `${count((e) => ["textbox", "combobox", "checkbox", "searchbox", "spinbutton", "radio"].includes(e.role))} input fields`,
    ];
    const purpose = claim(
      `Structural summary: page "${p.title}" at ${p.urlTemplate}; main heading "${p.headings[0] ?? "none"}"; ${parts.join(", ")} visible` +
        (forms.length ? `; form(s): ${forms.map((f) => `"${f}"`).join(", ")}` : "") + (p.frames.length ? `; ${p.frames.length} embedded frame(s)` : "") + ".",
      ev("deterministic-inference", "observed", "medium", p.scanObservationIds.slice(0, 1), "Structure only. The business purpose of this page is not inferred by the baseline generator."),
    );

    const capabilities: Claim[] = [];
    const nav = els.filter((e) => e.context.landmark?.startsWith("navigation") && e.role === "link");
    if (nav.length) capabilities.push(claim(`Navigate via ${nav[0]!.context.landmark}: ${nav.map((n) => `"${n.accessibleName}"`).join(", ")}.`, ev("browser-observed", "observed", "high", p.scanObservationIds.slice(0, 1))));
    for (const f of forms) {
      const fields = els.filter((e) => e.context.form === f && e.role !== "button" && e.role !== "link");
      if (!fields.length) continue;
      const req = fields.filter((e) => e.state.required);
      capabilities.push(claim(`Fill in form "${f}" (${fields.length} fields, ${req.length} required: ${req.map((r) => `"${r.accessibleName}"`).join(", ") || "none"}).`,
        ev("browser-observed", "observed", "high", p.scanObservationIds.slice(0, 1))));
    }
    for (const e of visible.filter((x) => (x.role === "button" || x.role === "link" || x.role === "tab") && !x.context.landmark?.startsWith("navigation")).slice(0, 20)) {
      const v = verifiedOn(e.id);
      const risk = classifyRisk(e);
      capabilities.push(claim(`Activate ${e.role} "${e.accessibleName || "(unnamed)"}"${e.framePath.length ? ` inside frame "${e.framePath.at(-1)!.iframeTitle ?? e.framePath.at(-1)!.urlTemplate}"` : ""} (risk: ${risk}).`,
        v.length ? ev("browser-observed", "verified", "high", v.map((i) => obsByInteraction.get(i.id)!.id), "executed with expected outcome")
          : ev("browser-observed", "observed", "medium", e.evidence.observationIds, "present on page; effect not tested")));
    }

    const important: { elementId: string; purpose: Claim }[] = [];
    for (const e of els) {
      const risk = classifyRisk(e);
      let text: string | null = null;
      if (e.state.required) text = `Required ${e.role} labelled "${e.accessibleName}"${e.context.form ? ` in form "${e.context.form}"` : ""}.`;
      else if (e.sensitive) text = `Sensitive ${e.role} labelled "${e.accessibleName}" (value never collected).`;
      else if (["destructive", "external"].includes(risk)) text = `${risk[0]!.toUpperCase() + risk.slice(1)} action "${e.accessibleName}" (not executed).`;
      else if (e.role === "button" && e.context.form) text = `Button "${e.accessibleName}" in form "${e.context.form}".`;
      if (text) important.push({ elementId: e.id, purpose: claim(text, ev("deterministic-inference", "observed", "medium", e.evidence.observationIds, "Label-based; not a business interpretation.")) });
    }

    const unknowns: Claim[] = [];
    const unnamed = els.filter((e) => !e.accessibleName);
    if (unnamed.length) unknowns.push(claim(`${unnamed.length} interactive element(s) have no accessible name; their purpose is unknown.`, ev("browser-observed", "observed", "high")));
    if (p.templateCheck.examplesCompared < 2 && p.urlTemplate.includes("{")) unknowns.push(claim(`Only one example of ${p.urlTemplate} was scanned; other records may render differently.`, ev("deterministic-inference", "unverified", "medium")));
    if (p.templateCheck.similarity != null && p.templateCheck.similarity < 0.8) unknowns.push(claim(`Examples of ${p.urlTemplate} differ (similarity ${p.templateCheck.similarity}); the template may merge different pages.`, ev("deterministic-inference", "unverified", "medium")));
    const untested = visible.filter((e) => ["mutating", "destructive", "external"].includes(classifyRisk(e)) && !verifiedOn(e.id).length);
    if (untested.length) unknowns.push(claim(`Effects of ${untested.map((u) => `"${u.accessibleName}"`).join(", ")} were not tested (risk policy or no approved scenario).`, ev("deterministic-inference", "unverified", "high")));
    for (const f of p.frames) unknowns.push(claim(`Embedded frame from ${f.at(-1)!.origin} ("${f.at(-1)!.iframeTitle ?? ""}") was scanned but its links were not followed.`, ev("browser-observed", "observed", "high")));
    if (els.some((e) => e.context.inClosedShadowRoot)) unknowns.push(claim("Some elements are inside closed shadow roots; they were inventoried but cannot be driven by Playwright.", ev("browser-observed", "observed", "high")));
    unknowns.push(claim("Business purpose of this page was not inferred (deterministic generator).", ev("deterministic-inference", "unverified", "high")));

    return { pageId: p.id, purpose, capabilities, importantElements: important, unknowns };
  });

  // ---------------- Processes (only from scenarios that ran to the end successfully)
  const processes: Process[] = [];
  const unknowns: Claim[] = [];
  for (const sc of scenarios) {
    const ints = run.interactions.filter((i) => i.scenarioId === sc.id);
    const last = ints.at(-1);
    const lastObs = last ? obsByInteraction.get(last.id) : undefined;
    if (!sc.approved || ints.some((i) => i.decision !== "executed")) {
      const reason = ints.find((i) => i.decision !== "executed")?.decisionReason ?? "not run";
      unknowns.push(claim(`Process "${sc.title}" was not executed: ${reason}`, ev("config", "unverified", "high", ints.flatMap((i) => obsByInteraction.get(i.id)?.id ?? []))));
      continue;
    }
    if (sc.purpose === "validation-check") {
      // Not a process: its messages are attached to processes on the same page (below).
      if (lastObs?.outcome !== "expectation-met") unknowns.push(claim(`Validation check "${sc.title}" did not behave as expected: ${lastObs?.outcomeDetail ?? "no result"}`, ev("browser-observed", "contradicted", "high", lastObs ? [lastObs.id] : [])));
      continue;
    }
    if (!ints.every(executedOk) || !lastObs || lastObs.outcome !== "expectation-met") {
      unknowns.push(claim(`Process "${sc.title}" did not reach its expected outcome: ${lastObs?.outcomeDetail ?? "no result"}`, ev("browser-observed", "contradicted", "high", lastObs ? [lastObs.id] : [])));
      continue;
    }
    const start = pageById.get(ints[0]!.pageId)!;
    const obsIds = ints.map((i) => obsByInteraction.get(i.id)?.id).filter((x): x is string => !!x);
    // Steps on an element; opening a list row (scenario "open-record") has none and is left to the stories' words.
    const steps: ProcessStep[] = ints.filter((i) => i.targetElementId).map((i, n) => {
      const e = el.get(i.targetElementId!)!;
      const o = obsByInteraction.get(i.id)!;
      const formGroup = ["fill", "select", "check", "choose", "lookup"].includes(i.action) ? (e.context.form ?? e.context.dialog) : undefined;
      return {
        id: `step_${sc.id}-${n + 1}`, order: n + 1, elementId: e.id, action: i.action,
        description: `${VERB[i.action]} ${e.role} "${e.accessibleName}"${i.inputSample ? ` (sample used: "${i.inputSample}")` : ""}.`,
        ordering: formGroup ? "any-order" : "sequence", ...(formGroup ? { group: formGroup } : {}),
        ...(i.expectation ? { expectedResult: o.outcomeDetail } : {}),
        evidence: ev("browser-observed", o.outcome === "expectation-met" ? "verified" : "observed", "high", [o.id]),
        support: "observed",
      };
    });
    const formFields = steps.filter((s) => s.ordering === "any-order").map((s) => el.get(s.elementId)!);
    const required = [...new Set(formFields.flatMap((f) => (f.context.form ? start.elementIds.map((id) => el.get(id)!).filter((x) => x.context.form === f.context.form && x.state.required) : [])))];
    const prerequisites = [claim(`Start on ${pageName(start)}.`, ev("browser-observed", "verified", "high", [obsIds[0]!]))];
    if (required.length) prerequisites.push(claim(`Required fields: ${required.map((r) => `"${r.accessibleName}"`).join(", ")}.`, ev("browser-observed", "observed", "high", required[0]!.evidence.observationIds)));
    if (ints.some((i) => i.risk === "mutating" || i.risk === "destructive")) prerequisites.push(claim(`Creates or changes data; was run only in the ${run.application.environment} environment.`, ev("config", "observed", "high")));

    // Validation failures: other executed scenarios on the same start page that produced validation messages.
    const validationFailures: Claim[] = [];
    for (const other of scenarios.filter((s) => s.id !== sc.id)) {
      for (const i of run.interactions.filter((x) => x.scenarioId === other.id && x.pageId === start.id)) {
        const o = obsByInteraction.get(i.id);
        if (o?.validationMessages.length) validationFailures.push(claim(`"${other.title}": ${o.validationMessages.map((m) => `"${m}"`).join(", ")}`, ev("browser-observed", o.outcome === "expectation-met" ? "verified" : "observed", "high", [o.id])));
      }
    }
    // Alternative entry paths: observed navigations or links that lead to the start page.
    const alternativePaths: Claim[] = [];
    for (const p of run.pages) for (const l of p.outgoingLinks) {
      if (l.toPageId !== start.id || p.id === start.id) continue;
      const via = l.viaElementId ? el.get(l.viaElementId) : undefined;
      if (via?.context.landmark?.startsWith("navigation")) continue;
      // Keep only the strongest evidence per element: an executed navigation beats a bare href.
      if (l.kind === "link-href" && p.outgoingLinks.some((o) => o.kind === "observed-navigation" && o.viaElementId === l.viaElementId && o.toPageId === start.id)) continue;
      alternativePaths.push(claim(`Reach the start page from ${pageName(p)} via ${via?.role ?? "link"} "${via?.accessibleName ?? "?"}"${l.kind === "observed-navigation" ? " (navigation observed)" : " (link present, not clicked)"}.`, l.evidence));
    }
    processes.push({
      id: `proc_${sc.id}`, name: sc.title, goal: sc.title, startPageId: start.id, prerequisites, steps,
      expectedOutcome: claim(lastObs.outcomeDetail, ev("browser-observed", "verified", "high", [lastObs.id])),
      alternativePaths: dedupe(alternativePaths), validationFailures,
      evidence: ev("browser-observed", "verified", "high", obsIds, `Executed scenario "${sc.id}" end to end.`),
    });
  }

  const assumptions: Claim[] = [
    claim("Pages are identified by URL template (numeric and ID-like path segments replaced, query values ignored).", ev("deterministic-inference", "unverified", "medium")),
    claim("Element identity = page + frame + role + accessible name + stable attributes + form/landmark context. Renaming a label creates a new element.", ev("deterministic-inference", "unverified", "high")),
    claim("Scenario runs used fake sample data; behaviour with real data may differ.", ev("config", "observed", "high")),
    claim("GET links were treated as safe to follow, except URLs matching the deny list.", ev("config", "observed", "high")),
  ];
  const skipped = run.interactions.filter((i) => i.decision !== "executed");
  if (skipped.length) unknowns.push(claim(`${skipped.length} interaction(s) were deliberately not executed: ${[...new Set(skipped.map((s) => s.decisionReason))].join(" | ")}`, ev("config", "observed", "high")));
  return { pages, processes, unknowns, assumptions };
}

function dedupe(cs: Claim[]): Claim[] {
  const seen = new Set<string>();
  return cs.filter((c) => (seen.has(c.text) ? false : (seen.add(c.text), true)));
}

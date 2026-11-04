/**
 * Story validation. Three layers:
 *  1. References: every pageId / elementId the story mentions must exist in the run.
 *     Items that reference unknown IDs are REMOVED from the story and kept in the report.
 *  2. Support: each process step is checked against executed interactions. Steps with no
 *     matching successful interaction are flagged "unsupported" (allowed for AI suggestions,
 *     an error for the baseline, which must be fully evidence-backed).
 *  3. Schema: the cleaned story must parse against the zod ApplicationStory schema.
 * Plus provenance rules: the baseline may not contain AI claims; AI claims may not claim verification.
 */
import { ApplicationStory, type DiscoveryRun, type InteractionObservation, type StorySection, type ValidationIssue, type ValidationReport } from "@adap/shared";

type Section = "baseline" | "aiSuggestions";

export function validateStory(story: ApplicationStory, run: DiscoveryRun): { story: ApplicationStory; report: ValidationReport } {
  const issues: ValidationIssue[] = [];
  const rejectedItems: ValidationReport["rejectedItems"] = [];
  const unsupportedStepIds: string[] = [];
  const pageIds = new Set(run.pages.map((p) => p.id));
  const elementIds = new Set(run.elements.map((e) => e.id));
  const obs = new Map(run.observations.filter((o): o is InteractionObservation => o.kind === "interaction").map((o) => [o.interactionId, o]));
  const supported = new Set(
    run.interactions
      .filter((i) => i.decision === "executed" && i.targetElementId && ["expectation-met", "no-expectation"].includes(obs.get(i.id)?.outcome ?? ""))
      .map((i) => `${i.targetElementId}|${i.action}`),
  );

  const clean = (section: Section, s: StorySection | null): StorySection | null => {
    if (!s) return null;
    const pages = s.pages.filter((p, i) => {
      if (pageIds.has(p.pageId)) return true;
      issues.push({ severity: "error", section, path: `${section}.pages[${i}].pageId`, message: `Unknown page ID "${p.pageId}".` });
      rejectedItems.push({ section, kind: "page", id: p.pageId, reasons: ["unknown page ID"], data: p });
      return false;
    }).map((p, i) => ({
      ...p,
      importantElements: p.importantElements.filter((e, j) => {
        if (elementIds.has(e.elementId)) return true;
        issues.push({ severity: "error", section, path: `${section}.pages[${i}].importantElements[${j}]`, message: `Unknown element ID "${e.elementId}".` });
        rejectedItems.push({ section, kind: "important-element", id: e.elementId, reasons: ["unknown element ID"], data: e });
        return false;
      }),
    }));

    const processes = s.processes.filter((p, i) => {
      const reasons: string[] = [];
      if (!pageIds.has(p.startPageId)) reasons.push(`unknown start page ID "${p.startPageId}"`);
      p.steps.forEach((st, j) => { if (!elementIds.has(st.elementId)) reasons.push(`step ${j + 1} references unknown element ID "${st.elementId}"`); });
      if (reasons.length) {
        issues.push({ severity: "error", section, path: `${section}.processes[${i}]`, message: `Process "${p.name}" rejected: ${reasons.join("; ")}.` });
        rejectedItems.push({ section, kind: "process", id: p.id, reasons, data: p });
        return false;
      }
      return true;
    }).map((p, i) => ({
      ...p,
      steps: p.steps.map((st, j) => {
        const ok = supported.has(`${st.elementId}|${st.action}`);
        if (!ok) {
          unsupportedStepIds.push(st.id);
          issues.push({ severity: section === "baseline" ? "error" : "warning", section, path: `${section}.processes[${i}].steps[${j}]`,
            message: `Step "${st.description}" is not supported by any successful observed interaction (${st.action} on ${st.elementId}).` });
        }
        return { ...st, support: ok ? ("observed" as const) : ("unsupported" as const) };
      }),
    }));

    // Provenance rules
    const claims = [
      ...pages.flatMap((p) => [p.purpose, ...p.capabilities, ...p.unknowns, ...p.importantElements.map((e) => e.purpose)]),
      ...processes.flatMap((p) => [p.evidence, ...p.steps.map((x) => x.evidence)].map((evidence) => ({ text: p.name, evidence }))),
      ...s.unknowns, ...s.assumptions,
    ];
    for (const c of claims) {
      if (section === "baseline" && c.evidence.provenance === "ai-inference")
        issues.push({ severity: "error", section, path: section, message: `Baseline contains an AI claim: "${c.text.slice(0, 60)}".` });
      if (section === "aiSuggestions" && c.evidence.provenance === "ai-inference" && ["verified", "observed"].includes(c.evidence.status))
        issues.push({ severity: "error", section, path: section, message: `AI claim marked "${c.evidence.status}": "${c.text.slice(0, 60)}".` });
    }
    return { ...s, pages, processes };
  };

  const cleaned = { ...story, baseline: clean("baseline", story.baseline)!, aiSuggestions: clean("aiSuggestions", story.aiSuggestions) };
  const parsed = ApplicationStory.safeParse(cleaned);
  if (!parsed.success) {
    for (const iss of parsed.error.issues.slice(0, 50))
      issues.push({ severity: "error", section: "schema", path: iss.path.join("."), message: iss.message });
  }
  return {
    story: parsed.success ? parsed.data : cleaned,
    report: {
      ok: !issues.some((i) => i.severity === "error" && i.section !== "aiSuggestions") && parsed.success,
      checkedAt: new Date().toISOString(), issues, rejectedItems, unsupportedStepIds,
    },
  };
}

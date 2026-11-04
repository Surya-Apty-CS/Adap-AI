/**
 * Compact, privacy-safe input for an LLM. NOT the DOM: only IDs, roles, labels, context,
 * and observation summaries. Sensitive elements are included by label only (no values ever exist).
 */
import type { InteractionObservation, StorySection } from "@adap/shared";
import { classifyRisk } from "../risk.js";
import type { StoryInput } from "./provider.js";

export function buildLlmInput(input: StoryInput, baseline: StorySection, maxElementsPerPage = 120) {
  const { run } = input;
  const el = new Map(run.elements.map((e) => [e.id, e]));
  const obs = new Map(run.observations.filter((o): o is InteractionObservation => o.kind === "interaction").map((o) => [o.interactionId, o]));
  return {
    application: { name: run.application.name, environment: run.application.environment },
    pages: run.pages.map((p) => ({
      pageId: p.id, urlTemplate: p.urlTemplate, title: p.title, headings: p.headings, landmarks: p.landmarks,
      elements: p.elementIds.slice(0, maxElementsPerPage).map((id) => {
        const e = el.get(id)!;
        return {
          id, role: e.role, name: e.accessibleName, visible: e.state.visible, required: e.state.required, sensitive: e.sensitive,
          form: e.context.form, landmark: e.context.landmark, inFrame: e.framePath.at(-1)?.iframeTitle, risk: classifyRisk(e),
        };
      }),
    })),
    interactions: run.interactions.map((i) => {
      const o = obs.get(i.id);
      return {
        interactionId: i.id, scenarioId: i.scenarioId, pageId: i.pageId, elementId: i.targetElementId, action: i.action,
        decision: i.decision, outcome: o?.outcome, navigatedToPageId: o?.navigatedToPageId, validationMessages: o?.validationMessages,
      };
    }),
    scenarios: input.scenarios,
    baselineProcesses: baseline.processes.map((p) => ({ id: p.id, name: p.name, steps: p.steps.map((s) => ({ elementId: s.elementId, action: s.action })) })),
  };
}

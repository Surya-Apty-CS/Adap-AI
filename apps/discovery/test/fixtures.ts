/** A tiny hand-written DiscoveryRun: one form page, one successful scenario, one refused scenario. */
import type { DiscoveryRun, Evidence, UIElement } from "@adap/shared";
import type { StoryInput } from "../src/story/provider.js";

const ev: Evidence = { provenance: "browser-observed", status: "observed", confidence: "high", observationIds: ["obs_0001"] };
const el = (id: string, role: string, name: string, extra: Partial<UIElement> = {}): UIElement => ({
  id, pageId: "pg_form", framePath: [], tag: role === "button" ? "button" : "input", role, accessibleName: name, nameSource: "label",
  aria: {}, stableAttributes: {}, unstableAttributes: [],
  context: { form: "New thing", landmark: "form 'New thing'", ancestors: [], shadowHosts: [], inClosedShadowRoot: false },
  state: { visible: true, enabled: true, required: false, readonly: false, hasValue: false }, sensitive: false, selectorIds: [], evidence: ev, ...extra,
});
const state = (pageId: string, urlTemplate: string) => ({ pageId, url: urlTemplate, urlTemplate, title: "T", visibleElementCount: 3 });

export function fixtureInput(): StoryInput {
  const run: DiscoveryRun = {
    runId: "test-run",
    application: { id: "app_test", name: "Test", baseUrl: "http://x.test/", environment: "demo", discoveredAt: "2026-10-27T00:00:00Z", pageIds: ["pg_form", "pg_done"] },
    pages: [
      { id: "pg_form", appId: "app_test", urlTemplate: "/things/new", exampleUrls: ["/things/new"], queryKeys: [], title: "New thing", headings: ["New thing"], landmarks: [],
        frames: [], discoveredVia: "config-route", aliases: [], templateCheck: { examplesCompared: 1, similarity: null, note: "" }, elementIds: ["el_name", "el_save", "el_delete"], outgoingLinks: [], scanObservationIds: ["obs_0001"] },
      { id: "pg_done", appId: "app_test", urlTemplate: "/things/{id}", exampleUrls: ["/things/1"], queryKeys: [], title: "Thing", headings: [], landmarks: [],
        frames: [], discoveredVia: "observed-navigation", aliases: [], templateCheck: { examplesCompared: 1, similarity: null, note: "" }, elementIds: [], outgoingLinks: [], scanObservationIds: [] },
    ],
    elements: [
      el("el_name", "textbox", "Name", { state: { visible: true, enabled: true, required: true, readonly: false, hasValue: false } }),
      el("el_save", "button", "Save"),
      el("el_delete", "button", "Delete thing"),
    ],
    selectors: [],
    interactions: [
      { id: "int_create-1", scenarioId: "create", source: "approved-scenario", pageId: "pg_form", targetElementId: "el_name", action: "fill", inputSample: "Sample", risk: "input", decision: "executed", decisionReason: "ok" },
      { id: "int_create-2", scenarioId: "create", source: "approved-scenario", pageId: "pg_form", targetElementId: "el_save", action: "click", risk: "mutating", decision: "executed", decisionReason: "ok", expectation: { urlTemplate: "/things/{id}" } },
      { id: "int_delete-1", scenarioId: "delete", source: "approved-scenario", pageId: "pg_form", targetElementId: "el_delete", action: "click", risk: "destructive", decision: "skipped-not-approved", decisionReason: "Risk 'destructive': scenario is not approved." },
    ],
    observations: [
      { id: "obs_0001", kind: "page-scan", at: "t", pageId: "pg_form", url: "/things/new", elementIds: ["el_name", "el_save", "el_delete"], frameCount: 1, reloadCheck: false, notes: [] },
      { id: "obs_0002", kind: "interaction", at: "t", interactionId: "int_create-1", before: state("pg_form", "/things/new"), after: state("pg_form", "/things/new"), urlChanged: false, navigatedToPageId: null, newlyVisibleElementIds: [], newlyHiddenElementIds: [], validationMessages: [], outcome: "no-expectation", outcomeDetail: "" },
      { id: "obs_0003", kind: "interaction", at: "t", interactionId: "int_create-2", before: state("pg_form", "/things/new"), after: state("pg_done", "/things/{id}"), urlChanged: true, navigatedToPageId: "pg_done", newlyVisibleElementIds: [], newlyHiddenElementIds: [], validationMessages: [], outcome: "expectation-met", outcomeDetail: "URL template /things/{id} = /things/{id}" },
      { id: "obs_0004", kind: "interaction", at: "t", interactionId: "int_delete-1", before: state("pg_form", "/things/new"), after: null, urlChanged: false, navigatedToPageId: null, newlyVisibleElementIds: [], newlyHiddenElementIds: [], validationMessages: [], outcome: "not-executed", outcomeDetail: "not approved" },
    ],
  };
  return {
    run,
    scenarios: [
      { id: "create", title: "Create a thing", approved: true, startPath: "/things/new", purpose: "process" },
      { id: "delete", title: "Delete a thing", approved: false, startPath: "/things/new", purpose: "process" },
    ],
  };
}

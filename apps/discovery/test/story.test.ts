/** Story generation + validation: references, support, provenance separation. */
import { describe, expect, it } from "vitest";
import type { ApplicationStory, StorySection } from "@adap/shared";
import { toSection } from "../src/story/anthropic.js";
import { BASELINE_LIMITATIONS, generateBaseline } from "../src/story/deterministic.js";
import { validateStory } from "../src/validate.js";
import { fixtureInput } from "./fixtures.js";

const wrap = (baseline: StorySection, ai: StorySection | null = null): ApplicationStory => ({
  appId: "app_test", generatedAt: "t", baseline, baselineGenerator: { name: "deterministic-v1", limitations: BASELINE_LIMITATIONS },
  aiSuggestions: ai, aiGenerator: ai ? { provider: "fake", model: "fake-1" } : null,
});

// What a model might return: one good process, one with a hallucinated element ID, one unobserved step.
const aiOutput = {
  pages: [
    { pageId: "pg_form", purpose: { text: "Create things", confidence: "medium" as const }, capabilities: [], importantElements: [{ elementId: "el_ghost", purpose: { text: "?", confidence: "low" as const } }], unknowns: [] },
    { pageId: "pg_nope", purpose: { text: "Invented page", confidence: "low" as const }, capabilities: [], importantElements: [], unknowns: [] },
  ],
  processes: [
    { slug: "create", name: "Create a thing", goal: "g", startPageId: "pg_form", prerequisites: [], confidence: "high" as const,
      steps: [{ elementId: "el_name", action: "fill" as const, description: "Name it", ordering: "any-order" as const, group: "New thing" },
              { elementId: "el_save", action: "click" as const, description: "Save", ordering: "sequence" as const, group: null }],
      expectedOutcome: { text: "Saved", confidence: "high" as const }, alternativePaths: [], validationFailures: [] },
    { slug: "hallucinated", name: "Export", goal: "g", startPageId: "pg_form", prerequisites: [], confidence: "low" as const,
      steps: [{ elementId: "el_export_button", action: "click" as const, description: "Export", ordering: "sequence" as const, group: null }],
      expectedOutcome: { text: "File", confidence: "low" as const }, alternativePaths: [], validationFailures: [] },
    { slug: "delete", name: "Delete a thing", goal: "g", startPageId: "pg_form", prerequisites: [], confidence: "medium" as const,
      steps: [{ elementId: "el_delete", action: "click" as const, description: "Delete", ordering: "sequence" as const, group: null }],
      expectedOutcome: { text: "Gone", confidence: "low" as const }, alternativePaths: [], validationFailures: [] },
  ],
  unknowns: [], assumptions: [],
};

describe("deterministic baseline", () => {
  it("creates a verified process only from a fully executed scenario", () => {
    const input = fixtureInput();
    const b = generateBaseline(input);
    expect(b.processes.map((p) => p.id)).toEqual(["proc_create"]);
    const p = b.processes[0]!;
    expect(p.evidence).toMatchObject({ provenance: "browser-observed", status: "verified" });
    expect(p.steps.map((s) => [s.elementId, s.action, s.ordering])).toEqual([["el_name", "fill", "any-order"], ["el_save", "click", "sequence"]]);
    expect(p.prerequisites.map((c) => c.text).join(" ")).toContain('"Name"'); // required field listed
    // Refused scenario becomes an unknown, never a process.
    expect(b.unknowns.some((u) => u.text.includes("Delete a thing") && u.text.includes("not approved"))).toBe(true);
    // No AI provenance anywhere in the baseline, and it admits what it doesn't know.
    expect(JSON.stringify(b)).not.toContain("ai-inference");
    expect(b.pages[0]!.unknowns.some((u) => u.text.includes("Business purpose"))).toBe(true);
  });
});

describe("story validation", () => {
  it("passes a clean baseline", () => {
    const input = fixtureInput();
    const { report } = validateStory(wrap(generateBaseline(input)), input.run);
    expect(report.ok).toBe(true);
    expect(report.issues).toEqual([]);
  });

  it("rejects AI references to unknown element/page IDs and flags unsupported steps", () => {
    const input = fixtureInput();
    const ai = toSection(aiOutput);
    const { story, report } = validateStory(wrap(generateBaseline(input), ai), input.run);
    // hallucinated process and page removed from the story, kept in the report
    expect(story.aiSuggestions!.processes.map((p) => p.name)).toEqual(["Create a thing", "Delete a thing"]);
    expect(story.aiSuggestions!.pages.map((p) => p.pageId)).toEqual(["pg_form"]);
    expect(story.aiSuggestions!.pages[0]!.importantElements).toEqual([]);
    expect(report.rejectedItems.map((r) => [r.kind, r.id])).toEqual(
      expect.arrayContaining([["process", "proc_ai-hallucinated"], ["page", "pg_nope"], ["important-element", "el_ghost"]]),
    );
    // steps: create is supported by observations, delete was never executed
    const [create, del] = story.aiSuggestions!.processes;
    expect(create!.steps.map((s) => s.support)).toEqual(["observed", "observed"]);
    expect(del!.steps[0]!.support).toBe("unsupported");
    expect(report.unsupportedStepIds).toEqual([del!.steps[0]!.id]);
    // AI problems don't invalidate the evidence-backed baseline
    expect(report.ok).toBe(true);
  });

  it("keeps AI suggestions unverified and separate from the baseline", () => {
    const ai = toSection(aiOutput);
    const all = [...ai.pages.map((p) => p.purpose.evidence), ...ai.processes.flatMap((p) => [p.evidence, ...p.steps.map((s) => s.evidence)])];
    expect(all.every((e) => e.provenance === "ai-inference" && e.status === "unverified")).toBe(true);
  });

  it("errors when the baseline cites unobserved steps or AI claims", () => {
    const input = fixtureInput();
    const b = generateBaseline(input);
    const bad: StorySection = { ...b, processes: [{ ...b.processes[0]!, steps: [{ ...b.processes[0]!.steps[0]!, elementId: "el_delete", action: "click" }] }],
      assumptions: [{ text: "guess", evidence: { provenance: "ai-inference", status: "unverified", confidence: "low", observationIds: [] } }] };
    const { report } = validateStory(wrap(bad), input.run);
    expect(report.ok).toBe(false);
    expect(report.issues.some((i) => i.section === "baseline" && i.message.includes("not supported"))).toBe(true);
    expect(report.issues.some((i) => i.message.includes("Baseline contains an AI claim"))).toBe(true);
  });
});

describe("linking stories to discovered elements", () => {
  it("adds selectors and a description from the element, and rejects steps with no target", async () => {
    const { linkStories } = await import("../src/stories-link.js");
    const { StorySet } = await import("@adap/shared");
    const run = fixtureInput().run;
    const set = StorySet.parse({ appId: run.application.id, processes: [{ id: "make-thing", title: "Make a thing", summary: "", description: "", startPage: "/things/new",
      steps: [{ id: "1", say: "Enter the **Name**.", action: "fill", elementId: "el_name" }, { id: "2", say: "Click it.", action: "click" }, { id: "3", say: "x", action: "click", elementId: "el_gone", target: { label: "Gone" } }],
      outcome: "", confidence: "low" }] });
    const r = linkStories(set, run);
    expect(r.set.processes[0]!.steps[0]!.target).toMatchObject({ label: "Name", role: "textbox" });
    expect(r.set.processes[0]!.steps[0]!.element?.elementId).toBe("el_name");
    expect(r.errors).toEqual(["make-thing/2: needs a target (label + role) or an elementId"]);
    expect(r.warnings.some((w) => w.includes("el_gone"))).toBe(true);
  });
});

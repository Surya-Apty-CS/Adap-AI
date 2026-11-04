/** Schema validation tests for the data model. */
import { describe, expect, it } from "vitest";
import { Evidence, Page, Process, SelectorCandidate, UIElement, pageIdFor, shortHash } from "../src/index.js";

const evidence = { provenance: "browser-observed", status: "observed", confidence: "high", observationIds: ["obs_0001"] } as const;
const element = {
  id: "el_abc123", pageId: "pg_xyz", framePath: [], tag: "button", role: "button", accessibleName: "Save", nameSource: "content",
  aria: {}, stableAttributes: {}, unstableAttributes: [],
  context: { ancestors: [], shadowHosts: [], inClosedShadowRoot: false },
  state: { visible: true, enabled: true, required: false, readonly: false, hasValue: null },
  sensitive: false, selectorIds: ["sel_1"], evidence,
};
const step = { id: "step_a-1", order: 1, elementId: "el_abc123", action: "click", description: "Click Save", ordering: "sequence", evidence };
const claim = { text: "x", evidence };

describe("schemas", () => {
  it("accepts a valid element and process", () => {
    expect(UIElement.safeParse(element).success).toBe(true);
    const p = Process.parse({ id: "proc_a", name: "A", goal: "A", startPageId: "pg_xyz", prerequisites: [], steps: [step], expectedOutcome: claim, alternativePaths: [], validationFailures: [], evidence });
    expect(p.steps[0]!.support).toBe("unchecked"); // default applied
  });

  it("rejects malformed IDs, unknown enums and empty processes", () => {
    expect(UIElement.safeParse({ ...element, id: "button-1" }).success).toBe(false);
    expect(Evidence.safeParse({ ...evidence, provenance: "guess" }).success).toBe(false);
    expect(Evidence.safeParse({ ...evidence, status: "probably" }).success).toBe(false);
    expect(Process.safeParse({ id: "proc_a", name: "A", goal: "A", startPageId: "pg_xyz", prerequisites: [], steps: [], expectedOutcome: claim, alternativePaths: [], validationFailures: [], evidence }).success).toBe(false);
  });

  it("keeps selector strings out of element identity", () => {
    // An element has selectorIds (references), never selector strings.
    expect(Object.keys(UIElement.shape)).not.toContain("selector");
    const sel = { id: "sel_1", elementId: "el_abc123", strategy: "css-path", value: "form > button", shadowHostPath: [],
      validation: { matchCount: 1, unique: true, resolvesToTarget: true, stableAcrossReload: null }, rank: 1 };
    expect(SelectorCandidate.safeParse(sel).success).toBe(true);
  });

  it("generates deterministic IDs", () => {
    expect(pageIdFor("app_x", "/a/{id}")).toBe(pageIdFor("app_x", "/a/{id}"));
    expect(pageIdFor("app_x", "/a/{id}")).not.toBe(pageIdFor("app_x", "/b/{id}"));
    expect(shortHash("hello")).toMatch(/^[a-z0-9]{14}$/);
    expect(Page.shape.id.safeParse(pageIdFor("app_x", "/")).success).toBe(true);
  });
});

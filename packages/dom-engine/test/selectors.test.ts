// @vitest-environment jsdom
/** Selector uniqueness and reload-stability tests. */
import { beforeEach, describe, expect, it } from "vitest";
import { checkSelectors, scanDocument } from "../src/index.js";

beforeEach(() => { document.body.innerHTML = ""; });
const scan = () => scanDocument(document, { useLayout: false });

describe("selector candidates", () => {
  it("detects non-unique selectors and still finds a unique one", () => {
    document.body.innerHTML = `
      <form aria-label="Billing"><button>Save</button></form>
      <form aria-label="Shipping"><button>Save</button></form>`;
    const [a, b] = scan().elements;
    for (const el of [a!, b!]) {
      const roleName = el.candidates.find((c) => c.strategy === "role-name")!;
      expect(roleName).toMatchObject({ matchCount: 2, unique: false, resolvesToTarget: false });
      const css = el.candidates.find((c) => c.strategy === "picker-css")!;
      expect(css).toMatchObject({ matchCount: 1, unique: true, resolvesToTarget: true });
    }
    expect(a!.candidates[0]!.value).toBe('form[aria-label="Billing"] button');
    // Same label, different context → different identity signatures.
    expect(a!.signature).not.toBe(b!.signature);
  });

  it("puts the picker-spec CSS first and keeps test IDs as a validated fallback", () => {
    document.body.innerHTML = `<button data-testid="save-btn">Save</button><button>Cancel</button>`;
    const save = scan().elements[0]!;
    // Spec 6.2: the value is stripped because only one button has data-testid at pick time.
    expect(save.candidates[0]).toMatchObject({ strategy: "picker-css", value: "button[data-testid]", unique: true, resolvesToTarget: true });
    expect(save.candidates.find((c) => c.strategy === "test-id")).toMatchObject({ value: '[data-testid="save-btn"]', unique: true });
  });

  it("re-validates candidates after a re-render with new dynamic IDs (simulated reload)", () => {
    const render = (n: number) => { document.body.innerHTML = `<form aria-label="Opp"><label for="input-${n}">Opportunity Name</label><input id="input-${n}" name="opportunityName"></form>`; };
    render(4821);
    const before = scan().elements[0]!;
    render(9157); // "reload": same page, new random ID
    const checks = checkSelectors(document, before.candidates, { useLayout: false });
    before.candidates.forEach((c, i) => {
      expect(checks[i]!.matchCount, c.strategy).toBe(1);
      expect(checks[i]!.matchedSignature, c.strategy).toBe(before.signature);
    });
    expect(before.candidates.some((c) => c.value.includes("4821"))).toBe(false); // dynamic ID never used
  });

  it("reports a selector that no longer matches", () => {
    document.body.innerHTML = `<button name="go">Go</button>`;
    const el = scan().elements[0]!;
    document.body.innerHTML = `<button name="start">Start</button>`;
    const nameCand = el.candidates.find((c) => c.strategy === "name")!;
    expect(checkSelectors(document, [nameCand], { useLayout: false })[0]).toEqual({ matchCount: 0, matchedSignature: null });
  });
});

// @vitest-environment jsdom
/** Document-sourced guidance in the page: labels, values, conditions, completeness, templates, blocking. */
import { beforeEach, describe, expect, it } from "vitest";
import { appendText, evaluate, humanizeKey, isBlocked, isComplete, isPlaceholderName, LabelIndex, readValue, setBlocked, testValue } from "../src/index.js";

beforeEach(() => {
  document.body.innerHTML = `
    <label for="st">Sales Type</label><select id="st"><option value="1">New Sale</option><option value="2">Renewal</option></select>
    <label for="n">Handover Notes *</label><textarea id="n">Existing note.</textarea>
    <label for="ct">Contact Type</label><select id="ct"><option>Customer</option><option>Employee</option></select>
    <label for="p">Unit Price</label><input id="p" value="$1.50">
    <button id="save">Save</button><button>Save & New</button>`;
});
const $ = <T extends Element>(s: string) => document.querySelector(s) as T;

describe("finding fields by visible label", () => {
  it("matches the label (ignoring a trailing required *) and role", () => {
    const idx = new LabelIndex(document);
    expect(idx.find({ label: "Handover Notes" })).toBe($("#n"));
    expect(idx.find({ label: "Save", role: "button" })).toBe($("#save")); // exact: not "Save & New"
    expect(idx.find({ label: "Save &", match: "prefix" })?.textContent).toBe("Save & New");
    expect(idx.find({ label: "Nope" })).toBeNull();
  });
});

describe("values and conditions", () => {
  it("reads the option text a user sees, not the internal value", () => {
    ($("#st") as HTMLSelectElement).value = "2";
    expect(readValue($("#st"))).toBe("Renewal");
    const idx = new LabelIndex(document);
    expect(evaluate(idx, [{ field: { label: "Sales Type" }, op: "equals", value: "renewal" }])).toBe(true);
    expect(evaluate(idx, [{ field: { label: "Missing Field" }, op: "not-empty" }])).toBe(false); // absent field never satisfies
  });

  it.each([
    ["$1.50", "number-not-equals", "1", true],
    ["1.00", "number-not-equals", "1", false],
    ["", "number-not-equals", "1", false],
    ["INV - Mulch", "starts-with", "INV - ", true],
    ["Mulch", "starts-with", "INV - ", false],
  ])("testValue(%j %s %j) = %s", (v, op, e, want) => expect(testValue(v, op, e)).toBe(want));
});

describe("numbered-template completeness (Handover Notes)", () => {
  const T = "1. Current scope: \n2. Contract term (months): \n3. Pricing change (Yes/No): \n4. Decision maker: \n5. Open risks: ";
  it("a bare inserted template is not complete; answered items are", () => {
    expect(isComplete("Existing note.", undefined, T)).toBe(false);
    expect(isComplete(`Existing note.\n${T}`, undefined, T)).toBe(false);
    const answered = "Old note\n1. Current scope: weekly service\n2. Contract term (months): 24\n3. Pricing change (Yes/No): No\n4. Decision maker: J. Smith\n5. Open risks: none so far";
    expect(isComplete(answered, undefined, T)).toBe(true);
    expect(isComplete(answered.replace("none so far", ""), undefined, T)).toBe(false);
    expect(isComplete("1. bg\n2. Yes\n3. No\n4. n/a\n5. none", undefined, T)).toBe(true); // short form still counts
  });
});

describe("templates and blocking", () => {
  it("appends a template without replacing existing notes", () => {
    appendText($("#n"), "1. Current scope: ");
    expect(($("#n") as HTMLTextAreaElement).value).toBe("Existing note.\n1. Current scope: ");
  });

  it("blocks Save for a rule, swallows clicks, and restores it exactly", () => {
    const save = $("#save") as HTMLButtonElement;
    let clicks = 0, blockedNotice = 0;
    save.addEventListener("click", () => clicks++);
    setBlocked(save, "employee", true, () => blockedNotice++);
    expect(save.disabled).toBe(true);
    save.disabled = false; // simulate an app that re-enables the button itself
    save.click();
    expect(clicks).toBe(0); // capture guard still blocks
    expect(blockedNotice).toBe(1);
    setBlocked(save, "employee", false);
    expect(save.disabled).toBe(false);
    expect(isBlocked(save)).toBe(false);
    save.click();
    expect(clicks).toBe(1);
  });
});

describe("placeholder-named controls (dropdowns named only by their placeholder)", () => {
  it("turns wrapper keys into labels, rejecting generated ones and widget words", () => {
    expect(humanizeKey("contactType")).toBe("Contact Type");
    expect(humanizeKey("tax_jurisdiction")).toBe("Tax Jurisdiction");
    expect(humanizeKey("momentCalendarDueDate")).toBe("Due Date");
    expect(humanizeKey("momentCalendarUndefined")).toBeNull();
    expect(humanizeKey("pr_id_12")).toBeNull();
    expect(isPlaceholderName("Select One")).toBe(true);
    expect(isPlaceholderName("Search…")).toBe(true);
    expect(isPlaceholderName("Contact Type")).toBe(false);
  });

  it("finds a 'Select One' dropdown by its wrapper's id", () => {
    document.body.innerHTML = `
      <p-dropdown id="prefix"><div><input role="combobox" aria-label="Select One"></div></p-dropdown>
      <p-dropdown id="contactType"><div><input role="combobox" aria-label="Select One" data-t="ct"></div></p-dropdown>`;
    expect(new LabelIndex(document).find({ label: "Contact Type" })?.getAttribute("data-t")).toBe("ct");
  });
});

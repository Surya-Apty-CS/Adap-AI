// @vitest-environment jsdom
/** Captions for fields with no programmatic label: what guides call them ("Start Date", not "this field"). */
import { describe, expect, it } from "vitest";
import { LabelIndex, liveFieldLabel, scanDocument, visualLabel } from "../src/index.js";

const $ = (s: string) => document.querySelector(s)!;

describe("visual label", () => {
  it("reads the caption beside a calendar widget (component-library wrapper, trigger button after the input)", () => {
    document.body.innerHTML = `<form>
      <div class="field"><span class="lbl">Start Date *</span>
        <p-calendar><span class="p-calendar"><input id="d1" role="combobox" aria-haspopup="dialog"><button type="button">📅</button></span></p-calendar></div>
      <div class="field"><div>End Date:</div><p-calendar><span><input id="d2" role="combobox"></span></p-calendar></div>
    </form>`;
    expect(visualLabel($("#d1"))).toBe("Start Date");
    expect(visualLabel($("#d2"))).toBe("End Date");
  });

  it("in tables uses the column header only (neighbouring cells may be record values); reads text before the input", () => {
    document.body.innerHTML = `<table><tr><th>Item</th><th>Unit Price</th></tr><tr><td>Widget</td><td><input id="a"></td></tr></table>
      <table><tr><td>Acme Corp</td><td><input id="c"></td></tr></table><div id="w">Quantity <input id="b"></div>`;
    expect(visualLabel($("#a"))).toBe("Unit Price");
    expect(visualLabel($("#c"))).toBeNull(); // no header: never borrow a neighbouring cell's value
    expect(visualLabel($("#b"))).toBe("Quantity");
  });

  it("uses the column header in a data table, never a neighbouring cell (a record's value)", () => {
    document.body.innerHTML = `<table><thead><tr><th>Item</th><th>Qty</th></tr></thead><tbody><tr><td>Mulch</td><td><input id="q"></td></tr></tbody></table>`;
    expect(visualLabel($("#q"))).toBe("Qty");
  });

  it("reads the text after a checkbox", () => {
    document.body.innerHTML = `<div><input type="checkbox" id="c"><span>Send welcome email</span></div>`;
    expect(visualLabel($("#c"))).toBe("Send welcome email");
  });

  it("never borrows another field's caption, a section title or long help text", () => {
    document.body.innerHTML = `<section><h3>Contact details</h3><div class="row"><input id="x"></div><div class="row"><input id="y"></div></section>
      <div><span>Owner</span><input id="owner"><input id="z"></div>
      <div><p>${"Enter the date the contract was signed by both parties and countersigned".repeat(1)}</p><input id="long"></div>`;
    expect(visualLabel($("#x"))).toBeNull(); // only the section heading is before it
    expect(visualLabel($("#z"))).toBeNull(); // "Owner" belongs to the field before it
    expect(visualLabel($("#long"))).toBeNull();
  });

  it("is used for placeholder-named fields in the scan, the label index and the live label", () => {
    document.body.innerHTML = `<form><div><label class="cap">Contact Type</label><select id="ct"><option>Select One</option><option>Customer</option></select></div>
      <div><label for="nm">Name</label><input id="nm"></div></form>`;
    const scan = scanDocument(document, { useLayout: false });
    const ct = scan.elements.find((e) => e.tag === "select")!;
    expect(ct.visualLabel).toBe("Contact Type");
    expect(scan.elements.find((e) => e.accessibleName === "Name")!.visualLabel).toBeUndefined(); // has a real label
    expect(new LabelIndex(document).find({ label: "Contact Type" })).toBe($("#ct"));
    expect(liveFieldLabel($("#ct"))).toBe("Contact Type");
    expect(liveFieldLabel($("#nm"))).toBe("Name");
  });
});

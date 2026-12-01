// @vitest-environment jsdom
/** Self-healing, page side: finding a step's element by its labels when its selectors no longer match. */
import { describe, expect, it } from "vitest";
import { healCandidates, labelMatch, liveSelectors, resolveOne, stepLabels } from "../src/index.js";

describe("label matching", () => {
  it("grades exact, near, prefix, contains and shared-word matches; unrelated labels don't match", () => {
    expect(labelMatch("Save", "save")?.kind).toBe("exact");
    expect(labelMatch("Filter", "Filters")?.kind).toBe("near");
    expect(labelMatch("Search", "Search...")?.kind).toBe("near");
    expect(labelMatch("Account", "Account Name")?.kind).toBe("prefix");
    expect(labelMatch("Name", "Account Name")?.kind).toBe("contains");
    expect(labelMatch("Close Date", "Date of close")?.kind).toBe("words");
    expect(labelMatch("Save", "Cancel")).toBeNull();
    // Numbered fields are different fields.
    expect(labelMatch("Line 1", "Line 10")).toBeNull();
    expect(labelMatch("Address Line 1", "Address Line 12")).toBeNull();
    expect(labelMatch("Address Line 1", "Address Line 2")).toBeNull();
    expect(labelMatch("Stage", "")).toBeNull();
  });

  it("takes a step's labels from its element name, story label and the instruction's bold words, without placeholders", () => {
    expect(stepLabels({ element: { name: "Select One" }, target: { label: "Stage" }, instruction: "Choose the **Stage** and **Close Date**." }, ["Phase"]))
      .toEqual(["Stage", "Close Date", "Phase"]);
  });
});

describe("healCandidates", () => {
  it("ranks an exact, role-fitting, visible match first and describes each candidate", () => {
    document.body.innerHTML = `
      <header><button>Save view</button></header>
      <form aria-label="New deal"><label for="n">Deal name</label><input id="n" name="dealName">
        <button type="submit" data-testid="save-btn" data-record-name="Acme Corp" data-value="42">Save</button><a href="#">Save as draft</a></form>
      <div hidden><button>Save</button></div>`;
    const hits = healCandidates(document, { labels: ["Save"], role: "button" });
    expect(hits[0]!.name).toBe("Save");
    expect(hits[0]!.visible).toBe(true);
    expect(hits[0]!.attrs["data-testid"]).toBe("save-btn");
    expect(Object.keys(hits[0]!.attrs).filter((k) => k.startsWith("data-"))).toEqual(["data-testid"]); // no record data
    expect(hits[0]!.area).toContain("new deal");
    expect(hits[0]!.match).toBe("exact");
    // The hidden duplicate ranks below every visible one.
    expect(hits.at(-1)!.visible).toBe(false);
    expect(hits.map((h) => h.name)).toEqual(expect.arrayContaining(["Save view", "Save as draft"]));
  });

  it("finds a field by its caption when the field's own name changed, and skips the extension's UI", () => {
    document.body.innerHTML = `
      <div><span id="cap">Opportunity Title</span><input aria-labelledby="cap"></div>
      <adap-guide><button>Opportunity Title</button></adap-guide>`;
    const hits = healCandidates(document, { labels: ["Opportunity Name", "Opportunity Title"], role: "textbox" }, { skip: (el) => !!el.closest("adap-guide") });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.role).toBe("textbox");
    expect(hits[0]!.matchedLabel).toBe("Opportunity Title");
  });

  it("finds buttons named by their value or an icon's alt text", () => {
    document.body.innerHTML = `<form><input type="submit" value="Save" id="a"></form><div><button id="b"><img alt="Save" src="x.png"></button></div>`;
    const ids = healCandidates(document, { labels: ["Save"], role: "button" }).map((h) => h.el.id).sort();
    expect(ids).toEqual(["a", "b"]);
  });

  it("returns nothing for a page without the labels", () => {
    document.body.innerHTML = `<button>Cancel</button>`;
    expect(healCandidates(document, { labels: ["Submit"] })).toEqual([]);
    expect(healCandidates(document, { labels: [] })).toEqual([]);
  });
});

describe("liveSelectors", () => {
  it("builds selectors that find exactly the element on the page as it is now", () => {
    document.body.innerHTML = `<div><button data-testid="go">Go</button><button>Go</button><input name="email" aria-label="Email"></div>`;
    const el = document.querySelector("[data-testid=go]")!;
    const sels = liveSelectors(document, el);
    expect(sels.length).toBeGreaterThan(0);
    for (const s of sels) expect(resolveOne(document, s)).toBe(el);
  });
});

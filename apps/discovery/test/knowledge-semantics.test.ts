/** What pages are called and which controls count as fields: names users would say, not widgets or records. */
import { describe, expect, it } from "vitest";
import type { DiscoveryRun, UIElement } from "@adap/shared";
import { DiscoveryConfig } from "../src/config.js";
import { buildKnowledge } from "../src/knowledge.js";
import { BASELINE_LIMITATIONS, generateBaseline } from "../src/story/deterministic.js";
import { fixtureInput } from "./fixtures.js";

const input = fixtureInput();
const base = input.run;
const ev = base.elements[0]!.evidence;
const page = (id: string, urlTemplate: string, title: string, headings: string[], elementIds: string[] = []) => ({
  ...base.pages[0]!, id, urlTemplate, exampleUrls: [urlTemplate], title, headings, elementIds, outgoingLinks: [], scanObservationIds: [],
});
const el = (id: string, pageId: string, role: string, name: string, extra: Partial<UIElement> = {}): UIElement => ({
  ...base.elements[0]!, id, pageId, role, accessibleName: name, tag: role === "textbox" ? "input" : "div", nameSource: "label", evidence: ev,
  context: { ancestors: [{ tag: "div", attrs: {} }, { tag: "app-feed", attrs: {} }], shadowHosts: [], inClosedShadowRoot: false }, ...extra,
});
// Three pages that all show a help widget's heading and an empty-list message; the home page's tab title says "Dashboard".
const run: DiscoveryRun = {
  ...base,
  pages: [...base.pages,
    page("pg_home", "/home", "Acme | Dashboard", ["Help Center", "No Data Available", "Open issues"], ["el_r1", "el_r2", "el_r3", "el_bold"]),
    page("pg_people", "/people", "Acme | People Search", ["Help Center", "No Data Available"], ["el_email"]),
    page("pg_orders", "/orders", "Acme | Orders", ["Help Center", "No Data Available"], ["el_m1", "el_m2", "el_f1", "el_f2", "el_f3", "el_date", "el_inv"]),
    // Record pages titled "<record> | <app>": the app's name is no page's name.
    page("pg_order", "/orders/{id}", "Order 1001 | Acme", []), page("pg_a", "/a", "Alpha | Acme", []), page("pg_b", "/b", "Beta | Acme", [])],
  elements: [...base.elements,
    // A recent-items feed: records, not fields.
    el("el_r1", "pg_home", "button", "Order #1001 - Northwind", { nameSource: "content" }),
    el("el_r2", "pg_home", "button", "Order #1002 - Contoso", { nameSource: "content" }),
    el("el_r3", "pg_home", "button", "Order #1003 - Fabrikam", { nameSource: "content" }),
    el("el_bold", "pg_home", "button", "Bold (Ctrl+B)"),
    el("el_email", "pg_people", "textbox", "Email"),
    // Real fields that only look like dates or numbers; and real record values.
    el("el_m1", "pg_orders", "spinbutton", "Market 1"), el("el_m2", "pg_orders", "spinbutton", "Margin 10"),
    el("el_date", "pg_orders", "button", "November 08 - 14"), el("el_inv", "pg_orders", "button", "Invoice #1042"),
    // A footer of buttons, one with a digit: a toolbar, not a record list.
    el("el_f1", "pg_orders", "button", "Discard Draft", { nameSource: "content" }), el("el_f2", "pg_orders", "button", "Send for Approval", { nameSource: "content" }),
    el("el_f3", "pg_orders", "button", "Step 2 Review", { nameSource: "content" })],
};
const config = DiscoveryConfig.parse({ appId: "app_test", appName: "Acme", baseUrl: "http://x.test/", environment: "demo", knownRoutes: ["/home"] });
const story = { appId: "app_test", generatedAt: "t", baseline: generateBaseline(input), baselineGenerator: { name: "deterministic-v1", limitations: BASELINE_LIMITATIONS }, aiSuggestions: null, aiGenerator: null };
const pack = buildKnowledge(run, story, config);
const names = (t: string) => pack.pages.find((p) => p.template === t)!.names;

describe("page names", () => {
  it("a heading on many pages (a help widget, an empty-list message) names none of them", () => {
    for (const t of ["/home", "/people", "/orders"]) expect(names(t)).not.toContain("Help Center");
    expect(names("/orders")).not.toContain("No Data Available");
  });
  it("the tab title's own part names the page ('Acme | Dashboard' → Dashboard), and says what it is", () => {
    expect(names("/home")).toContain("Dashboard");
    expect(names("/people")).toContain("People Search");
    expect(pack.pages.find((p) => p.template === "/home")!.purpose).toBe('The "Dashboard" page.');
  });
  it("a record page titled '<record> | <app>' isn't described by the app's name", () =>
    expect(pack.pages.find((p) => p.template === "/orders/{id}")!.purpose).toBe('The "Order 1001 | Acme" page.'));
});

describe("fields", () => {
  const labels = pack.fields.map((f) => f.label);
  it("keeps real fields", () => expect(labels).toContain("Email"));
  it("keeps fields that merely start like a month or end with a number", () => expect(labels).toEqual(expect.arrayContaining(["Market 1", "Margin 10"])));
  it("leaves out dates and record numbers", () => { expect(labels).not.toContain("November 08 - 14"); expect(labels).not.toContain("Invoice #1042"); });
  it("a button group with one numbered button is a toolbar: all kept", () => expect(labels).toEqual(expect.arrayContaining(["Discard Draft", "Send for Approval", "Step 2 Review"])));
  it("leaves out records shown as buttons and editor toolbar buttons", () => {
    expect(labels.some((l) => l.startsWith("Order #"))).toBe(false);
    expect(labels).not.toContain("Bold (Ctrl+B)");
  });
});

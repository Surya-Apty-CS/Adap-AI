/** "Take me to a field": looser matching, page words, record questions, tab-revealed fields, choices. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { KnowledgePack } from "@adap/shared";
import { answerQuestion, buildUrl, fieldCandidates, findFieldNavigation, resolvePageNavigation, templateOf } from "../src/index.js";

const demo = KnowledgePack.parse(JSON.parse(readFileSync(new URL("./fixtures/demo-knowledge.json", import.meta.url), "utf8")));
const O = demo.origin;
const at = (path: string) => `${O}${path}`;

// A purchasing area shaped like a real app: a receipts list, its "new" form, and an events form that also has a
// "Location" field. Purchase receipt records themselves were never opened during discovery.
const page = (template: string, title: string, names: string[] = []) => ({ template, title, purpose: "", names, openers: [], ...(template.includes("{") ? {} : { directPath: template }) });
const purchasing = KnowledgePack.parse({
  ...demo,
  pages: [...demo.pages,
    page("/app/purchasing/receipts", "Acme Ops | Purchasing", ["Purchase Receipts"]), page("/app/purchasing/receipts/new", "Acme Ops | Purchasing", ["New Purchase Receipt"]),
    page("/app/invoicing/events/new", "Acme Ops | Log Event"), page("/app/settings/profile", "Acme Ops | Profile")],
  fields: [...demo.fields,
    { label: "Inventory Location", role: "combobox", pageTemplates: ["/app/purchasing/receipts/new"] },
    { label: "Vendor", role: "combobox", pageTemplates: ["/app/purchasing/receipts/new"] },
    { label: "Location", role: "textbox", pageTemplates: ["/app/invoicing/events/new", "/settings"] },
    { label: "Location Name", role: "textbox", pageTemplates: ["/app/purchasing/receipts/new"] },
    { label: "Email me about new opportunities", role: "checkbox", pageTemplates: ["/settings"],
      revealedBy: [{ page: "/settings", label: "Notifications", role: "tab" }] }],
});

describe("matching the way people ask", () => {
  it("uses the page the question names: 'location in purchase receipt' means the receipt's location fields, not the events' Location", () => {
    const { best, choices } = findFieldNavigation(purchasing, "open location in purchase receipt", at("/settings"));
    expect(best).toBeNull();
    expect(choices.map((c) => c.label).sort()).toEqual(["Inventory Location", "Location Name"]);
    expect(findFieldNavigation(purchasing, "inventory location in purchase receipt", at("/settings")).best).toMatchObject({ label: "Inventory Location", targetTemplate: "/app/purchasing/receipts/new" });
  });

  it("a page named in the question rules out fields elsewhere, even an exact match on the current page", () => {
    const { best, choices } = findFieldNavigation(purchasing, "open location in PR-1042", at("/settings"));
    expect(best).toBeNull();
    expect(choices.map((c) => c.label).sort()).toEqual(["Inventory Location", "Location Name"]);
    expect(choices.every((c) => c.record?.name === "PR-1042")).toBe(true); // picking one goes straight to the search
  });

  it("the list wins over its 'New …' form unless the question is about creating", () => {
    expect(resolvePageNavigation(purchasing, "take me to purchase receipts", at("/settings"))).toMatchObject({ targetTemplate: "/app/purchasing/receipts" });
    expect(resolvePageNavigation(purchasing, "new purchase receipt", at("/settings"))).toMatchObject({ targetTemplate: "/app/purchasing/receipts/new" });
  });

  it("without page words, the exact label wins", () => {
    expect(findFieldNavigation(purchasing, "where is location", at("/")).best).toMatchObject({ label: "Location", targetTemplate: "/app/invoicing/events/new" });
    expect(findFieldNavigation(purchasing, "where is location", at("/settings")).best).toMatchObject({ label: "Location", targetTemplate: "/settings" }); // here first
  });

  it("tolerates typos and plurals", () => {
    expect(answerQuestion(demo, "where are handover notse", at("/opportunities/101")).navigate).toMatchObject({ label: "Handover Notes" });
    expect(answerQuestion(demo, "contact types", at("/settings")).navigate).toMatchObject({ label: "Contact Type" });
  });

  it("a lone partial match is only a suggestion; close candidates come back as choices", () => {
    const a = answerQuestion(demo, "which date do I fill in?", at("/"));
    expect(a.navigate).toBeUndefined();
    expect(a.navigateChoices?.map((n) => n.label)).toContain("Close Date");
    expect(a.explanation.text).toMatch(/Which one do you mean/);
  });

  it("opens a page by the words of its address when no link names it", () => {
    expect(resolvePageNavigation(purchasing, "take me to purchase receipts", at("/settings"))).toMatchObject({ targetTemplate: "/app/purchasing/receipts", pageOnly: true });
  });
});

describe("fields on a record: ask which record, or pick from the list", () => {
  it("a record page without a record in context: record question with the list, in the user's words", () => {
    const a = answerQuestion(demo, "open handover notes in opportunity", at("/settings"));
    expect(a.navigate).toMatchObject({ label: "Handover Notes", url: null, fallbackUrl: at("/opportunities"),
      record: { object: "Opportunity", listUrl: at("/opportunities") } });
    expect(a.explanation.text).toMatch(/Open the record you want/);
  });

  it("a field only seen on the New form, asked about an existing record: record question too", () => {
    const { best } = findFieldNavigation(purchasing, "open inventory location in purchase receipt", at("/settings"));
    expect(best).toMatchObject({ url: null, record: { object: "Purchase Receipt", listUrl: at("/app/purchasing/receipts") } });
  });

  it("creating one still opens the New form", () => {
    const { best } = findFieldNavigation(purchasing, "inventory location for a new purchase receipt", at("/settings"));
    expect(best).toMatchObject({ url: at("/app/purchasing/receipts/new") });
    expect(best!.record).toBeUndefined();
  });

  it("takes a record name or number straight from the question, and understands an abbreviation", () => {
    expect(findFieldNavigation(purchasing, "inventory location in PR-1042", at("/settings")).best!.record).toMatchObject({ name: "PR-1042", listUrl: at("/app/purchasing/receipts") });
    expect(answerQuestion(demo, 'handover notes of "Acme renewal"', at("/settings")).navigate!.record).toMatchObject({ name: "Acme renewal" });
  });

  it("names the record in the user's words: real words stay words, abbreviations stay capitals", () => {
    expect(answerQuestion(demo, "where is the stage of a deal", at("/settings")).navigate?.record?.object ?? "Opportunity").not.toBe("DEAL");
    expect(findFieldNavigation(purchasing, "vendor on a pr", at("/settings")).best?.record?.object).toBe("PR");
  });

  it("on a record already: its page directly, no question", () => {
    expect(answerQuestion(demo, "open handover notes in opportunity", at("/opportunities/101")).navigate).toMatchObject({ url: at("/opportunities/101/edit") });
  });
});

describe("candidates for the AI", () => {
  it("a page named in the question narrows the list to that page's fields", () => {
    const labels = fieldCandidates(purchasing, 300, "where do I change when a receipt is expected to arrive").map((c) => c.label);
    expect(labels).toContain("Inventory Location");
    expect(labels).not.toContain("Location"); // events/settings field
    expect(fieldCandidates(purchasing, 300, "").length).toBeGreaterThan(labels.length); // no page words: all fields
  });
});

describe("fields behind a tab", () => {
  it("carries the tab to open first", () => {
    const a = answerQuestion(purchasing, "where do I turn off emails about new opportunities", at("/"));
    expect(a.navigate).toMatchObject({ label: "Email me about new opportunities", url: at("/settings"), reveal: { label: "Notifications", role: "tab" } });
  });
});

describe("hash routes and page-identifying query keys", () => {
  const hashPack = KnowledgePack.parse({ ...demo, pages: [page("/#/contacts", "Contacts"), page("/#/contacts/{id}", "Contact")],
    fields: [{ label: "Nickname", role: "textbox", pageTemplates: ["/#/contacts/{id}"] }] });
  it("recognises the page and fills the record from the hash", () => {
    expect(templateOf(hashPack, at("/#/contacts/7"))).toBe("/#/contacts/{id}");
    expect(buildUrl(hashPack, "/#/contacts/{id}", at("/#/contacts/7"))).toBe(at("/#/contacts/7"));
  });
  it("query-routed apps use the pack's rules", () => {
    const qPack = KnowledgePack.parse({ ...demo, urlRules: { pageQueryKeys: ["module", "action", "record"] },
      pages: [page("/index.php?action=DetailView&module=Accounts&record={id}", "Account"), page("/index.php?action=EditView&module=Accounts&record={id}", "Edit Account")] });
    expect(templateOf(qPack, at("/index.php?module=Accounts&action=DetailView&record=42&x=1"))).toBe("/index.php?action=DetailView&module=Accounts&record={id}");
    expect(buildUrl(qPack, "/index.php?action=EditView&module=Accounts&record={id}", at("/index.php?module=Accounts&action=DetailView&record=42")))
      .toBe(at("/index.php?action=EditView&module=Accounts&record=42"));
  });
});

describe("the field the user named, not a near miss", () => {
  // A form with "Status" fuzzy-close to "State", a label that repeats the page's own word, and a column header
  // called "Field Name": the shapes that sent questions to the wrong field.
  const props = KnowledgePack.parse({
    ...demo,
    pages: [...demo.pages, page("/app/properties", "Acme Ops | Properties", ["Properties"]), page("/app/properties/new", "Acme Ops | New Property", ["New Property"])],
    nav: [...demo.nav, { from: demo.homeTemplate, to: "/app/properties", kind: "link", label: "Properties", inNavigation: true, observed: true }],
    fields: [...demo.fields,
      { label: "State", role: "combobox", pageTemplates: ["/app/properties/new"] },
      { label: "Property Status", role: "combobox", pageTemplates: ["/app/properties/new"] },
      { label: "Property Name", role: "textbox", pageTemplates: ["/app/properties/new"] },
      { label: "Field Name", role: "columnheader", pageTemplates: ["/app/properties"] },
      { label: "Property Types", role: "combobox", pageTemplates: ["/app/properties/new"] }],
  });
  it("'property status' is Property Status, though 'property' names the page and 'status' is close to 'state'", () =>
    expect(findFieldNavigation(props, "where is the property status field", at("/settings")).best?.label).toBe("Property Status"));
  it("'… field' in the question doesn't pick a column called Field Name", () =>
    expect(findFieldNavigation(props, "where is the property name field", at("/settings")).best?.label).toBe("Property Name"));
  it("a question that is the page's name opens the page, not a field sharing its word", () => {
    expect(answerQuestion(props, "take me to the properties page", at("/settings")).navigate).toMatchObject({ targetTemplate: "/app/properties", pageOnly: true });
    expect(answerQuestion(props, "take me to the property types field", at("/settings")).navigate?.label).toBe("Property Types");
  });
});

describe("home, and pages named by all the question's words", () => {
  it("'navigate me to home page', 'take me home', 'main page', 'dashboard' open the app's home, not a 'Home Phone' field", () => {
    const withPhone = KnowledgePack.parse({ ...demo, fields: [...demo.fields, { label: "Home Phone", role: "textbox", pageTemplates: ["/contacts"] }] });
    for (const q of ["navigate me to home page", "take me home", "go to the main page", "open the dashboard"])
      expect(answerQuestion(withPhone, q, at("/settings")).navigate).toMatchObject({ targetTemplate: demo.homeTemplate, pageOnly: true });
    expect(answerQuestion(withPhone, "where is the home phone", at("/settings")).navigate?.label).toBe("Home Phone");
  });
  it("a page whose words explain the whole question beats one named by part of it", () => {
    const feed = KnowledgePack.parse({ ...demo, pages: [...demo.pages, page("/recent-activity", "Acme | Recent", ["See all recent activity"]), page("/activities", "Acme | Activities", ["Activities"])] });
    expect(answerQuestion(feed, "take me to the recent activity", at("/settings")).navigate?.targetTemplate).toBe("/recent-activity");
  });
});

describe("home and go-to, without taking other questions", () => {
  it("a separate page called Dashboard is that page; 'take me home' is still home", () => {
    const reports = KnowledgePack.parse({ ...demo, pages: [...demo.pages, page("/reports/dashboard", "Acme | Reports", ["Dashboard"])] });
    expect(answerQuestion(reports, "open the dashboard", at("/settings")).navigate?.targetTemplate).toBe("/reports/dashboard");
    expect(answerQuestion(reports, "take me home", at("/settings")).navigate?.targetTemplate).toBe(demo.homeTemplate);
  });
  it("'start', 'main', 'front' mean home only as a page: 'how do I get started' is not a trip home", () => {
    expect(answerQuestion(demo, "how do I get started", at("/settings")).navigate?.targetTemplate).not.toBe(demo.homeTemplate);
    expect(answerQuestion(demo, "go to the start page", at("/settings")).navigate?.targetTemplate).toBe(demo.homeTemplate);
  });
  it("already home: stays, with no path", () =>
    expect(answerQuestion(demo, "take me home", at(demo.homeTemplate)).navigate).toMatchObject({ url: at(demo.homeTemplate), path: [] }));
  it("'take me to create a new opportunity' still starts the create guide", () => {
    for (const q of ["take me to create a new opportunity", "navigate to create an opportunity"]) {
      const a = answerQuestion(demo, q, at("/settings"));
      expect(a.matched?.processId).toBe("create-opportunity");
      expect(a.canGuide).toBe(true);
    }
  });
  it("'take me to Log Event' opens the page called Log Event, though 'log' starts a create guide elsewhere", () => {
    const events = KnowledgePack.parse({ ...demo, pages: [...demo.pages, page("/events", "Acme | Events", ["Log Event"])] });
    expect(answerQuestion(events, "take me to log event", at("/settings")).navigate).toMatchObject({ targetTemplate: "/events", pageOnly: true });
  });
});

describe("page words from addresses, without naming any web platform", () => {
  const legacy = KnowledgePack.parse({ ...demo, pages: [...demo.pages, page("/legacy/orders.xyz", "Acme Ops | Legacy", [])] });
  it("a file extension on a path segment is ignored ('/orders.xyz' is about orders)", () =>
    expect(answerQuestion(legacy, "take me to the orders page", at("/settings")).navigate?.targetTemplate).toBe("/legacy/orders.xyz"));
  it("a path word on most pages says nothing about one page", () => {
    const portal = KnowledgePack.parse({ ...demo, pages: ["/portal/a", "/portal/b", "/portal/c", "/portal/d", "/portal/orders"].map((t) => page(t, "Acme | x", [])) });
    expect(answerQuestion(portal, "take me to the portal page", at("/portal/a")).navigate?.pageOnly ?? false).toBe(false);
    expect(answerQuestion(portal, "take me to the orders page", at("/portal/a")).navigate?.targetTemplate).toBe("/portal/orders");
  });
});

/** Guide core: intent → process, planning from any page, three-part answers (demo knowledge pack fixture). */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { KnowledgePack, StorySet } from "@adap/shared";
import { answerQuestion, applyStories, matchIntent, planToPage, planWorkflow, plain, relatedProcesses } from "../src/index.js";

const pack = KnowledgePack.parse(JSON.parse(readFileSync(new URL("./fixtures/demo-knowledge.json", import.meta.url), "utf8")));
const O = pack.origin;
const at = (path: string) => `${O}${path}`;
const texts = (wf: { steps: { instruction: string }[] }) => wf.steps.map((s) => plain(s.instruction));

describe("intent matching", () => {
  it.each([
    ["How do I create an opportunity?", "create-opportunity"],
    ["how can i add a new deal", "create-opportunity"],
    ["log a deal for Acme", "create-opportunity"],
    ["How do I edit my opportunity", "edit-opportunity"],
    ["update the stage of a deal", "edit-opportunity"],
    ["change close date on opportunity", "edit-opportunity"],
    ["How do I create an account?", "create-account"],
    ["add a new customer", "create-account"],
    ["edit an account", "edit-account"],
    ["change the industry of a customer", "edit-account"],
    ["create an opportunity for the Acme account", "create-opportunity"],
  ])("%s → %s", (q, id) => expect(matchIntent(pack, q).best?.process.id).toBe(id));

  it("treats 'what is …' as a definition question", () => {
    const r = matchIntent(pack, "What is an opportunity?");
    expect(r.kind).toBe("define");
    expect(r.term?.term).toBe("Opportunity");
    expect(r.alternatives.map((a) => a.process.id)).toEqual(expect.arrayContaining(["create-opportunity", "edit-opportunity"]));
  });

  it("offers the other process as an alternative for 'create/edit'", () => {
    const r = matchIntent(pack, "how do I create/edit my opportunity");
    expect(r.kind).toBe("process");
    expect([r.best!.process.id, ...r.alternatives.map((a) => a.process.id)]).toEqual(expect.arrayContaining(["create-opportunity", "edit-opportunity"]));
  });

  it("returns none for unrelated questions", () => expect(matchIntent(pack, "where is the coffee machine").kind).toBe("none"));
});

describe("planning from wherever the user is", () => {
  it("from Home: takes the quick-action link straight to the form", () => {
    const wf = planWorkflow(pack, "create-opportunity", at("/"));
    expect(texts(wf)[0]).toBe("Click New Opportunity.");
    expect(wf.steps[0]!.completion).toEqual({ kind: "url", urlTemplate: "/opportunities/new" });
    expect(texts(wf).at(-1)).toBe("Click Save.");
  });

  it("from Settings: uses the navigation bar", () => {
    const wf = planWorkflow(pack, "edit-opportunity", at("/settings"));
    expect(texts(wf).slice(0, 2)).toEqual(["Click Opportunities in the navigation bar.", "Open the opportunity you want to edit from the list."]);
    expect(wf.steps[1]!.kind).toBe("choose-record");
  });

  it("already on the form: starts at the form, no navigation", () => {
    const wf = planWorkflow(pack, "create-opportunity", at("/opportunities/new"));
    expect(wf.steps.every((s) => s.source === "process")).toBe(true);
    expect(wf.steps[0]!.id).toBe("create-opportunity-1");
  });

  it("already inside a record's edit page: skips the earlier steps", () => {
    const wf = planWorkflow(pack, "edit-opportunity", at("/opportunities/101/edit"));
    expect(texts(wf)).toEqual(["Choose a value for Stage.", "Click Save."]);
    expect(wf.notes.join(" ")).toMatch(/partway/);
  });

  it("re-plans after progress: completed steps are not repeated", () => {
    const wf = planWorkflow(pack, "create-opportunity", at("/opportunities/new"), ["create-opportunity-1", "create-opportunity-2"]);
    expect(wf.steps[0]!.id).toBe("create-opportunity-3");
  });

  it("from another site: opens the app first", () => {
    const wf = planWorkflow(pack, "create-opportunity", "https://example.com/somewhere");
    expect(wf.steps[0]).toMatchObject({ kind: "goto", url: `${O}/opportunities/new` });
  });

  it("reports completion when nothing is left", () => {
    const all = pack.processes.find((p) => p.id === "edit-opportunity")!.steps.map((s) => s.id);
    expect(planWorkflow(pack, "edit-opportunity", at("/opportunities/101"), all).complete).toBe(true);
  });
});

describe("three-part answer", () => {
  it("explanation + steps from the current page + guide available", () => {
    const a = answerQuestion(pack, "How do I create an opportunity?", at("/accounts"));
    expect(a.matched?.processId).toBe("create-opportunity");
    expect(a.explanation.text).toMatch(/^An opportunity is a potential sale/);
    expect(a.steps[0]).toBe("You're on **Accounts · Demo CRM**.");
    expect(a.steps.map(plain)).toContain("Enter Opportunity Name.");
    expect(a.steps.map(plain)).toContain("Enter Description. (optional)");
    expect(a.canGuide).toBe(true);
  });

  it("definition questions explain and suggest related tasks, without a guide", () => {
    const a = answerQuestion(pack, "what is an opportunity?", at("/"));
    expect(a.explanation.source).toBe("glossary");
    expect(a.canGuide).toBe(false);
    expect(a.alternatives.length).toBeGreaterThan(0);
  });
});

describe("discovered use cases and take-me-there", () => {
  it("answers with a use case discovered from the app, flagged as unverified", () => {
    const a = answerQuestion(pack, "How do I add a contact?", at("/"));
    expect(a.matched?.processId).toBe("discovered-create-contact");
    expect(a.explanation.text).toMatch(/not yet verified/);
    expect(a.steps.map(plain)).toEqual(expect.arrayContaining(["Click Contacts in the navigation bar.", "Click New Contact.", "Enter First Name.", "Enter Last Name.", "Click Save."]));
  });

  it("plans a route to a page and is complete on arrival", () => {
    const wf = planToPage(pack, "/opportunities/{id}/edit", at("/settings"));
    expect(wf.steps.map((s) => plain(s.instruction))).toEqual(["Click Opportunities in the navigation bar.", "Open a record from the list.", "Click Edit."]);
    expect(planToPage(pack, "/opportunities/{id}/edit", at("/opportunities/101/edit")).complete).toBe(true);
  });

  it("a question naming one field opens its page directly (record ID from the current URL)", () => {
    const a = answerQuestion(pack, "handover notes", at("/opportunities/101"));
    expect(a.navigate).toMatchObject({ label: "Handover Notes", targetTemplate: "/opportunities/{id}/edit", url: `${O}/opportunities/101/edit`, path: ["Edit"] });
    expect(a.navigate!.fromTitle).toMatch(/Acme renewal/);
    expect(a.navigate!.tipId).toBe("handover-notes-renewal"); // the field has document guidance
  });

  it("no keyword needed: any phrasing that names the field works", () => {
    for (const q of ["Where do I set the contact type?", "contact type", "I need to change Contact Type"]) {
      const a = answerQuestion(pack, q, at("/settings"));
      expect(a.navigate).toMatchObject({ label: "Contact Type", targetTemplate: "/accounts/new", url: `${O}/accounts/new`, path: ["Accounts (navigation bar)", "New Account"] });
      expect(a.navigate!.alsoOn.length).toBe(1);
    }
  });

  it("a record page without a record in context opens the list instead of guessing a record", () => {
    const a = answerQuestion(pack, "handover notes", at("/settings"));
    expect(a.navigate).toMatchObject({ url: null, fallbackUrl: `${O}/opportunities` });
    expect(a.explanation.text).toMatch(/Open the record you want/);
  });

  it("already on the page: highlight only", () => {
    const a = answerQuestion(pack, "handover notes", at("/opportunities/101/edit"));
    expect(a.navigate!.url).toBe(at("/opportunities/101/edit"));
    expect(a.explanation.text).toMatch(/on this page/);
  });

  it("does not jump for processes, checklists or ambiguous names", () => {
    expect(answerQuestion(pack, "How do I create an opportunity?", at("/")).navigate).toBeUndefined();
    expect(answerQuestion(pack, "deal handover checklist", at("/")).navigate).toBeUndefined();
    expect(answerQuestion(pack, "which date do I fill in?", at("/")).navigate).toBeUndefined(); // Close Date vs other dates
  });
});


describe("pages by name, and create questions without a learned form", () => {
  // A list page discovery scanned but whose "New" form it hasn't opened yet.
  const ref = { elementId: "el_newwidget", role: "button", name: "New", framePath: [], selectors: [{ strategy: "id" as const, value: "#new", shadowHostPath: [] }] };
  const withWidgets = KnowledgePack.parse({
    ...pack,
    pages: [...pack.pages, { template: "/widgets/receipts", title: "App | Widgets", purpose: "", directPath: "/widgets/receipts", names: ["Widget Receipts"], openers: [{ label: "New", element: ref }] }],
  });

  it("a verb alone doesn't match a process ('new widget receipt' is not 'Create Contact')", () => {
    expect(matchIntent(withWidgets, "new widget receipt").best).toBeNull();
  });

  it("create question: opens the page and points at its New button", () => {
    const a = answerQuestion(withWidgets, "how do I create a widget receipt", at("/settings"));
    expect(a.matched).toBeNull();
    expect(a.navigate).toMatchObject({ label: "New", targetTemplate: "/widgets/receipts", targetTitle: "Widget Receipts", url: `${O}/widgets/receipts`, element: ref });
    expect(a.navigate!.message).toMatch(/To create a \*\*widget receipt\*\*, click \*\*New\*\*/);
    expect(a.navigate!.pageOnly).toBeUndefined();
  });

  it("naming a page opens it without highlighting a field", () => {
    const a = answerQuestion(withWidgets, "take me to widget receipts", at("/settings"));
    expect(a.navigate).toMatchObject({ label: "Widget Receipts", pageOnly: true, url: `${O}/widgets/receipts` });
    expect(a.explanation.text).toBe("Opening **Widget Receipts**.");
  });
});

describe("stories become guides with human targets", () => {
  const set = StorySet.parse({
    appId: pack.appId,
    pages: [{ template: "/contacts", name: "People", purpose: "Everyone you deal with.", areas: [{ name: "List", purpose: "", controls: [{ label: "Export", role: "button", meaning: "Download the list." }] }] }],
    processes: [{
      id: "create-contact", title: "Create Contact", summary: "Add a person.", description: "From the Contacts page.", startPage: "/contacts",
      verbs: ["add", "create"], aliases: ["add a contact"],
      steps: [
        { id: "1", say: "Click **New Contact**.", action: "click", target: { label: "New Contact", role: "button" }, expect: "A form opens." },
        { id: "2", say: "Choose the **Contact Type**.", action: "select", target: { label: "Contact Type" }, options: ["Customer", "Billing"], repeatable: false },
        { id: "3", say: "Review it.", action: "read" },
      ],
      outcome: "Saved.", confidence: "high",
    }],
  });
  const withStories = applyStories(pack, set);
  it("replaces the discovered guide with the same title and keeps descriptions on every step", () => {
    const p = withStories.processes.filter((x) => x.title === "Create Contact");
    expect(p).toHaveLength(1);
    expect(p[0]!.source).toBe("story");
    expect(p[0]!.steps.map((s) => s.completion.kind)).toEqual(["click", "value", "manual"]);
    expect(p[0]!.steps[1]!.detail).toContain("Options: Customer, Billing.");
    const wf = planWorkflow(withStories, "create-contact", at("/settings"));
    expect(wf.steps.at(-3)?.target).toMatchObject({ label: "New Contact", role: "button" });
  });
  it("names and describes pages, and indexes described controls", () => {
    expect(withStories.pages.find((x) => x.template === "/contacts")).toMatchObject({ purpose: "Everyone you deal with.", names: expect.arrayContaining(["People"]) });
    expect(answerQuestion(withStories, "where is export", at("/")).navigate).toMatchObject({ label: "Export", targetTemplate: "/contacts" });
  });
});

describe("workflows related to a field the user was taken to", () => {
  it("a process that works on the field, on its page, comes first", () => {
    const r = relatedProcesses(pack, { label: "Stage", targetTemplate: "/opportunities/{id}/edit" });
    expect(r[0]?.processId).toBe("edit-opportunity");
    expect(r.map((x) => x.processId)).toContain("create-opportunity"); // same field, another page
    expect(r.map((x) => x.processId)).not.toContain("create-account");
  });
  it("a page: the processes done there", () =>
    expect(relatedProcesses(pack, { label: "Accounts", targetTemplate: "/accounts", pageOnly: true }).map((x) => x.processId)).toEqual(expect.arrayContaining(["create-account", "edit-account"])));
  it("nothing related: nothing offered", () => expect(relatedProcesses(pack, { label: "Time Zone", targetTemplate: "/settings" })).toEqual([]));
});

describe("'open the record' steps become record picks", () => {
  const set = StorySet.parse({ appId: pack.appId, processes: [{ id: "view-account", title: "View an account", summary: "", description: "", startPage: "/accounts",
    steps: [
      { id: "1", say: "Find the account and click its name to open it.", action: "read" },
      { id: "2", say: "Use the tabs to see each part.", action: "read" },
    ], outcome: "", confidence: "medium" }] });
  const p = applyStories(pack, set).processes.find((x) => x.id === "view-account")!;
  it("points at the list and completes when a record opens; other read steps stay manual", () => {
    expect(p.steps[0]).toMatchObject({ kind: "choose-record", recordLinkTemplate: "/accounts/{id}", completion: { kind: "url", urlTemplate: "/accounts/{id}" } });
    expect(p.steps[1]).toMatchObject({ kind: "action", completion: { kind: "manual" } });
  });
});

describe("stories that start wherever the user is", () => {
  const set = StorySet.parse({ appId: pack.appId, processes: [{ id: "filter-list", title: "Filter a list", summary: "", description: "", startPage: "*",
    steps: [{ id: "1", say: "Click **Filter**.", action: "click", target: { label: "Filter", role: "button" } }], outcome: "", confidence: "medium" }] });
  const p = applyStories(pack, set);
  it("plans on the current page, with no navigation", () => {
    const wf = planWorkflow(p, "filter-list", at("/accounts"));
    expect(wf.steps.map((s) => [s.pageTemplate, s.source])).toEqual([["/accounts", "process"]]);
  });
});

describe("a full alias match counts as naming the task", () => {
  const set = StorySet.parse({ appId: pack.appId, processes: [{ id: "filter-list", title: "Filter a list", summary: "", description: "", startPage: "*",
    aliases: ["add a filter", "multiple filters"], verbs: ["filter"],
    steps: [{ id: "1", say: "Click **Filter**.", action: "click", target: { label: "Filter", role: "button" } }], outcome: "", confidence: "medium" }] });
  it("'how do I add multiple filters' → the filter guide, even though the title's object isn't named", () =>
    expect(answerQuestion(applyStories(pack, set), "how do I add multiple filters", at("/accounts")).matched?.processId).toBe("filter-list"));
});

describe("guides that start on any page keep their selectors", () => {
  const set = StorySet.parse({ appId: pack.appId, processes: [{ id: "quick-add", title: "Quick add", summary: "", description: "", startPage: "*",
    steps: [{ id: "1", say: "Click the **+** in the sidebar.", action: "click",
      element: { elementId: "el_plus", role: "link", name: "", framePath: [], selectors: [{ strategy: "picker-css", value: "a.plus", shadowHostPath: [] }] } }],
    outcome: "", confidence: "medium" }] });
  it("an unnamed control (no label to find it by) is still found by its selector", () =>
    expect(planWorkflow(applyStories(pack, set), "quick-add", at("/accounts")).steps[0]?.element?.selectors[0]?.value).toBe("a.plus"));
  it("keeps what the user will see and record picks too", () => {
    const withPick = StorySet.parse({ appId: pack.appId, processes: [{ id: "any-open", title: "Open from a list", summary: "", description: "", startPage: "*",
      steps: [
        { id: "1", say: "Click **Filter**.", action: "click", target: { label: "Filter", role: "button" }, expect: "The filter panel opens." },
        { id: "2", say: "Click the account in the list to open it.", action: "read", page: "/accounts" },
      ], outcome: "", confidence: "medium" }] });
    const steps = planWorkflow(applyStories(pack, withPick), "any-open", at("/accounts")).steps;
    expect(steps[0]?.expect).toBe("The filter panel opens.");
    expect(steps[1]).toMatchObject({ kind: "choose-record", recordLinkTemplate: "/accounts/{id}" });
  });
});

describe("a story replaces the guide discovery made for the same task", () => {
  const set = StorySet.parse({ appId: pack.appId, processes: [{ id: "create-contact", title: "Add a person", summary: "", description: "", startPage: "*",
    steps: [{ id: "1", say: "Click **New Contact**.", action: "click", target: { label: "New Contact", role: "button" } }], outcome: "", confidence: "medium" }] });
  it("discovered-<story id> is replaced, other discovered guides stay", () => {
    const ids = applyStories(pack, set).processes.map((p) => p.id);
    expect(ids).toContain("create-contact");
    expect(ids).not.toContain("discovered-create-contact");
    expect(ids).toContain("create-account");
  });
});

describe("starting partway through on the same page (what the page shows)", () => {
  const set = StorySet.parse({ appId: pack.appId, processes: [
    { id: "quick-task", title: "Create a task", summary: "", description: "", startPage: "*",
      steps: [
        { id: "1", say: "Click the **+** in the sidebar.", action: "click", target: { label: "+", role: "button", area: "sidebar" } },
        { id: "2", say: "Choose **New Task**.", action: "click", target: { label: "New Task", role: "menuitem" } },
        { id: "3", say: "Enter a **Subject**.", action: "fill", target: { label: "Subject", area: "New Task" } },
        { id: "4", say: "Set the **Due Date**.", action: "fill", target: { label: "Due Date", area: "New Task" } },
        { id: "5", say: "Click **Save**.", action: "click", target: { label: "Save", role: "button", area: "New Task" } },
      ], outcome: "", confidence: "medium" },
    { id: "new-contact-form", title: "Fill in a new contact", summary: "", description: "", startPage: "/contacts",
      steps: [
        { id: "1", say: "Click **New Contact**.", action: "click", target: { label: "New Contact", role: "button" } },
        { id: "2", say: "Enter the **Name**.", action: "fill", target: { label: "Name", area: "New Contact" } },
        { id: "3", say: "Click **Save**.", action: "click", target: { label: "Save", area: "New Contact" } },
        { id: "4", say: "Open the account.", action: "click", page: "/accounts", target: { label: "Accounts" } },
      ], outcome: "", confidence: "medium" },
  ] });
  const p = applyStories(pack, set);
  const ids = (wf: { steps: { id: string }[] }) => wf.steps.map((s) => s.id.replace(/^.*-(\d)$/, "$1"));
  it("the form's window is open: start at its first step, not at the + button", () => {
    const wf = planWorkflow(p, "quick-task", at("/accounts"), [], { windows: ["New Task"], shown: [] });
    expect(ids(wf)).toEqual(["3", "4", "5"]);
    expect(wf.notes.join(" ")).toMatch(/already open/);
  });
  it("window titles are matched by the area's words, ignoring case and extras", () =>
    expect(ids(planWorkflow(p, "quick-task", at("/accounts"), [], { windows: ["new task – details"], shown: [] }))).toEqual(["3", "4", "5"]));
  it("a menu is open: start at the step whose element is in it", () =>
    expect(ids(planWorkflow(p, "quick-task", at("/accounts"), [], { windows: [], shown: ["quick-task-2"] }))).toEqual(["2", "3", "4", "5"]));
  it("a step of the form found in an unrelated window (its Save) is a look-alike: from the start", () => {
    expect(ids(planWorkflow(p, "quick-task", at("/accounts"), [], { windows: ["Edit Profile"], shown: ["quick-task-5"] }))).toEqual(["1", "2", "3", "4", "5"]);
    expect(ids(planWorkflow(p, "quick-task", at("/accounts"), [], { windows: [], shown: ["quick-task-5", "quick-task-3"] }))).toEqual(["1", "2", "3", "4", "5"]);
  });
  it("a menu step counts only right after the click that opens it, with that opener no longer on screen", () => {
    const menu = applyStories(pack, StorySet.parse({ appId: pack.appId, processes: [{ id: "menu-thing", title: "Menu thing", summary: "", description: "", startPage: "*",
      steps: [
        { id: "1", say: "Enter a **Note**.", action: "fill", target: { label: "Note" } },
        { id: "2", say: "Choose **Print**.", action: "click", target: { label: "Print" } },
        { id: "3", say: "Click **More**.", action: "click", target: { label: "More" } },
        { id: "4", say: "Choose **Export**.", action: "click", target: { label: "Export" } },
      ], outcome: "", confidence: "medium" }] }));
    expect(ids(planWorkflow(menu, "menu-thing", at("/accounts"), [], { windows: [], shown: ["menu-thing-2"] }))).toEqual(["1", "2", "3", "4"]); // after a fill
    expect(ids(planWorkflow(menu, "menu-thing", at("/accounts"), [], { windows: [], shown: ["menu-thing-3", "menu-thing-4"] }))).toEqual(["3", "4"]); // the opener is itself in an open menu
    expect(ids(planWorkflow(menu, "menu-thing", at("/accounts"), [], { windows: [], shown: ["menu-thing-4"] }))).toEqual(["4"]);
  });
  it("a re-plan with the passed steps done doesn't resume past what is left", () =>
    expect(ids(planWorkflow(p, "quick-task", at("/accounts"), ["quick-task-1", "quick-task-2"], { windows: ["New Task"], shown: [] }))).toEqual(["3", "4", "5"]));
  it("an unrelated window, or nothing open: from the start", () => {
    expect(ids(planWorkflow(p, "quick-task", at("/accounts"), [], { windows: ["Help"], shown: [] }))).toEqual(["1", "2", "3", "4", "5"]);
    expect(ids(planWorkflow(p, "quick-task", at("/accounts"), [], undefined))).toEqual(["1", "2", "3", "4", "5"]);
  });
  it("a page process resumes inside the open window on its page", () =>
    expect(ids(planWorkflow(p, "new-contact-form", at("/contacts"), [], { windows: ["New Contact"], shown: [] }))).toEqual(["2", "3", "4"]));
  it("never passes over a step of another page, nor resumes when the user isn't on the process's page", () => {
    // On another page, the route comes first; the open window there means nothing for this process.
    const wf = planWorkflow(p, "new-contact-form", at("/settings"), [], { windows: ["New Contact"], shown: ["new-contact-form-4"] });
    expect(wf.steps.filter((s) => s.source === "process").map((s) => s.id.replace(/^.*-(\d)$/, "$1"))).toEqual(["1", "2", "3", "4"]);
  });
  it("after a resume, filled fields of the open form are passed over; not selects, not on a fresh start, not in edits", () => {
    const skips = (wf: { steps: { skipIfFilled: boolean }[] }) => wf.steps.map((s) => s.skipIfFilled);
    expect(skips(planWorkflow(p, "quick-task", at("/accounts"), [], { windows: ["New Task"], shown: [] }))).toEqual([true, true, false]);
    expect(skips(planWorkflow(p, "quick-task", at("/accounts")))).toEqual([false, false, false, false, false]);
    const edit = applyStories(pack, StorySet.parse({ appId: pack.appId, processes: [{ id: "edit-thing", title: "Edit a thing", summary: "", description: "", startPage: "*",
      steps: [
        { id: "1", say: "Click **Edit**.", action: "click", target: { label: "Edit" } },
        { id: "2", say: "Change the **Name**.", action: "fill", target: { label: "Name", area: "Edit Thing" } },
        { id: "3", say: "Pick a **Type**.", action: "select", target: { label: "Type", area: "Edit Thing" } },
      ], outcome: "", confidence: "medium" }] }));
    expect(skips(planWorkflow(edit, "edit-thing", at("/accounts"), [], { windows: ["Edit Thing"], shown: [] }))).toEqual([false, false]);
  });
  describe("a loose window name: ask where to start", () => {
    const loose = applyStories(pack, StorySet.parse({ appId: pack.appId, processes: [{ id: "log-note", title: "Log a note", summary: "", description: "", startPage: "*",
      steps: [
        { id: "1", say: "Click **Add note**.", action: "click", target: { label: "Add note" } },
        { id: "2", say: "Enter the **Note**.", action: "fill", target: { label: "Note", area: "Note" } },
        { id: "3", say: "Click **Save**.", action: "click", target: { label: "Save", area: "Note" } },
      ], outcome: "", confidence: "medium" }] }));
    it("a one-word name at the start of the title is sure: resumes", () =>
      expect(ids(planWorkflow(loose, "log-note", at("/accounts"), [], { windows: ["Note details"], shown: [] }))).toEqual(["2", "3"]));
    it("elsewhere in the title: starts at the beginning and offers that window's first step", () => {
      const wf = planWorkflow(loose, "log-note", at("/accounts"), [], { windows: ["Delete note?"], shown: [] });
      expect(ids(wf)).toEqual(["1", "2", "3"]);
      expect(wf.resumeChoices).toEqual([{ stepId: "log-note-2", instruction: "Enter the **Note**.", window: "Delete note?" }]);
      expect(wf.steps.every((s) => !s.skipIfFilled)).toBe(true);
    });
    it("the user's pick: starts there, with filled fields passed over", () => {
      const wf = planWorkflow(loose, "log-note", at("/accounts"), [], { windows: ["Delete note?"], shown: [], startAt: "log-note-2" });
      expect(ids(wf)).toEqual(["2", "3"]);
      expect(wf.resumeChoices).toBeUndefined();
      expect(wf.steps[0]!.skipIfFilled).toBe(true);
    });
    it("a pick that isn't a step on this page is ignored", () =>
      expect(ids(planWorkflow(loose, "log-note", at("/accounts"), [], { windows: [], shown: [], startAt: "other-9" }))).toEqual(["1", "2", "3"]));
  });
});

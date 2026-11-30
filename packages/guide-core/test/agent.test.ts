/** The AI agent's functions, brief and final-answer checks (no network: the provider loop is tested in the server). */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { KnowledgePack, type PageSnapshot } from "@adap/shared";
import { agentBrief, agentTools, answerFromAgent, answerQuestion, navigationToPage, plannerSettled, searchKnowledge, type AgentContext } from "../src/index.js";

const demo = KnowledgePack.parse(JSON.parse(readFileSync(new URL("./fixtures/demo-knowledge.json", import.meta.url), "utf8")));
const at = (path: string) => `${demo.origin}${path}`;
const snapshot: PageSnapshot = {
  title: "Accounts · Demo CRM", headings: ["Accounts"], windows: [], context: [],
  controls: [{ role: "button", label: "New Account" }, { role: "link", label: "Acme Corporation" }, { role: "button", label: "Export to CSV" }],
};
const ctxFor = (question: string, path = "/accounts", extra: Partial<AgentContext> = {}): AgentContext =>
  ({ pack: demo, question, pageUrl: at(path), draft: answerQuestion(demo, question, at(path)), ...extra });
const tool = (ctx: AgentContext, name: string) => agentTools(ctx).find((t) => t.name === name)!;

describe("when the agent runs", () => {
  it("a strong process match is settled; nothing found is not", () => {
    expect(plannerSettled(answerQuestion(demo, "how do I create an opportunity", at("/")))).toBe(true);
    expect(plannerSettled(answerQuestion(demo, "how do I get my money back from a vendor", at("/")))).toBe(false);
  });

  it("a field jump is settled only when the field explains the question's own words", () => {
    expect(plannerSettled(answerQuestion(demo, "where can I change my display name", at("/")))).toBe(true);
    // The matcher jumps to a field that shares one word with a longer question: the agent gets to check it.
    const rename = answerQuestion(demo, "rename a customer", at("/accounts"));
    expect(rename.navigate).toBeDefined();
    expect(plannerSettled(rename)).toBe(false);
    const exportQ = answerQuestion(demo, "how do I export all accounts to excel", at("/accounts"));
    expect(exportQ.navigate).toBeDefined();
    expect(plannerSettled(exportQ)).toBe(false);
  });

  it("a tie (half the question's own words explained) goes to the agent", () => {
    const base = answerQuestion(demo, "how do I create an opportunity", at("/"));
    const nav = { label: "Vendor", targetTemplate: "/x", targetTitle: "Orders", url: null, path: [], alsoOn: [] };
    expect(plannerSettled({ ...base, matched: null, question: "where is the vendor number", navigate: nav })).toBe(false); // vendor, number: 1 of 2
    expect(plannerSettled({ ...base, matched: null, question: "where is the vendor", navigate: nav })).toBe(true);
  });

  it("a conceptual question answered with a jump is not settled, unless it asks where", () => {
    const what = answerQuestion(demo, "what goes in the handover notes for a renewal", at("/opportunities"));
    expect(what.navigate).toBeDefined();
    expect(plannerSettled(what)).toBe(false);
    expect(plannerSettled({ ...what, question: "where are the handover notes", navigate: { label: "Handover Notes", targetTemplate: "/x", targetTitle: "Edit", url: null, path: [], alsoOn: [] } })).toBe(true);
  });
});

describe("the brief", () => {
  it("carries the whole question, the page, the live screen, earlier turns, the matcher's guess and the catalog", () => {
    const b = agentBrief(ctxFor("how do i export the list", "/accounts", { page: snapshot, history: [{ question: "where are accounts", answer: "opened Accounts" }] }));
    expect(b).toContain("User's question: how do i export the list");
    expect(b).toContain("Current page: Accounts (template /accounts)");
    expect(b).toContain("Headings on screen: Accounts");
    expect(b).toContain("Q: where are accounts");
    expect(b).toContain("Keyword matcher's tentative result:");
    expect(b).toContain("create-opportunity: Create an opportunity");
    expect(b).toContain("/settings:");
    expect(b).not.toContain("/accounts/{id}:"); // record pages aren't offered as direct targets
  });
});

describe("the functions", () => {
  it("search matches word starts and typos' prefixes, across kinds", () => {
    const hits = searchKnowledge(demo, "probab"); // "probability" is also an alias of the Stage term: both are hits
    expect(hits.slice(0, 2).map((h) => `${h.kind}:${h.id}`)).toContain("field:Probability (%)");
    expect(searchKnowledge(demo, "opportunity", ["process"]).every((h) => h.kind === "process")).toBe(true);
  });

  it("get_process gives steps and the route from the current page", () => {
    const r = JSON.parse(tool(ctxFor("x", "/settings"), "get_process").run({ process_id: "create-opportunity" }));
    expect(r.steps.length).toBeGreaterThan(0);
    expect(r.routeFromCurrentPage.onIt).toBe(false);
    expect(() => tool(ctxFor("x"), "get_process").run({ process_id: "nope" })).toThrow(/Unknown process/);
  });

  it("get_page lists the page's fields, New buttons and processes", () => {
    const r = JSON.parse(tool(ctxFor("x"), "get_page").run({ page: "/opportunities/new" }));
    expect(r.fields.join(" ")).toContain("Close Date");
    expect(r.processesStartingHere.map((p: { id: string }) => p.id)).toContain("create-opportunity");
    expect(r.isCurrentPage).toBe(false);
  });

  it("find_route gives the clicks from here", () => {
    const r = JSON.parse(tool(ctxFor("x", "/"), "find_route").run({ to_page: "/settings" }));
    expect(r.onIt).toBe(false);
    expect(r.steps.length).toBeGreaterThan(0);
  });

  it("read_current_page reads the snapshot (filtered), or says it isn't available", () => {
    const r = JSON.parse(tool(ctxFor("x", "/accounts", { page: snapshot }), "read_current_page").run({ filter: "export" }));
    expect(r.controls).toEqual(["button: Export to CSV"]);
    expect(JSON.parse(tool(ctxFor("x"), "read_current_page").run({})).unavailable).toBeTruthy();
  });
});

describe("the final answer is checked and built by the planner", () => {
  it("guide: steps and Guide me", () => {
    const r = answerFromAgent(ctxFor("start a new deal"), { action: "guide", process_id: "create-opportunity", message: "You can create an opportunity." });
    expect("answer" in r && r.answer).toMatchObject({ canGuide: true, answeredBy: "ai", matched: { processId: "create-opportunity" } });
    if ("answer" in r) expect(r.answer.steps.length).toBeGreaterThan(1);
  });

  it("go_to_field: a navigation with the agent's message first", () => {
    const r = answerFromAgent(ctxFor("chance of winning"), { action: "go_to_field", field_label: "Probability (%)", message: "That's the Probability field." });
    expect("answer" in r && r.answer.navigate?.label).toBe("Probability (%)");
    if ("answer" in r) expect(r.answer.explanation.text.startsWith("That's the Probability field.")).toBe(true);
  });

  it("go_to_page: direct page, or a New button on it", () => {
    const r = answerFromAgent(ctxFor("settings", "/"), { action: "go_to_page", page: "/settings", message: "Here are your settings." });
    expect("answer" in r && r.answer.navigate).toMatchObject({ targetTemplate: "/settings", pageOnly: true });
  });

  it("unknown ids and record pages go back to the agent as errors", () => {
    expect(answerFromAgent(ctxFor("x"), { action: "guide", process_id: "made-up", message: "m" })).toHaveProperty("error");
    expect(answerFromAgent(ctxFor("x"), { action: "go_to_field", field_label: "Nope", message: "m" })).toHaveProperty("error");
    expect(answerFromAgent(ctxFor("x", "/"), { action: "go_to_page", page: "/accounts/{id}", message: "m" })).toHaveProperty("error");
    expect(answerFromAgent(ctxFor("x"), { action: "clarify", choices: [{ kind: "process", id: "edit-account" }], message: "m" })).toHaveProperty("error");
    expect(answerFromAgent(ctxFor("x"), { action: "dance", message: "m" })).toHaveProperty("error");
  });

  it("clarify: processes as alternatives, fields/pages as navigation choices", () => {
    const r = answerFromAgent(ctxFor("edit"), { action: "clarify", message: "Which one?", choices: [{ kind: "process", id: "edit-account" }, { kind: "process", id: "edit-opportunity" }, { kind: "page", id: "/settings" }] });
    expect("answer" in r && r.answer.alternatives.map((a) => a.processId)).toEqual(["edit-account", "edit-opportunity"]);
    expect("answer" in r && r.answer.navigateChoices?.[0]?.targetTemplate).toBe("/settings");
  });

  it("not_supported: says so, offers nothing made up", () => {
    const r = answerFromAgent(ctxFor("payroll"), { action: "not_supported", message: "This app's guides don't cover payroll." });
    expect("answer" in r && r.answer).toMatchObject({ canGuide: false, matched: null, explanation: { source: "ai" } });
  });
});

describe("navigationToPage", () => {
  it("a record page opens only when the current URL has the record", () => {
    expect(navigationToPage(demo, "/accounts/{id}/edit", at("/"))).toBeNull();
    expect(navigationToPage(demo, "/accounts/{id}/edit", at("/accounts/42"))?.url).toBe(at("/accounts/42/edit"));
  });
});

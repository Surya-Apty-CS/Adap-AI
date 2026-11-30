/** Answer server over HTTP, using the demo knowledge pack fixture (no AI). */
import { cpSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startAnswerServer, type AnswerServer } from "../src/server.js";

let s: AnswerServer;
const fixture = fileURLToPath(new URL("../../../packages/guide-core/test/fixtures/demo-knowledge.json", import.meta.url));
beforeAll(async () => {
  const out = mkdtempSync(join(tmpdir(), "adap-srv-"));
  mkdirSync(join(out, "app_demo-crm", "latest"), { recursive: true });
  cpSync(fixture, join(out, "app_demo-crm", "latest", "knowledge.json"));
  s = await startAnswerServer({ port: 4502, outDir: out, ai: null });
});
afterAll(() => s?.close());
const post = (path: string, body: unknown) => fetch(`${s.url}${path}`, { method: "POST", body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

describe("answer server", () => {
  it("lists loaded apps", async () => {
    const h = await fetch(`${s.url}/api/health`).then((r) => r.json());
    expect(h.apps[0].appId).toBe("app_demo-crm");
  });

  it("answers by the page's origin", async () => {
    const { body } = await post("/api/ask", { question: "how do I create an opportunity", pageUrl: "http://localhost:4310/settings" });
    expect(body.matched.processId).toBe("create-opportunity");
    expect(body.canGuide).toBe(true);
  });

  it("says so when the page isn't part of a known app", async () => {
    const { body } = await post("/api/ask", { question: "how do I create an opportunity", pageUrl: "https://example.com/" });
    expect(body.appId).toBeNull();
    expect(body.canGuide).toBe(false);
  });

  it("re-plans off-site when given the appId: opens the app first", async () => {
    const { status, body } = await post("/api/plan", { processId: "create-opportunity", pageUrl: "https://example.com/", appId: "app_demo-crm" });
    expect(status).toBe(200);
    expect(body.appId).toBe("app_demo-crm");
    expect(body.steps[0].kind).toBe("goto");
  });
});

describe("AI picks the field when the matcher can't settle it (closed candidate list)", () => {
  let ai: AnswerServer;
  const seen: { question: string; candidates: { id: string; label: string }[] }[] = [];
  const fake = {
    name: "fake",
    intent: async () => ({ result: null, usage: { model: "fake", inputTokens: 0, outputTokens: 0 } }),
    findField: async (input: { question: string; candidates: { id: string; label: string; where: string }[] }) => {
      seen.push(input);
      // "the deal's phase" → Stage; "bogus" → an id that isn't in the list (must be ignored).
      const want = /phase/.test(input.question) ? "Stage" : /bogus/.test(input.question) ? "nope" : "Close Date";
      const hit = input.candidates.find((c) => c.label === want);
      return { result: { id: hit?.id ?? "999", recordName: /Acme/.test(input.question) ? "Acme renewal" : null, confidence: "high" as const },
        usage: { model: "fake", inputTokens: 10, outputTokens: 5 } };
    },
  };
  beforeAll(async () => {
    const out = mkdtempSync(join(tmpdir(), "adap-srv-ai-"));
    mkdirSync(join(out, "app_demo-crm", "latest"), { recursive: true });
    cpSync(fixture, join(out, "app_demo-crm", "latest", "knowledge.json"));
    ai = await startAnswerServer({ port: 4506, outDir: out, ai: fake });
  });
  afterAll(() => ai?.close());
  const ask = (question: string, path = "/settings") =>
    fetch(`${ai.url}/api/ask`, { method: "POST", body: JSON.stringify({ question, pageUrl: `http://localhost:4310${path}` }) }).then((r) => r.json());

  it("choices: the AI picks one of them", async () => {
    const a = await ask("which date do I fill in?", "/");
    expect(a.answeredBy).toBe("ai");
    expect(a.navigate).toMatchObject({ label: "Close Date" });
    expect(a.navigateChoices).toBeUndefined();
    expect(seen.at(-1)!.candidates.length).toBeLessThanOrEqual(4); // only the close choices were offered
  });

  it("no deterministic match: the AI picks from all fields", async () => {
    const a = await ask("where is the phase field");
    expect(a.navigate).toMatchObject({ label: "Stage" });
    expect(seen.at(-1)!.candidates.length).toBeGreaterThan(4);
  });

  it("a 'where is' question finds the field even when a guide matched weakly ('deal' → create opportunity)", async () => {
    const a = await ask("where is the deal phase field");
    expect(a.matched).toBeNull();
    expect(a.navigate).toMatchObject({ label: "Stage" });
  });

  it("an id outside the list is ignored: deterministic answer stays", async () => {
    const a = await ask("bogus thing nobody has");
    expect(a.answeredBy).toBe("deterministic");
    expect(a.navigate).toBeUndefined();
  });
});

describe("AI agent for questions the matcher can't settle (functions + checked final answer)", () => {
  let srv: AnswerServer;
  const calls: { brief: string; tools: string[]; results: string[]; errors: string[] }[] = [];
  /** A scripted agent: looks something up, then answers; one script sends a bad id first and corrects it. */
  const fake = {
    name: "fake",
    intent: async () => { throw new Error("intent must not run when the provider has an agent"); },
    agent: async (input: import("../src/ai/provider.js").AgentInput) => {
      const c = { brief: input.brief, tools: input.tools.map((t) => t.name), results: [] as string[], errors: [] as string[] };
      calls.push(c);
      if (/explode/.test(input.brief)) throw new Error("network down");
      const run = async (name: string, i: unknown) => { const r = await input.tools.find((t) => t.name === name)!.run(i); c.results.push(r); return r; };
      const usage = { model: "fake", inputTokens: 100, outputTokens: 20 };
      if (/money back/.test(input.brief)) {
        await run("search_knowledge", { query: "refund" });
        input.final.accept({ action: "not_supported", message: "The guides for this app don't cover refunds yet." });
        return { result: { final: {}, text: "", trace: [], turns: 2, stop: "tool_use" }, usage };
      }
      if (/chance of winning/.test(input.brief)) {
        const err = input.final.accept({ action: "go_to_field", field_label: "Win chance", message: "x" });
        if (err) c.errors.push(err);
        await run("search_knowledge", { query: "probability" });
        input.final.accept({ action: "go_to_field", field_label: "Probability (%)", message: "That's the Probability field." });
        return { result: { final: {}, text: "", trace: [], turns: 3, stop: "tool_use" }, usage };
      }
      return { result: { final: null, text: "", trace: [], turns: 1, stop: "end_turn" }, usage };
    },
  };
  beforeAll(async () => {
    const out = mkdtempSync(join(tmpdir(), "adap-srv-agent-"));
    mkdirSync(join(out, "app_demo-crm", "latest"), { recursive: true });
    cpSync(fixture, join(out, "app_demo-crm", "latest", "knowledge.json"));
    srv = await startAnswerServer({ port: 4507, outDir: out, ai: fake, aiAgent: true });
  });
  afterAll(() => srv?.close());
  const ask = (body: Record<string, unknown>) =>
    fetch(`${srv.url}/api/ask`, { method: "POST", body: JSON.stringify({ pageUrl: "http://localhost:4310/accounts", ...body }) }).then((r) => r.json());

  it("gets the whole question, the live page and earlier turns; may say the app doesn't cover it", async () => {
    const a = await ask({ question: "how do I get my money back from a vendor", history: [{ question: "where are accounts", answer: "opened Accounts" }],
      page: { title: "Accounts", headings: ["Accounts"], windows: [], context: [], controls: [{ role: "button", label: "New Account" }] } });
    expect(a).toMatchObject({ answeredBy: "ai", canGuide: false, explanation: { source: "ai" } });
    const c = calls.at(-1)!;
    expect(c.brief).toContain("User's question: how do I get my money back from a vendor");
    expect(c.brief).toContain("Headings on screen: Accounts");
    expect(c.brief).toContain("Q: where are accounts");
    expect(c.tools).toEqual(expect.arrayContaining(["search_knowledge", "get_process", "get_page", "find_route", "read_current_page", "get_document"]));
  });

  it("an unknown field goes back to the agent as an error; its corrected answer opens the field", async () => {
    const a = await ask({ question: "where do I set the chance of winning" });
    expect(calls.at(-1)!.errors[0]).toMatch(/Unknown field_label/);
    expect(a.answeredBy).toBe("ai");
    expect(a.navigate).toMatchObject({ label: "Probability (%)" });
  });

  it("a question the matcher settles doesn't call the agent", async () => {
    const before = calls.length;
    const a = await ask({ question: "how do I create an opportunity" });
    expect(calls.length).toBe(before);
    expect(a).toMatchObject({ answeredBy: "deterministic", matched: { processId: "create-opportunity" } });
  });

  it("the agent failing or giving no answer leaves the matcher's answer", async () => {
    const a = await ask({ question: "explode please" });
    expect(a.answeredBy).toBe("deterministic");
    const b = await ask({ question: "zzz qqq" });
    expect(b.answeredBy).toBe("deterministic");
  });

  it("a malformed page snapshot is dropped, not an error", async () => {
    const a = await ask({ question: "how do I get my money back from a vendor", page: { controls: "nope" } });
    expect(a.answeredBy).toBe("ai");
    expect(calls.at(-1)!.brief).toContain("Live page: not available");
  });
});

describe("the AI agent is off unless ADAP_AI_AGENT switches it on", () => {
  let srv: AnswerServer;
  let agentCalls = 0;
  let intentCalls = 0;
  /** A provider that has an agent: with the switch off, only the pre-agent single calls may run. */
  const fake = {
    name: "fake",
    intent: async () => { intentCalls++; return { result: null, usage: { model: "fake", inputTokens: 1, outputTokens: 1 } }; },
    agent: async () => { agentCalls++; throw new Error("the agent must not run while switched off"); },
  };
  beforeAll(async () => {
    const out = mkdtempSync(join(tmpdir(), "adap-srv-agent-off-"));
    mkdirSync(join(out, "app_demo-crm", "latest"), { recursive: true });
    cpSync(fixture, join(out, "app_demo-crm", "latest", "knowledge.json"));
    srv = await startAnswerServer({ port: 4508, outDir: out, ai: fake, aiAgent: false });
  });
  afterAll(() => srv?.close());

  it("an unsettled question takes the pre-agent path, and the page snapshot and history are ignored", async () => {
    const r = await fetch(`${srv.url}/api/ask`, { method: "POST", body: JSON.stringify({
      pageUrl: "http://localhost:4310/accounts", question: "how do I get my money back from a vendor",
      history: [{ question: "where are accounts", answer: "opened Accounts" }],
      page: { title: "Accounts", headings: ["Accounts"], windows: [], context: [], controls: [] },
    }) }).then((x) => x.json());
    expect(agentCalls).toBe(0);
    expect(intentCalls).toBeGreaterThan(0);
    expect(r.answeredBy).toBe("deterministic");
  });

  it("the switch reads ADAP_AI_AGENT, off unless set to on/true/1/yes", async () => {
    const { loadConfig } = await import("../src/config.js");
    expect(loadConfig({}).agentEnabled).toBe(false);
    expect(loadConfig({ ADAP_AI_AGENT: "off" }).agentEnabled).toBe(false);
    expect(loadConfig({ ADAP_AI_AGENT: "on" }).agentEnabled).toBe(true);
    expect(loadConfig({ ADAP_AI_AGENT: "TRUE" }).agentEnabled).toBe(true);
  });
});

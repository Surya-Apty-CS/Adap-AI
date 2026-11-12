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

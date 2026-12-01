/** Self-healing on the server: the decision order, learning from verdicts, and what plans carry. */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, migrate, Store, type Db, type StepHeal } from "@adap/persistence";
import { KnowledgePack, stepSig, type HealCandidate, type HealRequest, type Workflow } from "@adap/shared";
import type { AiProvider, HealInput } from "../src/ai/provider.js";
import { applyLearning, decideHeal, type HealContext } from "../src/learning/healer.js";
import { startAnswerServer, type AnswerServer } from "../src/server.js";

const cand = (id: string, name: string, over: Partial<HealCandidate> = {}): HealCandidate => ({
  id, key: `button|${name.toLowerCase()}`, role: "button", name, tag: "button", area: "", near: "", match: "exact", matchedLabel: name,
  visible: true, inView: true, rect: { x: 0, y: 0, w: 80, h: 30 }, attrs: {}, score: 95, ...over,
});
const request = (candidates: HealCandidate[]): HealRequest => ({
  pageUrl: "http://localhost:4310/accounts/new", pageTitle: "New account", processId: "create-account", processTitle: "Create an account",
  stepIndex: 4, totalSteps: 6, previous: "Enter the Website.", next: "Check the new record.",
  step: { id: "create-account-5", instruction: "Click Save.", pageTemplate: "/accounts/new", role: "button", name: "Save", completion: "url", selectors: [] },
  candidates,
});
const ctx = (over: Partial<HealContext> = {}): HealContext => ({ heal: null, wrong: new Map(), stats: undefined, pageTemplate: "/accounts/new", ...over });
const heal = (key: string): StepHeal => ({ appId: "a", stepId: "create-account-5", stepSig: "", processId: "create-account", key, role: "button", name: "Save", selectors: [], decidedBy: "ai", confidence: 0.8, hits: 2, misses: 0, status: "active" });

/** AI double: records what it was asked and answers as told. */
function aiThat(answer: { id: string | null; confidence: number }): AiProvider & { seen: HealInput[] } {
  const seen: HealInput[] = [];
  return {
    name: "fake", seen,
    intent: async () => ({ result: null, usage: { model: "m", inputTokens: 0, outputTokens: 0 } }),
    healElement: async (i) => { seen.push(i); return { result: { ...answer, reason: "fits the form", scores: i.candidates.map((c) => ({ id: c.id, score: c.id === answer.id ? 0.9 : 0.1 })) }, usage: { model: "m", inputTokens: 10, outputTokens: 5 } }; },
  };
}

describe("decideHeal", () => {
  it("one clear exact match: picked without the AI", async () => {
    const ai = aiThat({ id: "c2", confidence: 0.9 });
    const d = await decideHeal(request([cand("c1", "Save"), cand("c2", "Save as draft", { match: "prefix", score: 60 })]), ctx(), ai);
    expect(d).toMatchObject({ pick: "c1", decidedBy: "deterministic", pickKey: "button|save" });
    expect(ai.seen).toHaveLength(0);
  });

  it("several close matches: the AI decides with the goal, the step's context and every candidate", async () => {
    const ai = aiThat({ id: "c2", confidence: 0.8 });
    const d = await decideHeal(request([cand("c1", "Save", { area: "page header" }), cand("c2", "Save", { area: "new account", key: "button|save#2" })]), ctx(), ai);
    expect(d).toMatchObject({ pick: "c2", decidedBy: "ai", aiUsed: true });
    expect(d.scores).toHaveLength(2);
    const asked = ai.seen[0]!;
    expect(asked.goal).toMatchObject({ processTitle: "Create an account", stepIndex: 5, totalSteps: 6, next: "Check the new record." });
    expect(asked.step).toMatchObject({ instruction: "Click Save.", name: "Save", completion: "url" });
    expect(asked.candidates.map((c) => c.area)).toEqual(["page header", "new account"]);
  });

  it("an unsure AI, or no AI, leaves an unclear step unanchored", async () => {
    const two = [cand("c1", "Save"), cand("c2", "Save", { key: "button|save#2" })];
    expect((await decideHeal(request(two), ctx(), aiThat({ id: "c1", confidence: 0.3 })))).toMatchObject({ pick: null, decidedBy: "none", aiUsed: true });
    expect((await decideHeal(request(two), ctx(), null))).toMatchObject({ pick: null, decidedBy: "none" });
    expect((await decideHeal(request([]), ctx(), null))).toMatchObject({ pick: null, decidedBy: "none" });
  });

  it("a learned fix found by its label wins; a fix that's gone is reported stale", async () => {
    const two = [cand("c1", "Save"), cand("c2", "Submit")];
    expect(await decideHeal(request(two), ctx({ heal: heal("button|submit") }), null)).toMatchObject({ pick: "c2", decidedBy: "learned", staleFix: false });
    expect(await decideHeal(request([cand("c1", "Save"), cand("c2", "Submit", { match: "words", score: 50 })]), ctx({ heal: heal("button|gone") }), null))
      .toMatchObject({ pick: "c1", decidedBy: "deterministic", staleFix: true });
  });

  it("a learned key shared by several elements isn't trusted blindly; a wrong key shared by several excludes none", async () => {
    const two = [cand("c1", "Save", { area: "header" }), cand("c2", "Save", { area: "dialog" })];
    const ai = aiThat({ id: "c2", confidence: 0.9 });
    expect(await decideHeal(request(two), ctx({ heal: heal("button|save") }), ai)).toMatchObject({ pick: "c2", decidedBy: "ai", staleFix: false });
    const w = await decideHeal(request(two), ctx({ wrong: new Map([["button|save", 1]]) }), aiThat({ id: "c1", confidence: 0.9 }));
    expect(w).toMatchObject({ pick: "c1", excluded: [] });
  });

  it("an AI that fails or answers with an unknown id leaves the step unanchored", async () => {
    const two = [cand("c1", "Save"), cand("c2", "Save", { key: "button|save#2" })];
    const throwing: AiProvider = { name: "x", intent: async () => ({ result: null, usage: { model: "m", inputTokens: 0, outputTokens: 0 } }), healElement: async () => { throw new Error("timeout"); } };
    expect(await decideHeal(request(two), ctx(), throwing)).toMatchObject({ pick: null, decidedBy: "none" });
    expect(await decideHeal(request(two), ctx(), aiThat({ id: "c9", confidence: 0.99 }))).toMatchObject({ pick: null, decidedBy: "none" });
  });

  it("never picks an element rejected before; ranks up what people used instead", async () => {
    const d = await decideHeal(request([cand("c1", "Save"), cand("c2", "Save and close", { match: "prefix", score: 70 })]), ctx({ wrong: new Map([["button|save", 2]]) }), aiThat({ id: "c1", confidence: 0.99 }));
    expect(d.excluded).toEqual(["button|save"]);
    expect(d.pick).not.toBe("c1");
    const alt = { shown: 10, importance: 0.9, completionRate: 0.9, skipRate: 0, notFoundRate: 0, alternates: [{ key: "button|post", role: "button", name: "Post", weight: 1 }] };
    const ranked = await decideHeal(request([cand("c1", "Save", { score: 80 }), cand("c2", "Post", { match: "words", score: 70 })]), ctx({ stats: alt }), null);
    expect(ranked.scores[0]!.id).toBe("c2");
  });
});

describe("applyLearning", () => {
  const wf: Workflow = {
    processId: "p", title: "P", fromTemplate: "/x", complete: false, notes: [],
    steps: [
      { id: "s1", kind: "action", source: "process", instruction: "Click **Save**", pageTemplate: "/x", required: true, skipIfFilled: false, completion: { kind: "click" },
        element: { elementId: "el_abc", role: "button", name: "Save", framePath: [], selectors: [{ strategy: "id", value: "[id=old]", shadowHostPath: [] }] } },
      { id: "s2", kind: "action", source: "process", instruction: "Pick **Stage**", pageTemplate: "/x", required: true, skipIfFilled: false, completion: { kind: "value" }, target: { label: "Stage", match: "exact" } },
    ],
  };
  it("puts a fix's selectors first (old ones stay), gives target-only steps an element, and attaches stats", () => {
    const fix = (stepId: string, value: string): StepHeal => ({ ...heal("button|save"), stepId, stepSig: stepSig(wf.steps.find((x) => x.id === stepId)!), selectors: [{ strategy: "test-id", value, shadowHostPath: [] }] });
    const stats = new Map([["s2", { shown: 4, importance: 0.5, completionRate: 0.5, skipRate: 0.5, notFoundRate: 0, alternates: [] }]]);
    const out = applyLearning(wf, [fix("s1", "[data-testid=save]"), fix("s2", "[data-testid=stage]")], stats);
    expect(out.steps[0]!.element!.selectors.map((s) => s.value)).toEqual(["[data-testid=save]", "[id=old]"]);
    expect(out.steps[0]!.healed).toMatchObject({ decidedBy: "ai", hits: 2 });
    expect(out.steps[1]!.element).toMatchObject({ elementId: expect.stringMatching(/^el_heal[a-z0-9]+$/), framePath: [] });
    expect(out.steps[1]!.stats?.importance).toBe(0.5);
    expect(applyLearning(wf, [{ ...fix("s1", "x"), status: "retired" }], new Map()).steps[0]).toBe(wf.steps[0]);
    // The id now names another step (re-discovery shifted ids): its old fix isn't applied.
    expect(applyLearning(wf, [{ ...fix("s1", "x"), stepSig: "another-step" }], new Map()).steps[0]).toBe(wf.steps[0]);
  });
});

describe("healing over HTTP (database mode)", () => {
  const pack = KnowledgePack.parse(JSON.parse(readFileSync(new URL("../../../packages/guide-core/test/fixtures/demo-knowledge.json", import.meta.url), "utf8")));
  let db: Db, srv: AnswerServer, key: string;
  const ai = aiThat({ id: "c2", confidence: 0.85 });
  beforeAll(async () => {
    db = await connect("pglite:memory");
    await migrate(db);
    const store = new Store(db);
    await store.tenants.create("tenant-h", "H");
    key = (await store.tenants.createApiKey("tenant-h")).key;
    await store.knowledge.saveVersion("tenant-h", pack, "demo");
    srv = await startAnswerServer({ port: 4509, store, ai });
  });
  afterAll(async () => { await srv?.close(); await db?.close(); });
  const post = (path: string, body: unknown) => fetch(`${srv.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const at = (p: string) => `${pack.origin}${p}`;
  const step = pack.processes.find((p) => p.id === "create-account")!.steps[0]!;

  it("decides, learns the confirmed element, and serves it (and the step's scores) with the next plan", async () => {
    const req = { ...request([cand("c1", "New Account", { area: "header" }), cand("c2", "New Account", { key: "button|new account#list", area: "accounts" })]), pageUrl: at("/accounts"),
      step: { ...request([]).step, id: step.id, instruction: step.instruction, pageTemplate: step.pageTemplate } };
    const d = await post("/api/heal", req);
    expect(d.status).toBe(200);
    expect(d.body).toMatchObject({ pick: "c2", decidedBy: "ai", healId: expect.stringMatching(/^heal_/) });
    const sel = [{ strategy: "test-id", value: "[data-testid=new-account]", shadowHostPath: [] }];
    const o = await post("/api/heal/outcome", { healId: d.body.healId, pageUrl: at("/accounts"), processId: "create-account", stepId: step.id, outcome: "confirmed", key: "button|new account#list", role: "button", name: "New Account", selectors: sel });
    expect(o.body).toEqual({ ok: true });
    await post("/api/steps/events", { pageUrl: at("/accounts"), events: [{ processId: "create-account", stepId: step.id, kind: "shown" }, { processId: "create-account", stepId: step.id, kind: "healed", key: "button|new account#list" }, { processId: "create-account", stepId: step.id, kind: "completed", ms: 1200 }] });
    const plan = await post("/api/plan", { processId: "create-account", pageUrl: at("/accounts") });
    const planned = (plan.body as Workflow).steps.find((s) => s.id === step.id)!;
    expect(planned.element!.selectors[0]!.value).toBe("[data-testid=new-account]");
    expect(planned.healed).toMatchObject({ decidedBy: "ai", hits: 1 });
    expect(planned.stats).toMatchObject({ shown: 1, completionRate: 1 });
    // The next time the same step breaks, the learned element is picked without the AI.
    const asked = ai.seen.length;
    const again = await post("/api/heal", req);
    expect(again.body).toMatchObject({ pick: "c2", decidedBy: "learned" });
    expect(ai.seen.length).toBe(asked);
  });

  it("rejects steps that aren't the app's own", async () => {
    const r = await post("/api/heal", { ...request([cand("c1", "Save")]), pageUrl: at("/accounts"), step: { ...request([]).step, id: "made-up-step" } });
    expect(r.status).toBe(400);
  });

  it("rejects malformed requests and pages outside the tenant's apps", async () => {
    expect((await post("/api/heal", { pageUrl: at("/") })).status).toBe(400);
    expect((await post("/api/heal", { ...request([]), pageUrl: "https://elsewhere.example/" })).status).toBe(404);
  });
});

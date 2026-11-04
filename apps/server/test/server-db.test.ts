/** Answer server in database mode (embedded Postgres): auth, tenancy, versions, audit, limits, AI cost log. */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, migrate, Store, type Db } from "@adap/persistence";
import { KnowledgePack } from "@adap/shared";
import type { AiProvider } from "../src/ai/provider.js";
import { startAnswerServer, type AnswerServer } from "../src/server.js";

const pack = KnowledgePack.parse(JSON.parse(readFileSync(new URL("../../../packages/guide-core/test/fixtures/demo-knowledge.json", import.meta.url), "utf8")));
let db: Db, store: Store, srv: AnswerServer, keyA: string, keyB: string;

/** Test double for the AI port: deterministic output + fixed token usage. */
const fakeAi: AiProvider = {
  name: "fake",
  intent: async ({ pack: p }) => ({
    result: { processId: p.processes[0]!.id, explanation: "Fake explanation.", confidence: "high" },
    usage: { model: "claude-haiku-5-5", inputTokens: 2000, outputTokens: 100 },
  }),
};

beforeAll(async () => {
  db = await connect("pglite:memory");
  await migrate(db);
  store = new Store(db);
  await store.tenants.create("tenant-a", "A");
  await store.tenants.create("tenant-b", "B");
  keyA = (await store.tenants.createApiKey("tenant-a")).key;
  keyB = (await store.tenants.createApiKey("tenant-b")).key;
  await store.knowledge.saveVersion("tenant-a", pack, "demo");
  srv = await startAnswerServer({ port: 4503, store, ai: fakeAi });
});
afterAll(async () => { await srv?.close(); await db?.close(); });

const post = (path: string, body: unknown, key?: string) =>
  fetch(`${srv.url}${path}`, { method: "POST", headers: key ? { authorization: `Bearer ${key}` } : {}, body: typeof body === "string" ? body : JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, body: await r.json() }));
const at = (p: string) => `${pack.origin}${p}`;

describe("answer server, database mode", () => {
  it("rejects requests without a valid API key", async () => {
    expect((await post("/api/ask", { question: "create account", pageUrl: at("/") })).status).toBe(401);
    expect((await post("/api/ask", { question: "create account", pageUrl: at("/") }, "adap_nope")).status).toBe(401);
  });

  it("answers and plans for the key's tenant, pinned to a knowledge version", async () => {
    const ask = await post("/api/ask", { question: "How do I create an account?", pageUrl: at("/") }, keyA);
    expect(ask.status).toBe(200);
    expect(ask.body.answeredBy).toBe("ai"); // fake provider used through the port
    const plan = await post("/api/plan", { processId: "create-account", pageUrl: at("/settings") }, keyA);
    expect(plan.status).toBe(200);
    expect(plan.body).toMatchObject({ appId: pack.appId, knowledgeVersion: 1 });
  });

  it("isolates tenants: tenant B can't see tenant A's application", async () => {
    const ask = await post("/api/ask", { question: "How do I create an account?", pageUrl: at("/") }, keyB);
    expect(ask.body.appId).toBeNull();
    expect((await post("/api/plan", { processId: "create-account", pageUrl: at("/") }, keyB)).status).toBe(404);
  });

  it("validates input", async () => {
    expect((await post("/api/ask", "{not json", keyA)).status).toBe(400);
    expect((await post("/api/ask", { question: "" }, keyA)).status).toBe(400);
    expect((await post("/api/plan", { processId: "no-such-process", pageUrl: at("/") }, keyA)).status).toBe(400);
    expect((await post("/api/ask", { question: "x".repeat(70_000) }, keyA)).status).toBe(413);
  });

  it("audits actions without storing the question text", async () => {
    const events = await store.audit.list("tenant-a");
    expect(events.map((e) => e.action)).toEqual(expect.arrayContaining(["ask", "plan"]));
    expect(JSON.stringify(events)).not.toContain("How do I create an account");
    expect(await store.audit.list("tenant-b")).toHaveLength(1); // B's own ask only
  });

  it("logs AI usage and cost per tenant", async () => {
    const s = await store.aiCalls.summary("tenant-a");
    expect(s.calls).toBeGreaterThan(0);
    expect(s.costUsd).toBeCloseTo(s.calls * ((2000 * 0.1 + 100 * 0.5) / 1e6), 9);
  });
});

describe("rate limiting", () => {
  it("returns 429 after the per-minute limit", async () => {
    process.env.ADAP_RATE_LIMIT_PER_MIN = "3";
    const limited = await startAnswerServer({ port: 4504, store, ai: null });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 4; i++) codes.push((await fetch(`${limited.url}/api/plan`, { method: "POST", headers: { authorization: `Bearer ${keyA}` }, body: JSON.stringify({ processId: "create-account", pageUrl: at("/") }) })).status);
      expect(codes).toEqual([200, 200, 200, 429]);
    } finally {
      delete process.env.ADAP_RATE_LIMIT_PER_MIN;
      await limited.close();
    }
  });
});

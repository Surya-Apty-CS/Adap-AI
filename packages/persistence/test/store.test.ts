/** Repositories against real Postgres SQL (PGlite in memory): same migrations as production. */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { KnowledgePack } from "@adap/shared";
import { connect, migrate, Store, type Db } from "../src/index.js";

const pack = KnowledgePack.parse(JSON.parse(readFileSync(new URL("../../guide-core/test/fixtures/demo-knowledge.json", import.meta.url), "utf8")));
let db: Db, store: Store;

beforeAll(async () => {
  db = await connect("pglite:memory");
  await migrate(db);
  store = new Store(db);
  await store.tenants.create("acme", "Acme");
  await store.tenants.create("other", "Other Co");
});
afterAll(() => db.close());

describe("migrations", () => {
  it("are applied once", async () => {
    expect(await migrate(db)).toEqual([]);
  });
});

describe("tenants and API keys", () => {
  it("authenticates by key and stores only a hash", async () => {
    const { id, key } = await store.tenants.createApiKey("acme", "extension");
    expect(key).toMatch(/^adap_/);
    expect((await store.tenants.byApiKey(key))?.id).toBe("acme");
    const stored = (await db.query<{ key_hash: string }>("SELECT key_hash FROM api_keys WHERE id = $1", [id])).rows[0]!;
    expect(stored.key_hash).not.toContain(key);
    await store.tenants.revokeApiKey("acme", id);
    expect(await store.tenants.byApiKey(key)).toBeNull();
    expect(await store.tenants.byApiKey("adap_wrong")).toBeNull();
  });
});

describe("versioned knowledge and workflows", () => {
  it("saves immutable versions and isolates tenants", async () => {
    const v1 = await store.knowledge.saveVersion("acme", pack, "demo", "test");
    expect(v1.version).toBe(1);
    expect(Object.values(v1.workflowVersions).every((v) => v === 1)).toBe(true);
    expect((await store.knowledge.latest("acme", pack.appId))?.pack.processes.length).toBe(pack.processes.length);
    expect(await store.knowledge.latest("other", pack.appId)).toBeNull(); // tenant isolation
    expect((await store.applications.list("acme"))[0]).toMatchObject({ id: pack.appId, origin: pack.origin, environment: "demo" });
  });

  it("bumps a workflow version only when its definition changes", async () => {
    const changed = structuredClone(pack);
    const target = changed.processes.find((p) => p.id === "create-account")!;
    target.steps[0]!.instruction = "Click **New Account** (updated).";
    const v2 = await store.knowledge.saveVersion("acme", changed, "demo", "test");
    expect(v2.version).toBe(2);
    expect(v2.workflowVersions["create-account"]).toBe(2);
    expect(v2.workflowVersions["create-opportunity"]).toBe(1); // unchanged
    // Old versions stay readable (executions pinned to v1 keep working).
    expect((await store.knowledge.get("acme", pack.appId, 1))?.pack.processes.find((p) => p.id === "create-account")!.steps[0]!.instruction).toBe(
      pack.processes.find((p) => p.id === "create-account")!.steps[0]!.instruction,
    );
    expect((await store.knowledge.latestAll("acme")).map((k) => k.version)).toEqual([2]);
  });
});

describe("executions, audit, AI cost", () => {
  it("creates and updates an execution scoped to its tenant", async () => {
    const e = await store.executions.create({
      tenantId: "acme", appId: pack.appId, workflowId: "create-account", workflowVersion: 2, knowledgeVersion: 2,
      mode: "guided", status: "running", progress: { completed: [] }, userRef: "u1",
    });
    await store.executions.update("acme", e.id, { status: "paused", progress: { completed: ["create-account-1"] } });
    const got = await store.executions.get("acme", e.id);
    expect(got).toMatchObject({ status: "paused", progress: { completed: ["create-account-1"] }, workflowVersion: 2 });
    expect(await store.executions.get("other", e.id)).toBeNull();
  });

  it("appends audit events and sums AI cost per tenant", async () => {
    await store.audit.append("acme", { actor: "u1", action: "guide.start", target: "create-account" });
    expect((await store.audit.list("acme"))[0]).toMatchObject({ action: "guide.start" });
    await store.aiCalls.append("acme", { operation: "intent", provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 1000, outputTokens: 100, costUsd: 0.00015, latencyMs: 900, ok: true });
    expect(await store.aiCalls.summary("acme")).toEqual({ calls: 1, costUsd: 0.00015 });
    expect(await store.aiCalls.summary("other")).toEqual({ calls: 0, costUsd: 0 });
  });
});

describe("deleting an application", () => {
  it("removes its knowledge, workflows and executions for one tenant only, and audits it", async () => {
    await store.knowledge.saveVersion("other", pack, "demo"); // same app under another tenant must survive
    const r = await store.applications.delete("acme", pack.appId, "test");
    expect(r).toEqual({ knowledgeVersions: 2, workflows: pack.processes.length, executions: 1 });
    expect(await store.knowledge.latest("acme", pack.appId)).toBeNull();
    expect(await store.workflows.list("acme", pack.appId)).toEqual([]);
    expect(await store.applications.list("acme")).toEqual([]);
    expect(await store.knowledge.latest("other", pack.appId)).not.toBeNull();
    expect((await store.audit.list("acme"))[0]).toMatchObject({ action: "application.delete", target: pack.appId });
    expect(await store.applications.delete("acme", pack.appId, "test")).toBeNull();
  });
});

describe("application configs (application information lives in the database)", () => {
  const cfg = {
    appId: "app_example", appName: "Example", baseUrl: "https://sandbox.example.com/app", environment: "sandbox", knownRoutes: ["/app"],
    content: { tips: [], rules: [], checklists: [], sources: [{ id: "s1", title: "Doc" }] },
  };
  it("validates, stores, registers the application and audits; per tenant", async () => {
    const saved = await store.appConfigs.set("acme", cfg, "test");
    expect(saved.maxPages).toBe(20); // schema defaults applied
    expect((await store.appConfigs.get("acme", "app_example"))?.content.sources[0]?.title).toBe("Doc");
    expect(await store.appConfigs.get("other", "app_example")).toBeNull(); // tenant isolation
    expect((await store.applications.list("acme")).find((a) => a.id === "app_example")?.origin).toBe("https://sandbox.example.com");
    expect((await store.appConfigs.list("acme")).map((r) => r.appId)).toContain("app_example");
    const audit = (await db.query<{ action: string }>("SELECT action FROM audit_log WHERE tenant_id = 'acme' AND target = 'app_example'")).rows;
    expect(audit.map((a) => a.action)).toContain("app-config.set");
  });
  it("rejects invalid configs", async () => {
    await expect(store.appConfigs.set("acme", { ...cfg, baseUrl: "not a url" }, "test")).rejects.toThrow();
  });
});

describe("stories", () => {
  const story = (say: string) => ({ appId: "app_example", processes: [{ id: "add-thing", title: "Add a thing", summary: "s", description: "d", startPage: "/things",
    steps: [{ id: "1", say, action: "click", target: { label: "New" } }], outcome: "o", confidence: "medium" }] });
  it("stores drafts, versions changes, serves only approved, per tenant", async () => {
    expect(await store.stories.put("acme", story("Click **New**."), "claude-session", "t")).toEqual({ created: 1, changed: 0, unchanged: 0 });
    expect((await store.stories.get("acme", "app_example", true)).processes).toHaveLength(0); // draft: not served
    expect(await store.stories.approve("acme", "app_example", "t")).toBe(1);
    expect((await store.stories.get("acme", "app_example", true)).processes[0]?.steps[0]?.say).toBe("Click **New**.");
    expect(await store.stories.put("acme", story("Click **New**."), "claude-session", "t")).toEqual({ created: 0, changed: 0, unchanged: 1 });
    await store.stories.put("acme", story("Click **New** at the top."), "claude-session", "t");
    const row = (await db.query<{ version: number; status: string }>("SELECT version, status FROM app_stories WHERE tenant_id = 'acme' AND id = 'add-thing'")).rows[0]!;
    expect(row).toMatchObject({ version: 2, status: "draft" }); // a change needs approval again
    expect((await store.stories.get("other", "app_example")).processes).toHaveLength(0);
  });
});

describe("element labels (assigned by review)", () => {
  it("upserts per element, lists them, and rejects values that are not captions", async () => {
    expect(await store.elementLabels.put("acme", "app_example", [{ elementId: "el_abc1", label: "Start Date", pageTemplate: "/new", note: "caption left of the field" }], "claude-session", "t")).toBe(1);
    await store.elementLabels.put("acme", "app_example", [{ elementId: "el_abc1", label: "Contract Start Date" }], "human", "t");
    expect(await store.elementLabels.list("acme", "app_example")).toEqual([{ elementId: "el_abc1", pageTemplate: "", label: "Contract Start Date", note: "", source: "human" }]);
    expect(await store.elementLabels.list("other", "app_example")).toEqual([]); // tenant isolation
    await expect(store.elementLabels.put("acme", "app_example", [{ elementId: "el_abc2", label: "x".repeat(61) }], "human", "t")).rejects.toThrow(/at most 60/);
    await expect(store.elementLabels.put("acme", "app_example", [{ elementId: "not-an-id", label: "A" }], "human", "t")).rejects.toThrow();
  });
});

describe("discovery runs", () => {
  const app = { id: "app_sf", name: "SF", baseUrl: "https://sf.example.com", environment: "sandbox" as const, discoveredAt: "2026-12-01T00:00:00Z", pageIds: [] };
  const empty = { pages: [], processes: [], unknowns: [], assumptions: [] };
  const story = { appId: "app_sf", generatedAt: "2026-12-01T00:00:00Z", baseline: empty, baselineGenerator: { name: "t", limitations: [] }, aiSuggestions: null, aiGenerator: null };
  const report = { ok: true, checkedAt: "2026-12-01T00:00:00Z", issues: [], rejectedItems: [], unsupportedStepIds: [] };
  const run = (runId: string) => ({ runId, application: app, pages: [], elements: [], selectors: [], interactions: [], observations: [] });

  it("keeps runs per tenant; the newest is latest", async () => {
    await store.discoveryRuns.save("acme", { run: run("r1"), story, report });
    await new Promise((r) => setTimeout(r, 5));
    await store.discoveryRuns.save("acme", { run: run("r2"), story, report });
    expect((await store.discoveryRuns.latest("acme", "app_sf"))?.run.runId).toBe("r2");
    expect((await store.discoveryRuns.list("acme", "app_sf")).map((r) => r.runId)).toEqual(["r2", "r1"]);
    expect(await store.discoveryRuns.latest("other", "app_sf")).toBeNull();
  });

  it("validates what it stores", async () => {
    await expect(store.discoveryRuns.save("acme", { run: { ...run("bad"), application: { ...app, id: "SF" } }, story, report })).rejects.toThrow();
  });
});

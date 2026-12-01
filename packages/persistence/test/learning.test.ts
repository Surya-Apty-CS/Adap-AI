/** Learning store: the same rules in Postgres (embedded) and in memory. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, MemoryLearning, migrate, Store, statsFromRows, type Db, type LearningRepo } from "../src/index.js";

const SEL = [{ strategy: "test-id" as const, value: "[data-testid=save]", shadowHostPath: [] }];
let db: Db;
const repos: Record<string, () => LearningRepo> = {};

beforeAll(async () => {
  db = await connect("pglite:memory");
  await migrate(db);
  const store = new Store(db);
  await store.tenants.create("t1", "T1");
  await store.tenants.create("t2", "T2");
  repos.postgres = () => store.learning;
  repos.memory = () => new MemoryLearning();
});
afterAll(async () => { await db?.close(); });

const proposed = (r: LearningRepo, stepId = "s1", pickKey = "button|save", stepSig = "sig1") =>
  r.recordHeal("t1", { appId: "app", processId: "p", stepId, stepSig, pageTemplate: "/x", decidedBy: "ai", pickKey, confidence: 0.8, candidates: 3, details: {} });
const verdict = (r: LearningRepo, healId: string, outcome: "confirmed" | "rejected", key = "button|save", stepId = "s1") =>
  r.outcome("t1", { healId, appId: "app", processId: "p", stepId, outcome, key, role: "button", name: "Save", selectors: outcome === "confirmed" ? SEL : [] });

for (const kind of ["memory", "postgres"]) {
  describe(`learning (${kind})`, () => {
    const step = `step-${kind}`;
    it("a confirmed heal becomes the step's fix; the same element confirmed again counts a hit", async () => {
      const r = repos[kind]!();
      expect(await verdict(r, await proposed(r, step), "confirmed", "button|save", step)).toBe(true);
      expect(await verdict(r, await proposed(r, step), "confirmed", "button|save", step)).toBe(true);
      const h = await r.heal("t1", "app", step);
      expect(h).toMatchObject({ key: "button|save", hits: 2, misses: 0, status: "active", selectors: SEL, decidedBy: "ai" });
      expect((await r.heals("t1", "app")).map((x) => x.stepId)).toContain(step);
      expect(await r.heals("t2", "app")).toEqual([]); // tenant-scoped
    });

    it("a verdict counts once, only for a known heal of that step", async () => {
      const r = repos[kind]!();
      const id = await proposed(r, `${step}-once`);
      expect(await verdict(r, id, "confirmed", "button|save", `${step}-once`)).toBe(true);
      expect(await verdict(r, id, "rejected", "button|save", `${step}-once`)).toBe(false);
      expect(await verdict(r, "heal_unknown", "confirmed", "button|save", `${step}-once`)).toBe(false);
      expect(await verdict(r, await proposed(r, `${step}-once`), "confirmed", "button|save", "another-step")).toBe(false);
    });

    it("rejections are remembered as wrong picks and retire a fix once misses outnumber hits", async () => {
      const r = repos[kind]!();
      const s = `${step}-wrong`;
      await verdict(r, await proposed(r, s), "confirmed", "button|save", s);
      await verdict(r, await proposed(r, s), "rejected", "button|save", s);
      expect((await r.heal("t1", "app", s))!.status).toBe("active"); // 1 hit, 1 miss
      await verdict(r, await proposed(r, s, "link|save draft"), "rejected", "link|save draft", s);
      expect([...(await r.wrongKeys("t1", "app", s, "sig1")).keys()]).toEqual(["link|save draft"]); // save: 1 good, 1 bad
      expect((await r.wrongKeys("t1", "app", s, "other-step")).size).toBe(0); // another step that now has this id
      await r.stale("t1", "app", s);
      expect((await r.heal("t1", "app", s))!.status).toBe("retired");
      expect((await r.heals("t1", "app")).some((x) => x.stepId === s)).toBe(false);
    });

    it("a verdict for another element than the server's pick is refused", async () => {
      const r = repos[kind]!();
      const s = `${step}-mismatch`;
      expect(await verdict(r, await proposed(r, s, "button|save"), "confirmed", "button|delete", s)).toBe(false);
      expect(await verdict(r, await proposed(r, s, ""), "confirmed", "button|save", s)).toBe(false); // no pick, no verdict
      expect(await r.heal("t1", "app", s)).toBeNull();
    });

    it("a fix carries the step's signature; a confirmed pick for a changed step replaces it", async () => {
      const r = repos[kind]!();
      const s = `${step}-sig`;
      await verdict(r, await proposed(r, s, "button|save", "old"), "confirmed", "button|save", s);
      expect((await r.heal("t1", "app", s))!.stepSig).toBe("old");
      await verdict(r, await proposed(r, s, "button|save", "new"), "confirmed", "button|save", s);
      expect(await r.heal("t1", "app", s)).toMatchObject({ stepSig: "new", hits: 1 });
    });

    it("a different element confirmed replaces the fix", async () => {
      const r = repos[kind]!();
      const s = `${step}-replace`;
      await verdict(r, await proposed(r, s), "confirmed", "button|save", s);
      await verdict(r, await proposed(r, s, "button|submit"), "confirmed", "button|submit", s);
      expect(await r.heal("t1", "app", s)).toMatchObject({ key: "button|submit", hits: 1, misses: 0 });
    });

    it("step events add up per step and per element, and become importance and other ways", async () => {
      const r = repos[kind]!();
      const proc = `proc-${kind}`;
      const ev = (kind: "shown" | "completed" | "skipped" | "manual-done" | "other-way" | "not-found", stepId: string, key?: string, ms?: number) =>
        ({ processId: proc, stepId, kind, ...(key ? { key, role: key.split("|")[0], name: key.split("|")[1] } : {}), ...(ms ? { ms } : {}) });
      await r.addEvents("t1", "app", [
        ev("shown", "a"), ev("completed", "a", "button|save", 4000), ev("shown", "a"), ev("completed", "a", "button|save", 2000),
        ev("shown", "a"), ev("manual-done", "a", undefined, 3000), ev("other-way", "a", "menuitem|save and close"),
        ev("shown", "b"), ev("skipped", "b"), ev("shown", "b"), ev("skipped", "b"), ev("shown", "b"), ev("not-found", "b"),
      ]);
      const stats = statsFromRows(await r.scores("t1", "app", proc));
      expect(stats.get("a")).toMatchObject({ shown: 3, importance: 0.8, completionRate: 1, skipRate: 0, seconds: 3 });
      expect(stats.get("a")!.alternates).toEqual([{ key: "menuitem|save and close", role: "menuitem", name: "save and close", weight: 0.25 }]);
      expect(stats.get("b")).toMatchObject({ shown: 3, importance: 0.25, skipRate: 0.67, notFoundRate: 0.33, alternates: [] });
      expect(await r.scores("t2", "app", proc)).toEqual([]);
    });
  });
}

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

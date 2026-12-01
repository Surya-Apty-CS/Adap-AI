/** An app's knowledge is served only on that app's own sites (never picked by app ID alone). */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { KnowledgePack } from "@adap/shared";
import { packFor, type KnowledgeSource } from "../src/knowledge-source.js";

const base = KnowledgePack.parse(JSON.parse(readFileSync(new URL("../../../packages/guide-core/test/fixtures/demo-knowledge.json", import.meta.url), "utf8")));
const a = { ...base, appId: "app_a", origin: "https://crm.app-a.example" };
const b = { ...base, appId: "app_b", origin: "https://cloud.app-b.example" };
const src: KnowledgeSource = { kind: "database", all: async () => [{ pack: a, version: 1 }, { pack: b, version: 2 }] };

describe("packFor", () => {
  it("picks each app's knowledge on its own site only", async () => {
    expect((await packFor(src, "t", "https://crm.app-a.example/lightning/page/home"))?.pack.appId).toBe("app_a");
    expect((await packFor(src, "t", "https://cloud.app-b.example/app/contacts"))?.pack.appId).toBe("app_b");
    expect(await packFor(src, "t", "https://elsewhere.example/")).toBeNull();
    expect(await packFor(src, "t", undefined, "app_a")).toBeNull();
  });

  it("never serves one app's knowledge on the other's site, even when asked by app ID", async () => {
    expect(await packFor(src, "t", "https://cloud.app-b.example/app", "app_a")).toBeNull();
    expect(await packFor(src, "t", "https://crm.app-a.example/x", "app_b")).toBeNull();
    expect(await packFor(src, "t", "https://elsewhere.example/", "app_a")).toBeNull();
  });
});

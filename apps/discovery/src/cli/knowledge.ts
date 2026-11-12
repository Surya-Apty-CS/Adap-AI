/**
 * pnpm knowledge [--tenant <id> --app <appId>] [--content-only]     (no --app: the built-in demo)
 * Rebuilds output/<app>/latest/knowledge.json from the latest run + the current catalog/content,
 * without re-crawling. --content-only builds from the document-sourced content alone (no run needed).
 * With DATABASE_URL set and --tenant given, the pack is also saved as a new version for that tenant.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ApplicationStory, DiscoveryRun, type KnowledgePack } from "@adap/shared";
import { demoConfig, resolveConfig } from "../config-source.js";
import { buildContentPack, buildKnowledge } from "../knowledge.js";

const args = process.argv.slice(2);
const opt = (n: string) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : undefined);
const resolved = await resolveConfig(args);
const out = resolve("output");
const J = (dir: string, f: string) => JSON.parse(readFileSync(join(dir, `${f}.json`), "utf8"));
let k: KnowledgePack;
let config = resolved.config ?? demoConfig("http://localhost:4310");
const dir = join(out, config.appId, "latest");
if (args.includes("--content-only")) {
  k = buildContentPack(config);
} else {
  const app = J(dir, "application");
  if (resolved.isDemo) config = demoConfig(app.baseUrl);
  const run = DiscoveryRun.parse({
    runId: app.runId, application: { id: app.id, name: app.name, baseUrl: app.baseUrl, environment: app.environment, discoveredAt: app.discoveredAt, pageIds: app.pageIds },
    pages: J(dir, "pages"), elements: J(dir, "elements"), selectors: J(dir, "selectors"), interactions: J(dir, "interactions"), observations: J(dir, "observations"),
  });
  // Reviewed labels (database) apply to rebuilds too, so a rebuild never drops them.
  if (!resolved.isDemo && resolved.tenant) {
    const { applyLabels, loadLabels } = await import("../labels.js");
    const n = applyLabels(run.elements, await loadLabels(resolved.tenant, config.appId));
    if (n) console.log(`${n} reviewed label(s) applied`);
  }
  k = buildKnowledge(run, ApplicationStory.parse(J(dir, "story")), config);
}
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "knowledge.json"), JSON.stringify(k, null, 2));
console.log(`Wrote ${join(dir, "knowledge.json")}: ${k.processes.length} processes, ${k.checklists.length} checklists, ${k.tips.length} tips, ${k.rules.length} rules, ${k.nav.length} nav edges, ${k.glossary.length} glossary terms`);

const tenant = resolved.tenant ?? opt("tenant");
if (tenant && process.env.DATABASE_URL) {
  const { connect, migrate, Store } = await import("@adap/persistence");
  const db = await connect(process.env.DATABASE_URL);
  try {
    await migrate(db);
    const store = new Store(db);
    if (!(await store.tenants.get(tenant))) throw new Error(`No tenant "${tenant}". Create it: pnpm db create-tenant ${tenant} "<name>"`);
    const r = await store.knowledge.saveVersion(tenant, k, config.environment, args.includes("--content-only") ? "content-only" : "knowledge-cli");
    console.log(`Saved to database: tenant "${tenant}", ${k.appId} version ${r.version}.`);
  } finally {
    await db.close();
  }
}

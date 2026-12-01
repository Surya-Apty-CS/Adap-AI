/**
 * pnpm knowledge [--tenant <id> --app <appId>] [--content-only]     (no --app: the built-in demo)
 * Rebuilds the knowledge pack from the latest run + the current catalog/content, without re-crawling.
 * --content-only builds from the document-sourced content alone (no run needed).
 * Tenant apps: the run is read from the database and the pack is saved there (with its run, and as a new
 * knowledge version); no files. The demo: output/<app>/latest/knowledge.json (and a version for --tenant, if a database is set).
 */
import { resolve } from "node:path";
import type { KnowledgePack } from "@adap/shared";
import { demoConfig, resolveConfig } from "../config-source.js";
import { buildContentPack, buildKnowledge } from "../knowledge.js";
import { latestDiscovery, saveRunKnowledge, type RunPlace } from "../store.js";

const args = process.argv.slice(2);
const opt = (n: string) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : undefined);
const resolved = await resolveConfig(args);
let config = resolved.config ?? demoConfig("http://localhost:4310");
const place: RunPlace = resolved.isDemo ? { outDir: resolve("output") } : { tenant: resolved.tenant! };
let k: KnowledgePack;
let runId: string | null = null;
if (args.includes("--content-only")) {
  k = buildContentPack(config);
} else {
  const latest = await latestDiscovery(place, config.appId);
  if (!latest) throw new Error(`No discovery run of ${config.appId}${resolved.isDemo ? "" : ` for tenant "${resolved.tenant}"`}. Run pnpm discover first.`);
  if (!latest.story) throw new Error(`The latest run of ${config.appId} has no story.`);
  const run = latest.run;
  runId = run.runId;
  if (resolved.isDemo) config = demoConfig(run.application.baseUrl);
  // Reviewed labels (database) apply to rebuilds too, so a rebuild never drops them.
  if (!resolved.isDemo && resolved.tenant) {
    const { applyLabels, loadLabels } = await import("../labels.js");
    const n = applyLabels(run.elements, await loadLabels(resolved.tenant, config.appId));
    if (n) console.log(`${n} reviewed label(s) applied`);
  }
  k = buildKnowledge(run, latest.story, config);
}
const summary = `${k.processes.length} processes, ${k.checklists.length} checklists, ${k.tips.length} tips, ${k.rules.length} rules, ${k.nav.length} nav edges, ${k.glossary.length} glossary terms`;
if (runId || resolved.isDemo) console.log(`Wrote ${await saveRunKnowledge(place, config.appId, runId ?? k.runId, k)}: ${summary}`);
else console.log(`Built: ${summary}`);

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

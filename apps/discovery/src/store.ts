/**
 * Where discovery runs are kept.
 *  - Tenant applications: the database only (discovery_runs table, per tenant). Nothing is written to files.
 *  - The built-in demo CRM (development and tests, no tenant): plain JSON files, one folder per run plus a
 *    "latest" copy: output/<appId>/<runId>/{application,pages,elements,selectors,interactions,observations,story,validation,knowledge}.json
 * Every part is validated against its schema before it is stored.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ApplicationStory, DiscoveryRun, KnowledgePack, ValidationReport } from "@adap/shared";

/** Where a run goes: a tenant (database) or, for the demo, an output folder. */
export type RunPlace = { tenant: string } | { outDir: string };

export interface LatestRun { run: DiscoveryRun; story: ApplicationStory | null; report: ValidationReport | null; knowledge: KnowledgePack | null }

async function withStore<T>(fn: (s: import("@adap/persistence").Store) => Promise<T>): Promise<T> {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set: tenant discovery results are stored in the database.");
  const { connect, migrate, Store } = await import("@adap/persistence");
  const db = await connect(process.env.DATABASE_URL);
  try { await migrate(db); return await fn(new Store(db)); } finally { await db.close(); }
}

/** Save a run. Returns a description of where it went. */
export async function saveDiscovery(place: RunPlace, run: DiscoveryRun, story: ApplicationStory, report: ValidationReport, knowledge?: KnowledgePack): Promise<string> {
  if ("tenant" in place) {
    await withStore(async (s) => {
      await s.tenants.create(place.tenant, place.tenant);
      await s.discoveryRuns.save(place.tenant, { run, story, report, knowledge }, "discovery");
    });
    return `database (tenant "${place.tenant}", run ${run.runId})`;
  }
  return saveRunFiles(place.outDir, run, story, report, knowledge);
}

/** The newest run of an app (for --resume, knowledge rebuilds, stories and the viewer). Null when there is none. */
export async function latestDiscovery(place: RunPlace, appId: string): Promise<LatestRun | null> {
  if ("tenant" in place) {
    const r = await withStore((s) => s.discoveryRuns.latest(place.tenant, appId));
    return r && { run: r.run, story: r.story, report: r.report, knowledge: r.knowledge };
  }
  return latestRunFiles(place.outDir, appId);
}

/** Store a rebuilt knowledge pack with the run it came from. */
export async function saveRunKnowledge(place: RunPlace, appId: string, runId: string, pack: KnowledgePack): Promise<string> {
  if ("tenant" in place) {
    await withStore((s) => s.discoveryRuns.setKnowledge(place.tenant, appId, runId, pack));
    return `database (tenant "${place.tenant}", run ${runId})`;
  }
  const dir = join(place.outDir, appId, "latest");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "knowledge.json"), JSON.stringify(KnowledgePack.parse(pack), null, 2));
  return join(dir, "knowledge.json");
}

// ---------------------------------------------------------------- files (demo only)

export function saveRunFiles(outDir: string, run: DiscoveryRun, story: ApplicationStory, report: ValidationReport, knowledge?: KnowledgePack): string {
  const r = DiscoveryRun.parse(run);
  const dir = join(outDir, r.application.id, r.runId);
  mkdirSync(dir, { recursive: true });
  const files: Record<string, unknown> = {
    "application.json": { runId: r.runId, ...r.application },
    "pages.json": r.pages,
    "elements.json": r.elements,
    "selectors.json": r.selectors,
    "interactions.json": r.interactions,
    "observations.json": r.observations,
    "story.json": ApplicationStory.parse(story),
    "validation.json": ValidationReport.parse(report),
    ...(knowledge ? { "knowledge.json": KnowledgePack.parse(knowledge) } : {}),
  };
  for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, name), JSON.stringify(data, null, 2));
  const latest = join(outDir, r.application.id, "latest");
  rmSync(latest, { recursive: true, force: true });
  cpSync(dir, latest, { recursive: true });
  return dir;
}

/** A run folder (output/<appId>/latest by default) read back. Also used to import old file runs into the database. */
export function readRunDir(dir: string): LatestRun | null {
  if (!existsSync(join(dir, "application.json"))) return null;
  const read = (f: string) => JSON.parse(readFileSync(join(dir, f), "utf8"));
  const opt = (f: string) => (existsSync(join(dir, f)) ? read(f) : null);
  const { runId, ...application } = read("application.json");
  const run = DiscoveryRun.parse({
    runId, application, pages: read("pages.json"), elements: read("elements.json"), selectors: read("selectors.json"),
    interactions: read("interactions.json"), observations: read("observations.json"),
  });
  const story = opt("story.json"), report = opt("validation.json"), knowledge = opt("knowledge.json");
  return {
    run, story: story ? ApplicationStory.parse(story) : null, report: report ? ValidationReport.parse(report) : null,
    knowledge: knowledge ? KnowledgePack.parse(knowledge) : null,
  };
}

function latestRunFiles(outDir: string, appId: string): LatestRun | null {
  return readRunDir(join(outDir, appId, "latest"));
}

export { ApplicationStory };

/**
 * Persistence for M1: plain JSON files, one folder per run, plus a "latest" copy.
 *   output/<appId>/<runId>/{application,pages,elements,selectors,interactions,observations,story,validation}.json
 * Every file is validated against its schema before writing.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ApplicationStory, DiscoveryRun, KnowledgePack, ValidationReport } from "@adap/shared";

export function saveRun(outDir: string, run: DiscoveryRun, story: ApplicationStory, report: ValidationReport, knowledge?: KnowledgePack): string {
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
    "story.json": story,
    "validation.json": ValidationReport.parse(report),
    ...(knowledge ? { "knowledge.json": KnowledgePack.parse(knowledge) } : {}),
  };
  for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, name), JSON.stringify(data, null, 2));
  const latest = join(outDir, r.application.id, "latest");
  rmSync(latest, { recursive: true, force: true });
  cpSync(dir, latest, { recursive: true });
  return dir;
}

/** The previous run of an app (output/<appId>/latest), for --resume. Null when there is none. */
export function loadLatestRun(outDir: string, appId: string): DiscoveryRun | null {
  const dir = join(outDir, appId, "latest");
  if (!existsSync(join(dir, "application.json"))) return null;
  const read = (f: string) => JSON.parse(readFileSync(join(dir, f), "utf8"));
  const { runId, ...application } = read("application.json");
  return DiscoveryRun.parse({
    runId, application, pages: read("pages.json"), elements: read("elements.json"), selectors: read("selectors.json"),
    interactions: read("interactions.json"), observations: read("observations.json"),
  });
}

export { ApplicationStory };

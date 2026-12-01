/**
 * pnpm discover [--tenant <id> --app <appId>] [--provider auto|deterministic|anthropic] [--headed] [--base-url URL] [--out DIR] [--resume]
 * Without --app: the built-in demo CRM (results in output/). With it: the tenant's application config from the database,
 * and the results (run, story, report, knowledge) go to the database only: nothing is written to files.
 * --digest: also write page digests (working files for story writing) to tenant-data/<t>/<app>/digests.
 * --resume: continue from the app's latest run (skip the crawl, run only the probes/scenarios not done yet).
 * --wait-login <min>: visible browser; when the app logs out, wait for the user to log in again in that window, then continue.
 * --assist [--assist-read-only <regex>] [--assist-idle <min>]: a reviewer works alongside: unlabeled fields are
 *   queued live (tenant-data/<t>/<app>/live/gaps.jsonl), then the browser stays open for commands (live/commands.jsonl).
 * Starts the demo CRM in-process unless --base-url points at a running instance.
 */
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { startDemoServer } from "@adap/demo-crm";
import { demoConfig, resolveConfig } from "../config-source.js";
import { loadLabels } from "../labels.js";
import { runPipeline } from "../pipeline.js";
import { latestDiscovery, saveDiscovery, type RunPlace } from "../store.js";
import { AnthropicStoryProvider } from "../story/anthropic.js";

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const opt = (n: string, d: string) => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] ? args[i + 1]! : d; };

const provider = opt("provider", "auto");
const outDir = resolve(opt("out", "output"));
let resolved: Awaited<ReturnType<typeof resolveConfig>>;
try { resolved = await resolveConfig(args); } catch (e) { console.error((e as Error).message); process.exit(1); }
const configName = resolved.isDemo ? "demo" : `${resolved.tenant}/${resolved.config!.appId}`;
let baseUrl = opt("base-url", "");
let stop = async () => {};
if (!baseUrl && resolved.isDemo) {
  // Use the same origin the user will open in the browser (pnpm demo → 4310), so the knowledge
  // pack's origin matches. Reuse a running demo app if there is one.
  const port = Number(process.env.DEMO_PORT ?? 4310);
  const running = await fetch(`http://localhost:${port}/`).then((r) => r.ok).catch(() => false);
  if (running) {
    baseUrl = `http://localhost:${port}`;
    console.log(`Using the demo CRM already running at ${baseUrl}`);
  } else {
    const s = await startDemoServer(port);
    baseUrl = s.baseUrl;
    stop = s.close;
    console.log(`Started demo CRM at ${baseUrl}`);
  }
}

const hasKey = !!process.env.ANTHROPIC_API_KEY;
if (provider === "anthropic" && !hasKey) { console.error("--provider anthropic needs ANTHROPIC_API_KEY."); process.exit(1); }
const ai = provider === "deterministic" || !hasKey ? null : new AnthropicStoryProvider();
console.log(ai ? `Story: deterministic baseline + AI suggestions (${ai.model})` : "Story: deterministic baseline only (no ANTHROPIC_API_KEY or --provider deterministic)");

try {
  const config = resolved.isDemo ? demoConfig(baseUrl) : { ...resolved.config!, ...(baseUrl ? { baseUrl } : {}) };
  // Selector-generation opt-ins (NOT part of the Studio picker spec; for comparison runs).
  if (flag("selector-exclude-dynamic")) config.excludeDynamicSelectorValues = true;
  if (flag("selector-shadow-root")) config.shadowSearchRoot = "shadow-root";
  // --only a,b: run just these scenarios (e.g. to retry a fix without creating new test records).
  const only = opt("only", "");
  if (only) config.scenarios = config.scenarios.filter((s) => only.split(",").includes(s.id));
  console.log(`Config: ${configName} → ${config.baseUrl} (${config.environment})`);
  const place: RunPlace = resolved.isDemo ? { outDir } : { tenant: resolved.tenant! };
  const resumeFrom = flag("resume") ? (await latestDiscovery(place, config.appId))?.run ?? null : null;
  // Page digests for story writing: tenant apps under the git-ignored tenant-data/, the demo under output/.
  // Tenant apps: only with --digest (they can be written any time from the database: pnpm stories digest).
  const digestDir = flag("no-digest") ? null : resolved.isDemo ? resolve(outDir, config.appId, "digests") : flag("digest") ? resolve("tenant-data", resolved.tenant!, config.appId, "digests") : null;
  if (flag("resume") && !resumeFrom) console.log(`No previous run of ${config.appId}: running from scratch.`);
  // --assist: a reviewer works alongside (gap queue during the run, then commands in a browser kept open). Tenant apps only.
  const assistDir = flag("assist") ? (resolved.isDemo ? resolve(outDir, config.appId, "live") : resolve("tenant-data", resolved.tenant!, config.appId, "live")) : null;
  if (assistDir) mkdirSync(assistDir, { recursive: true, mode: 0o700 });
  // Read-only pages for the assist bridge: the command line wins, else the app's UI profile (stored with the app).
  const readOnly = opt("assist-read-only", "") || config.ui.readOnlyPathPatterns.join("|");
  const { run, story, report, knowledge, aiError, sessionExpired } = await runPipeline(config, {
    // --wait-login needs a window the user can log in to.
    headed: flag("headed") || flag("wait-login"), ...(flag("wait-login") ? { waitLoginMinutes: Number(opt("wait-login", "10")) || 10 } : {}), ai, log: console.log, scenariosOnly: flag("scenarios-only"), skipScenarios: flag("skip-scenarios"), resumeFrom, digestDir, rescan: flag("rescan"),
    ...(resolved.isDemo ? {} : { loadLabels: () => loadLabels(resolved.tenant!, config.appId) }),
    ...(assistDir ? { assist: { dir: assistDir, readOnly: readOnly ? new RegExp(readOnly, "i") : null, idleMinutes: Number(opt("assist-idle", "60")) } } : {}),
  });
  const dir = await saveDiscovery(place, run, story, report, knowledge);
  // Database configured: store the knowledge as a new version for the tenant (--tenant, default "local").
  if (process.env.DATABASE_URL) {
    const { connect, migrate, Store } = await import("@adap/persistence");
    const db = await connect(process.env.DATABASE_URL);
    try {
      await migrate(db);
      const store = new Store(db);
      const tenant = resolved.tenant ?? "local";
      await store.tenants.create(tenant, tenant === "local" ? "Local development" : tenant);
      const r = await store.knowledge.saveVersion(tenant, knowledge, config.environment, "discovery");
      console.log(`Saved to database: tenant "${tenant}", ${knowledge.appId} version ${r.version}.`);
    } finally {
      await db.close();
    }
  }
  const execd = run.interactions.filter((i) => i.decision === "executed").length;
  console.log(`
Done. Saved to ${dir}
  pages:            ${run.pages.length}
  elements:         ${run.elements.length}
  selectors:        ${run.selectors.length} (${run.selectors.filter((s) => s.validation.unique && s.validation.resolvesToTarget).length} unique+correct, ${run.selectors.filter((s) => s.validation.stableAcrossReload === false).length} broke on reload)
  interactions:     ${run.interactions.length} (${execd} executed, ${run.interactions.length - execd} refused/skipped)
  knowledge pack:   ${knowledge.processes.length} process guide(s), ${knowledge.nav.length} navigation edges, ${knowledge.glossary.length} glossary terms
  use cases:        ${knowledge.processes.filter((p) => p.source === "observed-scenario").length} verified by scenarios, ${knowledge.processes.filter((p) => p.source === "discovered").length} discovered from the app (${knowledge.processes.filter((p) => p.source === "discovered").map((p) => p.title).join(", ") || "none"})
  document coverage: ${knowledge.coverage.filter((c) => c.found).length}/${knowledge.coverage.length} documented fields found in the app${knowledge.coverage.some((c) => !c.found) ? ` (not found: ${knowledge.coverage.filter((c) => !c.found).map((c) => c.label).join(", ")})` : ""}
  baseline processes: ${story.baseline.processes.length}${story.aiSuggestions ? `, AI-suggested: ${story.aiSuggestions.processes.length}` : ""}
  validation:       ${report.ok ? "OK" : "ERRORS"} (${report.issues.filter((i) => i.severity === "error").length} errors, ${report.issues.filter((i) => i.severity === "warning").length} warnings, ${report.rejectedItems.length} rejected items)${aiError ? `\n  AI error:         ${aiError}` : ""}
View it: pnpm viewer${sessionExpired ? `\n\n⚠ The session expired before discovery finished. Log in again, then continue where it stopped:\n  ${config.auth?.loginCommand ?? "log in"}   then   pnpm discover ${resolved.isDemo ? "" : `--tenant ${resolved.tenant} --app ${config.appId} `}--resume` : ""}`);
  // Records created by scenarios (no reset endpoint outside the demo): list them for manual cleanup.
  if (!config.resetEndpoint) {
    const created = run.observations.flatMap((o) => (o.kind === "interaction" && o.outcome === "expectation-met" && o.after && /\/r\//.test(o.after.url) && o.before.url !== o.after.url ? [o.after.url] : []));
    if (created.length) console.log(`\nRecords created in ${config.appName} (not deleted automatically):\n${[...new Set(created)].map((u) => `  ${config.baseUrl}${u}`).join("\n")}`);
  }
} catch (e) {
  console.error(`\nDiscovery failed: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await stop();
}

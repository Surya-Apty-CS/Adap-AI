/** The whole Milestone 1 pipeline as one function (used by the CLI and the e2e test). */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDigest, globalControls, pageDigest, type DigestSource } from "./digest.js";
import { chromium, type Page } from "playwright";
import type { ApplicationStory, DiscoveryRun, ValidationReport } from "@adap/shared";
import type { DiscoveryConfig } from "./config.js";
import { prepareContext } from "./browser.js";
import { discoverPages } from "./discover.js";
import { runSafeProbes, runScenarios, snapshot } from "./observe.js";
import { applyLabels } from "./labels.js";
import { AssistBridge } from "./assist.js";
import { RunState } from "./state.js";
import { BASELINE_LIMITATIONS, generateBaseline } from "./story/deterministic.js";
import type { AiStoryProvider, StoryInput } from "./story/provider.js";
import { validateStory } from "./validate.js";
import { buildKnowledge } from "./knowledge.js";
import type { KnowledgePack } from "@adap/shared";

export interface PipelineResult { run: DiscoveryRun; story: ApplicationStory; report: ValidationReport; knowledge: KnowledgePack; aiError?: string; sessionExpired: boolean }

export async function runPipeline(
  config: DiscoveryConfig,
  opts: { headed?: boolean; ai?: AiStoryProvider | null; log?: (s: string) => void; scenariosOnly?: boolean; skipScenarios?: boolean; resumeFrom?: DiscoveryRun | null;
    /** Reviewed labels (element ID → label), loaded when the run ends. */
    loadLabels?: () => Promise<Map<string, string>>;
    /** Assist bridge: live gap queue during the run, then the browser stays open for a reviewer's commands (see assist.ts). */
    assist?: { dir: string; readOnly?: RegExp | null; idleMinutes?: number };
    /** --resume --rescan: re-read every known page with the current scanner (new label search, options) before probing. */
    rescan?: boolean;
    /** --wait-login <min>: when the app logs out mid-run, wait this long for the user to log in again in the (visible) browser. */
    waitLoginMinutes?: number;
    /** Write a readable digest per page here while discovery runs (for whoever writes the stories). */
    digestDir?: string | null } = {},
): Promise<PipelineResult> {
  const log = opts.log ?? (() => {});
  const state = new RunState(config);
  const live = (): DigestSource => ({ pages: [...state.pages.values()], elements: state.elements, interactions: state.interactions, observations: state.observations });
  if (opts.digestDir) {
    mkdirSync(opts.digestDir, { recursive: true, mode: 0o700 });
    const dir = opts.digestDir;
    state.onPageUpdated = (pageId) => {
      const pg = state.pages.get(pageId);
      if (!pg?.urlTemplate.startsWith("/") || state.isLoginUrl(new URL(pg.urlTemplate, config.baseUrl).href)) return;
      const f = `${pg.urlTemplate.replace(/^\//, "").replace(/[{}]/g, "").replace(/[^a-z0-9]+/gi, "_") || "root"}.md`;
      try { writeFileSync(join(dir, f), pageDigest(live(), pageId, { global: globalControls(live()) })); } catch { /* a digest must never break discovery */ }
    };
  }
  if (opts.resumeFrom) {
    state.seed(opts.resumeFrom);
    state.resumedFrom = opts.resumeFrom.runId;
    log(`Resuming from run ${opts.resumeFrom.runId}: ${state.pages.size} pages, ${state.interactions.filter((i) => i.decision === "executed").length} probes already done`);
  }
  const bridge = opts.assist ? new AssistBridge(state, opts.assist.dir, log, opts.assist.readOnly ?? null, opts.assist.idleMinutes) : null;
  const browser = await chromium.launch({ headless: !opts.headed });
  try {
    let storageState: string | undefined;
    if (config.auth) {
      if (!existsSync(config.auth.storageStatePath)) throw new Error(`No saved login session at ${config.auth.storageStatePath}. Run \`${config.auth.loginCommand}\` first.`);
      storageState = config.auth.storageStatePath;
    }
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, ...(storageState ? { storageState } : {}) });
    await prepareContext(ctx);
    // Restore sessionStorage saved at login (some apps keep their login token there), before page scripts run.
    const sessionFile = config.auth?.storageStatePath.replace(/\.json$/, ".session.json");
    if (sessionFile && existsSync(sessionFile)) {
      const saved = JSON.parse(readFileSync(sessionFile, "utf8")) as { origin: string; items: Record<string, string> };
      if (Object.keys(saved.items).length) {
        await ctx.addInitScript((s: { origin: string; items: Record<string, string> }) => {
          if (location.origin !== s.origin) return;
          for (const [k, v] of Object.entries(s.items)) if (sessionStorage.getItem(k) === null) sessionStorage.setItem(k, v);
        }, saved);
      }
    }
    const page = await ctx.newPage();
    // Links with target=_blank open new tabs; close them so they don't pile up (the click is still observed).
    ctx.on("page", (p) => { if (p !== page) void p.close().catch(() => {}); });
    if (config.auth) {
      await page.goto(new URL(config.knownRoutes[0] ?? "/", config.baseUrl).href, { waitUntil: "domcontentloaded" });
      await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
      await page.waitForTimeout(1500); // single-page apps redirect to their login page from script, after load
      const landed = new URL(page.url());
      const onLogin = config.auth.loginPathPattern && new RegExp(config.auth.loginPathPattern, "i").test(landed.pathname);
      if (opts.waitLoginMinutes) {
        // Pause for the user to log in in this window whenever the app logs out (also right now, if it already did).
        const auth = config.auth;
        const origin = new URL(config.baseUrl).origin;
        state.recoverSession = async (p) => {
          log(`    ⏸  The app logged out. Log in again in the discovery browser window (waiting up to ${opts.waitLoginMinutes} min)…`);
          const until = Date.now() + opts.waitLoginMinutes! * 60_000;
          while (Date.now() < until) {
            await p.waitForTimeout(2000);
            const u = new URL(p.url());
            if (u.origin === origin && !state.isLoginUrl(u.href)) {
              await p.waitForTimeout(2500); // let the app finish its post-login redirects
              if (state.isLoginUrl(p.url())) continue;
              // Keep the renewed session for later runs (cookies + localStorage, and sessionStorage).
              await ctx.storageState({ path: auth.storageStatePath }).catch(() => {});
              const items = await p.evaluate<Record<string, string>>(SESSION_ITEMS_JS).catch(() => ({}));
              writeFileSync(auth.storageStatePath.replace(/\.json$/, ".session.json"), JSON.stringify({ origin, items }), { mode: 0o600 });
              state.sessionExpired = false;
              log("    ▶  logged in again: continuing");
              return true;
            }
          }
          log("    ✗ nobody logged in in time.");
          return false;
        };
        if ((landed.origin !== origin || onLogin) && !(await state.recoverSession(page))) throw new Error("Not logged in, and nobody logged in in time.");
      } else if (landed.origin !== new URL(config.baseUrl).origin || onLogin)
        throw new Error(`Saved session is not logged in (landed on ${landed.origin}${landed.pathname}). Run \`${config.auth.loginCommand}\` again.`);
      log("    session OK");
    }
    // Safety net: any confirm()/alert() a click opens is dismissed (= "Cancel"), unless the current
    // scenario step explicitly allows accepting it (acceptDialog, used for approved owned-record deletes).
    page.on("dialog", (d) => void ((state.acceptNextDialog ? d.accept() : d.dismiss()).catch(() => {})));
    if (config.resetEndpoint && config.environment === "demo") await page.request.post(new URL(config.resetEndpoint, config.baseUrl).href);

    // Each phase is isolated: a crash is logged and the run continues, so earlier evidence is kept.
    const phase = async (name: string, fn: () => Promise<void>) => {
      log(name);
      try { await fn(); } catch (e) { log(`  ✗ ${name} crashed, keeping what was collected: ${(e as Error).message.split("\n")[0]}`); }
    };
    // --scenarios-only: skip the crawl and probes (scenario snapshots still register the pages they touch).
    if (!opts.scenariosOnly) {
      // --resume: the previous run's crawl is reused; only probes and scenarios continue.
      if (state.resumedFrom && opts.rescan) await phase("1/4 Re-reading known pages (resume --rescan)", () => rescanPages(state, page, log));
      else if (state.resumedFrom) log("1/4 Skipped crawl (resuming: pages come from the previous run)");
      else await phase("1/4 Discovering pages", () => discoverPages(state, page, log));
      if (!state.sessionExpired) await phase("2/4 Safe probes", () => runSafeProbes(state, page, log));
    } else log("1-2/4 Skipped discovery and probes (--scenarios-only)");
    if (state.sessionExpired) log("2-3/4 Skipped: the session expired. The pages collected so far are still saved.");
    else if (!opts.skipScenarios) await phase("3/4 Scenarios", () => runScenarios(state, page, config.scenarios, log));
    else log("3/4 Skipped scenarios (--skip-scenarios)");
    if (bridge && !state.sessionExpired) await phase("3b/4 Assist bridge (reviewer drives the browser)", () => bridge.serve(page));
    if (config.resetEndpoint && config.environment === "demo") await page.request.post(new URL(config.resetEndpoint, config.baseUrl).href);
  } finally {
    await browser.close();
  }

  if (opts.loadLabels) {
    // Labels assigned by review (also during this run, through the assist bridge) before digests and knowledge.
    try { const n = applyLabels(state.elements.values(), await opts.loadLabels()); if (n) log(`  ${n} reviewed label(s) applied`); }
    catch (e) { log(`  ✗ could not load reviewed labels: ${(e as Error).message.split("\n")[0]}`); }
  }
  if (opts.digestDir) {
    const d = appDigest(live());
    for (const p of d.pages) writeFileSync(join(opts.digestDir, p.file), p.text);
    writeFileSync(join(opts.digestDir, "INDEX.md"), d.index);
    log(`  page digests: ${opts.digestDir} (${d.pages.length} pages)`);
  }
  log("4/4 Generating story");
  const run = state.toRun();
  const input: StoryInput = { run, scenarios: config.scenarios.map(({ id, title, approved, startPath, purpose }) => ({ id, title, approved, startPath, purpose })) };
  const baseline = generateBaseline(input);
  let aiSuggestions = null;
  let aiError: string | undefined;
  if (opts.ai) {
    try {
      log(`    asking ${opts.ai.name} (${opts.ai.model}) for suggestions…`);
      aiSuggestions = await opts.ai.suggest(input, baseline);
    } catch (e) {
      aiError = (e as Error).message;
      log(`    AI provider failed, keeping the deterministic baseline only: ${aiError}`);
    }
  }
  const draft: ApplicationStory = {
    appId: config.appId as ApplicationStory["appId"],
    generatedAt: new Date().toISOString(),
    baseline,
    baselineGenerator: { name: "deterministic-v1", limitations: BASELINE_LIMITATIONS },
    aiSuggestions,
    aiGenerator: aiSuggestions && opts.ai ? { provider: opts.ai.name, model: opts.ai.model } : null,
  };
  const { story, report } = validateStory(draft, run);
  const knowledge = buildKnowledge(run, story, config);
  return { run, story, report, knowledge, sessionExpired: state.sessionExpired, ...(aiError ? { aiError } : {}) };
}

/**
 * Resume without re-crawling, but with today's scanner: visit each known page and scan it again. Known
 * elements keep their IDs and gain what the scanner now finds (captions, label hints, options); new ones
 * are added. Nothing is clicked. Pages that need a record use the record the previous run opened.
 */
async function rescanPages(state: RunState, page: Page, log: (s: string) => void): Promise<void> {
  const pages = [...state.pages.values()].filter((p) => p.urlTemplate.startsWith("/") && !/^\/error\b/.test(p.urlTemplate) && !state.isLoginUrl(new URL(p.urlTemplate, state.config.baseUrl).href));
  let done = 0;
  for (const pg of pages) {
    try {
      await page.goto(new URL(pg.exampleUrls[0]!.replace(/=\*/g, "="), state.config.baseUrl).href, { waitUntil: "domcontentloaded" });
      const snap = await snapshot(state, page, state.newObservationId());
      state.onPageUpdated?.(snap.pageId);
      done++;
    } catch (e) {
      if (state.sessionExpired) { log("    ✗ session expired while re-reading pages: stopping."); return; }
      log(`    ✗ could not re-read ${pg.urlTemplate}: ${(e as Error).message.split("\n")[0]}`);
    }
  }
  log(`  re-read ${done}/${pages.length} page(s)`);
}

/** In the page (a string: see FIND_FIRST_ROW_JS in observe.ts): the app's sessionStorage, saved with the session. */
const SESSION_ITEMS_JS = `(() => { const o = {}; for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i); o[k] = sessionStorage.getItem(k) || ""; } return o; })()`;

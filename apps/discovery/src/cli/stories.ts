/**
 * pnpm stories <command> --tenant <id> --app <appId>
 *   digest [--out DIR]                    page digests (working files) from the latest run in the database (default tenant-data/<tenant>/<app>/digests)
 *   put --file stories.json [--approve]   validate a story set, link steps to discovered elements, store in the DB
 *   approve [id …]                        approve drafts (all, or the given story ids)
 *   get [--out file.json] [--approved]    print or export the stored stories
 *   coverage [--out FILE]                 sections × create/view/edit/delete/find: discovered? story? approved?
 *   label --element el_… --label "Start Date" [--page /tpl] [--note why]   name a field the page left unlabeled
 *   label --file labels.json              several: [{ "elementId", "label", "pageTemplate"?, "note"? }]
 *   labels                                list the reviewed labels
 *
 * Stories are application information: they live in the database (app_stories), never in the repository.
 * Working files go in tenant-data/ (git-ignored).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { StorySet } from "@adap/shared";
import { appDigest, sourceOf } from "../digest.js";
import { coverage, coverageTable, OPS } from "../coverage.js";
import { linkStories } from "../stories-link.js";
import type { DiscoveryRun } from "@adap/shared";

const [cmd, ...args] = process.argv.slice(2);
const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] && !args[i + 1]!.startsWith("--") ? args[i + 1]! : undefined; };
const tenant = opt("tenant") ?? process.env.ADAP_TENANT;
const appId = opt("app");
if (!cmd || !tenant || !appId) { console.error("Usage: pnpm stories digest|put|approve|get --tenant <id> --app <appId> …"); process.exit(1); }
const { connect, migrate, Store } = await import("@adap/persistence");
async function withStore<T>(fn: (s: InstanceType<typeof Store>) => Promise<T>): Promise<T> {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set: stories are stored in the database.");
  const db = await connect(process.env.DATABASE_URL);
  try { await migrate(db); const s = new Store(db); if (!(await s.tenants.get(tenant!))) throw new Error(`No tenant "${tenant}".`); return await fn(s); } finally { await db.close(); }
}
/** The app's latest discovery run, from the database. */
const latestRun = (): Promise<DiscoveryRun | null> => withStore(async (s) => (await s.discoveryRuns.latest(tenant!, appId!))?.run ?? null);
const noRun = () => new Error(`No discovery run of ${appId} for tenant "${tenant}". Run pnpm discover first.`);

try {
  if (cmd === "digest") {
    const run = await latestRun();
    if (!run) throw noRun();
    const dir = resolve(opt("out") ?? join("tenant-data", tenant, appId, "digests"));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const { applyLabels, loadLabels } = await import("../labels.js");
    const n = applyLabels(run.elements, await loadLabels(tenant, appId));
    if (n) console.log(`${n} reviewed label(s) applied`);
    const d = appDigest(sourceOf(run));
    for (const p of d.pages) writeFileSync(join(dir, p.file), p.text);
    writeFileSync(join(dir, "INDEX.md"), d.index);
    console.log(`${d.pages.length} page digest(s) in ${dir}\n\n${d.index}`);
  } else if (cmd === "put") {
    const file = opt("file");
    if (!file) throw new Error("put needs --file stories.json");
    const set = StorySet.parse(JSON.parse(readFileSync(file, "utf8")));
    if (set.appId !== appId) throw new Error(`The file is for ${set.appId}, not ${appId}.`);
    const { errors, warnings } = linkStories(set, await latestRun());
    for (const w of warnings) console.log(`  ⚠ ${w}`);
    if (errors.length) { for (const e of errors) console.error(`  ✗ ${e}`); throw new Error(`${errors.length} problem(s): nothing stored.`); }
    const r = await withStore((s) => s.stories.put(tenant, set, "claude-session", "stories-cli", args.includes("--approve")));
    console.log(`Stored ${set.pages.length} page and ${set.processes.length} process stories for ${tenant}/${appId}: ${r.created} new, ${r.changed} changed, ${r.unchanged} unchanged${args.includes("--approve") ? " (approved)" : " (drafts: approve them to serve them to users)"}.`);
  } else if (cmd === "approve") {
    const ids = args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
    const n = await withStore((s) => s.stories.approve(tenant, appId, "stories-cli", ids.length ? ids : undefined));
    console.log(`Approved ${n} stor${n === 1 ? "y" : "ies"} for ${tenant}/${appId}.`);
  } else if (cmd === "get") {
    const set = await withStore((s) => s.stories.get(tenant, appId, args.includes("--approved")));
    const out = opt("out");
    if (out) { mkdirSync(dirname(resolve(out)), { recursive: true }); writeFileSync(out, JSON.stringify(set, null, 2), { mode: 0o600 }); console.log(`Wrote ${out}. Keep it out of git.`); }
    else console.log(JSON.stringify(set, null, 2));
  } else if (cmd === "coverage") {
    const run = await latestRun();
    if (!run) throw noRun();
    const { stored, ui } = await withStore(async (s) => ({ stored: await s.stories.get(tenant, appId, false), ui: (await s.appConfigs.get(tenant, appId))?.ui }));
    const rows = coverage(run, stored.processes, stored.status, ui ?? {});
    const details = rows.map((r) => [`### ${r.name} (${r.template})`, ...OPS.map((op) => {
      const c = r.cells[op];
      return `- ${op}: ${c.detail}${c.stories.length ? ` · stories: ${c.stories.map((x) => `${x.id} (${x.status})`).join(", ")}` : ""}`;
    })].join("\n")).join("\n\n");
    const text = `# Coverage: ${appId}\n\n${coverageTable(rows)}\n\n## Details\n\n${details}\n`;
    // Computed from the database on demand; written to a file only when asked (--out).
    const file = opt("out");
    if (file) { mkdirSync(dirname(resolve(file)), { recursive: true, mode: 0o700 }); writeFileSync(file, text, { mode: 0o600 }); console.log(`${coverageTable(rows)}\n\nDetails: ${file}`); }
    else console.log(text);
  } else if (cmd === "label") {
    const file = opt("file");
    const items: { elementId: string; label: string; pageTemplate?: string; note?: string }[] = file
      ? JSON.parse(readFileSync(file, "utf8"))
      : [{ elementId: opt("element") ?? "", label: opt("label") ?? "", ...(opt("page") ? { pageTemplate: opt("page")! } : {}), ...(opt("note") ? { note: opt("note")! } : {}) }];
    const n = await withStore((s) => s.elementLabels.put(tenant, appId, items, "claude-session", "stories-cli"));
    console.log(`Stored ${n} label(s) for ${tenant}/${appId}. They apply when the current run ends (and to digests: pnpm stories digest).`);
  } else if (cmd === "labels") {
    const rows = await withStore((s) => s.elementLabels.list(tenant, appId));
    for (const r of rows) console.log(`${r.pageTemplate || "?"} · ${r.elementId} → "${r.label}"${r.note ? ` (${r.note})` : ""}`);
    console.log(`${rows.length} label(s).`);
  } else throw new Error(`Unknown command "${cmd}".`);
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
}

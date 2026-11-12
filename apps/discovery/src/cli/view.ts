/**
 * pnpm viewer [--tenant <id> --app <appId>] [--port 4400]
 * Serves the developer viewer for an app's latest run (output/<app>/latest), plus, from the database when
 * --tenant is given (or ADAP_TENANT): the app's stories with their status, the coverage matrix and the
 * reviewed field labels. Local only (127.0.0.1): the data is the customer's application information.
 */
import http from "node:http";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { coverage } from "../coverage.js";
import { applyLabels } from "../labels.js";
import { loadLatestRun } from "../store.js";

const args = process.argv.slice(2);
const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] && !args[i + 1]!.startsWith("--") ? args[i + 1]! : undefined; };
const port = Number(opt("port") ?? 4400) || 4400;
const outDir = resolve("output");
const viewerDir = fileURLToPath(new URL("../../viewer/", import.meta.url));
const apps = existsSync(outDir) ? readdirSync(outDir).filter((a) => existsSync(join(outDir, a, "latest", "application.json"))) : [];
const appId = opt("app") ?? apps[0];
const tenant = opt("tenant") ?? process.env.ADAP_TENANT;
if (!appId) { console.error("No run found in output/. Run `pnpm discover` first."); process.exit(1); }
if (!apps.includes(appId)) { console.error(`No run for ${appId} in output/ (have: ${apps.join(", ") || "none"}).`); process.exit(1); }

/** Stories, labels and coverage from the database (nothing when there is no tenant or database). */
async function fromDb(): Promise<Record<string, unknown> | null> {
  if (!tenant || !process.env.DATABASE_URL) return null;
  const { connect, migrate, Store } = await import("@adap/persistence");
  const db = await connect(process.env.DATABASE_URL);
  try {
    await migrate(db);
    const s = new Store(db);
    const stories = await s.stories.get(tenant, appId!, false);
    const labels = await s.elementLabels.list(tenant, appId!);
    const run = loadLatestRun(outDir, appId!);
    let cov = null;
    if (run) {
      applyLabels(run.elements, new Map(labels.map((l) => [l.elementId, l.label])));
      cov = coverage(run, stories.processes, stories.status, (await s.appConfigs.get(tenant, appId!))?.ui ?? {});
    }
    return { stories, labels, coverage: cov };
  } finally { await db.close(); }
}

http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/" || url.pathname === "/viewer.js") {
    const f = url.pathname === "/" ? "index.html" : "viewer.js";
    res.writeHead(200, { "content-type": f.endsWith(".html") ? "text/html" : "text/javascript" });
    return res.end(readFileSync(join(viewerDir, f)));
  }
  if (url.pathname === "/data/review.json") {
    fromDb().then((d) => {
      res.writeHead(d ? 200 : 404, { "content-type": "application/json" });
      res.end(JSON.stringify(d ?? { error: "Start the viewer with --tenant <id> (and DATABASE_URL set) to see stories, coverage and labels." }));
    }, (e: Error) => { res.writeHead(500, { "content-type": "application/json" }); res.end(JSON.stringify({ error: e.message })); });
    return;
  }
  const m = url.pathname.match(/^\/data\/([a-z0-9-]+)\.json$/);
  if (m) {
    const file = join(outDir, appId, "latest", `${m[1]}.json`);
    if (existsSync(file)) { res.writeHead(200, { "content-type": "application/json" }); return res.end(readFileSync(file)); }
  }
  res.writeHead(404).end("not found: run `pnpm discover` first");
}).listen(port, "127.0.0.1", () => console.log(`Developer view of ${appId}${tenant ? ` (tenant ${tenant}: stories, coverage, labels)` : ""}: http://localhost:${port}`));

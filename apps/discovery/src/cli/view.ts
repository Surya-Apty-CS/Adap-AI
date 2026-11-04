/** pnpm viewer [--port 4400] — serves the developer viewer and the latest run's JSON. */
import http from "node:http";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const port = Number(args[args.indexOf("--port") + 1] ?? 4400) || 4400;
const outDir = resolve("output");
const viewerDir = fileURLToPath(new URL("../../viewer/", import.meta.url));

http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/" || url.pathname === "/viewer.js") {
    const f = url.pathname === "/" ? "index.html" : "viewer.js";
    res.writeHead(200, { "content-type": f.endsWith(".html") ? "text/html" : "text/javascript" });
    return res.end(readFileSync(join(viewerDir, f)));
  }
  const m = url.pathname.match(/^\/data\/([a-z0-9-]+)\.json$/);
  if (m) {
    const apps = existsSync(outDir) ? readdirSync(outDir) : [];
    const file = apps.map((a) => join(outDir, a, "latest", `${m[1]}.json`)).find(existsSync);
    if (file) { res.writeHead(200, { "content-type": "application/json" }); return res.end(readFileSync(file)); }
  }
  res.writeHead(404).end("not found — run `pnpm discover` first");
}).listen(port, () => console.log(`Developer view: http://localhost:${port}`));

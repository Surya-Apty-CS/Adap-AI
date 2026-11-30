/**
 * Builds the extension into apps/extension/dist (load it with chrome://extensions → Load unpacked).
 * Plain esbuild, no framework: three bundles + manifest + panel HTML.
 *
 *   pnpm ext:build                      localhost only (development, tests)
 *   pnpm ext:build --tenant a[,b]       + the origins of those tenants' applications, read from the database
 * Customer hosts are never written into the source manifest.
 */
import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const EXT_DIR = fileURLToPath(new URL("./", import.meta.url));
export const DIST = fileURLToPath(new URL("./dist/", import.meta.url));

export async function buildExtension(extraOrigins: string[] = []): Promise<string> {
  rmSync(DIST, { recursive: true, force: true });
  mkdirSync(DIST, { recursive: true });
  // Feature switches (see src/features.ts): fixed into the bundles at build time.
  const define = { __ADAP_AI_AGENT__: JSON.stringify(/^(on|true|1|yes)$/i.test(process.env.ADAP_AI_AGENT ?? "")) };
  const common = { bundle: true, target: "chrome120", sourcemap: true, logLevel: "warning" as const, define };
  await Promise.all([
    build({ ...common, entryPoints: [`${EXT_DIR}src/background.ts`], outfile: `${DIST}background.js`, format: "esm" }),
    build({ ...common, entryPoints: [`${EXT_DIR}src/content.ts`], outfile: `${DIST}content.js`, format: "iife" }),
    build({ ...common, entryPoints: [`${EXT_DIR}src/sidepanel.ts`], outfile: `${DIST}sidepanel.js`, format: "iife" }),
    build({ ...common, entryPoints: [`${EXT_DIR}src/mic.ts`], outfile: `${DIST}mic.js`, format: "iife" }),
  ]);
  const manifest = JSON.parse(readFileSync(`${EXT_DIR}src/manifest.json`, "utf8"));
  const extra = [...new Set(extraOrigins.map((o) => `${new URL(o).origin}/*`))];
  manifest.host_permissions = [...manifest.host_permissions, ...extra];
  manifest.content_scripts[0].matches = [...manifest.content_scripts[0].matches, ...extra];
  writeFileSync(`${DIST}manifest.json`, JSON.stringify(manifest, null, 2));
  copyFileSync(`${EXT_DIR}src/sidepanel.html`, `${DIST}sidepanel.html`);
  copyFileSync(`${EXT_DIR}src/mic.html`, `${DIST}mic.html`);
  return DIST;
}

/** Origins of the tenants' applications (applications table). */
async function tenantOrigins(tenants: string[]): Promise<string[]> {
  if (!tenants.length) return [];
  if (!process.env.DATABASE_URL) throw new Error("--tenant needs DATABASE_URL (application origins come from the database).");
  const { connect, Store } = await import("@adap/persistence");
  const db = await connect(process.env.DATABASE_URL);
  try {
    const store = new Store(db);
    return (await Promise.all(tenants.map((t) => store.applications.list(t)))).flat().map((a) => a.origin);
  } finally {
    await db.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const tenants = args.includes("--tenant") ? (args[args.indexOf("--tenant") + 1] ?? "").split(",").filter(Boolean) : [];
  tenantOrigins(tenants)
    .then(async (origins) => {
      const d = await buildExtension(origins);
      console.log(`Extension built: ${d}${origins.length ? `\nRuns on: localhost + ${origins.join(", ")}` : "\nRuns on: localhost only (add --tenant <id> to include a tenant's applications)"}\nLoad it: chrome://extensions (or edge://extensions) → Developer mode → Load unpacked → select that folder.`);
    })
    .catch((e: Error) => { console.error(e.message); process.exitCode = 1; });
}

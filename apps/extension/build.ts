/**
 * Builds the extension for one tenant into apps/extension/dist (load it with chrome://extensions → Load unpacked).
 * Plain esbuild, no framework: four bundles + manifest + panel HTML.
 *
 *   pnpm ext:build                      the "local" tenant (localhost: development, tests)
 *   pnpm ext:build --tenant <id>        that tenant's applications only
 *
 * The extension works only on the tenant's application sites: the manifest's host permissions and content-script
 * matches list just those, and the background keeps the toolbar button and side panel off on every other site.
 * Sites come from the tenant config in code (packages/shared/src/tenants.ts) plus that tenant's applications in the
 * database, when DATABASE_URL is set.
 */
import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DEFAULT_TENANT, matchPattern, siteOf, tenantConfig } from "@adap/shared/tenants";

export const EXT_DIR = fileURLToPath(new URL("./", import.meta.url));
export const DIST = fileURLToPath(new URL("./dist/", import.meta.url));

/** The sites (scheme + host) a tenant's extension may run on: the code config's URLs, plus database origins. */
export function tenantSites(tenantId: string, dbOrigins: string[] = []): string[] {
  const t = tenantConfig(tenantId);
  if (!t) throw new Error(`Unknown tenant "${tenantId}": add it to packages/shared/src/tenants.ts.`);
  const sites = [...new Set([...t.apps.flatMap((a) => a.urls), ...dbOrigins].map(siteOf))];
  if (!sites.length) throw new Error(`Tenant "${tenantId}" has no application URLs in packages/shared/src/tenants.ts.`);
  return sites;
}

export async function buildExtension(sites: string[] = tenantSites(DEFAULT_TENANT)): Promise<string> {
  rmSync(DIST, { recursive: true, force: true });
  mkdirSync(DIST, { recursive: true });
  // The allowed sites are fixed into the bundles: the background gates the button and side panel with them.
  const define = { __ADAP_SITES__: JSON.stringify(sites) };
  const common = { bundle: true, target: "chrome120", sourcemap: true, logLevel: "warning" as const, define };
  await Promise.all([
    build({ ...common, entryPoints: [`${EXT_DIR}src/background.ts`], outfile: `${DIST}background.js`, format: "esm" }),
    build({ ...common, entryPoints: [`${EXT_DIR}src/content.ts`], outfile: `${DIST}content.js`, format: "iife" }),
    build({ ...common, entryPoints: [`${EXT_DIR}src/sidepanel.ts`], outfile: `${DIST}sidepanel.js`, format: "iife" }),
    build({ ...common, entryPoints: [`${EXT_DIR}src/mic.ts`], outfile: `${DIST}mic.js`, format: "iife" }),
  ]);
  const manifest = JSON.parse(readFileSync(`${EXT_DIR}src/manifest.json`, "utf8"));
  const patterns = sites.map(matchPattern);
  manifest.host_permissions = patterns;
  manifest.content_scripts[0].matches = patterns;
  writeFileSync(`${DIST}manifest.json`, JSON.stringify(manifest, null, 2));
  copyFileSync(`${EXT_DIR}src/sidepanel.html`, `${DIST}sidepanel.html`);
  copyFileSync(`${EXT_DIR}src/mic.html`, `${DIST}mic.html`);
  return DIST;
}

/** Origins of a tenant's applications in the database (applications table); none without DATABASE_URL. */
async function databaseOrigins(tenantId: string): Promise<string[]> {
  if (!process.env.DATABASE_URL) return [];
  const { connect, Store } = await import("@adap/persistence");
  const db = await connect(process.env.DATABASE_URL);
  try {
    return (await new Store(db).applications.list(tenantId)).map((a) => a.origin);
  } finally {
    await db.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const tenant = args.includes("--tenant") ? (args[args.indexOf("--tenant") + 1] ?? "") : DEFAULT_TENANT;
  (async () => {
    if (!tenant || tenant.includes(",")) throw new Error("Usage: pnpm ext:build [--tenant <id>]   (one tenant per build)");
    tenantSites(tenant); // unknown tenant: fail before touching the database
    const fromDb = await databaseOrigins(tenant).catch((e: Error) => { console.warn(`Database not read (${e.message}); using the code config only.`); return []; });
    const sites = tenantSites(tenant, fromDb);
    const d = await buildExtension(sites);
    console.log(`Extension built for tenant "${tenant}": ${d}\nRuns on: ${sites.join(", ")} (nowhere else)\nLoad it: chrome://extensions (or edge://extensions) → Developer mode → Load unpacked → select that folder.`);
  })().catch((e: Error) => { console.error(e.message); process.exitCode = 1; });
}

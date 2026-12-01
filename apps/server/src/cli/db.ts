/**
 * pnpm db <command>   (reads DATABASE_URL from .env)
 *   migrate                                   apply pending migrations
 *   create-tenant <id> "<name>"               create a tenant (customer)
 *   create-key <tenantId> [label]             create an API key for the extension (shown ONCE)
 *   revoke-key <tenantId> <keyId>             revoke an API key
 *   import-runs <tenantId> <appId> [dir] [--delete-files]   move old file runs (dir, default output/<appId>) into the
 *                                             database (discovery_runs); --delete-files removes the folders afterwards
 *   delete-app <tenantId> <appId> --yes       remove an app's knowledge, workflows and executions for a tenant
 *   status [tenantId]                         migrations, tenants, apps, versions, AI cost
 *   app-config list <tenantId>                apps configured for a tenant
 *   app-config get <tenantId> <appId> [--out file.json]   print or export an app's config
 *   app-config set <tenantId> --file file.json            validate and store an app's config
 *   tenants sync [tenantId]                   write the tenant config in code (packages/shared/src/tenants.ts) to the
 *                                             database: tenants and their applications (id, name, origin, environment)
 *
 * Tenants and their application URLs are kept in code (packages/shared/src/tenants.ts: the extension is built per
 * tenant from it) and in the database; `tenants sync` copies the code config there. Everything else about an
 * application (login patterns, scope, scenarios, customer document content) lives only in the database. Edit it
 * as a local JSON file (keep it outside git, e.g. tenant-data/, which is git-ignored) and store it with
 * app-config set.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { connect, migrate, Store } from "@adap/persistence";
import { TENANTS } from "@adap/shared/tenants";

const [cmd, ...args] = process.argv.slice(2);
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set. Add it to .env (see docs/SETUP-POSTGRES.md).");
  process.exit(1);
}
const db = await connect(url);
const store = new Store(db);
const need = (n: number, usage: string) => { if (args.length < n) { console.error(`Usage: pnpm db ${usage}`); process.exit(1); } };

try {
  switch (cmd) {
    case "migrate": {
      const applied = await migrate(db);
      console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Database is up to date.");
      break;
    }
    case "create-tenant": {
      need(2, 'create-tenant <id> "<name>"');
      await migrate(db);
      const t = await store.tenants.create(args[0]!, args[1]!);
      console.log(`Tenant "${t.id}" (${t.name}) ready.`);
      break;
    }
    case "create-key": {
      need(1, "create-key <tenantId> [label]");
      if (!(await store.tenants.get(args[0]!))) throw new Error(`No tenant "${args[0]}". Create it first: pnpm db create-tenant ${args[0]} "<name>"`);
      const { id, key } = await store.tenants.createApiKey(args[0]!, args[1] ?? "extension");
      console.log(`API key ${id} for tenant "${args[0]}":\n\n  ${key}\n\nCopy it now: it is stored only as a hash and can't be shown again.\nPaste it into the extension: side panel → Settings → API key.`);
      break;
    }
    case "revoke-key": {
      need(2, "revoke-key <tenantId> <keyId>");
      await store.tenants.revokeApiKey(args[0]!, args[1]!);
      console.log(`Revoked ${args[1]}.`);
      break;
    }
    case "import-runs": {
      // Discovery results used to be written to output/<appId>/<runId>/: move them into the database.
      need(2, "import-runs <tenantId> <appId> [dir] [--delete-files]");
      const [tenantId, appId] = args as [string, string];
      const dir = resolve(args[2] && !args[2].startsWith("--") ? args[2] : join(process.env.ADAP_OUTPUT_DIR ?? "output", appId));
      await migrate(db);
      if (!(await store.tenants.get(tenantId))) throw new Error(`No tenant "${tenantId}".`);
      if (!existsSync(dir)) throw new Error(`No folder ${dir}.`);
      const read = (d: string, f: string) => (existsSync(join(d, f)) ? JSON.parse(readFileSync(join(d, f), "utf8")) : null);
      // Oldest first, so the newest run ends up as the latest; "latest" is a copy of one of them.
      const runs = readdirSync(dir).filter((r) => r !== "latest" && existsSync(join(dir, r, "application.json"))).sort();
      let n = 0;
      for (const r of runs) {
        const d = join(dir, r);
        const { runId, ...application } = read(d, "application.json");
        if (application.id !== appId) { console.log(`  skipped ${r}: run of ${application.id}`); continue; }
        if (!read(d, "story.json") || !read(d, "validation.json")) { console.log(`  skipped ${r}: no story or validation report`); continue; }
        await store.discoveryRuns.save(tenantId, {
          run: { runId, application, pages: read(d, "pages.json"), elements: read(d, "elements.json"), selectors: read(d, "selectors.json"), interactions: read(d, "interactions.json"), observations: read(d, "observations.json") },
          story: read(d, "story.json"), report: read(d, "validation.json"), knowledge: read(d, "knowledge.json"),
        }, "cli-import");
        n++;
        console.log(`  imported ${r}`);
      }
      console.log(`Imported ${n} of ${runs.length} run(s) of ${appId} into tenant "${tenantId}".`);
      if (args.includes("--delete-files") && n === runs.length) { rmSync(dir, { recursive: true, force: true }); console.log(`Removed ${dir}.`); }
      else if (args.includes("--delete-files")) console.log(`Kept ${dir}: not every run was imported.`);
      break;
    }
    case "delete-app": {
      need(2, "delete-app <tenantId> <appId> --yes");
      const [tenantId, appId] = args as [string, string];
      if (!args.includes("--yes")) {
        console.error(`This permanently removes ${appId}'s knowledge versions, workflows and executions for tenant "${tenantId}" (audit and AI-cost history are kept).\nRe-run with --yes to confirm.`);
        process.exitCode = 1;
        break;
      }
      const r = await store.applications.delete(tenantId, appId, "cli");
      console.log(r ? `Removed ${appId} from tenant "${tenantId}": ${r.knowledgeVersions} knowledge version(s), ${r.workflows} workflow(s), ${r.executions} execution(s).` : `Tenant "${tenantId}" has no application "${appId}"; nothing removed.`);
      break;
    }
    case "status": {
      await migrate(db);
      const tenants = (await db.query<{ id: string; name: string }>("SELECT id, name FROM tenants ORDER BY id")).rows;
      console.log(`Database: ${db.kind} · tenants: ${tenants.length}`);
      for (const t of tenants.filter((x) => !args[0] || x.id === args[0])) {
        const keys = (await db.query<{ n: string }>("SELECT count(*) AS n FROM api_keys WHERE tenant_id = $1 AND revoked_at IS NULL", [t.id])).rows[0]!.n;
        const ai = await store.aiCalls.summary(t.id);
        console.log(`\n${t.id} (${t.name}) · active API keys: ${keys} · AI calls: ${ai.calls} ($${ai.costUsd.toFixed(4)})`);
        for (const k of await store.knowledge.latestAll(t.id)) {
          const wfs = await store.workflows.list(t.id, k.appId);
          const docs = [`${k.pack.checklists.length} checklist(s)`, `${k.pack.tips.length} tip(s)`, `${k.pack.rules.length} rule(s)`].join(", ");
          console.log(`  ${k.appId} v${k.version} (${k.pack.origin}): ${wfs.map((w) => `${w.title} v${w.currentVersion}`).join(" · ") || "no workflows"} · ${docs}`);
        }
      }
      break;
    }
    case "app-config": {
      await migrate(db);
      const [sub, tenantId, appId] = args as [string?, string?, string?];
      const opt = (n: string) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : undefined);
      if (!tenantId || !(await store.tenants.get(tenantId))) throw new Error(`Usage: pnpm db app-config list|get|set <tenantId> … (tenant "${tenantId ?? ""}" not found)`);
      if (sub === "list") {
        const rows = await store.appConfigs.list(tenantId);
        console.log(rows.length ? rows.map((r) => `${r.appId}  ${r.appName}  ${r.baseUrl}  (updated ${r.updatedAt})`).join("\n") : `No app configs for "${tenantId}".`);
      } else if (sub === "get") {
        if (!appId) throw new Error("Usage: pnpm db app-config get <tenantId> <appId> [--out file.json]");
        const cfg = await store.appConfigs.get(tenantId, appId);
        if (!cfg) throw new Error(`Tenant "${tenantId}" has no config for "${appId}".`);
        const out = opt("out");
        if (out) { mkdirSync(dirname(resolve(out)), { recursive: true }); writeFileSync(out, JSON.stringify(cfg, null, 2), { mode: 0o600 }); console.log(`Wrote ${out}. Keep it out of git.`); }
        else console.log(JSON.stringify(cfg, null, 2));
      } else if (sub === "set") {
        const file = opt("file");
        if (!file) throw new Error("Usage: pnpm db app-config set <tenantId> --file file.json");
        const cfg = await store.appConfigs.set(tenantId, JSON.parse(readFileSync(file, "utf8")), "cli");
        console.log(`Stored config for ${cfg.appId} (${cfg.baseUrl}) in tenant "${tenantId}": ${cfg.scenarios.length} scenario(s), ${cfg.content.checklists.length} checklist(s), ${cfg.content.tips.length} tip(s), ${cfg.content.rules.length} rule(s).`);
      } else throw new Error("Usage: pnpm db app-config list|get|set …");
      break;
    }
    case "tenants": {
      if (args[0] !== "sync") throw new Error("Usage: pnpm db tenants sync [tenantId]");
      const only = args[1];
      const list = only ? TENANTS.filter((t) => t.id === only) : TENANTS;
      if (!list.length) throw new Error(`Tenant "${only}" isn't in packages/shared/src/tenants.ts.`);
      await migrate(db);
      for (const t of list) {
        await store.tenants.create(t.id, t.name); // kept as is when it already exists
        for (const a of t.apps) await store.applications.upsert(t.id, { id: a.id, name: a.name, origin: new URL(a.urls[0]!).origin, environment: a.environment });
        console.log(`${t.id}: ${t.apps.map((a) => `${a.id} (${new URL(a.urls[0]!).origin})`).join(", ") || "no applications"}`);
      }
      break;
    }
    default:
      console.log("Commands: migrate | create-tenant <id> <name> | create-key <tenantId> [label] | revoke-key <tenantId> <keyId> | import-runs <tenantId> <appId> [dir] [--delete-files] | delete-app <tenantId> <appId> --yes | status [tenantId] | app-config list|get|set … | tenants sync [tenantId]");
  }
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await db.close();
}

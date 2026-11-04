/**
 * Where a discovery config comes from:
 *   --config demo (default)           the built-in demo CRM fixture (code; used by tests)
 *   --tenant <id> --app <appId>       the tenant's application config, stored in the database
 * Customer application information never lives in this repository (see `pnpm db app-config`).
 */
import type { DiscoveryConfig } from "./config.js";
import { demoConfig } from "./demo.config.js";

export interface ResolvedConfig { config: DiscoveryConfig | null; tenant: string | null; isDemo: boolean }

export async function resolveConfig(args: string[]): Promise<ResolvedConfig> {
  const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] && !args[i + 1]!.startsWith("--") ? args[i + 1]! : undefined; };
  const app = opt("app");
  const tenant = opt("tenant") ?? process.env.ADAP_TENANT ?? null;
  const name = opt("config");
  if (!app) {
    if (name && name !== "demo") throw new Error(`Application configs are stored in the database now. Use --tenant <id> --app <appId> (list them with: pnpm db app-config list <tenant>).`);
    return { config: null, tenant, isDemo: true }; // the caller builds demoConfig once it knows the demo URL
  }
  if (!tenant) throw new Error("--app needs --tenant <id> (or ADAP_TENANT).");
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set: application configs are read from the database.");
  const { connect, migrate, Store } = await import("@adap/persistence");
  const db = await connect(process.env.DATABASE_URL);
  try {
    await migrate(db);
    const config = await new Store(db).appConfigs.get(tenant, app);
    if (!config) throw new Error(`Tenant "${tenant}" has no config for "${app}". Store one with: pnpm db app-config set ${tenant} --file <config.json>`);
    return { config, tenant, isDemo: false };
  } finally {
    await db.close();
  }
}

export { demoConfig };

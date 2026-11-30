/**
 * Tenant configuration: which applications each tenant has, and the URLs the extension may run on.
 *
 * The extension is built for one tenant (`pnpm ext:build --tenant <id>`) and works only on that tenant's
 * application URLs: no content scripts, no toolbar button and no side panel anywhere else. The same applications
 * are kept in the database (`applications` table) for the answer server; `pnpm db tenants sync` writes this file's
 * entries there. Until a dashboard (or another system) provides tenant configuration, add or change URLs here.
 *
 * Matching uses the scheme and host name; ports are ignored (any port on localhost), and a host may start with
 * "*." to cover its subdomains. Plain data on purpose: the extension imports it without pulling in zod.
 */

export interface TenantApp {
  /** Application id, as in the knowledge pack and the database ("app_…"). */
  id: string;
  name: string;
  environment: string;
  /** Where the application runs. The first one is the origin stored in the database. */
  urls: string[];
}

export interface TenantConfig {
  id: string;
  name: string;
  apps: TenantApp[];
}

export const TENANTS: TenantConfig[] = [
  {
    id: "local",
    name: "Local development",
    apps: [{ id: "app_demo-crm", name: "Demo CRM", environment: "demo", urls: ["http://localhost:4310", "http://127.0.0.1:4310"] }],
  },
  {
    id: "aspire",
    name: "Aspire",
    apps: [{ id: "app_aspire", name: "Aspire (sandbox)", environment: "sandbox", urls: ["https://cloudsandbox.youraspire.com"] }],
  },
  {
    id: "internal",
    name: "Internal test applications",
    apps: [{ id: "app_salesforce-dev", name: "Salesforce (Developer Edition)", environment: "sandbox", urls: ["https://orgfarm-cf476e0881-dev-ed.develop.lightning.force.com"] }],
  },
];

/** The tenant used when a build names none (development and tests). */
export const DEFAULT_TENANT = "local";

export function tenantConfig(id: string): TenantConfig | undefined {
  return TENANTS.find((t) => t.id === id);
}

/** "https://app.example.com:8443/x" → "https://app.example.com" (scheme and host, no port): what the allow-list keeps. */
export function siteOf(url: string): string {
  const s = url.trim();
  if (s.includes("@")) throw new Error(`No user names in application URLs: "${url}"`);
  const wild = /^([a-z][a-z0-9+.-]*:)\/\/\*\.([^/:?#]+)/i.exec(s);
  if (wild) return `${wild[1]!.toLowerCase()}//*.${new URL(`${wild[1]}//${wild[2]}`).hostname}`; // host punycoded like the browser's
  let u: URL;
  try { u = new URL(s); } catch { throw new Error(`Not a URL: "${url}"`); }
  return `${u.protocol}//${u.hostname}`;
}

/** Manifest match pattern for a site ("https://app.example.com/*"). */
export const matchPattern = (site: string) => `${site}/*`;

/** Whether a page URL belongs to one of the allowed sites (scheme + host; "*.example.com" covers subdomains). */
export function urlAllowed(url: string | undefined, sites: readonly string[]): boolean {
  if (!url) return false;
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  return sites.some((s) => {
    const m = /^([a-z][a-z0-9+.-]*:)\/\/(\*\.)?(\[[^\]]+\]|[^/:]+)/i.exec(s);
    if (!m || m[1]!.toLowerCase() !== u.protocol) return false;
    const host = m[3]!.toLowerCase();
    return m[2] ? u.hostname === host || u.hostname.endsWith(`.${host}`) : u.hostname === host;
  });
}

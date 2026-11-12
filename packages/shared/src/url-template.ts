/**
 * Page identity from URLs. Many URLs are ONE page: /accounts/1 and /accounts/2 → /accounts/{id}.
 * Hash routes are kept ("/#/contacts/{id}"); query values are dropped (keys are kept separately) unless
 * the app names them as page-identifying (UrlRules.pageQueryKeys). This is a heuristic, so discovery
 * also compares the scanned contents of two examples (see Page.templateCheck).
 */
export interface TemplateRule { pattern: string; replace: string }

const SEGMENT_RULES: [RegExp, string][] = [
  [/^\d+$/, "{id}"],
  [/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "{uuid}"],
  [/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/, "{recordId}"], // Salesforce-style IDs, only if mixed digits+letters (checked below)
  [/^\d{4}-\d{2}-\d{2}$/, "{date}"],
];

/**
 * Per-app URL rules (from the app config, carried in the knowledge pack so the server and extension
 * identify pages exactly as discovery did):
 *  - templateRules: regex rewrites applied to the path (and hash route).
 *  - pageQueryKeys: query keys whose VALUES name the page ("?module=Accounts&action=EditView"). Their values
 *    become part of the template (ID-like values are templated too); every other query value is dropped.
 */
export interface UrlRules { templateRules?: TemplateRule[] | undefined; pageQueryKeys?: string[] | undefined }

const templatedSegment = (seg: string): string => {
  for (const [re, rep] of SEGMENT_RULES) {
    if (re.test(seg) && (rep !== "{recordId}" || (/\d/.test(seg) && /[a-z]/i.test(seg)))) return rep;
  }
  return seg;
};
const templatedPath = (p: string) => p.split("/").map(templatedSegment).join("/");

/** "#/contacts/12" and "#!/contacts/12" are routes (single-page apps); "#section-2" is just an anchor. */
export function hashRoute(hash: string): string | null {
  const m = hash.match(/^#!?(\/[^?]*)/);
  return m ? m[1]! : null;
}

/**
 * The route part of a URL as a raw string, in the same shape as its template: path, then the hash route
 * ("/#/contacts/12"), then the page-identifying query ("?module=Accounts"). buildUrl fills a template's
 * placeholders from this.
 */
export function rawRoute(rawUrl: string, rules: UrlRules = {}): string {
  const u = new URL(rawUrl);
  let route = u.pathname.length > 1 ? u.pathname.replace(/\/$/, "") : u.pathname;
  const h = hashRoute(u.hash);
  if (h) route += "#" + h;
  const q = pageQuery(u, rules.pageQueryKeys, (v) => v);
  return route + q;
}

function pageQuery(u: URL, keys: string[] | undefined, value: (v: string) => string): string {
  if (!keys?.length) return "";
  const parts = keys.filter((k) => u.searchParams.has(k)).sort().map((k) => `${k}=${value(u.searchParams.get(k) ?? "")}`);
  return parts.length ? "?" + parts.join("&") : "";
}

export function toUrlTemplate(rawUrl: string, extra: TemplateRule[] | UrlRules = []): { template: string; queryKeys: string[]; origin: string } {
  const rules: UrlRules = Array.isArray(extra) ? { templateRules: extra } : extra;
  const u = new URL(rawUrl);
  let path = templatedPath(u.pathname);
  // Single-page apps that route in the hash ("/#/contacts/12"): the hash route is part of the page's identity.
  const h = hashRoute(u.hash);
  if (h) path = (path.length > 1 ? path.replace(/\/$/, "") : path) + "#" + templatedPath(h).replace(/(.)\/$/, "$1");
  for (const r of rules.templateRules ?? []) path = path.replace(new RegExp(r.pattern), r.replace);
  if (path.length > 1 && !h) path = path.replace(/\/$/, "");
  path += pageQuery(u, rules.pageQueryKeys, (v) => (/^[^/]+$/.test(v) && templatedSegment(v) !== v ? templatedSegment(v) : encodeURIComponent(v)));
  return { template: path, queryKeys: [...new Set(u.searchParams.keys())].sort(), origin: u.origin };
}

/** Path + query keys, values removed. Safe to persist. */
export function sanitizedUrl(rawUrl: string): string {
  const u = new URL(rawUrl);
  const keys = [...new Set(u.searchParams.keys())].sort();
  return u.pathname + (keys.length ? "?" + keys.map((k) => `${k}=*`).join("&") : "");
}

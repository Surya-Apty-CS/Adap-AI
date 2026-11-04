/**
 * Page identity from URLs. Many URLs are ONE page: /accounts/1 and /accounts/2 → /accounts/{id}.
 * Query values are dropped (keys are kept separately). This is a heuristic, so discovery
 * also compares the scanned contents of two examples (see Page.templateCheck).
 */
export interface TemplateRule { pattern: string; replace: string }

const SEGMENT_RULES: [RegExp, string][] = [
  [/^\d+$/, "{id}"],
  [/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "{uuid}"],
  [/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/, "{recordId}"], // Salesforce-style IDs, only if mixed digits+letters (checked below)
  [/^\d{4}-\d{2}-\d{2}$/, "{date}"],
];

export function toUrlTemplate(rawUrl: string, extra: TemplateRule[] = []): { template: string; queryKeys: string[]; origin: string } {
  const u = new URL(rawUrl);
  let path = u.pathname
    .split("/")
    .map((seg) => {
      for (const [re, rep] of SEGMENT_RULES) {
        if (re.test(seg) && (rep !== "{recordId}" || (/\d/.test(seg) && /[a-z]/i.test(seg)))) return rep;
      }
      return seg;
    })
    .join("/");
  for (const r of extra) path = path.replace(new RegExp(r.pattern), r.replace);
  if (path.length > 1) path = path.replace(/\/$/, "");
  return { template: path, queryKeys: [...new Set(u.searchParams.keys())].sort(), origin: u.origin };
}

/** Path + query keys, values removed. Safe to persist. */
export function sanitizedUrl(rawUrl: string): string {
  const u = new URL(rawUrl);
  const keys = [...new Set(u.searchParams.keys())].sort();
  return u.pathname + (keys.length ? "?" + keys.map((k) => `${k}=*`).join("&") : "");
}

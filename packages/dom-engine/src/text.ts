/** Text helpers shared by the analyzer. Every string we persist passes through `clean`. */
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
const PHONE = /\+?\d[\d\s().-]{7,}\d/g;
const LONG_TOKEN = /\b[A-Za-z0-9_-]{32,}\b/g; // API keys, JWT parts, session IDs

export function normalizeSpace(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** Collapse whitespace, mask PII-like substrings, truncate. */
export function clean(s: string | null | undefined, max = 80): string {
  if (!s) return "";
  let t = normalizeSpace(s).replace(EMAIL, "[email]").replace(PHONE, "[phone]").replace(LONG_TOKEN, "[token]");
  if (t.length > max) t = t.slice(0, max - 1) + "…";
  return t;
}

/** URL with query VALUES removed. "https://x/a?id=5&t=abc" → "https://x/a?id=*&t=*". */
export function sanitizeUrl(raw: string, base?: string): string {
  try {
    const u = new URL(raw, base);
    // javascript:, mailto:, tel: … have no origin/path; keep just the scheme ("javascript:").
    if (u.protocol !== "http:" && u.protocol !== "https:") return u.protocol;
    const keys = [...new Set([...u.searchParams.keys()])].sort();
    return u.origin + u.pathname + (keys.length ? "?" + keys.map((k) => `${k}=*`).join("&") : "");
  } catch {
    return "";
  }
}

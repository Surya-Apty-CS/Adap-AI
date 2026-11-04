/**
 * Scenario value placeholders, resolved at run time.
 *   {{run}}      → short run ID (repeated runs create distinguishable records)
 *   {{date:+N}}  → today + N days in the app's date format
 * The date format comes from the app when it exposes one (Salesforce: $A.get("$Locale.shortDateFormat")),
 * otherwise US "M/d/yyyy". Typing a date in the user's own format is what a real user does.
 */
import type { Page } from "playwright";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Format a date with Java/Salesforce-style tokens: yyyy yy MMMM MMM MM M dd d. */
export function formatDate(d: Date, pattern: string): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return pattern.replace(/yyyy|yy|MMMM|MMM|MM|M|dd|d/g, (t) => {
    switch (t) {
      case "yyyy": return String(d.getFullYear());
      case "yy": return String(d.getFullYear()).slice(-2);
      case "MMMM": return MONTHS[d.getMonth()]!;
      case "MMM": return MONTHS[d.getMonth()]!.slice(0, 3);
      case "MM": return pad(d.getMonth() + 1);
      case "M": return String(d.getMonth() + 1);
      case "dd": return pad(d.getDate());
      default: return String(d.getDate());
    }
  });
}

export async function appDateFormat(page: Page): Promise<string> {
  const fmt = await page
    .evaluate(() => {
      const a = (window as unknown as { $A?: { get(k: string): unknown } }).$A;
      const f = a?.get?.("$Locale.shortDateFormat") ?? a?.get?.("$Locale.dateFormat");
      return typeof f === "string" ? f : null;
    })
    .catch(() => null);
  return fmt ?? "M/d/yyyy";
}

export function resolveValue(raw: string, ctx: { runTag: string; dateFormat: string; today?: Date }): string {
  return raw
    .replace(/\{\{run\}\}/g, ctx.runTag)
    .replace(/\{\{date:([+-]\d+)\}\}/g, (_, n: string) => {
      const d = new Date(ctx.today ?? new Date());
      d.setDate(d.getDate() + Number(n));
      return formatDate(d, ctx.dateFormat);
    });
}

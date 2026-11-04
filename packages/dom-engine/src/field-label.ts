/**
 * Readable labels for controls whose accessible name is only a placeholder ("Select One", "Search…").
 * Some component libraries render dropdowns with no <label>; their real name is in a wrapper's id/name
 * (`<p-dropdown id="contactType">`). We turn that key into "Contact Type". Pure: used by discovery
 * (stored attributes) and by the doc-runtime label index (live DOM).
 */
const PLACEHOLDER = /^(select|select one|select an? \w+|choose|choose one|pick one|--\s*none\s*--|none|search|type to search|enter (a )?value|this field)$/i;

const WIDGET_WORDS = /^(moment|calendar|date ?picker|picker|dropdown|drop|autocomplete|auto|complete|combo|combobox|select|input|field|ctrl|control|txt|ddl|cmb)$/i;

export const isPlaceholderName = (name: string): boolean => !name.trim() || PLACEHOLDER.test(name.trim().replace(/\s*(\.{3}|…)$/, ""));

/** "contactType" / "contact_type" / "contact-type" → "Contact Type". Null for keys that look generated. */
export function humanizeKey(key: string): string | null {
  const k = key.trim();
  if (k.length < 3 || k.length > 40 || /\d{2,}|^(pr_id|ng-|mat-|cdk-|ui-|p-|react-|ember)|[^A-Za-z0-9_ -]/i.test(k)) return null;
  const all = k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().split(/\s+/);
  if (!all.length || all.some((w) => !/^[A-Za-z]+\d?$/.test(w) || /^(undefined|null|nan|true|false)$/i.test(w))) return null;
  // Widget words ("momentCalendarDueDate" → "Due Date"), as long as something is left.
  const words = all.filter((w) => !WIDGET_WORDS.test(w));
  if (!words.length) return null;
  return words.map((w) => w[0]!.toUpperCase() + w.slice(1).toLowerCase()).join(" ");
}

/** First usable key among candidates (nearest first). */
export function labelFromKeys(keys: (string | undefined | null)[]): string | null {
  for (const k of keys) { const h = k ? humanizeKey(k) : null; if (h) return h; }
  return null;
}

/**
 * Decide which attribute values are stable across reloads, and which fields are sensitive.
 * These are heuristics. The reload check in discovery (scan twice, compare) catches what they miss.
 */

const DYNAMIC_PATTERNS: RegExp[] = [
  /\d{3,}/, // input-4821, row_10023
  /[0-9a-f]{6,}/i, // hex-like runs (only counted if they contain a digit, see below)
  /^ember\d+/, // Ember
  /^:r[0-9a-z]*:$/, // React useId
  /^(react-select|mui|radix|headlessui|aura|downshift)-/i,
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i, // UUID
];

export function isDynamicValue(value: string): boolean {
  return DYNAMIC_PATTERNS.some((re, i) => {
    const m = value.match(re);
    if (!m) return false;
    // The hex rule would flag words like "deadbeef"/"facade"; require at least one digit.
    if (i === 1) return /\d/.test(m[0]);
    return true;
  });
}

/** Attributes worth keeping as identity signals, in priority order. */
export const TEST_ID_ATTRS = ["data-testid", "data-test-id", "data-test", "data-qa", "data-cy"];
const STABLE_CANDIDATE_ATTRS = [...TEST_ID_ATTRS, "id", "name", "type", "role", "aria-label", "placeholder", "title", "for"];

export function collectAttributes(el: Element): { stable: Record<string, string>; unstable: string[] } {
  const stable: Record<string, string> = {};
  const unstable: string[] = [];
  for (const name of STABLE_CANDIDATE_ATTRS) {
    const v = el.getAttribute(name);
    if (v == null || v === "") continue;
    if (isDynamicValue(v)) unstable.push(name);
    else stable[name] = v.slice(0, 80);
  }
  // Other data-* attributes: keep up to 3 static-looking ones (often field API names).
  let extra = 0;
  for (const attr of Array.from(el.attributes)) {
    if (!attr.name.startsWith("data-") || attr.name in stable || TEST_ID_ATTRS.includes(attr.name)) continue;
    if (isDynamicValue(attr.value) || attr.value.length > 40) unstable.push(attr.name);
    else if (extra++ < 3) stable[attr.name] = attr.value;
  }
  return { stable, unstable };
}

const SENSITIVE_NAME = /pass(word)?|passcode|secret|token|api[-_ ]?key|ssn|social.?security|card.?number|credit.?card|cvv|cvc|otp|\bpin\b/i;
const SENSITIVE_AUTOCOMPLETE = /password|one-time-code|cc-(number|csc|exp)/i;

/** True for password/token/payment-like fields. We never read their value, not even "filled or not". */
export function isSensitive(el: Element, accessibleName: string): boolean {
  if (el instanceof HTMLInputElement && el.type === "password") return true;
  const ac = el.getAttribute("autocomplete") ?? "";
  if (SENSITIVE_AUTOCOMPLETE.test(ac)) return true;
  const hints = [el.getAttribute("name"), el.getAttribute("id"), el.getAttribute("aria-label"), accessibleName].join(" ");
  return SENSITIVE_NAME.test(hints);
}

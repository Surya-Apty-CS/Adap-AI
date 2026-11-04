/**
 * Deterministic short hashes for stable IDs.
 * FNV-1a is tiny, fast, dependency-free and works in browsers and Node alike.
 * Two independent 32-bit passes give ~64 bits, enough to make accidental
 * collisions within one app negligible. It is NOT a security hash.
 */
export function fnv1a(input: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function shortHash(input: string): string {
  return fnv1a(input).toString(36).padStart(7, "0") + fnv1a(input, 0x9e3779b9).toString(36).padStart(7, "0");
}

export const pageIdFor = (appId: string, urlTemplate: string) => `pg_${shortHash(`${appId}|${urlTemplate}`)}`;
export const selectorIdFor = (elementId: string, strategy: string, value: string) =>
  `sel_${shortHash(`${elementId}|${strategy}|${value}`)}`;

/**
 * Selector candidates: several independent ways to find the same element, each validated
 * against the live document at scan time (how many elements does it match, is the match
 * really our element?). Identity lives in the element's ID; these are just "addresses".
 */
import { TEST_ID_ATTRS, isDynamicValue } from "./stability.js";
import { shadowHostsOf, shadowRootOf } from "./traverse.js";
import { generatePickerSelectors, jqueryAll, QueryEngine } from "./picker/index.js";
import type { RawSelectorCandidate, ScanOptions } from "./types.js";

const q = (v: string) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/** One path segment for `el`, plus whether it is an "anchor" (unique-ish, stop climbing). */
function segment(el: Element): { css: string; anchor: boolean } {
  const tag = el.tagName.toLowerCase();
  for (const a of TEST_ID_ATTRS) {
    const v = el.getAttribute(a);
    if (v && !isDynamicValue(v)) return { css: `${tag}[${a}=${q(v)}]`, anchor: true };
  }
  const id = el.getAttribute("id");
  if (id && !isDynamicValue(id)) return { css: `${tag}[id=${q(id)}]`, anchor: true };
  let css = tag;
  const name = el.getAttribute("name");
  if (name && !isDynamicValue(name)) css += `[name=${q(name)}]`;
  const parent = el.parentElement ?? (el.parentNode as ParentNode | null);
  if (parent) {
    const same = Array.from(parent.children).filter((c) => c.tagName === el.tagName);
    if (same.length > 1) css += `:nth-of-type(${same.indexOf(el) + 1})`;
  }
  return { css, anchor: false };
}

/** Structural CSS path inside the element's own root (document or shadow root). */
export function cssPath(el: Element): string {
  const root = el.getRootNode();
  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur && cur.getRootNode() === root) {
    const s = segment(cur);
    parts.unshift(s.css);
    if (s.anchor || cur.tagName === "BODY") break;
    cur = cur.parentElement;
  }
  return parts.join(" > ");
}

export function hostPathOf(el: Element): string[] {
  return shadowHostsOf(el).map(cssPath);
}

export interface RoleNameIndex {
  count(role: string, name: string): number;
  first(role: string, name: string): Element | undefined;
}

/** Find every element a candidate matches, entering shadow hosts along the way. */
export function resolveCandidate(
  doc: Document,
  c: Pick<RawSelectorCandidate, "strategy" | "value" | "shadowHostPath">,
  roleIndex: RoleNameIndex,
): Element[] {
  if (c.strategy === "role-name") {
    const { role, name } = JSON.parse(c.value) as { role: string; name: string };
    const n = roleIndex.count(role, name);
    const first = roleIndex.first(role, name);
    return n === 0 || !first ? [] : Array(n).fill(first); // count matters; identity checked on `first` only if unique
  }
  if (c.strategy === "picker-xpath") {
    try {
      const snap = doc.evaluate(c.value, doc, null, 7, null);
      return Array.from({ length: snap.snapshotLength }, (_, i) => snap.snapshotItem(i) as Element);
    } catch { return []; }
  }
  let root: Document | ShadowRoot = doc;
  for (const hostSel of c.shadowHostPath) {
    let hosts: Element[];
    try { hosts = Array.from(root.querySelectorAll(hostSel)); } catch { return []; }
    if (hosts.length !== 1) return [];
    const sr = shadowRootOf(hosts[0]!);
    if (!sr) return [];
    root = sr.root;
  }
  // jQuery: checked across the whole root it lives in (the spec only checks within the parent).
  if (c.strategy === "picker-jquery") { try { return jqueryAll(root, c.value); } catch { return []; } }
  try { return Array.from(root.querySelectorAll(c.value)); } catch { return []; }
}

export function buildCandidates(el: Element, role: string, name: string, doc: Document, roleIndex: RoleNameIndex, opts: ScanOptions = {}, engine = new QueryEngine()): RawSelectorCandidate[] {
  const tag = el.tagName.toLowerCase();
  const raw: Omit<RawSelectorCandidate, "matchCount" | "unique" | "resolvesToTarget">[] = [];
  // Primary: the Studio picker spec selectors. Host selectors also follow the spec (9.1).
  const picked = generatePickerSelectors(el, {
    ...(opts.selectorAttributePriority ? { attributePriority: opts.selectorAttributePriority } : {}),
    ...(opts.excludeDynamicSelectorValues ? { excludeDynamicValues: true } : {}),
    ...(opts.shadowSearchRoot ? { shadowSearchRoot: opts.shadowSearchRoot } : {}),
  }, engine);
  const hostPath = picked.shadowHosts;
  if (picked.css) raw.push({ strategy: "picker-css", value: picked.css, shadowHostPath: hostPath });
  if (picked.xpath) raw.push({ strategy: "picker-xpath", value: picked.xpath, shadowHostPath: [] });
  if (picked.jquery) raw.push({ strategy: "picker-jquery", value: picked.jquery, shadowHostPath: hostPath });
  // Secondary: our earlier semantic candidates, kept as validated fallbacks for self-healing.
  for (const a of TEST_ID_ATTRS) {
    const v = el.getAttribute(a);
    if (v && !isDynamicValue(v)) raw.push({ strategy: "test-id", value: `[${a}=${q(v)}]`, shadowHostPath: hostPath });
  }
  const id = el.getAttribute("id");
  if (id && !isDynamicValue(id)) raw.push({ strategy: "id", value: `[id=${q(id)}]`, shadowHostPath: hostPath });
  if (name) raw.push({ strategy: "role-name", value: JSON.stringify({ role, name }), shadowHostPath: [] });
  const nm = el.getAttribute("name");
  if (nm && !isDynamicValue(nm)) raw.push({ strategy: "name", value: `${tag}[name=${q(nm)}]`, shadowHostPath: hostPath });
  const al = el.getAttribute("aria-label");
  if (al) raw.push({ strategy: "aria-label", value: `${tag}[aria-label=${q(al)}]`, shadowHostPath: hostPath });

  return raw.map((c) => {
    const matches = resolveCandidate(doc, c, roleIndex);
    const unique = matches.length === 1;
    return { ...c, matchCount: matches.length, unique, resolvesToTarget: unique && matches[0] === el };
  });
}

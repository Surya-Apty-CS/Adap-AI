/**
 * Pattern model and writers for the Studio element-picker selector spec
 * (docs/specs/ELEMENT_SELECTOR_GENERATION.md, sections 3 and 7).
 *
 * A Pattern describes ONE element in the chain; a Path is outermost → innermost and its last
 * pattern describes the picked element. The same Path is written as CSS, XPath or jQuery.
 */

export type Format = "css" | "xpath" | "jquery";

export interface Attr {
  name: string;
  /** null = presence only: `[name]` (value had a line break, was ≥ 500 chars, or was stripped). */
  value: string | null;
}

export interface Pattern {
  tag?: string; // lower-case; absent on position patterns
  attrs: Attr[];
  classes: string[];
  position?: { kind: "nth-child" | "nth-of-type"; n: number };
  /** Relationship to the PREVIOUS pattern in the path: direct child (">") or any descendant (" "). */
  relation: "child" | "descendant";
  /** XPath / jQuery only: text conditions (spec 5.5). */
  texts: string[];
  /** XPath only: descendant-path predicates, already written as XPath (spec 5.5). */
  descendants: string[];
}

export const emptyPattern = (tag?: string): Pattern => ({ ...(tag ? { tag } : {}), attrs: [], classes: [], relation: "descendant", texts: [], descendants: [] });

// ------------------------------------------------------------------ CSS (spec 7.1)
/** Spec 7.1 escape set: ' " ` \ / : ? & ! # $ % ^ ( ) [ ] { | } * + ; , . < = > @ ~ */
const CSS_SPECIAL = /['"`\\/:?&!#$%^()[\]{|}*+;,.<=>@~]/g;
export const cssEscape = (s: string) => s.replace(CSS_SPECIAL, "\\$&");

/** Not a valid CSS identifier when it starts with a digit, "--", or "-" followed by a digit. */
export const isValidCssIdent = (s: string) => !/^(\d|--|-\d)/.test(s);

function cssPattern(p: Pattern, first: boolean, fmt: "css" | "jquery"): string {
  let out = !first && p.relation === "child" ? "> " : "";
  out += p.tag ?? "";
  for (const a of p.attrs) out += a.value === null ? `[${cssEscape(a.name)}]` : `[${cssEscape(a.name)}="${cssEscape(a.value)}"]`;
  for (const c of p.classes) out += isValidCssIdent(c) ? `.${cssEscape(c)}` : `[class~="${cssEscape(c)}"]`;
  if (p.position) out += `:${p.position.kind}(${p.position.n})`;
  if (fmt === "jquery") for (const t of p.texts) out += `:contains(${jqString(t)})`;
  return out;
}

export function writeCss(path: Pattern[]): string {
  return path.map((p, i) => cssPattern(p, i === 0, "css")).join(" ");
}

// ------------------------------------------------------------------ jQuery (spec 7.3, 8.2)
export const jqString = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
export function writeJquery(path: Pattern[]): string {
  return path.map((p, i) => cssPattern(p, i === 0, "jquery")).join(" ");
}

// ------------------------------------------------------------------ XPath (spec 7.2)
/** XPath 1.0 has no escapes: pick a quote the value doesn't contain, else concat(). */
export function xpathLiteral(s: string): string {
  if (!s.includes('"')) return `"${s}"`;
  if (!s.includes("'")) return `'${s}'`;
  return `concat(${s.split('"').map((part) => `"${part}"`).join(`, '"', `)})`;
}

function xpathPattern(p: Pattern): string {
  let out = (p.relation === "child" ? "/" : "//") + (p.tag ?? "*");
  for (const a of p.attrs) out += a.value === null ? `[@${a.name}]` : `[@${a.name}=${xpathLiteral(a.value)}]`;
  for (const c of p.classes) out += `[contains(concat(" ",normalize-space(@class)," "),${xpathLiteral(` ${c} `)})]`;
  if (p.position) out += p.position.kind === "nth-child" ? `[(count(preceding-sibling::*)+1) = ${p.position.n}]` : `[${p.position.n}]`;
  for (const t of p.texts) out += `[contains(text(),${xpathLiteral(t)})]`;
  for (const d of p.descendants) out += `[${d}]`;
  return out;
}

/** The whole path starts with "." and patterns are joined with a space. */
export function writeXpath(path: Pattern[]): string {
  return "." + path.map(xpathPattern).join(" ");
}

export function write(path: Pattern[], fmt: Format): string {
  return fmt === "css" ? writeCss(path) : fmt === "xpath" ? writeXpath(path) : writeJquery(path);
}

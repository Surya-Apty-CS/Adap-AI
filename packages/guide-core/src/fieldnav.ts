/**
 * Direct navigation to a field ("open location in purchase receipt", "where is handover notes"):
 * find the field the question means, open the page it lives on and highlight it. No step-by-step guide.
 *
 * Matching (deterministic, no AI):
 *  - Field labels against the question's words, tolerant of plurals, small typos, common synonyms and the
 *    app's glossary aliases. A partial label ("location" → "Inventory Location") is allowed but scores lower.
 *  - The question's other words pick the page: "… in purchase receipt" matches pages whose names, titles or
 *    URL segments say purchasing/receipts (also as an abbreviation: "PR").
 *  - Close candidates are returned as choices instead of guessing.
 *
 * Record pages ("/opportunities/{id}/edit") need a record: taken from the user's current URL when they're
 * on that record. Otherwise the answer asks which record (`record`): a name/number to look up in the list,
 * or "pick it from the list", after which the extension highlights the field.
 */
import { type ElementRef, type KnowledgePack, type Navigate, rawRoute, toUrlTemplate } from "@adap/shared";
import { route, templateOf } from "./plan.js";
import { stem, tokens } from "./text.js";

/** Words that only ask to be shown something; they never name a field. */
const NAV_WORDS = new Set(["open", "show", "take", "go", "goto", "find", "where", "locate", "highlight", "field", "see", "view", "need", "want",
  "get", "bring", "navigate", "page", "screen", "section", "box", "which", "there", "here", "set", "enter", "fill", "change", "update", "put",
  "select", "choose", "record", "look", "lookup", "search", "check", "edit", "modify", "add", "make", "create", "new", "inside", "within", "from", "at", "under", "list", "lists", "tab"]);
/**
 * URL path words that say what kind of page it is, not what it's about (plain words, true for any app). File
 * extensions, one-letter segments and words on most of the app's pages are dropped by rule in pageWords, so no
 * web platform or product needs to be named here.
 */
const PATH_NOISE = new Set(["app", "apps", "index", "home", "new", "edit", "create", "add", "details", "detail", "view", "overview", "list", "search",
  "all", "main", "page", "pages", "ui", "web", "default", "dashboard"]);
/**
 * Generic language synonyms and abbreviations (both directions), true for any application. Business terms
 * ("deal" for an opportunity, "supplier" for a vendor) are the app's own: its glossary aliases, added per pack.
 */
const SYNONYMS: string[][] = [["phone", "telephone", "mobile", "cell"], ["email", "mail"], ["zip", "postcode", "postal"],
  ["qty", "quantity"], ["amt", "amount"], ["desc", "description"], ["no", "number", "num", "nr"], ["dob", "birthday", "birthdate"],
  ["note", "comment", "remark"], ["address", "addr"], ["company", "organization", "organisation"]];
const CREATE = /\b(new|create|add|make|start)\b/i;
/** Words for an app's home page, whatever the app calls it. "home"/"dashboard" alone; "main", "start"… only with "page". */
const HOME_WORDS = new Set(["home", "homepage", "dashboard", "dashboards"].map((w) => tokens(w, true)[0] ?? w));
const HOME_PAGE_WORDS = new Set(["main", "start", "landing", "front"].map((w) => tokens(w, true)[0] ?? w));
const NEW_FORM = /\/(new|create|add)$/i;

type Revealer = NonNullable<Navigate["reveal"]>;
interface Known { label: string; pages: Set<string>; element?: ElementRef; reveal: Map<string, Revealer> }

/** Known fields: discovered controls + fields named in documents (with the pages they were found on). */
function knownFields(pack: KnowledgePack): Map<string, Known> {
  const m = new Map<string, Known>();
  const add = (label: string, pages: string[], element?: ElementRef, reveal?: { page: string; label: string; role: string; element?: ElementRef | undefined }[]) => {
    const k = label.trim().toLowerCase();
    const f = m.get(k) ?? m.set(k, { label: label.trim(), pages: new Set(), reveal: new Map() }).get(k)!;
    pages.forEach((p) => f.pages.add(p));
    if (element && !f.element) f.element = element;
    for (const r of reveal ?? []) if (!f.reveal.has(r.page)) f.reveal.set(r.page, { label: r.label, role: r.role, ...(r.element ? { element: r.element } : {}) });
  };
  for (const f of pack.fields) add(f.label, f.pageTemplates, f.element, f.revealedBy);
  // Document fields discovery found but didn't index (e.g. not visible on arrival): coverage pages as a fallback.
  for (const c of pack.coverage) if (c.found && !m.has(c.label.trim().toLowerCase())) add(c.label, c.pageTemplates);
  return m;
}

// ------------------------------------------------------------------ word matching

/** Edit distance, capped (only small distances matter). */
function lev(a: string, b: string, cap = 3): number {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length]!;
}

class Words {
  private syn = new Map<string, Set<string>>();
  constructor(pack: KnowledgePack) {
    const group = (ws: string[]) => {
      const ts = ws.map((w) => tokens(w, true).join(" ")).filter(Boolean);
      for (const a of ts) for (const b of ts) if (a !== b) (this.syn.get(a) ?? this.syn.set(a, new Set()).get(a)!).add(b);
    };
    SYNONYMS.forEach(group);
    for (const g of pack.glossary) group([g.term, ...g.aliases]);
  }
  /** Same word for a person: equal after stemming, a shared long prefix (purchase/purchasing), a small typo, or a synonym. */
  same(a: string, b: string): boolean {
    if (a === b) return true;
    const short = Math.min(a.length, b.length);
    if (short >= 5) {
      let p = 0;
      while (p < short && a[p] === b[p]) p++;
      if (p >= 5 && p >= short - 1) return true;
    }
    // One slip in a word of 5+ letters ("notse" → "note", "adress" → "address"); two from 8+. Short words must
    // match exactly ("date" is not "data").
    if (Math.max(a.length, b.length) >= 5 && short >= 4 && lev(a, b, 2) <= (short >= 8 ? 2 : 1)) return true;
    return !!this.syn.get(a)?.has(b);
  }
}

/** Words that describe a page: its names, its title (minus words every page shares), its URL path segments. */
function pageWords(pack: KnowledgePack): Map<string, string[]> {
  const titleTokens = (t: string) => tokens(t.replace(/[|–—-]/g, " "));
  // Words in most titles are the app's name ("Acme CRM | …"): not about any page.
  const df = new Map<string, number>();
  for (const p of pack.pages) for (const w of new Set(titleTokens(p.title))) df.set(w, (df.get(w) ?? 0) + 1);
  const common = (w: string) => pack.pages.length >= 4 && (df.get(w) ?? 0) / pack.pages.length > 0.3;
  // Path words: a segment's file extension ("/orders.xyz") is dropped, and so are words on most pages (the app's
  // own prefix, a platform's fixed path parts): they say nothing about one page.
  const pathWords = (t: string) => t.split(/[/#?&=]/).filter((s) => s && !s.includes("{"))
    .flatMap((s) => s.replace(/\.[a-z0-9]{1,5}$/i, "").replace(/([a-z])([A-Z])/g, "$1 $2").split(/[-_.\s]+/)).map((s) => s.toLowerCase()).filter((s) => s.length > 1);
  const segDf = new Map<string, number>();
  for (const p of pack.pages) for (const w of new Set(pathWords(p.template))) segDf.set(w, (segDf.get(w) ?? 0) + 1);
  const commonSeg = (w: string) => pack.pages.length >= 4 && (segDf.get(w) ?? 0) / pack.pages.length > 0.5;
  const out = new Map<string, string[]>();
  for (const p of pack.pages) {
    const segs = pathWords(p.template).filter((s) => !PATH_NOISE.has(s) && !commonSeg(s));
    const into = pack.nav.filter((e) => e.to === p.template && e.kind === "link").map((e) => e.label);
    const ws = [...p.names.flatMap((n) => tokens(n)), ...titleTokens(p.title).filter((w) => !common(w)), ...segs.map(stem), ...into.flatMap((l) => tokens(l))];
    out.set(p.template, [...new Set(ws.filter((w) => !PATH_NOISE.has(w)))]);
  }
  return out;
}

/** Question words explained by a page's words, including an abbreviation of consecutive page words ("pr" = purchasing receipts). */
function contextHits(q: string[], pw: string[], words: Words): Set<string> {
  const hits = new Set<string>();
  for (const t of q) if (pw.some((w) => words.same(t, w))) hits.add(t);
  for (const t of q) {
    if (hits.has(t) || t.length < 2 || t.length > 4 || !/^[a-z]+$/.test(t)) continue;
    for (let i = 0; i + t.length <= pw.length; i++) if (pw.slice(i, i + t.length).map((w) => w[0]).join("") === t) { hits.add(t); break; }
  }
  return hits;
}

// ------------------------------------------------------------------ URLs

/** Fill a template's placeholders from the current URL when it shares the same record path (and query keys). */
export function buildUrl(pack: KnowledgePack, target: string, pageUrl?: string): string | null {
  const rules = pack.urlRules ?? {};
  if (!target.includes("{")) return new URL(target, pack.origin).href;
  if (!pageUrl) return null;
  let cur: URL;
  try { cur = new URL(pageUrl); } catch { return null; }
  if (cur.origin !== pack.origin) return null;
  const [tgtRoute, tgtQuery] = target.split("?") as [string, string | undefined];
  const curTpl = toUrlTemplate(cur.href, rules).template.split("?")[0]!.split("/");
  const curRaw = rawRoute(cur.href, rules).split("?")[0]!.split("/");
  const tgt = tgtRoute.split("/");
  const out = [...tgt];
  for (let i = 0; i < tgt.length; i++) {
    if (!/^\{.+\}$/.test(tgt[i]!)) continue;
    const samePrefix = curTpl.length > i && tgt.slice(0, i + 1).every((s, j) => s === curTpl[j]);
    if (!samePrefix || !curRaw[i]) return null;
    out[i] = curRaw[i]!;
  }
  let query = "";
  if (tgtQuery) {
    // "record={id}": take the value from the current URL's same key (same page family only).
    const parts = tgtQuery.split("&").map((kv) => {
      const [k, v] = kv.split("=") as [string, string];
      if (!/^\{.+\}$/.test(v)) return kv;
      const have = cur.searchParams.get(k);
      return have ? `${k}=${encodeURIComponent(have)}` : null;
    });
    if (parts.some((x) => x === null)) return null;
    query = "?" + parts.join("&");
  }
  return new URL(out.join("/") + query, pack.origin).href;
}

const pageTitle = (pack: KnowledgePack, t: string) => { const p = pack.pages.find((x) => x.template === t); return p?.names[0] ?? p?.title ?? t; };
const titleCase = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());
const singular = (s: string) => s.replace(/ies$/i, "y").replace(/(?<!s)s$/i, "");

/** The list page a record or "new" page belongs to: the nearest record-free page up its path, or what the route passes through. */
function listPageOf(pack: KnowledgePack, target: string, edges: { to: string }[]): string | null {
  const parts = target.split("/");
  for (let n = parts.length - 1; n > 1; n--) {
    const t = parts.slice(0, n).join("/");
    if (!t.includes("{") && pack.pages.some((p) => p.template === t)) return t;
  }
  return [...edges].reverse().find((e) => !e.to.includes("{"))?.to ?? null;
}

/** A record name or number the question already gives: quoted text, or a token with a digit ("PR-1042", "#1042"). */
function recordNameIn(question: string): string | undefined {
  const quoted = question.match(/["“'‘]([^"”'’]{2,60})["”'’]/);
  if (quoted) return quoted[1]!.trim();
  const called = question.match(/\b(?:named|called|titled)\s+(.{2,60}?)(?:[?.!]|$)/i);
  if (called) return called[1]!.trim();
  const id = question.match(/(?:^|\s)#?([A-Za-z]{0,6}[-_ ]?\d[\w-]{0,20})(?=[\s?.!,]|$)/);
  return id ? id[1]!.trim() : undefined;
}

// ------------------------------------------------------------------ resolution

interface Scored { f: Known; page: string; score: number; ctx: Set<string>; partial: boolean; full: number; onNamedPage: boolean }

/**
 * The fields the question can mean, best first: `best` when one clearly wins, otherwise up to 4 close
 * `choices` (each a complete navigation). Both empty when nothing fits.
 */
export function findFieldNavigation(pack: KnowledgePack, question: string, pageUrl?: string): { best: Navigate | null; choices: Navigate[]; strong: boolean } {
  const words = new Words(pack);
  const q = tokens(question);
  const core = q.filter((t) => !NAV_WORDS.has(t));
  if (!core.length) return { best: null, choices: [], strong: false };
  const pw = pageWords(pack);
  const here = templateOf(pack, pageUrl);
  const createIntent = CREATE.test(question);

  const scored: Scored[] = [];
  for (const f of knownFields(pack).values()) {
    const L = tokens(f.label);
    if (!L.length) continue;
    // Filler words may match a label ("Search help"); a label that covers all the question's own words still
    // wins below ("property name field" → Property Name, not a column called "Field Name").
    const pool = q;
    const matched = L.filter((l) => pool.some((t) => words.same(t, l)));
    const m = matched.length;
    if (!m || m < Math.ceil(L.length / 2)) continue;
    // A word typed as it is in the label counts more than a near miss ("status" is not "state").
    // A filler word ("field", "search") matching the label counts little: it says how the user asks, not what for.
    const exact = L.filter((l) => pool.includes(l) && !NAV_WORDS.has(l)).length;
    const filler = L.filter((l) => pool.includes(l) && NAV_WORDS.has(l)).length;
    // Every word the user typed is in this label: the field they named ("property status" → Property Status,
    // not State on the property form, even though "property" also names that page).
    const covers = core.every((t) => L.some((l) => words.same(t, l)));
    let best: Scored | null = null;
    for (const page of f.pages) {
      const ctx = contextHits(core, pw.get(page) ?? [], words);
      // The label must account for a question word the page doesn't ("location" in "location in purchase receipt").
      const residual = core.filter((t) => !ctx.has(t));
      if (!residual.some((t) => matched.some((l) => words.same(t, l)))) continue;
      const u = L.length - m;
      const buildable = page.includes("{") && !!buildUrl(pack, page, pageUrl);
      const score = exact * 3 + filler + (m - exact - filler) * 2 - u * 2 + (u === 0 ? 2 : 0) + (covers ? 3 : 0) + [...ctx].filter((t) => !matched.some((l) => words.same(t, l))).length * 3
        + (page === here ? 1 : 0) + (buildable ? 0.5 : !page.includes("{") ? 0.3 : 0);
      // Partial label ("date" for "Close Date") with no page words to back it up: only a suggestion.
      const partial = u > 0 && ![...ctx].some((t) => !matched.some((l) => words.same(t, l)));
      // On a page the question names, or named in full by the question: either way it stays a candidate.
      const onNamedPage = covers || [...ctx].some((t) => !matched.some((l) => words.same(t, l)));
      if (!best || score > best.score) best = { f, page, score, ctx, partial, full: u === 0 ? m : 0, onNamedPage };
    }
    if (best) scored.push(best);
  }
  if (!scored.length) return { best: null, choices: [], strong: false };
  // The question names a page ("… in purchase receipt", "… in PR-1042"): fields elsewhere aren't what it means.
  if (scored.some((s) => s.onNamedPage)) scored.splice(0, scored.length, ...scored.filter((s) => s.onNamedPage));
  scored.sort((a, b) => b.score - a.score);
  const top = scored[0]!;
  const close = scored.filter((s) => s.score >= top.score - 1).slice(0, 4);
  const toNav = (s: Scored) => navigation(pack, question, pageUrl, s, createIntent);
  // Strong: a long label named in full ("email me about new opportunities"). It beats a process matched only
  // by a verb in the same words ("new … opportunities" is not "create an opportunity" here).
  const strong = close.length === 1 && top.full >= 3;
  if (close.length === 1 && !top.partial) return { best: toNav(top), choices: [], strong };
  return { best: null, choices: close.map(toNav), strong: false };
}

/**
 * The navigation for one known field, chosen by someone else (the AI picking among candidates): its best page
 * for this question (page words, current page, record in context), with the same record/reveal handling.
 */
export function navigationToField(pack: KnowledgePack, label: string, question: string, pageUrl?: string): Navigate | null {
  const f = knownFields(pack).get(label.trim().toLowerCase());
  if (!f) return null;
  const words = new Words(pack);
  const core = tokens(question).filter((t) => !NAV_WORDS.has(t));
  const pw = pageWords(pack);
  const here = templateOf(pack, pageUrl);
  let best: Scored | null = null;
  for (const page of f.pages) {
    const ctx = contextHits(core, pw.get(page) ?? [], words);
    const score = ctx.size * 3 + (page === here ? 1 : 0) + (page.includes("{") && buildUrl(pack, page, pageUrl) ? 0.5 : !page.includes("{") ? 0.3 : 0);
    if (!best || score > best.score) best = { f, page, score, ctx, partial: false, full: 0, onNamedPage: ctx.size > 0 };
  }
  return best ? navigation(pack, question, pageUrl, best, CREATE.test(question)) : null;
}

/**
 * Fields as candidates for the AI: label + where it is (page names), at most `max`. When the question names a
 * page ("… on a receipt"), only fields on the best-matching pages: the same rule the deterministic matcher uses,
 * so the AI isn't tempted by a similar field elsewhere.
 */
export function fieldCandidates(pack: KnowledgePack, max = 300, question = ""): { label: string; where: string }[] {
  let fields = [...knownFields(pack).values()];
  const core = tokens(question).filter((t) => !NAV_WORDS.has(t));
  if (core.length) {
    const words = new Words(pack);
    const hits = new Map([...pageWords(pack)].map(([t, pw]) => [t, contextHits(core, pw, words).size]));
    const most = Math.max(0, ...hits.values());
    const named = new Set([...hits].filter(([, n]) => n > 0 && n === most).map(([t]) => t));
    const onNamed = fields.filter((f) => [...f.pages].some((p) => named.has(p)));
    if (onNamed.length) fields = onNamed;
  }
  return fields.slice(0, max).map((f) => ({ label: f.label, where: [...f.pages].slice(0, 3).map((p) => pageTitle(pack, p)).join("; ") }));
}

/** One clear field for the question, or null (none, or ambiguous: see findFieldNavigation for the choices). */
export function resolveFieldNavigation(pack: KnowledgePack, question: string, pageUrl?: string): Navigate | null {
  return findFieldNavigation(pack, question, pageUrl).best;
}

function navigation(pack: KnowledgePack, question: string, pageUrl: string | undefined, s: Scored, createIntent: boolean): Navigate {
  const { f, page: target } = s;
  const here = templateOf(pack, pageUrl);
  const url = target === here ? (pageUrl ?? null) : buildUrl(pack, target, pageUrl);
  const from = here ?? pack.homeTemplate;
  const edges = route(pack, from, target) ?? [];
  const path = edges.map((e) => (e.kind === "choice" ? "pick a record" : e.inNavigation ? `${e.label} (navigation bar)` : e.label));
  const nav: Navigate = {
    label: f.label, targetTemplate: target, targetTitle: pageTitle(pack, target), url, path,
    ...(here ? { fromTitle: pageTitle(pack, here) } : {}),
    alsoOn: [...f.pages].filter((p) => p !== target).map((p) => pageTitle(pack, p)),
    ...(f.element && f.element.framePath.length === 0 ? { element: f.element } : {}),
    ...(f.reveal.get(target) ? { reveal: f.reveal.get(target)! } : {}),
  };
  const tip = pack.tips.find((t) => t.anchor.label.toLowerCase() === f.label.toLowerCase());
  if (tip) nav.tipId = tip.id;

  // A record's field without a record in context: ask which record. Also when the field was only seen on the
  // "New …" form but the question is about an existing record of that kind ("location in purchase receipt").
  const aboutRecord = !url || (NEW_FORM.test(target) && !createIntent && s.ctx.size > 0 && target !== here);
  const list = aboutRecord ? listPageOf(pack, target, edges) : null;
  if (aboutRecord) {
    const listUrl = list ? new URL(list, pack.origin).href : new URL(pack.homeTemplate, pack.origin).href;
    nav.url = null;
    nav.fallbackUrl = listUrl;
    // What the user calls the record: their own words when the question names it, else the list's name.
    const object = objectName(question, s.ctx, new Set([...pageWords(pack).values()].flat()))
      ?? titleCase(singular(list ? pageTitle(pack, list) : "record"));
    const name = recordNameIn(question);
    nav.record = { object, listUrl, listTitle: list ? pageTitle(pack, list) : pageTitle(pack, pack.homeTemplate), ...(name ? { name } : {}) };
    nav.note = `"${f.label}" is on each ${object}'s page. Tell me which ${object} (its name or number), or Open the record you want from this list and I'll highlight ${f.label} there.`;
  }
  return nav;
}

/**
 * The record kind in the user's own words: the question words that matched the page ("purchase receipts" →
 * "Purchase Receipt"), singular and title-cased; an abbreviation stays upper-case ("PR"). Null if none.
 */
function objectName(question: string, ctx: Set<string>, allPageWords: Set<string>): string | null {
  const out: string[] = [];
  for (const raw of question.split(/\s+/)) {
    const w = raw.replace(/[^\p{L}\p{N}-]/gu, "");
    if (!w || !ctx.has(stem(w.toLowerCase()))) continue;
    // "PR", "po", "GRN": short, typed in capitals or without vowels after the first letter. "deal" is a word.
    const abbreviation = w.length <= 4 && !allPageWords.has(stem(w.toLowerCase())) && (w === w.toUpperCase() || !/[aeiouy]/i.test(w.slice(1)));
    const word = abbreviation ? w.toUpperCase() : titleCase(singular(w.toLowerCase()));
    if (out.at(-1) !== word) out.push(word);
  }
  return out.length ? out.join(" ") : null;
}

/** "Take me home", "go to the main page", "open the dashboard": the app's home page, whatever it is called there. */
export function isHomeQuestion(question: string): boolean {
  const own = tokens(question).filter((t) => !NAV_WORDS.has(t) && !["page", "screen", "back", "my"].includes(t));
  // "how do I get started" is not about a page: start/main/front/landing mean home only as "… page"/"… screen".
  const saysPage = /\b(page|screen)\b/i.test(question);
  return own.length > 0 && own.every((t) => HOME_WORDS.has(t) || (saysPage && HOME_PAGE_WORDS.has(t)));
}

/**
 * The page named by the question explains all its words ("take me to the invoices page", "payments",
 * "the opportunities list"): the page is meant, not a field that shares a word with it. A question that says
 * "field" (or box, input, dropdown) means a field.
 */
export function pageIsTheWholeQuestion(pack: KnowledgePack, question: string, nav: Navigate): boolean {
  if (/\b(field|box|input|dropdown|checkbox|column)\b/i.test(question)) return false;
  const core = tokens(question).filter((t) => !NAV_WORDS.has(t));
  if (!core.length) return false;
  const words = new Words(pack);
  const pw = [...(pageWords(pack).get(nav.targetTemplate) ?? []), ...tokens(nav.targetTitle)];
  return core.every((t) => pw.some((w) => words.same(t, w)));
}

/**
 * "Take me to Invoices" / "new invoice": the question names a page (by the links that
 * lead to it, or the words in its address). Open it directly. When the user wants to create something
 * and the page has a "New …" button, highlight that button: the next best thing until the form itself has
 * been discovered.
 */
export function resolvePageNavigation(pack: KnowledgePack, question: string, pageUrl?: string): Navigate | null {
  const q = new Set(tokens(question));
  // A page the question names exactly ("Dashboard" under Reports, not the home page) is that page, not home.
  const ownWords = [...q].filter((t) => !NAV_WORDS.has(t) && !["page", "screen", "back", "my"].includes(t));
  const namedExactly = pack.pages.some((p) => p.template !== pack.homeTemplate && !p.template.includes("{")
    && p.names.some((n) => { const nt = new Set(tokens(n)); return nt.size === ownWords.length && ownWords.every((t) => nt.has(t)); }));
  if (!namedExactly && isHomeQuestion(question)) {
    const home = pack.pages.find((p) => p.template === pack.homeTemplate);
    const here = templateOf(pack, pageUrl);
    const edges = route(pack, here ?? pack.homeTemplate, pack.homeTemplate) ?? [];
    return {
      label: home?.names[0] ?? "Home", targetTemplate: pack.homeTemplate, targetTitle: home?.names[0] ?? pageTitle(pack, pack.homeTemplate),
      url: here === pack.homeTemplate ? (pageUrl ?? null) : new URL(pack.homeTemplate, pack.origin).href,
      path: edges.map((e) => (e.kind === "choice" ? "pick a record" : e.inNavigation ? `${e.label} (navigation bar)` : e.label)),
      alsoOn: [], pageOnly: true, ...(here ? { fromTitle: pageTitle(pack, here) } : {}),
    };
  }
  let best = 0;
  let hits: { page: KnowledgePack["pages"][number]; name: string }[] = [];
  const createIntent = CREATE.test(question);
  for (const page of pack.pages) {
    // "New Purchase Receipt" (a create form) only answers a create question; "purchase receipts" is the list.
    if (page.template.includes("{") || (NEW_FORM.test(page.template) && !createIntent)) continue;
    for (const name of page.names) {
      const t = tokens(name);
      if (!t.length || !t.every((x) => q.has(x))) continue;
      if (t.length > best) { best = t.length; hits = [{ page, name }]; } else if (t.length === best && !hits.some((h) => h.page === page)) hits.push({ page, name });
    }
  }
  // A name explains only some of the question's words ("recent activity" names Activities only partly): a page
  // whose words explain all of them is the one meant ("See all recent activity").
  if (hits.length) {
    const words = new Words(pack);
    const core = [...q].filter((t) => !NAV_WORDS.has(t));
    const pws = pageWords(pack);
    const explains = (t: string) => contextHits(core, [...(pws.get(t) ?? []), ...pack.pages.find((p) => p.template === t)!.names.flatMap((n) => tokens(n))], words).size === core.length;
    if (core.length && !hits.some((h) => explains(h.page.template))) {
      const all = pack.pages.filter((p) => !p.template.includes("{") && !NEW_FORM.test(p.template) && explains(p.template));
      if (all.length === 1) hits = [{ page: all[0]!, name: all[0]!.names[0] ?? titleCase(core.join(" ")) }];
    }
  }
  if (!hits.length) {
    // No link names it: the words of its address ("purchase receipts" → /app/purchasing/receipts), all of
    // the question's own words explained, and exactly one page that fits best.
    const words = new Words(pack);
    const core = [...q].filter((t) => !NAV_WORDS.has(t));
    const pws = pageWords(pack);
    let top = 0;
    let found: KnowledgePack["pages"][number][] = [];
    for (const page of pack.pages) {
      if (page.template.includes("{") || NEW_FORM.test(page.template) || !core.length) continue;
      const ctx = contextHits(core, pws.get(page.template) ?? [], words);
      if (ctx.size !== core.length) continue;
      const tightness = core.length * 10 - (pws.get(page.template)?.length ?? 0); // fewer extra words: closer fit
      if (tightness > top || !found.length) { top = tightness; found = [page]; } else if (tightness === top) found.push(page);
    }
    if (found.length === 1) hits = [{ page: found[0]!, name: found[0]!.names[0] ?? titleCase(core.join(" ")) }];
  }
  // "new purchase receipt" names both the list and its New form: a create question means the form.
  if (hits.length > 1 && createIntent) { const forms = hits.filter((h) => NEW_FORM.test(h.page.template)); if (forms.length === 1) hits = forms; }
  if (hits.length !== 1) return null;
  const { page, name } = hits[0]!;
  const here = templateOf(pack, pageUrl);
  const from = here ?? pack.homeTemplate;
  const edges = route(pack, from, page.template) ?? [];
  const path = edges.map((e) => (e.kind === "choice" ? "pick a record" : e.inNavigation ? `${e.label} (navigation bar)` : e.label));
  const url = here === page.template ? (pageUrl ?? null) : new URL(page.template, pack.origin).href;
  const base = {
    targetTemplate: page.template, targetTitle: name, url, path, alsoOn: [],
    ...(here ? { fromTitle: pageTitle(pack, here) } : {}),
  };
  // Create intent + a "New …" button: point at the button. Prefer one that names the object ("New Invoice").
  const opener = CREATE.test(question)
    ? page.openers.find((o) => tokens(o.label).some((x) => q.has(x))) ?? (page.openers.length === 1 ? page.openers[0] : undefined)
    : undefined;
  if (opener) {
    const object = question.replace(/^.*?\b(new|create|add|make|enter|record|log|start)\b\s*(an?\s+)?/i, "").replace(/[?.!]+$/, "").trim() || name;
    return { ...base, label: opener.label, element: opener.element,
      message: `To create a **${object}**, click **${opener.label}** here. I haven't learned that form's fields yet, so I can't guide you through them.` };
  }
  return { ...base, label: name, pageOnly: true };
}

/**
 * The navigation to one known page, chosen by someone else (the AI agent naming a page template). A record page
 * ("/accounts/{id}") opens only when the current URL supplies the record; otherwise null. `opener`: the label of one
 * of the page's "New …" buttons to point at once there.
 */
export function navigationToPage(pack: KnowledgePack, template: string, pageUrl?: string, opener?: string): Navigate | null {
  const page = pack.pages.find((p) => p.template === template);
  if (!page) return null;
  const here = templateOf(pack, pageUrl);
  const url = here === template ? (pageUrl ?? null) : buildUrl(pack, template, pageUrl);
  if (!url) return null;
  const edges = route(pack, here ?? pack.homeTemplate, template) ?? [];
  const name = page.names[0] ?? pageTitle(pack, template);
  const base = {
    targetTemplate: template, targetTitle: name, url, alsoOn: [],
    path: edges.map((e) => (e.kind === "choice" ? "pick a record" : e.inNavigation ? `${e.label} (navigation bar)` : e.label)),
    ...(here ? { fromTitle: pageTitle(pack, here) } : {}),
  };
  const o = opener ? page.openers.find((x) => x.label.trim().toLowerCase() === opener.trim().toLowerCase()) : undefined;
  return o ? { ...base, label: o.label, element: o.element } : { ...base, label: name, pageOnly: true };
}

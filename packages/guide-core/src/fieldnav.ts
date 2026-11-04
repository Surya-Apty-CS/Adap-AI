/**
 * Direct navigation to a field: when a question names exactly one known field, open the page it lives
 * on (built from the stored page URL template) and highlight it. No step-by-step guide.
 *
 * Record pages ("/opportunities/{id}/edit") need a record ID: it is taken from the user's current URL
 * when they're on that record; otherwise we open the closest list page instead of guessing a record.
 */
import { type Answer, type ElementRef, type KnowledgePack, toUrlTemplate } from "@adap/shared";
import { route, templateOf } from "./plan.js";
import { tokens } from "./text.js";

type Navigate = NonNullable<Answer["navigate"]>;

/** Known fields: discovered controls + fields named in documents (with the pages they were found on). */
function knownFields(pack: KnowledgePack): Map<string, { label: string; pages: Set<string>; element?: ElementRef }> {
  const m = new Map<string, { label: string; pages: Set<string>; element?: ElementRef }>();
  const add = (label: string, pages: string[], element?: ElementRef) => {
    const k = label.trim().toLowerCase();
    const f = m.get(k) ?? m.set(k, { label: label.trim(), pages: new Set() }).get(k)!;
    pages.forEach((p) => f.pages.add(p));
    if (element && !f.element) f.element = element;
  };
  for (const f of pack.fields) add(f.label, f.pageTemplates, f.element);
  // Document fields discovery found but didn't index (e.g. not visible on arrival): coverage pages as a fallback.
  for (const c of pack.coverage) if (c.found && !m.has(c.label.trim().toLowerCase())) add(c.label, c.pageTemplates);
  return m;
}

/** Fill a template's placeholders from the current URL when it shares the same record path. */
export function buildUrl(pack: KnowledgePack, target: string, pageUrl?: string): string | null {
  if (!target.includes("{")) return new URL(target, pack.origin).href;
  if (!pageUrl) return null;
  let cur: URL;
  try { cur = new URL(pageUrl); } catch { return null; }
  if (cur.origin !== pack.origin) return null;
  const curTpl = toUrlTemplate(cur.href).template.split("/");
  const curRaw = cur.pathname.replace(/\/$/, "").split("/");
  const tgt = target.split("/");
  const out = [...tgt];
  for (let i = 0; i < tgt.length; i++) {
    if (!/^\{.+\}$/.test(tgt[i]!)) continue;
    const samePrefix = curTpl.length > i && tgt.slice(0, i + 1).every((s, j) => s === curTpl[j]);
    if (!samePrefix || !curRaw[i]) return null;
    out[i] = curRaw[i]!;
  }
  return new URL(out.join("/"), pack.origin).href;
}

const pageTitle = (pack: KnowledgePack, t: string) => { const p = pack.pages.find((x) => x.template === t); return p?.names[0] ?? p?.title ?? t; };

export function resolveFieldNavigation(pack: KnowledgePack, question: string, pageUrl?: string): Navigate | null {
  const q = new Set(tokens(question));
  const fields = knownFields(pack);
  let best = 0;
  let hits: { label: string; pages: Set<string>; element?: ElementRef }[] = [];
  for (const f of fields.values()) {
    const t = tokens(f.label);
    if (!t.length || !t.every((x) => q.has(x)) || !f.pages.size) continue;
    if (t.length > best) { best = t.length; hits = [f]; } else if (t.length === best) hits.push(f);
  }
  if (hits.length !== 1) return null; // none, or ambiguous ("date" → Close Date / Due Date …): no direct jump
  const f = hits[0]!;
  const here = templateOf(pack, pageUrl);
  const pages = [...f.pages];
  // Current page first; then pages that need no record; then record pages fillable from the current URL.
  const target = (here && f.pages.has(here) ? here : undefined)
    ?? pages.find((p) => !p.includes("{"))
    ?? pages.find((p) => buildUrl(pack, p, pageUrl))
    ?? pages[0]!;
  const url = target === here ? (pageUrl ?? null) : buildUrl(pack, target, pageUrl);
  const from = here ?? pack.homeTemplate;
  const edges = route(pack, from, target) ?? [];
  const path = edges.map((e) => (e.kind === "choice" ? "pick a record" : e.inNavigation ? `${e.label} (navigation bar)` : e.label));
  const nav: Navigate = {
    label: f.label, targetTemplate: target, targetTitle: pageTitle(pack, target), url, path,
    ...(here ? { fromTitle: pageTitle(pack, here) } : {}),
    alsoOn: pages.filter((p) => p !== target).map((p) => pageTitle(pack, p)),
    ...(f.element && f.element.framePath.length === 0 ? { element: f.element } : {}),
  };
  const tip = pack.tips.find((t) => t.anchor.label.toLowerCase() === f.label.toLowerCase());
  if (tip) nav.tipId = tip.id;
  if (!url) {
    // Record page without a record in context: open the last record-free page on the route (the list).
    const list = [...edges].reverse().find((e) => !e.to.includes("{"))?.to ?? (!from.includes("{") ? from : pack.homeTemplate);
    nav.fallbackUrl = new URL(list, pack.origin).href;
    nav.note = `"${f.label}" is on a specific record's ${pageTitle(pack, target)} page. Open the record you want from this list, then ask again.`;
  }
  return nav;
}

const CREATE = /\b(new|create|add|make|enter|record|log|start)\b/i;

/**
 * "Take me to Invoices" / "new invoice": the question names a page (by the links that
 * lead to it). Open it directly. When the user wants to create something and the page has a "New …"
 * button, highlight that button: the next best thing until the form itself has been discovered.
 */
export function resolvePageNavigation(pack: KnowledgePack, question: string, pageUrl?: string): Navigate | null {
  const q = new Set(tokens(question));
  let best = 0;
  let hits: { page: KnowledgePack["pages"][number]; name: string }[] = [];
  for (const page of pack.pages) {
    if (page.template.includes("{")) continue;
    for (const name of page.names) {
      const t = tokens(name);
      if (!t.length || !t.every((x) => q.has(x))) continue;
      if (t.length > best) { best = t.length; hits = [{ page, name }]; } else if (t.length === best && !hits.some((h) => h.page === page)) hits.push({ page, name });
    }
  }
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

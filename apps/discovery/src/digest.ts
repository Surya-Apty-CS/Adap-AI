/**
 * Page digests: what discovery learned about one page, written for a reader who will explain the page
 * and its processes in on-screen words (Claude in a session, the API later, or a person).
 * Not the DOM and no values: labels, roles, areas, options, what each click did, and what was not tried.
 * Element IDs are included so stories can link a step to the element it was written from.
 */
import type { DiscoveryRun, InteractionObservation, Page, UIElement } from "@adap/shared";
import { fieldLabel } from "./knowledge.js";
import { classifyRisk, isFormOpener, PANEL_OPENER } from "./risk.js";

/** Anything with the run's collections: a finished DiscoveryRun or a live RunState snapshot. */
export interface DigestSource {
  pages: Page[];
  elements: Map<string, UIElement>;
  interactions: DiscoveryRun["interactions"];
  observations: DiscoveryRun["observations"];
}
export const sourceOf = (run: DiscoveryRun): DigestSource => ({
  pages: run.pages, elements: new Map(run.elements.map((e) => [e.id, e])), interactions: run.interactions, observations: run.observations,
});

const isNav = (e: UIElement) => !!e.context.landmark?.match(/^(navigation|banner)/);
const areaOf = (e: UIElement) => e.context.dialog ? `dialog "${e.context.dialog}"` : e.context.form ? `form "${e.context.form}"`
  : e.context.heading ? `section "${e.context.heading}"` : e.context.landmark ?? "page";

function line(e: UIElement, tplOf: (href?: string) => string | null): string {
  const label = fieldLabel(e) || "(no label)";
  const bits = [`${e.role} "${label}"`];
  if (label !== e.accessibleName.trim() && e.accessibleName.trim()) bits.push(`(shown as "${e.accessibleName.trim()}")`);
  if (e.state.required) bits.push("required");
  if (!e.state.enabled) bits.push("disabled");
  if (e.sensitive) bits.push("sensitive");
  if (e.options?.length) bits.push(`options: ${e.options.slice(0, 25).join(" | ")}${e.options.length > 25 ? ` | …(${e.options.length})` : ""}`);
  if (e.role === "link") { const t = tplOf(e.href); if (t) bits.push(`→ ${t}`); }
  const risk = classifyRisk(e);
  if (risk !== "safe" && risk !== "input") bits.push(`[${risk}]`);
  return `- ${bits.join(" · ")} \`${e.id}\``;
}

function group(els: UIElement[], tplOf: (href?: string) => string | null): string[] {
  const by = new Map<string, UIElement[]>();
  for (const e of els) (by.get(areaOf(e)) ?? by.set(areaOf(e), []).get(areaOf(e))!).push(e);
  return [...by].flatMap(([area, list]) => {
    // Repeated unlabeled controls (row icons in a list) are one line, not twenty.
    const unlabeled = list.filter((e) => !fieldLabel(e));
    const rest = list.filter((e) => fieldLabel(e));
    const rows = rest.map((e) => line(e, tplOf));
    if (unlabeled.length > 2) {
      const roles = [...new Set(unlabeled.map((e) => e.role))].join("/");
      rows.push(`- ${unlabeled.length} unlabeled ${roles} control(s) (likely per-row icons) \`${unlabeled[0]!.id}\`…`);
    } else rows.push(...unlabeled.map((e) => line(e, tplOf)));
    return [`#### ${area}`, ...rows];
  });
}

/** Labels of links/buttons present on most pages: the app's global navigation (listed once, in the index). */
export function globalControls(src: DigestSource): Set<string> {
  const pages = src.pages.filter((p) => p.urlTemplate.startsWith("/"));
  if (pages.length < 4) return new Set();
  const count = new Map<string, number>();
  for (const p of pages) {
    const keys = new Set(p.elementIds.map((id) => src.elements.get(id)!).filter((e) => e && e.state.visible && ["link", "button", "menuitem"].includes(e.role) && fieldLabel(e)
      // List tools (Filter, Sort, …) and "New …" belong to each page, even when every list page has them.
      && !PANEL_OPENER.test(fieldLabel(e)) && !isFormOpener(fieldLabel(e))).map((e) => `${e.role}|${fieldLabel(e)}`));
    for (const k of keys) count.set(k, (count.get(k) ?? 0) + 1);
  }
  return new Set([...count].filter(([, n]) => n >= pages.length * 0.6).map(([k]) => k));
}

export function pageDigest(src: DigestSource, pageId: string, opts: { includeNav?: boolean; global?: Set<string> } = {}): string {
  const pg = src.pages.find((p) => p.id === pageId);
  if (!pg) return "";
  const tplById = new Map(src.pages.map((p) => [p.id, p.urlTemplate]));
  const tplOf = (href?: string) => { try { return href ? new URL(href).pathname : null; } catch { return href ?? null; } };
  const els = pg.elementIds.map((id) => src.elements.get(id)!).filter(Boolean);
  const isGlobal = (e: UIElement) => !opts.includeNav && !!opts.global?.has(`${e.role}|${fieldLabel(e)}`);
  const onArrival = els.filter((e) => e.state.visible && (opts.includeNav || !isNav(e)) && !isGlobal(e));
  const nav = els.filter((e) => e.state.visible && isNav(e));
  const obsByInt = new Map(src.observations.filter((o): o is InteractionObservation => o.kind === "interaction").map((o) => [o.interactionId, o]));
  const incoming = src.pages.flatMap((p) => p.outgoingLinks.filter((l) => l.toPageId === pg.id && l.viaElementId).map((l) => {
    const e = src.elements.get(l.viaElementId!);
    return e ? `"${fieldLabel(e)}" on ${p.urlTemplate}` : null;
  })).filter((x): x is string => !!x);

  const out: string[] = [
    `## Page ${pg.urlTemplate}`,
    `Title: ${pg.title || "(none)"}${pg.headings.length ? ` · Headings: ${pg.headings.slice(0, 6).join(" | ")}` : ""}`,
    incoming.length ? `Reached from: ${[...new Set(incoming)].slice(0, 8).join("; ")}` : "Reached from: (start page or not linked)",
    "",
    `### On arrival (${onArrival.length} visible controls${nav.length && !opts.includeNav ? `; navigation bar: ${[...new Set(nav.map(fieldLabel))].slice(0, 30).join(", ")}` : ""}${opts.global?.size && !opts.includeNav ? "; app-wide navigation: see INDEX.md" : ""})`,
    ...group(onArrival, tplOf),
    "",
    "### What clicks did",
  ];
  const tried = src.interactions.filter((i) => i.pageId === pg.id && i.source === "safe-probe" && i.decision === "executed");
  if (!tried.length) out.push("- (nothing clicked on this page yet)");
  for (const i of src.interactions.filter((x) => x.pageId === pg.id && x.targetQuery?.role === "row" && x.decision !== "executed")) out.push(`- first row of the list → not opened: ${i.decisionReason}`);
  for (const i of tried) {
    const o = obsByInt.get(i.id);
    if (!i.targetElementId && i.targetQuery?.role === "row" && o) {
      out.push(`- **first row of the list** (a record) → ${o.navigatedToPageId ? `opens ${tplById.get(o.navigatedToPageId)}` : `shows ${o.newlyVisibleElementIds.length} control(s) on this page`}`);
      continue;
    }
    const e = i.targetElementId ? src.elements.get(i.targetElementId) : undefined;
    if (!e || !o) continue;
    const head = `- **${e.role} "${fieldLabel(e)}"** \`${e.id}\`${/options|peek/i.test(i.decisionReason) ? " (opened to read its options)" : ""}`;
    if (o.outcome === "error") { out.push(`${head} → failed: ${o.outcomeDetail.slice(0, 120)}`); continue; }
    if (o.navigatedToPageId) { out.push(`${head} → goes to ${tplById.get(o.navigatedToPageId)}`); continue; }
    const shown = o.newlyVisibleElementIds.map((id) => src.elements.get(id)!).filter((x) => x && !isNav(x));
    const hidden = o.newlyHiddenElementIds.length;
    if (!shown.length) { out.push(`${head} → no visible change${hidden ? ` (${hidden} control(s) hidden)` : ""}${o.validationMessages.length ? `; messages: ${o.validationMessages.join(" | ")}` : ""}`); continue; }
    out.push(`${head} → shows ${shown.length} control(s):`, ...group(shown, tplOf).map((l) => `  ${l}`));
    if (o.validationMessages.length) out.push(`  messages: ${o.validationMessages.join(" | ")}`);
  }
  const refused = src.interactions.filter((i) => i.pageId === pg.id && i.decision !== "executed" && i.targetElementId)
    .map((i) => src.elements.get(i.targetElementId!)).filter((e): e is UIElement => !!e && e.state.visible && !isNav(e) && classifyRisk(e) !== "safe");
  if (refused.length) out.push("", `### Not clicked (could change data): ${[...new Set(refused.map((e) => `${fieldLabel(e)} [${classifyRisk(e)}]`))].join(", ")}`);
  return out.join("\n");
}

/** Every page, plus an index line per page (for a quick overview before reading details). */
export function appDigest(src: DigestSource): { index: string; pages: { template: string; file: string; text: string }[] } {
  const pages = src.pages.filter((p) => p.urlTemplate.startsWith("/"));
  const file = (t: string) => `${t.replace(/^\//, "").replace(/[{}]/g, "").replace(/[^a-z0-9]+/gi, "_") || "root"}.md`;
  const global = globalControls(src);
  const out = pages.map((p) => ({ template: p.urlTemplate, file: file(p.urlTemplate), text: pageDigest(src, p.id, { global }) }));
  const index = [
    ...(global.size ? ["# App-wide navigation (on most pages)", [...global].map((k) => k.replace("|", " \"")).map((k) => `${k}"`).join(", "), ""] : []),
    "# Pages", ...pages.map((p) => {
    const probes = src.interactions.filter((i) => i.pageId === p.id && i.source === "safe-probe" && i.decision === "executed").length;
    return `- ${p.urlTemplate} · ${p.title} · ${p.elementIds.length} elements · ${probes} click(s) explored → ${file(p.urlTemplate)}`;
  })].join("\n");
  return { index, pages: out };
}

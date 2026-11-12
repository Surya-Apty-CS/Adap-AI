/**
 * Coverage: every section of the app (its list page) × the operations a user does there (create, view,
 * edit, delete, find/filter), with what discovery reached and which stories cover it. Answers "can the tool
 * guide through everything?" and shows what the next discovery run or story pass must fill in.
 */
import type { DiscoveryRun, InteractionObservation, ProcessStory, UIElement } from "@adap/shared";
import { fieldLabel } from "./knowledge.js";
import { classifyRisk, isEditOpener, isFormOpener, isMenuFormOpener } from "./risk.js";

export type Op = "create" | "view" | "edit" | "delete" | "find";
export const OPS: Op[] = ["create", "view", "edit", "delete", "find"];

export interface Cell { seen: boolean; detail: string; stories: { id: string; status: string }[] }
export interface SectionRow { template: string; name: string; recordTemplate: string | null; cells: Record<Op, Cell> }

const OP_WORDS: Record<Op, RegExp> = {
  create: /\b(create|add|new|log|record|enter)\b/i,
  view: /\b(view|open|see|look|find|search)\b/i,
  edit: /\b(edit|update|change|modify)\b/i,
  delete: /\b(delete|remove|archive|deactivate)\b/i,
  find: /\b(find|search|filter|sort|group|narrow)\b/i,
};
export const opsOfStory = (s: ProcessStory): Op[] => OPS.filter((op) => [...s.verbs, s.title].some((w) => OP_WORDS[op].test(w)));

/** The coverage parts of an app's UI profile (app config `ui`): extra list markers, extra non-record delete words. */
export interface CoverageUi { listPageMarkers?: string[]; notRecordDeleteWords?: string[] }
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function coverage(run: DiscoveryRun, stories: ProcessStory[], status: Record<string, string>, ui: CoverageUi = {}): SectionRow[] {
  // A list page has a Filter control or a search box (a text field, not a header's Search button), or one of
  // the app's own list markers (UI profile).
  const own = new Set((ui.listPageMarkers ?? []).map((m) => m.trim().toLowerCase()));
  const isListMarker = (e: UIElement) => {
    const n = e.accessibleName.trim();
    if (!e.state.visible) return false; // tools of a hidden panel or menu don't make a page a list
    return /^filters?$/i.test(n) || (["textbox", "searchbox"].includes(e.role) && /^search(\.{3}|…)?$/i.test(n)) || own.has(n.toLowerCase());
  };
  // Destructive names that don't delete the record itself (generic, plus the app's own: sort chips etc.).
  const notRecordDelete = new RegExp(`list|tag|filter|sort|log ?out|sign ?out${(ui.notRecordDeleteWords ?? []).map((w) => `|${esc(w.trim())}`).join("")}`, "i");
  const el = new Map(run.elements.map((e) => [e.id, e]));
  const pageById = new Map(run.pages.map((p) => [p.id, p]));
  const obs = new Map(run.observations.filter((o): o is InteractionObservation => o.kind === "interaction").map((o) => [o.interactionId, o]));
  const visibleOn = (pageId: string) => (pageById.get(pageId)?.elementIds ?? []).map((id) => el.get(id)!).filter((e) => e);
  const names = (pageId: string) => {
    const counts = new Map<string, number>();
    for (const p of run.pages) for (const l of p.outgoingLinks) if (l.toPageId === pageId && l.viaElementId) {
      const n = el.get(l.viaElementId) ? fieldLabel(el.get(l.viaElementId)!) : "";
      if (n && n.length < 40) counts.set(n, (counts.get(n) ?? 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  };
  // A section = a list page: has search / filter tools or a record list, not a form, not a record page.
  const lists = run.pages.filter((p) => p.urlTemplate.startsWith("/") && !p.urlTemplate.includes("{") && !/\/(new|edit|create)$/.test(p.urlTemplate)
    && visibleOn(p.id).some(isListMarker));
  const storyFor = (template: string | null, op: Op) => stories
    .filter((s) => (s.startPage === template || (s.startPage === "*" && op === "find") || (template && s.steps.some((st) => st.page === template))) && opsOfStory(s).includes(op))
    .map((s) => ({ id: s.id, status: status[`process:${s.id}`] ?? "draft" }));

  const rows: SectionRow[] = lists.map((p) => {
    const els = visibleOn(p.id);
    const tried = run.interactions.filter((i) => i.pageId === p.id && i.decision === "executed");
    // Create: a "New …"/"Add …" opener (button, or a menu item a "New" menu revealed) and the form it opened.
    // Visible ones only: hidden "New …" items belong to menus (the app-wide New menu is its own row).
    // Not records: list customizations ("Create Metric", "New List", "Add Filter", "Create View").
    const openers = els.filter((e) => e.state.visible && ((e.role === "button" && isFormOpener(e.accessibleName)) || isMenuFormOpener(e.role, e.accessibleName))
      && !/\b(metric|list|filter|view|column|report)s?\b/i.test(e.accessibleName));
    const formReached = tried.some((i) => openers.some((o) => o.id === i.targetElementId) && (obs.get(i.id)?.navigatedToPageId || (obs.get(i.id)?.newlyVisibleElementIds.length ?? 0) > 3));
    // View: a record opened from this list (row click or record link).
    const recordLink = p.outgoingLinks.find((l) => l.toPageId && pageById.get(l.toPageId)?.urlTemplate.includes("{") || (!l.viaElementId && l.toPageId));
    const recordId = recordLink?.toPageId ?? null;
    const recordTemplate = recordId ? pageById.get(recordId)!.urlTemplate : null;
    const recEls = recordId ? visibleOn(recordId) : [];
    const edit = recEls.find((e) => isEditOpener(e.role, e.accessibleName));
    // Deleting the record itself: not sort chips ("Press DELETE to remove"), field removals, tags or saved lists.
    const del = [...recEls, ...els].find((e: UIElement) => classifyRisk(e) === "destructive" && /^(delete|archive|deactivate)\b/i.test(e.accessibleName.trim())
      && !notRecordDelete.test(e.accessibleName));
    const tools = ["Filter", "Sort", "Group", "Display"].filter((t) => els.some((e) => e.accessibleName.trim() === t));
    const cell = (seen: boolean, detail: string, op: Op, template = p.urlTemplate): Cell => ({ seen, detail, stories: storyFor(template, op) });
    return {
      template: p.urlTemplate, name: names(p.id) ?? p.title, recordTemplate,
      cells: {
        create: cell(formReached, openers.length ? `${openers.map((o) => o.accessibleName.trim()).join(" / ")}${formReached ? "" : " (form not opened yet)"}` : "no New/Add found", "create"),
        view: cell(!!recordId, recordTemplate ? `record page ${recordTemplate}` : "no record opened yet", "view"),
        edit: cell(!!edit, edit ? `"${edit.accessibleName.trim()}" on the record` : recordId ? "no Edit on the record page" : "needs a record page", "edit", recordTemplate ?? p.urlTemplate),
        delete: cell(!!del, del ? `"${del.accessibleName.trim()}" (never clicked)` : "not seen", "delete", recordTemplate ?? p.urlTemplate),
        find: cell(tools.length > 0, tools.join(", ") || "-", "find"),
      },
    };
  });
  // App-wide "New …" menu items (hidden until a menu opens): one row per form they open.
  const menuItems = new Map<string, UIElement[]>();
  for (const e of run.elements) if (!e.state.visible && isMenuFormOpener(e.role, e.accessibleName)) {
    const k = e.accessibleName.trim();
    (menuItems.get(k) ?? menuItems.set(k, []).get(k)!).push(e);
  }
  for (const [label, items] of menuItems) {
    if (rows.some((r) => r.cells.create.detail.includes(label))) continue;
    const opened = run.interactions.find((i) => items.some((x) => x.id === i.targetElementId) && i.decision === "executed");
    const to = opened ? obs.get(opened.id)?.navigatedToPageId : null;
    const formTemplate = to ? pageById.get(to)?.urlTemplate ?? null : null;
    const none: Cell = { seen: false, detail: "-", stories: [] };
    rows.push({ template: formTemplate ?? "(app-wide New menu)", name: `${label} (New menu)`, recordTemplate: null,
      cells: { create: { seen: !!opened, detail: opened ? `opens ${formTemplate ?? "a form"}` : "menu item not opened yet",
        stories: stories.filter((s) => opsOfStory(s).includes("create") && s.steps.some((st) => st.target?.label?.trim() === label)).map((s) => ({ id: s.id, status: status[`process:${s.id}`] ?? "draft" })) },
        view: none, edit: none, delete: none, find: none } });
  }
  return rows;
}

export function coverageTable(rows: SectionRow[]): string {
  const mark = (c: Cell) => (c.detail === "-" ? "–" : c.stories.some((s) => s.status === "approved") ? "✅" : c.stories.length ? "📝" : c.seen ? "👀" : "·");
  const out = ["| Section | List page | Create | View | Edit | Delete | Find / filter |", "|---|---|---|---|---|---|---|"];
  for (const r of rows) out.push(`| ${r.name} | ${r.template} | ${OPS.map((op) => mark(r.cells[op])).join(" | ")} |`);
  const all = rows.flatMap((r) => OPS.map((op) => r.cells[op])).filter((c) => c.detail !== "-"); // "–": not applicable
  out.push("", `✅ approved story · 📝 draft story · 👀 discovered, no story yet · · not reached yet · – not applicable`,
    `Cells: ${all.length} · approved ${all.filter((c) => c.stories.some((s) => s.status === "approved")).length} · draft ${all.filter((c) => c.stories.length && !c.stories.some((s) => s.status === "approved")).length} · discovered without story ${all.filter((c) => c.seen && !c.stories.length).length} · not reached ${all.filter((c) => !c.seen && !c.stories.length).length}`);
  return out.join("\n");
}

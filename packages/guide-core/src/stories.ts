/**
 * Approved stories → knowledge pack. A process story becomes a guide (source "story") whose steps carry
 * a human description of their target, so the extension can find each element by label, role and
 * screen area when no selector matches. Page stories add page names, purposes and described controls.
 * Pure: the server applies it per request to the latest pack + the tenant's approved stories.
 */
import type { GuideStepTemplate, KnowledgePack, ProcessGuide, ProcessStory, StorySet } from "@adap/shared";

const COMPLETION: Record<ProcessStory["steps"][number]["action"], GuideStepTemplate["completion"]["kind"]> = {
  click: "click", navigate: "click", fill: "value", choose: "value", select: "value", check: "value", read: "manual",
};
const ACTION: Record<ProcessStory["steps"][number]["action"], GuideStepTemplate["action"]> = {
  click: "click", navigate: "click", fill: "fill", choose: "choose", select: "select", check: "check", read: "click",
};

/** "Click the invoice in the list", "Find the contact and click its name to open it": the user opens a record. */
const OPENS_RECORD = /\b(click|open)\b/i;
const NOT_OPENING = /\b(save|fill|form|filter|condition|tabs?)\b/i;

/**
 * The record page a list leads to: the next step's record page when the list links there, else the list's
 * one record kind (several kinds: the one under the list's own path, e.g. /contacts/search → /contacts/details/{id}).
 */
function recordTemplateOf(nav: KnowledgePack["nav"], list: string, next: string | undefined): string | null {
  const to = [...new Set(nav.filter((e) => e.kind === "choice" && e.from === list).map((e) => e.to))];
  if (next && to.includes(next)) return next;
  if (to.length === 1) return to[0]!;
  const base = list.split("/").slice(0, -1).join("/");
  const same = to.filter((t) => base && t.startsWith(base + "/"));
  return same.length === 1 ? same[0]! : null;
}

export function storyToProcess(s: ProcessStory, nav: KnowledgePack["nav"] = []): ProcessGuide {
  let page = s.startPage;
  const steps: GuideStepTemplate[] = s.steps.map((st, i) => {
    page = st.page ?? page;
    // "Open the record from the list" written as a read step: make it a record pick, so the guide points at the
    // list and moves on by itself when a record opens (instead of a balloon pointing at nothing).
    if (st.action === "read" && !st.target && page !== "*" && !page.includes("{") && OPENS_RECORD.test(st.say) && !NOT_OPENING.test(st.say)) {
      const next = s.steps.slice(i + 1).find((x) => x.page)?.page;
      const rec = recordTemplateOf(nav, page, next);
      if (rec) {
        return {
          id: `${s.id}-${st.id}`, kind: "choose-record", action: "click", instruction: st.say, ...(st.expect ? { detail: st.expect } : {}),
          pageTemplate: page, required: !st.optional, ordering: "sequence", skipIfFilled: false,
          completion: { kind: "url", urlTemplate: rec }, recordLinkTemplate: rec, status: "unverified",
        };
      }
    }
    const detail = [
      st.expect,
      st.options?.length ? `Options: ${st.options.slice(0, 12).join(", ")}${st.options.length > 12 ? ", …" : ""}.` : "",
      st.repeatable ? "You can do this more than once." : "",
      st.note,
    ].filter(Boolean).join(" ");
    return {
      id: `${s.id}-${st.id}`, kind: "action", action: ACTION[st.action], ...(st.element ? { element: st.element } : {}),
      instruction: st.say, ...(detail ? { detail } : {}), pageTemplate: page,
      required: !st.optional, ordering: "sequence", skipIfFilled: false,
      completion: { kind: COMPLETION[st.action] }, status: "unverified",
      ...(st.target ? { target: st.target } : {}), ...(st.expect ? { expect: st.expect } : {}),
      ...(st.options ? { options: st.options } : {}), ...(st.repeatable ? { repeatable: true } : {}), ...(st.optional ? { optional: true } : {}),
    };
  });
  return {
    id: s.id, title: s.title, summary: s.summary,
    description: [s.description, s.repeat].filter(Boolean).join(" "),
    aliases: s.aliases, verbs: s.verbs, terms: s.terms, startPageTemplate: s.startPage,
    prerequisites: s.prerequisites, steps, outcome: s.outcome, validationTips: s.tips,
    source: "story", textSource: "draft",
  };
}

export function applyStories(pack: KnowledgePack, set: StorySet | null | undefined): KnowledgePack {
  if (!set || (!set.pages.length && !set.processes.length)) return pack;
  const pages = pack.pages.map((p) => {
    const s = set.pages.find((x) => x.template === p.template);
    return s ? { ...p, purpose: s.purpose, names: [...new Set([s.name, ...p.names])] } : p;
  });
  // Controls a page story describes become known fields of that page (for "where is …").
  const fields = [...pack.fields];
  for (const ps of set.pages) for (const a of ps.areas) for (const c of a.controls) {
    const i = fields.findIndex((x) => x.label.toLowerCase() === c.label.toLowerCase() && (!c.role || x.role === c.role));
    const f = fields[i];
    if (f) { if (!f.pageTemplates.includes(ps.template)) fields[i] = { ...f, pageTemplates: [...f.pageTemplates, ps.template] }; } // a copy: the pack is shared
    else fields.push({ label: c.label, role: c.role ?? "button", pageTemplates: [ps.template] });
  }
  const storyProcs = set.processes.map((s) => storyToProcess(s, pack.nav));
  // Entry fields the stories name (Scheduled Date on a work ticket): known fields of their page, so
  // "take me to …" finds them even when discovery only saw an unnamed control there.
  for (const p of storyProcs) for (const st of p.steps) {
    const label = st.target?.label?.trim();
    if (!label || st.pageTemplate === "*" || !["fill", "choose", "select", "check"].includes(st.action)) continue;
    const role = st.target?.role ?? st.element?.role ?? "textbox";
    const i = fields.findIndex((x) => x.label.toLowerCase() === label.toLowerCase());
    const f = fields[i];
    if (f) {
      if (f.pageTemplates.includes(st.pageTemplate)) continue;
      fields[i] = { ...f, pageTemplates: [...f.pageTemplates, st.pageTemplate], ...(!f.element && st.element && st.element.name !== label ? { element: st.element } : {}) };
    }
    else fields.push({ label, role, pageTemplates: [st.pageTemplate], ...(st.element && st.element.name !== label ? { element: st.element } : {}) });
  }
  const firstLabel = (p: ProcessGuide) => (p.steps[0]?.target?.label ?? p.steps[0]?.element?.name ?? "").trim().toLowerCase();
  // A story replaces a guide with the same id or title, and a discovered guide for the same form
  // (same start page, same first button), since it describes that form in people's words.
  // (or the discovered guide discovery named after it: "discovered-<story id>")
  const replaced = (p: ProcessGuide) => storyProcs.some((s) => s.id === p.id || p.id === `discovered-${s.id}` || s.title.toLowerCase() === p.title.toLowerCase()
    || (p.source === "discovered" && s.startPageTemplate === p.startPageTemplate && !!firstLabel(s) && firstLabel(s) === firstLabel(p)));
  return { ...pack, pages, fields, processes: [...pack.processes.filter((p) => !replaced(p)), ...storyProcs] };
}

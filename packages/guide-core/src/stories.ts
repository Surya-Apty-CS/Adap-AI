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

export function storyToProcess(s: ProcessStory): ProcessGuide {
  let page = s.startPage;
  const steps: GuideStepTemplate[] = s.steps.map((st) => {
    page = st.page ?? page;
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
    const f = fields.find((x) => x.label.toLowerCase() === c.label.toLowerCase() && (!c.role || x.role === c.role));
    if (f) { if (!f.pageTemplates.includes(ps.template)) f.pageTemplates = [...f.pageTemplates, ps.template]; }
    else fields.push({ label: c.label, role: c.role ?? "button", pageTemplates: [ps.template] });
  }
  const storyProcs = set.processes.map(storyToProcess);
  const firstLabel = (p: ProcessGuide) => (p.steps[0]?.target?.label ?? p.steps[0]?.element?.name ?? "").trim().toLowerCase();
  // A story replaces a guide with the same id or title, and a discovered guide for the same form
  // (same start page, same first button), since it describes that form in people's words.
  const replaced = (p: ProcessGuide) => storyProcs.some((s) => s.id === p.id || s.title.toLowerCase() === p.title.toLowerCase()
    || (p.source === "discovered" && s.startPageTemplate === p.startPageTemplate && !!firstLabel(s) && firstLabel(s) === firstLabel(p)));
  return { ...pack, pages, fields, processes: [...pack.processes.filter((p) => !replaced(p)), ...storyProcs] };
}

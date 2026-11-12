/** Linking stories to what discovery saw: element IDs → selectors, descriptions derived from elements. */
import type { DiscoveryRun, ElementRef, StorySet, UIElement } from "@adap/shared";
import { fieldLabel } from "./knowledge.js";

/** Validated, reload-stable selectors of an element, in rank order. */
function refOf(run: DiscoveryRun, e: UIElement): ElementRef {
  const selectors = run.selectors
    .filter((s) => s.elementId === e.id && s.validation.unique && s.validation.resolvesToTarget && s.validation.stableAcrossReload !== false)
    .sort((a, b) => a.rank - b.rank)
    .map((s) => ({ strategy: s.strategy, value: s.value, shadowHostPath: s.shadowHostPath }));
  return { elementId: e.id, role: e.role, name: e.accessibleName, framePath: e.framePath, selectors } as ElementRef;
}

/** Link steps to discovered elements; derive a description where the story gave none. Returns problems found. */
export function linkStories(set: StorySet, run: DiscoveryRun | null): { set: StorySet; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const els = new Map((run?.elements ?? []).map((e) => [e.id, e]));
  const templates = new Set((run?.pages ?? []).flatMap((p) => [p.urlTemplate, ...p.aliases]));
  const checkPage = (t: string, where: string) => { if (run && t !== "*" && !templates.has(t)) warnings.push(`${where}: page ${t} wasn't discovered (the guide will open it directly)`); };
  for (const p of set.pages) checkPage(p.template, `page story ${p.template}`);
  for (const s of set.processes) {
    checkPage(s.startPage, `${s.id}`);
    for (const st of s.steps) {
      const where = `${s.id}/${st.id}`;
      if (st.page) checkPage(st.page, where);
      if (st.elementId) {
        const e = els.get(st.elementId);
        if (!e) { warnings.push(`${where}: element ${st.elementId} isn't in the latest run; kept as a description only`); delete st.elementId; }
        else {
          st.element = refOf(run!, e);
          if (fieldLabel(e)) st.target ??= { label: fieldLabel(e), role: e.role, match: "exact", ...(e.context.dialog || e.context.form || e.context.heading ? { area: e.context.dialog ?? e.context.form ?? e.context.heading } : {}) };
          if (!st.element.selectors.length) warnings.push(`${where}: element has no stable selector; the description will be used`);
        }
      }
      if (!st.target && !st.element && st.action !== "read") errors.push(`${where}: needs a target (label + role) or an elementId`);
    }
  }
  return { set, errors, warnings };
}


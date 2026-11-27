/**
 * Workflows related to a field (or page) the user asked to be taken to: offered in the same balloon once the
 * field is highlighted ("Here is Probability. Related: Edit an opportunity"). Pure: from the knowledge pack.
 *
 * Ranking, strongest first:
 *   - a step of the process works on this field (its target label or element name), on that page;
 *   - the same entry field elsewhere in the process (not a same-named button: "Save", "Choose Date");
 *   - the process has steps on the field's page (it is done there), except deleting, for a field;
 *   - the field's words are in the process title.
 * Processes for any list page ("*": filter, sort) only count when a step names the field.
 */
import type { KnowledgePack } from "@adap/shared";

export interface Related { processId: string; title: string }

const norm = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").replace(/\s*\*\s*$/, "").trim().toLowerCase();
const words = (s: string) => new Set(norm(s).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2));

export function relatedProcesses(pack: KnowledgePack, target: { label: string; targetTemplate: string; pageOnly?: boolean | undefined }, max = 3): Related[] {
  const label = norm(target.label);
  const page = target.targetTemplate;
  const labelWords = words(target.label);
  const scored: { p: KnowledgePack["processes"][number]; score: number }[] = [];
  for (const p of pack.processes) {
    let score = 0;
    if (!target.pageOnly && label) {
      for (const s of p.steps) {
        const names = [s.target?.label, s.element?.name].map(norm);
        if (!names.includes(label)) continue;
        // Same page: this very control. Elsewhere: only an entry field ("Choose Date" or "Save" elsewhere is another control).
        if (s.pageTemplate === page || s.pageTemplate === "*") score = Math.max(score, 10);
        else if (s.action !== "click") score = Math.max(score, 6);
      }
    }
    // Deleting isn't what someone looking for a field is after, unless a step names that field.
    const deletes = /\b(delete|remove)\b/i.test(p.title) || p.verbs.some((v) => /^(delete|remove)$/i.test(v));
    if (p.startPageTemplate !== "*" && (score || !deletes || target.pageOnly)) {
      if (p.steps.some((s) => s.pageTemplate === page)) score += 4;
      else if (p.startPageTemplate === page) score += 3;
    }
    if (score && labelWords.size && [...words(p.title)].some((w) => labelWords.has(w))) score += 2;
    if (score >= 3) scored.push({ p, score: score + (p.source === "story" ? 0.5 : 0) });
  }
  return scored.sort((a, b) => b.score - a.score || a.p.title.localeCompare(b.p.title)).slice(0, max).map(({ p }) => ({ processId: p.id, title: p.title }));
}

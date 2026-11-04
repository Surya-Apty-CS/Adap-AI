/**
 * Matching questions to document-sourced content (checklists, field tips, validation rules, field
 * labels). Deterministic keyword/alias scoring; no AI.
 */
import type { Checklist, FieldAnchor, FieldTip, KnowledgePack, ValidationRule } from "@adap/shared";
import { tokens } from "./text.js";

export type DocHit =
  | { kind: "checklist"; item: Checklist; score: number }
  | { kind: "tip"; item: FieldTip; score: number }
  | { kind: "rule"; item: ValidationRule; score: number }
  | { kind: "field"; label: string; anchor: FieldAnchor; context: string; score: number };

function phraseScore(q: Set<string>, phrases: string[], weight: number): number {
  let s = 0;
  const seen = new Set<string>(); // "Handover Notes" and "handover note" are the same phrase after stemming
  for (const p of phrases) {
    const t = tokens(p);
    const key = [...t].sort().join(" ");
    if (!t.length || seen.has(key)) continue;
    seen.add(key);
    if (t.every((x) => q.has(x))) s += weight + t.length; // longer exact phrases count more
  }
  return s;
}
const overlap = (q: Set<string>, text: string) => tokens(text).filter((x) => q.has(x)).length;

const WHERE = /\b(where|find|locate|highlight|show me|point|which field|take me)\b/i;

/** Every labelled anchor in the content, with what it belongs to (for "where is X?"). */
export function allAnchors(pack: KnowledgePack): { label: string; anchor: FieldAnchor; context: string }[] {
  const out: { label: string; anchor: FieldAnchor; context: string }[] = [];
  const add = (a: FieldAnchor | undefined, context: string) => { if (a && !out.some((x) => x.label.toLowerCase() === a.label.toLowerCase())) out.push({ label: a.label, anchor: a, context }); };
  for (const t of pack.tips) { add(t.anchor, t.title); t.appliesWhen.forEach((c) => add(c.field, t.title)); }
  for (const r of pack.rules) { add(r.anchor, r.title); r.when.forEach((c) => add(c.field, r.title)); }
  for (const c of pack.checklists) for (const p of c.parts) for (const s of p.sections) for (const i of s.items) add(i.anchor, `${c.title} › ${s.title}${s.screen ? ` (${s.screen})` : ""}`);
  return out;
}

export function matchDocs(pack: KnowledgePack, question: string): DocHit[] {
  const q = new Set(tokens(question));
  const hits: DocHit[] = [];
  for (const c of pack.checklists) hits.push({ kind: "checklist", item: c, score: phraseScore(q, c.aliases, 3) + overlap(q, c.title) + (q.has("checklist") ? 2 : 0) });
  for (const t of pack.tips) hits.push({ kind: "tip", item: t, score: phraseScore(q, [...t.aliases, t.anchor.label], 3) + overlap(q, t.title) });
  for (const r of pack.rules) hits.push({ kind: "rule", item: r, score: phraseScore(q, r.aliases, 3) + overlap(q, r.title) });
  if (WHERE.test(question)) {
    for (const a of allAnchors(pack)) {
      const s = phraseScore(q, [a.label], 4);
      // A "where is …?" question is about location: the field itself outranks tips/rules about it.
      if (s) hits.push({ kind: "field", label: a.label, anchor: a.anchor, context: a.context, score: s + 6 });
    }
  }
  return hits.filter((h) => h.score >= 4).sort((a, b) => b.score - a.score);
}

/**
 * Deterministic intent matching: which process (or glossary term) is the user asking about?
 * Scored, explainable, no network. The answer server may override with an LLM when configured.
 */
import type { GlossaryEntry, KnowledgePack, ProcessGuide } from "@adap/shared";
import { stem, tokens } from "./text.js";

export interface ProcessMatch { process: ProcessGuide; score: number; verbHit: boolean; termHit: boolean }
export interface IntentResult {
  kind: "process" | "define" | "none";
  best: ProcessMatch | null;
  alternatives: ProcessMatch[];
  term: GlossaryEntry | null;
  confidence: "high" | "medium" | "low";
}

const DEFINE = /\b(what\s*(is|are|s)|whats|define|definition|meaning|explain|what does)\b/i;

function termEntries(pack: KnowledgePack, t: Set<string>): GlossaryEntry[] {
  return pack.glossary.filter((g) => [g.term, ...g.aliases].some((name) => tokens(name).every((x) => t.has(x))));
}

export function matchIntent(pack: KnowledgePack, question: string): IntentResult {
  const t = new Set(tokens(question));
  const allWords = new Set(tokens(question, true));
  const mentioned = termEntries(pack, t);

  const scored: ProcessMatch[] = pack.processes.map((p) => {
    const verbHit = p.verbs.some((v) => allWords.has(stem(v.toLowerCase())));
    const procTerms = pack.glossary.filter((g) => p.terms.includes(g.term));
    const termHits = procTerms.filter((g) => mentioned.includes(g)).length;
    const aliasHits = p.aliases.filter((a) => tokens(a).every((x) => allWords.has(x) || t.has(x))).length;
    const titleHits = tokens(p.title).filter((x) => t.has(x)).length;
    // The first term is the process's main object (Opportunity); mentioning it matters most.
    const mainTerm = procTerms.find((g) => g.term === p.terms[0]);
    const mainHit = mainTerm ? mentioned.includes(mainTerm) : false;
    // The object must be named too: "new invoice" is not "Create Issue" just because both say "new".
    const verbs = new Set(p.verbs.map((v) => stem(v.toLowerCase())));
    const objectHit = mainHit || termHits > 0 || aliasHits > 0 || tokens(p.title).some((x) => !verbs.has(x) && t.has(x));
    if (!objectHit) return { process: p, score: 0, verbHit, termHit: false };
    const score = (verbHit ? 3 : 0) + (mainHit ? 3 : 0) + Math.min(termHits, 2) + aliasHits * 3 + titleHits * 0.5;
    return { process: p, score, verbHit, termHit: termHits > 0 };
  }).sort((a, b) => b.score - a.score);

  const best = scored[0] && scored[0].score >= 3 && (scored[0].verbHit || scored[0].score >= 6) ? scored[0] : null;
  const isDefine = DEFINE.test(question) && !(best?.verbHit);
  if (isDefine && mentioned.length) {
    return { kind: "define", best: null, alternatives: scored.filter((s) => s.termHit).slice(0, 3), term: mentioned[0]!, confidence: "high" };
  }
  if (best) {
    return {
      kind: "process", best, term: mentioned[0] ?? null,
      alternatives: scored.filter((s) => s !== best && s.score >= 3).slice(0, 3),
      confidence: best.verbHit && best.termHit ? "high" : "medium",
    };
  }
  if (mentioned.length) return { kind: "define", best: null, alternatives: scored.filter((s) => s.termHit).slice(0, 3), term: mentioned[0]!, confidence: "medium" };
  return { kind: "none", best: null, alternatives: [], term: null, confidence: "low" };
}

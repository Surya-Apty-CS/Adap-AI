/**
 * Self-healing, server side: decide which live element a guided step's missing element is now, and serve what
 * was learned with every plan.
 *
 * Order of trust (the first that settles it wins):
 *  1. learned   the step's confirmed fix is among the candidates.
 *  2. clear     one visible candidate whose label matches exactly (or nearly) with a fitting role, well ahead
 *               of any other.
 *  3. ai        anything unclear (several close candidates, only loose matches): the AI scores every candidate
 *               with the process goal, the step's context and the broken step; its pick is used when confident.
 *  4. none      nothing fits: the step stays unanchored and the user is asked to do it.
 * Elements picked wrongly for the step before are never picked again (until they're confirmed more often than
 * rejected). Elements people used for the step (other ways) are ranked up.
 * Keys (role|name) aren't unique on a page (a "Save" in the header and one in the dialog): a learned key decides
 * only when exactly one candidate has it, and a wrong key removes a candidate only when no other shares it (the
 * AI is told about it instead).
 */
import { stepSig, type HealCandidate, type HealDecision, type HealRequest, type StepStats, type Workflow } from "@adap/shared";
import type { StepHeal } from "@adap/persistence";
import type { AiProvider, HealInput } from "../ai/provider.js";

/** Below this the AI's pick isn't used: the user is asked instead (a wrong highlight costs more than none). */
export const AI_MIN_CONFIDENCE = 0.55;
/** A deterministic pick needs this page score (exact label, visible, in view) and this lead over the next. */
const CLEAR_SCORE = 78;
const CLEAR_LEAD = 18;

export interface HealContext {
  /** The step's active fix, if any. */
  heal: StepHeal | null;
  /** Element keys picked wrongly for this step. */
  wrong: Map<string, number>;
  /** What people do at this step (alternates are other ways). */
  stats: StepStats | undefined;
  pageTemplate: string;
}

export type Decision = Omit<HealDecision, "healId"> & { pickKey: string; staleFix: boolean; aiUsed: boolean; excluded: string[] };

export async function decideHeal(req: HealRequest, ctx: HealContext, ai: AiProvider | null): Promise<Decision> {
  const count = (key: string) => req.candidates.filter((c) => c.key === key).length;
  const excluded = req.candidates.filter((c) => ctx.wrong.has(c.key) && count(c.key) === 1).map((c) => c.key);
  let pool = req.candidates.filter((c) => !excluded.includes(c.key));
  const base = { excluded, aiUsed: false };
  const fixed = ctx.heal?.status === "active" ? pool.filter((c) => c.key === ctx.heal!.key) : [];
  const fixHere = fixed.length === 1 ? fixed[0] : undefined;
  // Several elements share the fix's key: only they are in question; the usual ranking (and the AI) tells them apart.
  if (fixed.length > 1) pool = fixed;
  // The fix's own selectors failed (that's why the page asked): its element is still here by label → keep it.
  if (fixHere) return { ...base, pick: fixHere.id, pickKey: fixHere.key, confidence: 0.9, decidedBy: "learned", reason: `The fix learned for this step (${ctx.heal!.hits} confirmed uses).`, scores: [{ id: fixHere.id, score: 0.9 }], staleFix: false };
  const staleFix = ctx.heal?.status === "active" && !fixed.length;

  // Other ways people did this step rank up.
  const alt = new Map((ctx.stats?.alternates ?? []).map((a) => [a.key, a.weight] as const));
  const ranked = pool.map((c) => ({ c, score: c.score + 20 * (alt.get(c.key) ?? 0) })).sort((a, b) => b.score - a.score);
  const scores = normalized(ranked);
  if (!ranked.length) return { ...base, pick: null, pickKey: "", confidence: 0, decidedBy: "none", reason: "No element on the page matches the step's labels.", scores, staleFix };

  const [top, second] = [ranked[0]!, ranked[1]];
  const visibleOthers = ranked.slice(1).filter((r) => r.c.visible);
  const clear = top.c.visible && (top.c.match === "exact" || top.c.match === "near") && top.score >= CLEAR_SCORE
    && (!visibleOthers.length || top.score - (visibleOthers[0]?.score ?? second?.score ?? 0) >= CLEAR_LEAD);
  if (clear) return { ...base, pick: top.c.id, pickKey: top.c.key, confidence: second ? 0.8 : 0.85, decidedBy: "deterministic", reason: `Only "${top.c.name}" matches the step's label "${top.c.matchedLabel}" clearly.`, scores, staleFix };

  // Unclear: ask the AI with the goal, the step's context and every candidate.
  if (ai?.healElement) {
    try {
      const { result } = await ai.healElement(healInput(req, ctx, ranked.map((r) => r.c)));
      if (result) {
        const picked = result.id ? pool.find((c) => c.id === result.id) : undefined;
        const ok = !!picked && result.confidence >= AI_MIN_CONFIDENCE;
        return {
          ...base, aiUsed: true, pick: ok ? picked!.id : null, pickKey: ok ? picked!.key : "", confidence: result.confidence,
          decidedBy: ok ? "ai" : "none", reason: ok ? result.reason : `Not sure enough to point at one (${result.reason})`,
          scores: result.scores.length ? result.scores : scores, staleFix,
        };
      }
    } catch (e) {
      console.warn(`AI heal failed: ${(e as Error).message}`);
    }
  }
  return { ...base, pick: null, pickKey: "", confidence: 0, decidedBy: "none", reason: `${ranked.length} elements match the step's labels and nothing tells them apart.`, scores, staleFix };
}

function normalized(ranked: { c: HealCandidate; score: number }[]): { id: string; score: number }[] {
  const max = Math.max(1, ...ranked.map((r) => r.score));
  return ranked.map((r) => ({ id: r.c.id, score: Math.round(Math.max(0, r.score / max) * 100) / 100 }));
}

export function healInput(req: HealRequest, ctx: HealContext, cands: HealCandidate[]): HealInput {
  return {
    goal: { processTitle: req.processTitle, stepIndex: req.stepIndex + 1, totalSteps: req.totalSteps, previous: req.previous, next: req.next },
    step: {
      instruction: req.step.instruction, detail: req.step.detail, action: req.step.action, role: req.step.role, name: req.step.name, label: req.step.label,
      completion: req.step.completion, selectors: req.step.selectors.map((s) => `${s.strategy}: ${s.value}`).slice(0, 6),
    },
    page: { title: req.pageTitle, template: ctx.pageTemplate },
    candidates: cands.map(({ rect, score, ...c }) => ({ ...c, rect: `${rect.x},${rect.y} ${rect.w}x${rect.h}`, pageScore: score })),
    wrong: [...ctx.wrong.keys()],
    usedBefore: (ctx.stats?.alternates ?? []).map((a) => ({ key: a.key, weight: a.weight })),
  };
}

/** A short, valid element id for a step that had no element before its fix. */
const healElementId = (stepId: string) => {
  let h = 0;
  for (const ch of stepId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `el_heal${h.toString(36)}`;
};

/**
 * Serve what was learned with a plan: a step's confirmed fix puts its selectors first (the old ones stay as
 * fallbacks), and every step gets its behaviour statistics.
 */
export function applyLearning(wf: Workflow, heals: StepHeal[], stats: Map<string, StepStats>): Workflow {
  const byStep = new Map(heals.filter((h) => h.status === "active").map((h) => [h.stepId, h] as const));
  const fixFor = (st: Workflow["steps"][number]) => { const h = byStep.get(st.id); return h && h.stepSig === stepSig(st) ? h : undefined; };
  return {
    ...wf,
    steps: wf.steps.map((st) => {
      // Only for the same step: ids are positional and may name another step after re-discovery.
      const h = st.source === "process" ? fixFor(st) : undefined;
      const s = stats.get(st.id);
      if (!h && !s) return st;
      const out = { ...st, ...(s ? { stats: s } : {}) };
      if (h && h.selectors.length) {
        const seen = new Set(h.selectors.map((x) => `${x.strategy}|${x.value}`));
        out.element = st.element
          ? { ...st.element, selectors: [...h.selectors, ...st.element.selectors.filter((x) => !seen.has(`${x.strategy}|${x.value}`))] }
          : { elementId: healElementId(st.id), role: h.role, name: h.name, framePath: [], selectors: h.selectors };
        out.healed = { decidedBy: h.decidedBy, confidence: h.confidence, hits: h.hits };
      }
      return out;
    }),
  };
}

/**
 * One question through the AI agent: brief + functions + the checked final tool, the same way for the answer server
 * and the evaluation CLI. Returns the agent's Answer, or null when it gave none (the caller keeps the matcher's).
 */
import { AGENT_SYSTEM, agentBrief, agentTools, answerFromAgent, finalToolSpec, type AgentContext } from "@adap/guide-core";
import type { Answer } from "@adap/shared";
import type { AgentOutput, AiProvider } from "./ai/provider.js";

/** Model turns the agent may take for one question (each turn can call several functions). */
export const AGENT_MAX_TURNS = 6;
/** The whole agent run, in ms: after this the matcher's answer is shown (the user is waiting). */
export const AGENT_DEADLINE_MS = 20_000;

export async function askAgent(ai: AiProvider & Required<Pick<AiProvider, "agent">>, ctx: AgentContext): Promise<{ answer: Answer | null; run: AgentOutput | null }> {
  let built: Answer | null = null;
  const { result } = await ai.agent({
    system: AGENT_SYSTEM, brief: agentBrief(ctx), tools: agentTools(ctx), maxTurns: AGENT_MAX_TURNS, deadlineMs: AGENT_DEADLINE_MS,
    final: { ...finalToolSpec, accept: (input) => { const r = answerFromAgent(ctx, input); if ("error" in r) return r.error; built = r.answer; return null; } },
  });
  const draft = ctx.draft;
  if (built) return { answer: built, run: result };
  // Finished speaking without a decision but wrote something useful: show it in place of "couldn't match". Not
  // after a refusal, a cut-off (max_tokens), the turn limit or the deadline: that text is partial or a preamble.
  if (result?.stop === "end_turn" && result.text.trim() && !draft.matched && !draft.navigate && !draft.docItems.length)
    return { answer: { ...draft, explanation: { text: result.text.trim().slice(0, 1200), source: "ai" }, answeredBy: "ai" }, run: result };
  return { answer: null, run: result };
}

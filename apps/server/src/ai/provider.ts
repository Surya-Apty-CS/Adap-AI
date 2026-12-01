/**
 * AI provider port. Business logic calls these typed operations; adapters (Claude today) implement
 * them. Every operation returns structured, schema-validated output plus token usage, and callers
 * must still validate the result against the knowledge pack / live DOM before acting on it.
 *
 * Operations are added per phase (see docs/PLAN-M3.md):
 *   intent            (now)   which process the user means + a conceptual explanation
 *   healElement       (now)   which live element a guided step's missing element is now (closed candidate list,
 *                             with the process goal and the step's context), with a score per candidate
 *   classifyChange    (2e)    minor UI change vs. changed business process
 *   extractInputs     (3)     user text/voice → workflow field values
 *   findElement       (4)     natural-language element/page discovery
 *   findField         (now)   which known field a "take me to …" question means (closed candidate list) + a record name
 *   agent             (now)   a tool-using loop for questions the matcher can't settle: the agent calls lookup
 *                             functions (knowledge, live page, routes) and finishes with one final-tool call
 */
import type { HealCandidate, KnowledgePack } from "@adap/shared";

/** inputTokens is billing-equivalent where caching applies: cache writes count 1.25x and cache reads 0.1x. */
export interface Usage { model: string; inputTokens: number; outputTokens: number }

export interface IntentInput { pack: KnowledgePack; question: string; pageTitle?: string }
export interface IntentOutput { processId: string | null; explanation: string; confidence: "high" | "medium" | "low" }

/** Candidates are the app's own fields (closed list); the provider may only answer with one of their ids, or null. */
export interface FindFieldInput { question: string; currentPage?: string; candidates: { id: string; label: string; where: string }[] }
export interface FindFieldOutput { id: string | null; recordName: string | null; confidence: "high" | "medium" | "low" }

/**
 * A guided step's element is gone (the page changed): which live element is it now? Candidates are elements
 * found on the page by the step's labels (closed list); the answer is one of their ids or null, a confidence
 * and a 0..1 score for every candidate. Callers check the pick against the list and the live page.
 */
export interface HealInput {
  goal: { processTitle: string; stepIndex: number; totalSteps: number; previous?: string | undefined; next?: string | undefined };
  step: { instruction: string; detail?: string | undefined; action?: string | undefined; role?: string | undefined; name?: string | undefined; label?: string | undefined; completion: string; selectors: string[] };
  page: { title: string; template: string };
  /** rect as "x,y wxh"; pageScore: the page-side match score. */
  candidates: (Omit<HealCandidate, "rect" | "score"> & { rect: string; pageScore: number })[];
  /** Elements picked wrongly for this step before (their keys), and elements people used for it (other ways). */
  wrong: string[];
  usedBefore: { key: string; weight: number }[];
}
export interface HealOutput { id: string | null; confidence: number; reason: string; scores: { id: string; score: number }[] }

/** A function the agent may call; `run` returns text for the model and throws on bad input (sent back as an error). */
export interface AgentToolSpec {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties?: boolean };
  run(input: unknown): string | Promise<string>;
}
export interface AgentInput {
  system: string;
  /** First user message: the question with its context. */
  brief: string;
  tools: AgentToolSpec[];
  /** The tool that ends the loop: `accept` returns null when the input is final, or an error to send back. */
  final: Omit<AgentToolSpec, "run"> & { accept(input: unknown): string | null };
  /** Model turns at most (each turn may call several tools). */
  maxTurns: number;
  /** Wall-clock budget for the whole loop (ms): the user is waiting in the side panel. */
  deadlineMs: number;
}
export interface AgentTraceStep { tool: string; input: unknown; ok: boolean; result?: string }
export interface AgentOutput {
  /** The accepted final-tool input, or null when the agent stopped without one. */
  final: unknown | null;
  /** The text of the model's last turn (earlier turns' preambles are dropped). */
  text: string;
  trace: AgentTraceStep[];
  turns: number;
  stop: string;
}

export interface AiProvider {
  readonly name: string;
  intent(input: IntentInput): Promise<{ result: IntentOutput | null; usage: Usage }>;
  /** Optional: providers without it simply leave field questions to the deterministic matcher. */
  findField?(input: FindFieldInput): Promise<{ result: FindFieldOutput | null; usage: Usage }>;
  /** Optional: providers without it keep the single-call intent/findField path. */
  agent?(input: AgentInput): Promise<{ result: AgentOutput | null; usage: Usage }>;
  /** Optional: without it, an unclear heal is left unanchored (the user is asked to do the step). */
  healElement?(input: HealInput): Promise<{ result: HealOutput | null; usage: Usage }>;
}

/** Wraps a provider: measures latency and reports usage/cost to a sink (the ai_calls table). */
export function withUsageLogging(
  p: AiProvider,
  log: (op: string, u: Usage, ms: number, ok: boolean, error?: string) => Promise<void>,
): AiProvider {
  const logged = <I, O>(op: string, call: (input: I) => Promise<{ result: O | null; usage: Usage }>) => async (input: I) => {
    const t0 = Date.now();
    try {
      const r = await call(input);
      await log(op, r.usage, Date.now() - t0, true).catch(() => {});
      return r;
    } catch (e) {
      await log(op, { model: "unknown", inputTokens: 0, outputTokens: 0 }, Date.now() - t0, false, (e as Error).message).catch(() => {});
      throw e;
    }
  };
  return {
    name: p.name,
    intent: logged("intent", (i: IntentInput) => p.intent(i)),
    ...(p.findField ? { findField: logged("findField", (i: FindFieldInput) => p.findField!(i)) } : {}),
    ...(p.agent ? { agent: logged("agent", (i: AgentInput) => p.agent!(i)) } : {}),
    ...(p.healElement ? { healElement: logged("healElement", (i: HealInput) => p.healElement!(i)) } : {}),
  };
}

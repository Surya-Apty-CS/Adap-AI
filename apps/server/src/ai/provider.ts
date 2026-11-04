/**
 * AI provider port. Business logic calls these typed operations; adapters (Claude today) implement
 * them. Every operation returns structured, schema-validated output plus token usage, and callers
 * must still validate the result against the knowledge pack / live DOM before acting on it.
 *
 * Operations are added per phase (see docs/PLAN-M3.md):
 *   intent            (now)   which process the user means + a conceptual explanation
 *   recoverElement    (2d)    best live candidate for a missing element, from minimal context
 *   classifyChange    (2e)    minor UI change vs. changed business process
 *   extractInputs     (3)     user text/voice → workflow field values
 *   findElement       (4)     natural-language element/page discovery
 */
import type { KnowledgePack } from "@adap/shared";

export interface Usage { model: string; inputTokens: number; outputTokens: number }

export interface IntentInput { pack: KnowledgePack; question: string; pageTitle?: string }
export interface IntentOutput { processId: string | null; explanation: string; confidence: "high" | "medium" | "low" }

export interface AiProvider {
  readonly name: string;
  intent(input: IntentInput): Promise<{ result: IntentOutput | null; usage: Usage }>;
}

/** Wraps a provider: measures latency and reports usage/cost to a sink (the ai_calls table). */
export function withUsageLogging(
  p: AiProvider,
  log: (op: string, u: Usage, ms: number, ok: boolean, error?: string) => Promise<void>,
): AiProvider {
  return {
    name: p.name,
    intent: async (input) => {
      const t0 = Date.now();
      try {
        const r = await p.intent(input);
        await log("intent", r.usage, Date.now() - t0, true).catch(() => {});
        return r;
      } catch (e) {
        await log("intent", { model: "unknown", inputTokens: 0, outputTokens: 0 }, Date.now() - t0, false, (e as Error).message).catch(() => {});
        throw e;
      }
    },
  };
}

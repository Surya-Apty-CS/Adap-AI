/**
 * Claude adapter for the AiProvider port (Anthropic API; needs ANTHROPIC_API_KEY from console.anthropic.com).
 * intent: picks a process (or none) and writes a short explanation. It never writes steps; those come
 * from the planner, so guidance stays grounded in observed behaviour.
 */
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { AiProvider, IntentInput, IntentOutput, Usage } from "./provider.js";

const IntentSchema = z.object({
  processId: z.string().nullable(),
  explanation: z.string(),
  confidence: z.enum(["high", "medium", "low"]),
});

const INTENT_SYSTEM = `You are the help assistant inside a business web application.
Given the user's question, the app's process catalog and glossary, choose the ONE process the user wants to perform (by id), or null if none fits.
Write a short explanation (2-4 sentences) that answers the conceptual part of the question in plain language, using the glossary and process descriptions first.
Do not write step-by-step instructions; the app adds those. Never invent process ids.`;

export class AnthropicProvider implements AiProvider {
  readonly name = "anthropic";
  private client: Anthropic;
  constructor(apiKey: string, private models: { intent: string }) {
    this.client = new Anthropic({ apiKey });
  }

  async intent(input: IntentInput): Promise<{ result: IntentOutput | null; usage: Usage }> {
    const { pack, question, pageTitle } = input;
    const catalog = {
      app: pack.appName,
      currentPage: pageTitle ?? "unknown",
      processes: pack.processes.map((p) => ({ id: p.id, title: p.title, summary: p.summary, description: p.description, aliases: p.aliases })),
      glossary: pack.glossary.map((g) => ({ term: g.term, definition: g.definition })),
    };
    const msg = await this.client.messages.parse({
      model: this.models.intent,
      max_tokens: 1024,
      system: INTENT_SYSTEM,
      output_config: { effort: "low", format: zodOutputFormat(IntentSchema) },
      messages: [{ role: "user", content: `Catalog:\n${JSON.stringify(catalog)}\n\nQuestion: ${question}` }],
    });
    const usage: Usage = { model: this.models.intent, inputTokens: msg.usage.input_tokens, outputTokens: msg.usage.output_tokens };
    if (msg.stop_reason === "refusal" || !msg.parsed_output) return { result: null, usage };
    const out = msg.parsed_output;
    if (out.processId && !pack.processes.some((p) => p.id === out.processId)) out.processId = null; // never trust unknown ids
    return { result: out, usage };
  }
}

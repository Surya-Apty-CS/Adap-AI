/**
 * Optional Claude layer for /api/ask. Only decides WHICH process (or none) and writes the explanation.
 * It never writes steps: those always come from the planner, so guidance stays grounded in what
 * discovery observed. Model: Claude Haiku 5.5 by default (runtime path, cheapest; POC decision 6).
 */
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { KnowledgePack } from "@adap/shared";

const Pick = z.object({
  processId: z.string().nullable(),
  explanation: z.string(),
  confidence: z.enum(["high", "medium", "low"]),
});
export type AiPick = z.infer<typeof Pick>;

const SYSTEM = `You are the help assistant inside a business web application.
Given the user's question, the app's process catalog and glossary, choose the ONE process the user wants to perform (by id), or null if none fits.
Write a short explanation (2-4 sentences) that answers the conceptual part of the question in plain language, using the glossary and process descriptions first.
Do not write step-by-step instructions; the app adds those. Never invent process ids.`;

export class AiAnswerer {
  private client = new Anthropic();
  constructor(readonly model = process.env.ADAP_ASK_MODEL ?? "claude-haiku-5-5") {}

  async pick(pack: KnowledgePack, question: string, pageTitle: string | undefined): Promise<AiPick | null> {
    const catalog = {
      app: pack.appName,
      currentPage: pageTitle ?? "unknown",
      processes: pack.processes.map((p) => ({ id: p.id, title: p.title, summary: p.summary, description: p.description, aliases: p.aliases })),
      glossary: pack.glossary.map((g) => ({ term: g.term, definition: g.definition })),
    };
    const msg = await this.client.messages.parse({
      model: this.model,
      max_tokens: 1024,
      system: SYSTEM,
      output_config: { effort: "low", format: zodOutputFormat(Pick) },
      messages: [{ role: "user", content: `Catalog:\n${JSON.stringify(catalog)}\n\nQuestion: ${question}` }],
    });
    if (msg.stop_reason === "refusal" || !msg.parsed_output) return null;
    const out = msg.parsed_output;
    if (out.processId && !pack.processes.some((p) => p.id === out.processId)) out.processId = null; // never trust unknown ids
    return out;
  }
}

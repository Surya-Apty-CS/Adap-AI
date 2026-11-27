/**
 * Claude adapter for the AiProvider port (Anthropic API; needs ANTHROPIC_API_KEY from console.anthropic.com).
 * intent: picks a process (or none) and writes a short explanation. It never writes steps; those come
 * from the planner, so guidance stays grounded in observed behaviour.
 */
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { AiProvider, FindFieldInput, FindFieldOutput, IntentInput, IntentOutput, Usage } from "./provider.js";

const IntentSchema = z.object({
  processId: z.string().nullable(),
  explanation: z.string(),
  confidence: z.enum(["high", "medium", "low"]),
});

const INTENT_SYSTEM = `You are the help assistant inside a business web application.
Given the user's question, the app's process catalog and glossary, choose the ONE process the user wants to perform (by id), or null if none fits.
Write a short explanation (2-4 sentences) that answers the conceptual part of the question in plain language, using the glossary and process descriptions first.
Do not write step-by-step instructions; the app adds those. Never invent process ids.`;

const FindFieldSchema = z.object({
  id: z.string().nullable(),
  recordName: z.string().nullable(),
  confidence: z.enum(["high", "medium", "low"]),
});

const FIND_FIELD_SYSTEM = `You help people find a field or control in a business web application.
You get the user's request and a numbered list of the application's fields, each with the screens it appears on.
Choose the ONE field that best matches what the user wants to see or change, by its id.
The user's words often differ from the label: "when it is expected to arrive" can be an "Est. Delivery Date" field, "how far along it is" a "Stage" or "Status" field.
Use the screen names: "<field> in <screen>" means that field on that screen's pages (for example "notes in order" means a notes field on the order screens).
Understand synonyms, abbreviations (often the initials of a screen's name: "SO" for a "Sales Order" screen) and typos.
Return null only when no field plausibly fits, or when two fields fit equally well and nothing in the request tells them apart.
If the user names a specific record (a number like SO-1042, or a name in quotes), return it as recordName; otherwise null.
Never invent ids.`;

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

  async findField(input: FindFieldInput): Promise<{ result: FindFieldOutput | null; usage: Usage }> {
    const list = input.candidates.map((c) => `${c.id}. ${c.label} — ${c.where}`).join("\n");
    const msg = await this.client.messages.parse({
      model: this.models.intent,
      max_tokens: 1024,
      system: FIND_FIELD_SYSTEM,
      output_config: { effort: "low", format: zodOutputFormat(FindFieldSchema) },
      messages: [{ role: "user", content: `Fields:\n${list}\n\nCurrent screen: ${input.currentPage ?? "unknown"}\nRequest: ${input.question}` }],
    });
    const usage: Usage = { model: this.models.intent, inputTokens: msg.usage.input_tokens, outputTokens: msg.usage.output_tokens };
    if (msg.stop_reason === "refusal" || !msg.parsed_output) return { result: null, usage };
    const out = msg.parsed_output;
    if (out.id && !input.candidates.some((c) => c.id === out.id)) out.id = null; // never trust unknown ids
    return { result: out, usage };
  }
}

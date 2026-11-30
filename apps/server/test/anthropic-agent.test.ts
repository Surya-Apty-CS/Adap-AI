/** The Claude adapter's agent loop against a scripted client (no network): pairing, nudges, stop reasons, deadline. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { answerQuestion } from "@adap/guide-core";
import { KnowledgePack } from "@adap/shared";
import { askAgent } from "../src/agent-answer.js";
import { AnthropicProvider } from "../src/ai/anthropic.js";

const demo = KnowledgePack.parse(JSON.parse(readFileSync(new URL("../../../packages/guide-core/test/fixtures/demo-knowledge.json", import.meta.url), "utf8")));
const pageUrl = `${demo.origin}/accounts`;

type Block = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: unknown };
interface Turn { content: Block[]; stop_reason: string }
interface Sent { body: { messages: { role: string; content: unknown }[] }; opts: { timeout: number; maxRetries: number } }

/** A provider whose client answers each request with the next scripted turn and records what was sent. */
function scripted(turns: Turn[]) {
  const sent: Sent[] = [];
  const p = new AnthropicProvider("test-key", { intent: "m", agent: "m" });
  (p as unknown as { client: unknown }).client = {
    messages: {
      create: async (body: Sent["body"], opts: Sent["opts"]) => {
        sent.push({ body: structuredClone(body), opts });
        const t = turns.shift();
        if (!t) throw new Error("script ran out");
        return { ...t, usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } };
      },
    },
  };
  return { p: p as AnthropicProvider & Required<Pick<AnthropicProvider, "agent">>, sent };
}
const ctx = (question: string) => ({ pack: demo, question, pageUrl, draft: answerQuestion(demo, question, pageUrl) });
const search = (id: string): Block => ({ type: "tool_use", id, name: "search_knowledge", input: { query: "account" } });

describe("agent loop", () => {
  it("preambles before each lookup, then the turn limit: no answer (the matcher's stays), not the glued preambles", async () => {
    const turns = Array.from({ length: 6 }, (_, i) => ({ content: [{ type: "text" as const, text: "Let me search for that." }, search(`s${i}`)], stop_reason: "tool_use" }));
    const { p, sent } = scripted(turns);
    const r = await askAgent(p, ctx("zzz qqq"));
    expect(r.answer).toBeNull();
    expect(r.run?.stop).toBe("max_turns");
    expect(r.run?.text).toBe("Let me search for that."); // only the last turn's words
    // The nudge goes with the tool results before the last turn.
    const beforeLast = sent[5]!.body.messages.at(-1)!.content as { type: string; text?: string }[];
    expect(beforeLast.at(-1)).toMatchObject({ type: "text" });
    expect(beforeLast.at(-1)!.text).toMatch(/Call give_answer now/);
  });

  it("a refusal's text is never shown as the answer", async () => {
    const { p } = scripted([{ content: [{ type: "text", text: "I can't help with that." }], stop_reason: "refusal" }]);
    expect((await askAgent(p, ctx("zzz qqq"))).answer).toBeNull();
  });

  it("prose that ends the turn normally replaces 'couldn't match' when the matcher found nothing", async () => {
    const { p } = scripted([
      { content: [{ type: "text", text: "Checking." }, search("a")], stop_reason: "tool_use" },
      { content: [{ type: "text", text: "This app's guides don't cover that." }], stop_reason: "end_turn" },
    ]);
    const r = await askAgent(p, ctx("zzz qqq"));
    expect(r.answer?.explanation.text).toBe("This app's guides don't cover that.");
    expect(r.answer?.answeredBy).toBe("ai");
  });

  it("a rejected final next to a lookup: both results paired by id, the final marked as an error; the corrected final is accepted", async () => {
    const { p, sent } = scripted([
      { content: [{ type: "tool_use", id: "f1", name: "give_answer", input: { action: "guide", process_id: "nope", message: "m" } }, search("s1")], stop_reason: "tool_use" },
      { content: [{ type: "tool_use", id: "f2", name: "give_answer", input: { action: "guide", process_id: "edit-account", message: "Edit the account." } }], stop_reason: "tool_use" },
    ]);
    const r = await askAgent(p, ctx("zzz qqq"));
    const results = sent[1]!.body.messages.at(-1)!.content as { type: string; tool_use_id: string; is_error?: boolean }[];
    expect(results.map((x) => [x.tool_use_id, !!x.is_error])).toEqual([["f1", true], ["s1", false]]);
    expect(r.answer?.matched?.processId).toBe("edit-account");
    expect(r.run?.turns).toBe(2);
  });

  it("per-call timeout and retries never let the run pass its deadline", async () => {
    const { p, sent } = scripted([
      { content: [search("a")], stop_reason: "tool_use" },
      { content: [{ type: "tool_use", id: "f", name: "give_answer", input: { action: "not_supported", message: "No." } }], stop_reason: "tool_use" },
    ]);
    await askAgent(p, ctx("zzz qqq"));
    for (const { opts } of sent) expect(opts.timeout * (opts.maxRetries + 1) + (opts.maxRetries ? 1_000 : 0)).toBeLessThanOrEqual(20_000);
  });

  it("stops at the deadline without calling again", async () => {
    const { p, sent } = scripted([]);
    const r = await p.agent({ system: "s", brief: "b", tools: [], maxTurns: 6, deadlineMs: 1_000,
      final: { name: "give_answer", description: "d", inputSchema: { type: "object", properties: {} }, accept: () => null } });
    expect(sent.length).toBe(0);
    expect(r.result?.stop).toBe("deadline");
  });
});

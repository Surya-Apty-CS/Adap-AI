/**
 * Claude provider. Sends the compact JSON (never the DOM) and asks for a structured answer
 * that zod validates on the way back. Everything it returns is labelled ai-inference/unverified
 * by OUR code, regardless of what the model says about itself.
 */
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import type { Claim, Evidence, Process, StorySection } from "@adap/shared";
import { buildLlmInput } from "./llm-input.js";
import type { AiStoryProvider, StoryInput } from "./provider.js";

const AiClaim = z.object({ text: z.string(), confidence: z.enum(["high", "medium", "low"]) });
const AiStory = z.object({
  pages: z.array(z.object({
    pageId: z.string(),
    purpose: AiClaim,
    capabilities: z.array(AiClaim),
    importantElements: z.array(z.object({ elementId: z.string(), purpose: AiClaim })),
    unknowns: z.array(AiClaim),
  })),
  processes: z.array(z.object({
    slug: z.string(),
    name: z.string(),
    goal: z.string(),
    startPageId: z.string(),
    prerequisites: z.array(AiClaim),
    steps: z.array(z.object({
      elementId: z.string(),
      action: z.enum(["click", "fill", "select", "check", "choose", "lookup"]),
      description: z.string(),
      ordering: z.enum(["sequence", "any-order"]),
      group: z.string().nullable(),
    })),
    expectedOutcome: AiClaim,
    alternativePaths: z.array(AiClaim),
    validationFailures: z.array(AiClaim),
    confidence: z.enum(["high", "medium", "low"]),
  })),
  unknowns: z.array(AiClaim),
  assumptions: z.array(AiClaim),
});
type AiStory = z.infer<typeof AiStory>;

const SYSTEM = `You analyse a web application from a structured inventory produced by an automated browser scan.
You never see the raw DOM. Use ONLY the page IDs and element IDs that appear in the input; never invent IDs.
For each page: state its likely purpose for a business user, what a user can do there, and which elements matter and why.
Propose processes (multi-step tasks a user would perform), including ones that were NOT executed, as ordered steps that reference element IDs.
Form fields that can be filled in any order use ordering "any-order" with the form name as group; navigation and submit steps use "sequence".
Be explicit about uncertainty: put anything you cannot support from the input under unknowns or assumptions, and use low confidence for guesses.`;

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "process";

export class AnthropicStoryProvider implements AiStoryProvider {
  readonly name = "anthropic";
  private client: Anthropic;
  constructor(readonly model = process.env.ADAP_LLM_MODEL ?? "claude-opus-5-5") {
    this.client = new Anthropic();
  }

  async suggest(input: StoryInput, baseline: StorySection): Promise<StorySection> {
    const payload = buildLlmInput(input, baseline);
    // Server-side refusal fallback is only offered on some models (not Haiku).
    const fallbacks = /opus|fable|sonnet/.test(this.model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {};
    const stream = this.client.beta.messages.stream({
      model: this.model,
      max_tokens: 32000,
      ...fallbacks,
      output_config: { effort: "medium", format: betaZodOutputFormat(AiStory) },
      system: SYSTEM,
      messages: [{ role: "user", content: `Application inventory (JSON):\n${JSON.stringify(payload)}` }],
    });
    const msg = await stream.finalMessage();
    if (msg.stop_reason === "refusal") throw new Error(`Model declined the request (${msg.stop_details?.category ?? "no category"}).`);
    if (msg.stop_reason === "max_tokens") throw new Error("Model output was truncated (max_tokens).");
    const parsed = msg.parsed_output;
    if (!parsed) throw new Error("Model returned no parseable structured output.");
    return toSection(parsed);
  }
}

/** Convert model output to our model, forcing provenance=ai-inference and status=unverified. */
export function toSection(ai: AiStory): StorySection {
  const evidence = (confidence: Evidence["confidence"]): Evidence => ({ provenance: "ai-inference", status: "unverified", confidence, observationIds: [] });
  const c = (x: { text: string; confidence: Evidence["confidence"] }): Claim => ({ text: x.text, evidence: evidence(x.confidence) });
  const usedSlugs = new Set<string>();
  return {
    pages: ai.pages.map((p) => ({
      pageId: p.pageId, purpose: c(p.purpose), capabilities: p.capabilities.map(c),
      importantElements: p.importantElements.map((e) => ({ elementId: e.elementId, purpose: c(e.purpose) })), unknowns: p.unknowns.map(c),
    })),
    processes: ai.processes.map((p): Process => {
      let slug = `ai-${slugify(p.slug || p.name)}`;
      while (usedSlugs.has(slug)) slug += "-x";
      usedSlugs.add(slug);
      return {
        id: `proc_${slug}`, name: p.name, goal: p.goal, startPageId: p.startPageId, prerequisites: p.prerequisites.map(c),
        steps: p.steps.map((s, i) => ({
          id: `step_${slug}-${i + 1}`, order: i + 1, elementId: s.elementId, action: s.action, description: s.description,
          ordering: s.ordering, ...(s.group ? { group: s.group } : {}), evidence: evidence(p.confidence), support: "unchecked" as const,
        })),
        expectedOutcome: c(p.expectedOutcome), alternativePaths: p.alternativePaths.map(c), validationFailures: p.validationFailures.map(c),
        evidence: evidence(p.confidence),
      };
    }),
    unknowns: ai.unknowns.map(c),
    assumptions: ai.assumptions.map(c),
  };
}

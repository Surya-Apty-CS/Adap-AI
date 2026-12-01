/**
 * Self-healing and step learning: the shapes exchanged by the extension and the server.
 *
 * Healing: when a step's stored selectors find nothing, the extension searches the live page for the step's
 * label (its stored name, its story label, the bold words of its instruction, other elements people used for
 * it) and sends the candidates with their metadata. The server decides: what it learned for this step first,
 * then a clear deterministic winner, then the AI for an unclear choice. The extension reports whether the
 * pick was right (the user completed the step with it) or wrong (skipped, or done some other way); the server
 * keeps what worked and remembers what didn't.
 *
 * Step learning: every guided step reports what the user did (shown, completed, skipped, not found, healed,
 * and the element used instead when they took another way). Counters per step and element are kept in their
 * own table and turned into step importance and alternate ways of doing the step.
 *
 * Labels, roles and positions only: never field values. Nothing here is specific to any application.
 */
import { z } from "zod";
import { SelectorStrategy } from "./model.js";

const Text = (max: number) => z.string().max(max);

/** How a candidate's label matched the step's label. */
export const HealMatch = z.enum(["exact", "near", "prefix", "contains", "words", "learned"]);
export type HealMatch = z.infer<typeof HealMatch>;

/** One live element that may be the step's target. */
export const HealCandidate = z.object({
  /** Index in the request ("c1"…): the AI answers with it. */
  id: Text(10),
  /** role|name, normalized: the identity learning is keyed by. */
  key: Text(240),
  role: Text(40),
  /** Accessible name. */
  name: Text(200),
  /** The caption shown next to it, when different from the name. */
  label: Text(200).optional(),
  tag: Text(30),
  /** Titles of the containers around it (dialog, form, section), nearest first. */
  area: Text(300),
  /** A little of the text around it. */
  near: Text(200),
  match: HealMatch,
  /** Which of the step's labels it matched. */
  matchedLabel: Text(200),
  visible: z.boolean(),
  inView: z.boolean(),
  rect: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }),
  /** Stable attributes (test ids, name, type, aria): never values. */
  attrs: z.record(z.string(), Text(120)).default({}),
  /** The page-side match score (label quality, role, area). */
  score: z.number(),
});
export type HealCandidate = z.infer<typeof HealCandidate>;

export const StoredSelector = z.object({ strategy: SelectorStrategy, value: Text(2000), shadowHostPath: z.array(Text(500)).max(10) });
export type StoredSelector = z.infer<typeof StoredSelector>;

export const HealRequest = z.object({
  appId: Text(100).optional(),
  pageUrl: Text(2048),
  pageTitle: Text(300).default(""),
  /** The goal: the process being guided. */
  processId: Text(300),
  processTitle: Text(300),
  /** The current step's place in the guide, and its neighbours' instructions (context). */
  stepIndex: z.number().int().min(0),
  totalSteps: z.number().int().min(0),
  previous: Text(500).optional(),
  next: Text(500).optional(),
  /** The broken step as stored. */
  step: z.object({
    id: Text(300),
    instruction: Text(500),
    detail: Text(500).optional(),
    action: Text(40).optional(),
    pageTemplate: Text(500),
    role: Text(40).optional(),
    name: Text(200).optional(),
    label: Text(200).optional(),
    completion: Text(20),
    selectors: z.array(StoredSelector).max(20).default([]),
  }),
  candidates: z.array(HealCandidate).max(15),
});
export type HealRequest = z.infer<typeof HealRequest>;

export const HealDecision = z.object({
  /** The candidate id to use, or null: none is right (the step stays unanchored). */
  pick: z.string().nullable(),
  /** 0…1. */
  confidence: z.number(),
  decidedBy: z.enum(["learned", "deterministic", "ai", "none"]),
  reason: z.string(),
  /** Echo in the outcome report. */
  healId: z.string(),
  /** Per-candidate scores (0…1) from the AI or the ranking, for the record. */
  scores: z.array(z.object({ id: z.string(), score: z.number() })).default([]),
});
export type HealDecision = z.infer<typeof HealDecision>;

export const HealOutcome = z.object({
  healId: Text(100),
  appId: Text(100).optional(),
  pageUrl: Text(2048),
  processId: Text(300),
  stepId: Text(300),
  /** confirmed: the user completed the step with the healed element. rejected: skipped or done another way. */
  outcome: z.enum(["confirmed", "rejected"]),
  key: Text(240),
  role: Text(40),
  name: Text(200),
  /** Selectors for the healed element, built on the live page (confirmed only). */
  selectors: z.array(StoredSelector).max(12).default([]),
});
export type HealOutcome = z.infer<typeof HealOutcome>;

export const StepEventKind = z.enum(["shown", "found", "not-found", "healed", "completed", "skipped", "manual-done", "other-way"]);
export type StepEventKind = z.infer<typeof StepEventKind>;

export const StepEvent = z.object({
  processId: Text(300),
  stepId: Text(300),
  kind: StepEventKind,
  /** The element concerned (the target, or the one used instead for other-way): role|name. */
  key: Text(240).optional(),
  role: Text(40).optional(),
  name: Text(200).optional(),
  /** Time from shown to this event. */
  ms: z.number().int().min(0).max(3_600_000).optional(),
});
export type StepEvent = z.infer<typeof StepEvent>;

export const StepEventsBody = z.object({ appId: Text(100).optional(), pageUrl: Text(2048), events: z.array(StepEvent).min(1).max(50) });
export type StepEventsBody = z.infer<typeof StepEventsBody>;

/** What was learned about a step, attached to it in plans. */
export const StepStats = z.object({
  /** Times the step was shown to someone. */
  shown: z.number(),
  /** 0…1: completed rather than skipped, weighted by how often it was seen (Beta posterior mean). */
  importance: z.number(),
  completionRate: z.number(),
  skipRate: z.number(),
  notFoundRate: z.number(),
  /** Median-ish seconds people take (mean of completed). */
  seconds: z.number().optional(),
  /** Other elements people used to do this step, best first (other ways of guiding). */
  alternates: z.array(z.object({ key: z.string(), role: z.string(), name: z.string(), weight: z.number() })).default([]),
});
export type StepStats = z.infer<typeof StepStats>;

/**
 * What a step is, independent of its position: a short hash of its instruction and its element's name or story
 * label. Step ids are positional ("create-account-5") and shift when discovery inserts a step; a learned fix is
 * applied only to a step with the same signature.
 */
export function stepSig(step: { instruction: string; element?: { name: string } | undefined; target?: { label: string } | undefined }): string {
  const text = `${step.instruction}|${step.element?.name ?? step.target?.label ?? ""}`.replace(/\*\*/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

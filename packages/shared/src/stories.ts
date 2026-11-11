/**
 * Stories: how a person would explain the application, in the words on the screen.
 * Written from discovery's digests (by Claude in a session, by the API later, or by a human),
 * stored per tenant and app in the database (table app_stories), never in the repository.
 *
 * A story step names its target the way a person would ("the **Filter** button above the list"):
 * label + role + screen area + nearby text. Selectors are optional extras linked from discovery;
 * when they no longer match, the extension finds the element from this description.
 */
import { z } from "zod";
import { ElementRef } from "./knowledge.js";

/** A human description of where something is on screen. */
export const Locator = z.object({
  /** The words on the element: "Filter", "Add Filter", "Contact Type". */
  label: z.string().min(1),
  /** button, link, combobox, textbox, tab, menuitem, option, checkbox, radio, … */
  role: z.string().optional(),
  /** Where it is: a dialog, panel, form or section title ("Filter panel", "New Contact"). */
  area: z.string().optional(),
  /** Visible text next to it, to tell two "New" buttons apart. */
  near: z.string().optional(),
  match: z.enum(["exact", "prefix", "contains"]).default("exact"),
  /** When the same description fits several elements: the nth (1-based) in reading order. */
  nth: z.number().int().min(1).optional(),
});
export type Locator = z.infer<typeof Locator>;

export const StoryStep = z.object({
  id: z.string(),
  /** What to tell the user, with **labels** in bold: "Click **Filter** above the list." */
  say: z.string(),
  /** read: look at / understand something (completed with Done), no element action. */
  action: z.enum(["click", "fill", "choose", "select", "check", "navigate", "read"]),
  target: Locator.optional(),
  /** Page template the step happens on (same as the previous step when omitted). */
  page: z.string().optional(),
  /** The discovered element this step was written from (resolved to selectors when stored). */
  elementId: z.string().optional(),
  element: ElementRef.optional(),
  /** Choices the user can pick from (filter fields, dropdown options). */
  options: z.array(z.string()).optional(),
  /** What the user sees after this step: "A panel opens with Field, Operator and Value." */
  expect: z.string().optional(),
  optional: z.boolean().default(false),
  /** The step can be done several times (add another filter, add another line). */
  repeatable: z.boolean().default(false),
  note: z.string().optional(),
});
export type StoryStep = z.infer<typeof StoryStep>;

export const ProcessStory = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,80}$/),
  title: z.string(),
  /** One sentence: what this achieves. */
  summary: z.string(),
  /** A short paragraph a person would say before showing the steps. */
  description: z.string(),
  aliases: z.array(z.string()).default([]),
  verbs: z.array(z.string()).default([]),
  terms: z.array(z.string()).default([]),
  /** Page template the process starts on, or "*" for "wherever the user is" (list tools every list page has). */
  startPage: z.string(),
  prerequisites: z.array(z.string()).default([]),
  steps: z.array(StoryStep).min(1),
  outcome: z.string(),
  /** How to repeat or extend it ("To add more filters, repeat steps 2-4; filters combine with AND"). */
  repeat: z.string().optional(),
  /** Done once per record, or can be done any number of times. */
  frequency: z.enum(["once", "repeatable", "unknown"]).default("unknown"),
  tips: z.array(z.string()).default([]),
  /** What the screen alone doesn't tell us: questions for the customer. */
  questions: z.array(z.string()).default([]),
  confidence: z.enum(["high", "medium", "low"]),
});
export type ProcessStory = z.infer<typeof ProcessStory>;

export const StoryPage = z.object({
  template: z.string(),
  /** What users call the page. */
  name: z.string(),
  purpose: z.string(),
  areas: z.array(z.object({
    name: z.string(),
    purpose: z.string(),
    controls: z.array(z.object({
      label: z.string(),
      role: z.string().optional(),
      meaning: z.string(),
      options: z.array(z.string()).optional(),
    })).default([]),
  })).default([]),
});
export type StoryPage = z.infer<typeof StoryPage>;

/** What gets stored for an app: page stories and process stories. */
export const StorySet = z.object({
  appId: z.string(),
  pages: z.array(StoryPage).default([]),
  processes: z.array(ProcessStory).default([]),
});
export type StorySet = z.infer<typeof StorySet>;

export const StoryStatus = z.enum(["draft", "approved"]);
export const StorySource = z.enum(["claude-session", "claude-api", "human"]);

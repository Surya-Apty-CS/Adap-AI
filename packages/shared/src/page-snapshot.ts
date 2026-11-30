/**
 * What the extension tells the answer server about the page the user is on when they ask a question, so the AI
 * agent can read the live screen as well as the stored knowledge. Labels only: never field values, never text the
 * user typed, nothing from fields that look sensitive (passwords, card numbers). Page text is untrusted input.
 */
import { z } from "zod";

const Text = z.string().max(120);

export const PageSnapshot = z.object({
  /** document.title */
  title: Text.default(""),
  /** Visible headings, top to bottom (h1–h3 and role=heading). */
  headings: z.array(Text).max(20).default([]),
  /** Titles of open dialogs, drawers and menus. */
  windows: z.array(Text).max(10).default([]),
  /** Selected tab names, breadcrumb parts: where the user is inside the page. */
  context: z.array(Text).max(10).default([]),
  /** Visible interactive controls: role + accessible name (no values). */
  controls: z.array(z.object({ role: z.string().max(30), label: Text, inWindow: z.boolean().optional() })).max(200).default([]),
});
export type PageSnapshot = z.infer<typeof PageSnapshot>;

/** One earlier turn of the conversation in the side panel: what was asked and what the answer was about. */
export const AskTurn = z.object({ question: z.string().max(500), answer: z.string().max(400) });
export type AskTurn = z.infer<typeof AskTurn>;

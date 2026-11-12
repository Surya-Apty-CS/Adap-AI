/**
 * Balloon text must name the field the way the user sees it. Guides built before a field's caption was
 * known say "Choose a value for **this field**" (or carry a placeholder name like "**Select One**").
 * Once the content script has the live element, swap that placeholder for the element's real label.
 */
import { isPlaceholderName } from "@adap/dom-engine";

/** Bold names that stand for "a field we couldn't name": "this", "this field", "Select One", "--None--", empty. */
const isStandIn = (n: string) => /^\s*(this|field|the field)?\s*$/i.test(n) || isPlaceholderName(n);

/** Replace stand-in names in an instruction with `label`. Unchanged when there is no stand-in or no label. */
export function relabelInstruction(instruction: string, label: string | null | undefined): string {
  const l = label?.replace(/\*/g, "").trim();
  if (!l || isStandIn(l)) return instruction;
  let hit = false;
  const out = instruction.replace(/\*\*(.*?)\*\*/g, (m, name: string) => (isStandIn(name) ? ((hit = true), `**${l}**`) : m));
  if (hit) return out;
  // Plain-text stand-in ("Choose a value for this field.") from older text.
  return instruction.replace(/\bthis field\b/i, `**${l}**`);
}

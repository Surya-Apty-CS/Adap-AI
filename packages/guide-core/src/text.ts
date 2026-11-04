/** Tiny, dependency-free text normalisation for intent matching (English). */
const STOP = new Set(["a", "an", "the", "i", "my", "me", "do", "how", "to", "can", "in", "on", "of", "for", "is", "are", "what", "please", "you", "it", "this", "that", "with", "and", "or", "new"]);

/** Light stemming: opportunities→opportunity, deals→deal, editing→edit, updated→updat(e). */
export function stem(w: string): string {
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 4 && w.endsWith("ing")) return w.slice(0, -3);
  if (w.length > 3 && w.endsWith("ed")) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("es") && /(ch|sh|x|ss)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

export function tokens(text: string, keepStop = false): string[] {
  return text.toLowerCase().replace(/[’']/g, "").split(/[^a-z0-9]+/).filter((t) => t && (keepStop || !STOP.has(t))).map(stem);
}

/** Remove **markdown bold** markers for plain-text contexts. */
export const plain = (s: string) => s.replace(/\*\*(.+?)\*\*/g, "$1");

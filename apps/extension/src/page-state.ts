/**
 * Unsaved input on this page, so "take me there" never throws away what the user typed.
 * Counts only the user's own edits (trusted input events): a field is unsaved while its value differs from
 * what it was when the user started editing it. A click on a save-like button or a form submit counts as
 * saved. Never reads password fields; reports field names, never values.
 */
import { liveFieldLabel } from "@adap/dom-engine";
import { holds } from "./popups.js";

const before = new WeakMap<Element, string>(); // value when the user focused the field
const edited = new Set<Element>();

const isField = (el: unknown): el is HTMLElement =>
  el instanceof HTMLInputElement ? !/^(button|submit|reset|image|hidden|file|password)$/i.test(el.type)
    : el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el instanceof HTMLElement && el.isContentEditable);

function valueOf(el: HTMLElement): string {
  if (el instanceof HTMLInputElement) return el.type === "checkbox" || el.type === "radio" ? String(el.checked) : el.value;
  if (el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) return el.value;
  return el.textContent ?? "";
}

const SAVE = /^(save|submit|update|create|done|ok|apply|confirm|send|post|publish|finish)\b/i;

export function startPageState(): void {
  document.addEventListener("focusin", (e) => {
    const t = e.composedPath()[0];
    if (isField(t) && !edited.has(t)) before.set(t, valueOf(t));
  }, true);
  const onEdit = (e: Event) => {
    if (!e.isTrusted) return; // scripts (ours included) filling fields aren't the user's unsaved work
    const t = e.composedPath()[0];
    if (isField(t)) { if (!before.has(t)) before.set(t, ""); edited.add(t); }
  };
  document.addEventListener("input", onEdit, true);
  document.addEventListener("change", onEdit, true);
  document.addEventListener("submit", () => edited.clear(), true);
  document.addEventListener("click", (e) => {
    const b = e.composedPath().find((n): n is HTMLElement => n instanceof HTMLElement && n.matches("button, [role=button], input[type=submit], input[type=button]"));
    const text = (b?.getAttribute("aria-label") || b?.textContent || (b as HTMLInputElement | undefined)?.value || "").trim();
    if (b && SAVE.test(text)) setTimeout(() => edited.clear(), 0);
  }, true);
}

/** Names of fields with unsaved user edits that are still on the page. */
export function unsavedFields(): string[] {
  const names: string[] = [];
  for (const el of [...edited]) {
    if (!el.isConnected) { edited.delete(el); continue; }
    const h = el as HTMLElement;
    if (valueOf(h) === before.get(el)) continue; // changed back
    let name: string | null = null;
    try { name = liveFieldLabel(el); } catch { /* hostile DOM */ }
    names.push(name || "a field");
  }
  return [...new Set(names)];
}

/** Unsaved user edits inside `container` (a dialog about to be closed). */
export function hasUnsavedIn(container: Element): boolean {
  for (const el of edited) {
    if (!el.isConnected || !holds(container, el)) continue;
    if (valueOf(el as HTMLElement) !== before.get(el)) return true;
  }
  return false;
}

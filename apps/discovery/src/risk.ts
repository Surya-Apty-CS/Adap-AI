/**
 * Risk classification for interactive elements. Conservative on purpose:
 * an unknown button is "mutating" until a human says otherwise.
 * Keyword lists are English-only for M1 (a known limitation).
 */
import type { Risk, UIElement } from "@adap/shared";

const DESTRUCTIVE = /\b(delete|remove|destroy|erase|deactivate|revoke|purge|terminate|log ?out|sign ?out|unsubscribe)\b/i;
const EXTERNAL = /\b(send|contact|share|publish|pay|purchase|checkout|invite|call|sms|email (it|now))\b/i;
const MUTATING = /\b(save|submit|create|update|add|confirm|apply|approve|import|upload|convert|post|reset)\b/i;
/** Buttons that only change the UI (close a panel, refresh a view, open help). Exact-name match. */
const UI_ONLY = /^(close|cancel|cancel and close|dismiss|minimi[sz]e|maximi[sz]e|pop-out|refresh|help|search|show more.*|show menu|toggle panel|pin the panel|collapse.*|expand.*)$/i;
/**
 * Buttons that open a panel or menu over a list: filter, sort, display, columns, grouping, "More", action
 * menus. Opening one changes nothing; what's inside (Apply, Delete, …) is classified on its own.
 */
export const PANEL_OPENER = /^(filters?|show filters|add filter|sort|sort by|display|columns?|group|group by|view|views|more|more actions|options|actions|bulk actions|advanced search|saved searches)$/i;
/** "New …" buttons open a form; opening one changes nothing until it's saved. */
export const isFormOpener = (name: string) => /^new(\s|$)/i.test(name.trim());
/** "Edit" opens the record's edit form (or edit mode); nothing changes until Save, which is classified on its own. */
export const isEditOpener = (role: string, name: string) => ["button", "menuitem", "link"].includes(role) && /^edit(\s|$)/i.test(name.trim());
/** Items of a "New" menu that open a form ("Add Purchase Receipt", "Create Invoice"): opening changes nothing. */
export const isMenuFormOpener = (role: string, name: string) => role === "menuitem" && /^(new|add|create)\s+\w/i.test(name.trim());
const INPUT_ROLES = new Set(["textbox", "searchbox", "combobox", "listbox", "checkbox", "radio", "switch", "slider", "spinbutton"]);

export function classifyRisk(el: Pick<UIElement, "role" | "accessibleName" | "tag" | "inputType" | "aria" | "href" | "context">): Risk {
  const name = el.accessibleName;
  if (INPUT_ROLES.has(el.role)) return "input"; // typing/selecting is local until something submits it
  if (el.role === "link") {
    if (el.href && DESTRUCTIVE.test(el.href)) return "destructive";
    return DESTRUCTIVE.test(name) ? "destructive" : "safe"; // GET navigation
  }
  if (DESTRUCTIVE.test(name)) return "destructive";
  if (UI_ONLY.test(name.trim()) || PANEL_OPENER.test(name.trim())) return "safe";
  // Form openers are probed (to discover use cases); discovery never presses the form's Save.
  if (el.role === "button" && isFormOpener(name)) return "safe";
  if (isMenuFormOpener(el.role, name) || isEditOpener(el.role, name)) return "safe";
  if (EXTERNAL.test(name)) return "external";
  // UI-only toggles: tabs, disclosure, pressed-state toggles.
  if (el.role === "tab" || el.tag === "summary" || "aria-expanded" in el.aria || "aria-pressed" in el.aria) return "safe";
  // A submit button inside a search form only runs a search.
  if (el.context.landmark?.startsWith("search")) return "safe";
  if (MUTATING.test(name)) return "mutating";
  return "mutating"; // unknown button: assume it changes something
}

/**
 * What the page shows, for the AI agent on the answer server: headings, open windows, where the user is (selected
 * tab, breadcrumb), and the visible interactive controls by role and label. Labels only: no field values, no typed
 * text, nothing from fields that look sensitive. Runs in the top frame when the user asks a question.
 */
import { accessibleName, isSensitive, roleOf, walkDeep } from "@adap/dom-engine";
import type { PageSnapshot } from "@adap/shared"; // type only: the content bundle stays free of zod
import { holds, openContainers, openPopups, windowTitle } from "./popups.js";

const CONTROL_ROLES = new Set([
  "button", "link", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "checkbox", "radio", "switch",
  "combobox", "textbox", "searchbox", "spinbutton", "slider", "listbox", "treeitem",
]);
const MAX_CONTROLS = 200;
const clip = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 120);

function shown(el: Element): boolean {
  const h = el as HTMLElement;
  if (typeof h.checkVisibility === "function" && !h.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

const ours = (el: Element) => el.localName === "adap-guide" || !!el.closest("adap-guide");

export function snapshotPage(popupSelectors: string[] = []): PageSnapshot {
  const headings: string[] = [];
  const context: string[] = [];
  const controls: PageSnapshot["controls"] = [];
  const seen = new Set<string>();
  const windows = openPopups(popupSelectors).map(windowTitle).filter(Boolean).slice(0, 10);
  const open = openContainers(popupSelectors);
  walkDeep(document, (el) => {
    if (ours(el)) return;
    const tag = el.localName;
    const role = roleOf(el);
    if ((/^h[1-3]$/.test(tag) || role === "heading") && headings.length < 20 && shown(el)) {
      const t = clip((el as HTMLElement).innerText ?? el.textContent ?? "");
      if (t && !headings.includes(t)) headings.push(t);
      return;
    }
    if (role === "navigation" && /breadcrumb/i.test(el.getAttribute("aria-label") ?? el.className.toString())) {
      const parts = [...el.querySelectorAll("a, li, span[aria-current]")].map((x) => clip(x.textContent ?? "")).filter(Boolean);
      for (const p of parts) if (context.length < 10 && !context.includes(p)) context.push(p);
      return;
    }
    if (!CONTROL_ROLES.has(role) || controls.length >= MAX_CONTROLS || !shown(el)) return;
    const { name } = accessibleName(el, 120);
    const label = clip(name);
    if (!label || isSensitive(el, label)) return;
    if (role === "tab" && el.getAttribute("aria-selected") === "true" && context.length < 10) context.push(`${label} tab`);
    const inWindow = open.some((w) => holds(w, el));
    const key = `${role}|${label}|${inWindow}`;
    if (seen.has(key)) return;
    seen.add(key);
    controls.push({ role, label, ...(inWindow ? { inWindow } : {}) });
  });
  return { title: clip(document.title), headings, windows, context, controls };
}

/** Implicit ARIA roles and the definition of "interactive" used by the analyzer. */

const INTERACTIVE_ROLES = new Set([
  "button", "link", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "checkbox", "radio",
  "switch", "combobox", "textbox", "searchbox", "slider", "spinbutton", "treeitem", "listbox", "option",
]);

const INPUT_ROLES: Record<string, string> = {
  checkbox: "checkbox", radio: "radio", range: "slider", number: "spinbutton", search: "searchbox",
  submit: "button", button: "button", reset: "button", image: "button", file: "button",
};

export function roleOf(el: Element): string {
  const explicit = el.getAttribute("role")?.trim().split(/\s+/)[0];
  if (explicit) return explicit;
  const tag = el.tagName.toLowerCase();
  switch (tag) {
    case "a":
    case "area":
      return el.hasAttribute("href") ? "link" : "generic";
    case "button":
    case "summary":
      return "button";
    case "select": {
      const s = el as HTMLSelectElement;
      return s.multiple || s.size > 1 ? "listbox" : "combobox";
    }
    case "textarea":
      return "textbox";
    case "input": {
      const type = (el.getAttribute("type") ?? "text").toLowerCase();
      return INPUT_ROLES[type] ?? "textbox"; // text, email, tel, url, password, date…
    }
    case "nav": return "navigation";
    case "main": return "main";
    case "form": return "form";
    case "dialog": return "dialog";
    case "aside": return "complementary";
    case "header": return "banner";
    case "footer": return "contentinfo";
    case "section": return el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby") ? "region" : "generic";
    default:
      if ((el as HTMLElement).isContentEditable) return "textbox";
      return "generic";
  }
}

export function isInteractive(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === "input" && (el as HTMLInputElement).type === "hidden") return false;
  if (["button", "select", "textarea", "input", "summary"].includes(tag)) return true;
  if (tag === "a" && el.hasAttribute("href")) return true;
  if (el.getAttribute("contenteditable") === "true") return true;
  return INTERACTIVE_ROLES.has(roleOf(el));
}

export const LANDMARK_ROLES = new Set(["navigation", "main", "form", "dialog", "complementary", "banner", "contentinfo", "region", "search", "alertdialog"]);

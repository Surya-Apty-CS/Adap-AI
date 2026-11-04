/**
 * Choosing the target element for a pick (spec section 4). Used by the future Studio picker UI;
 * discovery scans don't need it (they enumerate interactive elements directly).
 */
import { isShadowRoot } from "../traverse.js";

const NON_BUTTON_INPUT = (el: Element) =>
  el.localName === "input" && !["button", "submit", "reset", "image"].includes(((el as HTMLInputElement).type || "text").toLowerCase());
const isInputType = (el: Element) =>
  NON_BUTTON_INPUT(el) || el.localName === "textarea" || el.localName === "select" || (el as HTMLElement).isContentEditable === true || el.getAttribute("contenteditable") === "true";

/** Parent across shadow boundaries (a shadow root's parent is its host). */
function upward(el: Element): Element | null {
  if (el.parentElement) return el.parentElement;
  const r = el.parentNode;
  return r && isShadowRoot(r) ? r.host : null;
}

/** Rule 3: a <slot> has no box; move to its parent element (or the host if directly under a shadow root). Repeats. */
export function resolveSlot(el: Element): Element {
  let cur = el;
  while (cur.localName === "slot") {
    const next = upward(cur);
    if (!next) break;
    cur = next;
  }
  return cur;
}

/**
 * Rules 1-4: the deepest element on the event path, ignoring programmatic clicks, optionally
 * narrowed to the nearest input-type element, with slots resolved. Returns null when nothing is picked.
 */
export function pickTarget(event: Event, opts: { inputOnly?: boolean } = {}): Element | null {
  if (!event.isTrusted) return null; // rule 4: only genuine user clicks
  const first = event.composedPath().find((n): n is Element => (n as Node).nodeType === Node.ELEMENT_NODE); // rule 1
  return first ? adjustTarget(first, opts) : null;
}

/** Rules 2-3 applied to the deepest element under the pointer. */
export function adjustTarget(deepest: Element, opts: { inputOnly?: boolean } = {}): Element | null {
  let el: Element | null = resolveSlot(deepest); // rule 3
  if (opts.inputOnly) {
    // rule 2: nearest enclosing input-type element, crossing shadow boundaries
    while (el && !isInputType(el)) el = upward(el);
  }
  return el;
}

/** Rule 5: move the selection. Never above <body>; child/parent moves cross shadow boundaries via the host. */
export function relatedElement(el: Element, dir: "parent" | "firstChild" | "next" | "previous"): Element | null {
  switch (dir) {
    case "parent": {
      if (el.localName === "body") return null;
      const p = upward(el);
      return p && p.localName !== "html" ? p : null;
    }
    case "firstChild":
      return el.shadowRoot?.firstElementChild ?? el.firstElementChild;
    case "next":
      return el.nextElementSibling;
    case "previous":
      return el.previousElementSibling;
  }
}

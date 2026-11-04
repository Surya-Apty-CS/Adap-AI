/**
 * Closed shadow roots are invisible to page JavaScript (el.shadowRoot === null).
 * This shim must run BEFORE the page's own scripts (Playwright: page.addInitScript).
 * It wraps attachShadow and remembers closed roots in a WeakMap the analyzer can read.
 * The roots stay closed for the page itself; we only keep a reference.
 * The extension will use chrome.dom.openOrClosedShadowRoot() instead (see ADR 0002).
 * Must be self-contained: Playwright serializes this function's source text.
 */
export function installClosedShadowRootCapture(): void {
  const w = window as Window & { __adapClosedRoots?: WeakMap<Element, ShadowRoot> };
  if (w.__adapClosedRoots) return;
  const roots = new WeakMap<Element, ShadowRoot>();
  Object.defineProperty(w, "__adapClosedRoots", { value: roots });
  const original = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (this: Element, init: ShadowRootInit) {
    const root = original.call(this, init);
    if (init.mode === "closed") roots.set(this, root);
    return root;
  };
}

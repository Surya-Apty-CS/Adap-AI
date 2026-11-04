/**
 * Deep traversal: walks the light DOM AND every shadow root, in document order.
 * Does NOT enter iframes: each frame is scanned separately (the browser forbids page JS
 * from reading cross-origin frames, so discovery scans every frame with its own context).
 */

declare global {
  interface Window {
    /** Filled by the closed-shadow-root shim (shadow-shim.ts) when it was installed. */
    __adapClosedRoots?: WeakMap<Element, ShadowRoot>;
  }
}

export function shadowRootOf(el: Element): { root: ShadowRoot; closed: boolean } | null {
  if (el.shadowRoot) return { root: el.shadowRoot, closed: false };
  // In an extension content script, Chrome exposes closed roots directly (ADR 0002).
  const chromeDom = (globalThis as { chrome?: { dom?: { openOrClosedShadowRoot?(e: Element): ShadowRoot | null } } }).chrome?.dom;
  if (chromeDom?.openOrClosedShadowRoot) {
    try { const r = chromeDom.openOrClosedShadowRoot(el); if (r) return { root: r, closed: true }; } catch { /* not an element host */ }
  }
  const view = el.ownerDocument.defaultView;
  const closed = view?.__adapClosedRoots?.get(el);
  return closed ? { root: closed, closed: true } : null;
}

/** Calls `visit` for every element, descending into open and captured-closed shadow roots. */
export function walkDeep(root: Document | ShadowRoot, visit: (el: Element) => void): void {
  const stack: Element[] = Array.from(root.children).reverse();
  while (stack.length) {
    const el = stack.pop()!;
    visit(el);
    const sr = shadowRootOf(el);
    const kids: Element[] = [];
    if (sr) kids.push(...Array.from(sr.root.children));
    kids.push(...Array.from(el.children));
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]!);
  }
}

/**
 * Duck-typed shadow-root check. Salesforce LWC "synthetic shadow" emulates shadow roots in JS,
 * and those objects may fail `instanceof ShadowRoot`; anything that is a fragment with a host counts.
 */
export function isShadowRoot(n: Node): n is ShadowRoot {
  return n.nodeType === Node.DOCUMENT_FRAGMENT_NODE && !!(n as ShadowRoot).host;
}

/** Parent across shadow boundaries: at a shadow root, continue from its host. */
export function composedParent(el: Element): Element | null {
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return isShadowRoot(root) ? root.host : null;
}

/** Shadow hosts enclosing `el`, outermost first. */
export function shadowHostsOf(el: Element): Element[] {
  const hosts: Element[] = [];
  let root = el.getRootNode();
  while (isShadowRoot(root)) {
    hosts.unshift(root.host);
    root = root.host.getRootNode();
  }
  return hosts;
}

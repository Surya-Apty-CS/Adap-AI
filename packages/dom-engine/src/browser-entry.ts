/** Bundled to an IIFE and injected into each frame. Exposes window.__adap. */
import { checkSelectors, resolveOne, scanDocument } from "./analyze.js";
import { generatePickerSelectors } from "./picker/index.js";
import type { ScanOptions } from "./types.js";

(window as unknown as { __adap: unknown }).__adap = {
  scan: (opts?: ScanOptions) => scanDocument(document, opts),
  checkSelectors: (cands: Parameters<typeof checkSelectors>[1], opts?: ScanOptions) => checkSelectors(document, cands, opts),
  /** Find the element a stored candidate points to (spec semantics: page query + host chain). */
  resolve: (c: Parameters<typeof resolveOne>[1]) => resolveOne(document, c),
  /** Spec selectors for one element (used for <iframe> elements in frame paths, spec 9.2). */
  pick: (el: Element, opts?: ScanOptions) =>
    generatePickerSelectors(el, { formats: ["css"], ...(opts?.selectorAttributePriority ? { attributePriority: opts.selectorAttributePriority } : {}), ...(opts?.excludeDynamicSelectorValues ? { excludeDynamicValues: true } : {}) }),
};

/** Shapes returned by the in-browser analyzer. Plain JSON: they cross the browser→Node boundary. */

export interface ScanOptions {
  /** Studio picker spec inputs (see picker/generate.ts). */
  selectorAttributePriority?: string[];
  excludeDynamicSelectorValues?: boolean;
  shadowSearchRoot?: "document" | "shadow-root";
  /** Set false in jsdom tests: jsdom has no layout, so rect size can't be used for visibility. */
  useLayout?: boolean;
  maxNameLength?: number;
}

export interface RawSelectorCandidate {
  strategy: "picker-css" | "picker-xpath" | "picker-jquery" | "test-id" | "id" | "name" | "aria-label" | "role-name" | "css-path";
  value: string;
  shadowHostPath: string[];
  matchCount: number;
  unique: boolean;
  resolvesToTarget: boolean;
}

export interface RawElement {
  domIndex: number; // order of discovery in this frame (deep, shadow-inclusive)
  tag: string;
  role: string;
  accessibleName: string;
  nameSource: "aria-labelledby" | "aria-label" | "label" | "title" | "placeholder" | "content" | "alt" | "value-attr" | "none";
  /** Caption shown next to a field whose accessible name is empty or a placeholder ("Start Date" beside a calendar). */
  visualLabel?: string;
  /** Candidate captions when no label was found (for review); see labelHints(). */
  labelHints?: { text: string; how: string }[];
  inputType?: string;
  aria: Record<string, string>;
  stableAttributes: Record<string, string>;
  unstableAttributes: string[];
  /** Sanitized: origin+path, query keys only. Safe to persist. */
  href?: string;
  /** Raw resolved href. Kept in memory for crawling only; never persisted. */
  navigateHref?: string;
  context: {
    landmark?: string;
    form?: string;
    heading?: string;
    fieldset?: string;
    dialog?: string;
    ancestors: { tag: string; role?: string; attrs: Record<string, string> }[];
    shadowHosts: string[];
    inClosedShadowRoot: boolean;
  };
  state: { visible: boolean; enabled: boolean; required: boolean; readonly: boolean; hasValue: boolean | null };
  sensitive: boolean;
  /** Choices the control offers (native <select> options, or the options of the listbox it controls). UI text, max 40. */
  options?: string[];
  /** Identity signature: role, name, stable key, context. Excludes state and selectors. */
  signature: string;
  candidates: RawSelectorCandidate[];
}

export interface ScanResult {
  url: string; // sanitized
  title: string;
  headings: string[];
  landmarks: string[];
  elements: RawElement[];
  alerts: string[]; // role=alert + invalid-field messages
  statusMessages: string[]; // role=status / aria-live=polite
  closedShadowRootCount: number;
  notes: string[];
}

export interface SelectorCheck {
  matchCount: number;
  matchedSignature: string | null;
}

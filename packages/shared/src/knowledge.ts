/**
 * Knowledge pack: the structured, user-facing story of one application.
 * Built from a discovery run (observed facts) + a human catalog (business text), consumed by
 * the answer server and the extension. Everything the guide shows comes from here.
 *
 * Design rules:
 *  - Steps reference elements by validated selectors (never by DOM position at runtime).
 *  - Every process and step says where it came from (observed scenario vs. AI suggestion vs. catalog text).
 *  - User-facing text (instruction, detail) is separate from evidence.
 */
import { z } from "zod";
import { ActionKind, ElementId, FrameHop, SelectorStrategy, VerificationStatus } from "./model.js";
import { StepStats } from "./healing.js";

export const ElementRef = z.object({
  elementId: ElementId,
  role: z.string(),
  name: z.string(),
  framePath: z.array(FrameHop),
  /** Validated, reload-stable candidates in rank order. The runtime tries them in order. */
  selectors: z.array(z.object({ strategy: SelectorStrategy, value: z.string(), shadowHostPath: z.array(z.string()) })),
});
export type ElementRef = z.infer<typeof ElementRef>;

export const Completion = z.object({
  /** click: the element was clicked. value: the field now has a value. url: the page moved to urlTemplate. manual: the user presses Done. */
  kind: z.enum(["click", "value", "url", "manual"]),
  urlTemplate: z.string().optional(),
});

/**
 * Human description of a step's target (from a story). Used when selectors are missing or no longer
 * match: the extension finds the element by label, role, screen area and nearby text.
 */
const StepStoryFields = {
  target: z.object({
    label: z.string(), role: z.string().optional(), area: z.string().optional(), near: z.string().optional(),
    match: z.enum(["exact", "prefix", "contains"]).default("exact"), nth: z.number().int().min(1).optional(),
  }).optional(),
  /** What the user sees after the step. */
  expect: z.string().optional(),
  options: z.array(z.string()).optional(),
  repeatable: z.boolean().optional(),
  optional: z.boolean().optional(),
};

export const GuideStepTemplate = z.object({
  id: z.string(),
  kind: z.enum(["action", "choose-record"]),
  action: ActionKind,
  element: ElementRef.optional(), // absent for choose-record (user picks any record)
  /** Short imperative text shown in the balloon and the written steps. **bold** allowed. */
  instruction: z.string(),
  /** Optional extra help ("Use the customer's legal name"). */
  detail: z.string().optional(),
  pageTemplate: z.string(),
  required: z.boolean(),
  ordering: z.enum(["sequence", "any-order"]),
  group: z.string().optional(),
  /** Skip automatically when the field already has a value (pre-filled or filled earlier). */
  skipIfFilled: z.boolean(),
  completion: Completion,
  /** choose-record: the page template a record link leads to. */
  recordLinkTemplate: z.string().optional(),
  status: VerificationStatus,
  ...StepStoryFields,
});
export type GuideStepTemplate = z.infer<typeof GuideStepTemplate>;

export const ProcessGuide = z.object({
  id: z.string(),
  title: z.string(),
  /** One sentence: what this process achieves. */
  summary: z.string(),
  /** A short paragraph for the "explanation" part of an answer. */
  description: z.string(),
  /** Phrases users might type: "new deal", "add opportunity". */
  aliases: z.array(z.string()),
  verbs: z.array(z.string()), // create, edit, …
  terms: z.array(z.string()), // glossary terms involved: Opportunity, Account, Stage
  startPageTemplate: z.string(),
  prerequisites: z.array(z.string()),
  steps: z.array(GuideStepTemplate).min(1),
  outcome: z.string(),
  validationTips: z.array(z.string()),
  /**
   * observed-scenario: executed end to end by an approved scenario (verified).
   * discovered: proposed from the app's structure (a "New …" form found by discovery), not executed.
   */
  source: z.enum(["observed-scenario", "discovered", "ai-suggested", "story"]),
  textSource: z.enum(["catalog", "draft", "generated"]),
});
export type ProcessGuide = z.infer<typeof ProcessGuide>;

export const NavEdge = z.object({
  from: z.string(), // page template
  to: z.string(),
  /** link: click this element. choice: pick any record link (e.g. a row in a list). */
  kind: z.enum(["link", "choice"]),
  element: ElementRef.optional(),
  label: z.string(),
  inNavigation: z.boolean(), // inside the app's main navigation (most stable)
  observed: z.boolean(), // the navigation was executed during discovery
});
export type NavEdge = z.infer<typeof NavEdge>;

export const GlossaryEntry = z.object({
  term: z.string(),
  aliases: z.array(z.string()),
  definition: z.string(),
  source: z.enum(["catalog", "draft", "ai"]),
});
export type GlossaryEntry = z.infer<typeof GlossaryEntry>;

export const KnowledgePage = z.object({
  template: z.string(),
  title: z.string(),
  purpose: z.string(),
  /** A URL path that opens this page directly, when it has no {placeholders}. */
  directPath: z.string().optional(),
  /** What users call the page: labels of the links that lead to it, then its heading ("Invoices"). */
  names: z.array(z.string()).default([]),
  /** "New …" buttons on the page (form openers), so "new X" can at least point at the right button. */
  openers: z.array(z.object({ label: z.string(), element: ElementRef })).default([]),
});

// ------------------------------------------------------------------ document-sourced content
/** A customer document the content was written from (SOP, checklist, guidance). */
export const DocSource = z.object({ id: z.string(), title: z.string(), version: z.string().optional(), note: z.string().optional() });
export type DocSource = z.infer<typeof DocSource>;

/**
 * Where content attaches in the app: the field's/button's visible label (as the documents name it),
 * optional role, and a screen hint ("Opportunity › Edit"). `element` is filled when discovery
 * verified the element; otherwise the runtime finds it by accessible name on the live page.
 */
export const FieldAnchor = z.object({
  label: z.string(),
  role: z.string().optional(),
  match: z.enum(["exact", "prefix", "contains"]).default("exact"),
  screen: z.string().optional(),
  element: ElementRef.optional(),
  /** Discovered pages (templates) where this field was seen. Filled by the knowledge builder. */
  pageTemplates: z.array(z.string()).optional(),
});
export type FieldAnchor = z.infer<typeof FieldAnchor>;

export const Condition = z.object({
  field: FieldAnchor,
  op: z.enum(["equals", "not-equals", "contains", "starts-with", "matches", "number-equals", "number-not-equals", "empty", "not-empty"]),
  value: z.string().default(""),
});
export type Condition = z.infer<typeof Condition>;

export const ChecklistItem = z.object({
  id: z.string(),
  text: z.string(),
  note: z.string().optional(),
  /** "ONLY IF …" from the source: shown, and skippable when it doesn't apply. */
  onlyIf: z.string().optional(),
  /** A STOP item: if it fails, the user must stop and return the work (e.g. to the branch). */
  stop: z.boolean().default(false),
  anchor: FieldAnchor.optional(),
});
export const ChecklistSection = z.object({
  id: z.string(),
  title: z.string(),
  screen: z.string().optional(),
  note: z.string().optional(),
  /** Conditional section (switched on by a pre-check answer). */
  appliesWhen: z.string().optional(),
  items: z.array(ChecklistItem),
});
export const Checklist = z.object({
  id: z.string(),
  title: z.string(),
  summary: z.string(),
  description: z.string(),
  aliases: z.array(z.string()),
  sourceId: z.string(),
  stopConditions: z.array(z.string()).default([]),
  /** "Does the sale need special handling?" questions that switch on conditional sections. */
  preChecks: z.array(z.object({ id: z.string(), label: z.string(), sectionId: z.string() })).default([]),
  parts: z.array(z.object({ title: z.string(), note: z.string().optional(), sections: z.array(ChecklistSection) })),
  textSource: z.enum(["catalog", "draft"]),
});
export type Checklist = z.infer<typeof Checklist>;

export const Reminder = z.discriminatedUnion("kind", [
  /** Before the user clicks `target` (e.g. "Create Quote"): remind, offer to go to the field or continue. */
  z.object({ id: z.string(), kind: z.literal("before-click"), target: FieldAnchor, message: z.string() }),
  /** When `field` reaches a value (e.g. stage "Quote Ready"): remind and point back at the field. */
  z.object({ id: z.string(), kind: z.literal("on-value"), field: FieldAnchor, op: Condition.shape.op, value: z.string(), message: z.string() }),
]);
export type Reminder = z.infer<typeof Reminder>;

export const FieldTip = z.object({
  id: z.string(),
  title: z.string(),
  summary: z.string(),
  aliases: z.array(z.string()),
  sourceId: z.string(),
  anchor: FieldAnchor,
  /** All must hold for the tip/reminders to apply (e.g. Sales Type = Renewal). */
  appliesWhen: z.array(Condition).default([]),
  /** The guidance shown in the tooltip, one line per entry; **bold** allowed. */
  lines: z.array(z.string()),
  /** Text the user can append to the field ("Insert template"). Appended, never replacing existing content. */
  template: z.string().optional(),
  /** Regex (multiline, case-insensitive) the field value must match to count as complete. */
  completePattern: z.string().optional(),
  reminders: z.array(Reminder).default([]),
  /** Non-restrictive guide: never blocks saving. */
  restrictive: z.literal(false).default(false),
  textSource: z.enum(["catalog", "draft"]),
});
export type FieldTip = z.infer<typeof FieldTip>;

export const ValidationRule = z.object({
  id: z.string(),
  title: z.string(),
  summary: z.string(),
  aliases: z.array(z.string()),
  sourceId: z.string(),
  /** All conditions true → the rule fires. */
  when: z.array(Condition).min(1),
  /** Buttons to disable while the rule fires (e.g. Save). Empty = warn only. */
  block: z.array(FieldAnchor).default([]),
  /** Field to point the guidance balloon at. */
  anchor: FieldAnchor,
  message: z.string(),
  textSource: z.enum(["catalog", "draft"]),
  /** What still needs confirming with the customer before go-live. */
  openQuestion: z.string().optional(),
});
export type ValidationRule = z.infer<typeof ValidationRule>;

/** Content the extension needs on every page of an app (tips + rules), and the checklists. */
export const AppContent = z.object({
  appId: z.string(),
  origin: z.string(),
  tips: z.array(FieldTip),
  rules: z.array(ValidationRule),
  checklists: z.array(Checklist),
  /** The app's UI profile, the part the extension uses. */
  ui: z.object({ popupSelectors: z.array(z.string()).default([]) }).default({ popupSelectors: [] }),
});
export type AppContent = z.infer<typeof AppContent>;

export const KnowledgePack = z.object({
  appId: z.string(),
  appName: z.string(),
  origin: z.string(), // where the app runs, e.g. https://crm.example.com
  /** Extra origins that belong to the app (login/redirect domains are not included). */
  generatedAt: z.string(),
  runId: z.string(),
  homeTemplate: z.string(),
  /** How this app's URLs map to pages (same rules discovery used), so the server and extension agree on page identity. */
  urlRules: z.object({
    templateRules: z.array(z.object({ pattern: z.string(), replace: z.string() })).default([]),
    pageQueryKeys: z.array(z.string()).default([]),
  }).optional(),
  /** The app's UI profile for the extension (from its config in the database; the server adds it when serving). */
  ui: z.object({ popupSelectors: z.array(z.string()).default([]) }).optional(),
  pages: z.array(KnowledgePage),
  nav: z.array(NavEdge),
  processes: z.array(ProcessGuide),
  glossary: z.array(GlossaryEntry),
  /** Builder notes, e.g. verified processes left out because they aren't in the catalog. */
  notes: z.array(z.string()).default([]),
  /** Document-sourced content (customer SOPs, checklists, guidance). */
  sources: z.array(DocSource).default([]),
  checklists: z.array(Checklist).default([]),
  tips: z.array(FieldTip).default([]),
  rules: z.array(ValidationRule).default([]),
  /**
   * Every named field/control discovery saw, with the pages it was visible on (from the stored page
   * URL templates). Used to open the right page directly when a question names one field.
   */
  /** element: only when the label isn't the control's accessible name (e.g. "Contact Type" for a "Select One" dropdown). */
  fields: z.array(z.object({
    label: z.string(), role: z.string(), pageTemplates: z.array(z.string()), element: ElementRef.optional(),
    /**
     * Fields hidden on arrival behind a tab or a section that discovery opened: per page, the control to click
     * first (observed during discovery: the click made this field visible without leaving the page).
     */
    revealedBy: z.array(z.object({ page: z.string(), label: z.string(), role: z.string(), element: ElementRef.optional() })).optional(),
  })).default([]),
  /** Which fields named in the documents were found in the discovered application. */
  coverage: z.array(z.object({ label: z.string(), context: z.string(), found: z.boolean(), pageTemplates: z.array(z.string()) })).default([]),
});
export type KnowledgePack = z.infer<typeof KnowledgePack>;

// ------------------------------------------------------------------ runtime shapes (server ↔ extension)
export const WorkflowStep = z.object({
  id: z.string(),
  kind: z.enum(["action", "choose-record", "goto"]),
  source: z.enum(["navigation", "process"]),
  action: ActionKind.optional(),
  element: ElementRef.optional(),
  instruction: z.string(),
  detail: z.string().optional(),
  pageTemplate: z.string(),
  required: z.boolean(),
  skipIfFilled: z.boolean(),
  completion: Completion,
  /** goto: absolute URL to open. */
  url: z.string().optional(),
  /** choose-record: links leading to this template count as "a record". */
  recordLinkTemplate: z.string().optional(),
  ...StepStoryFields,
  /** The step's element was re-found on a changed page and the fix confirmed by use (self-healing). */
  healed: z.object({ decidedBy: z.string(), confidence: z.number(), hits: z.number() }).optional(),
  /** What people do with this step (importance, other ways); see healing.ts. */
  stats: StepStats.optional(),
});
export type WorkflowStep = z.infer<typeof WorkflowStep>;

export const Workflow = z.object({
  /** Which app's knowledge pack this plan came from (re-plans pass it back when the user leaves the app). */
  appId: z.string().optional(),
  processId: z.string(),
  title: z.string(),
  fromTemplate: z.string().nullable(),
  steps: z.array(WorkflowStep),
  complete: z.boolean(),
  notes: z.array(z.string()),
  /**
   * The page shows an open window that may be where the user is in this process, but the match is loose (a one-word
   * window name): ask where to start. Each choice is a step to start at; the plan itself starts at the beginning.
   */
  resumeChoices: z.array(z.object({ stepId: z.string(), instruction: z.string(), window: z.string() })).optional(),
});
export type Workflow = z.infer<typeof Workflow>;

/** "Take me to X": where a field (or page) is and how to open it. */
export const Navigate = z.object({
  label: z.string(),
  targetTemplate: z.string(),
  targetTitle: z.string(),
  url: z.string().nullable(),
  fallbackUrl: z.string().optional(),
  note: z.string().optional(),
  /** How to get there from the user's current page next time ("Settings → Accounts → New Account"). */
  path: z.array(z.string()),
  fromTitle: z.string().optional(),
  alsoOn: z.array(z.string()).default([]),
  tipId: z.string().optional(),
  /** The target is a page, not a field: show where the user is, highlight nothing. */
  pageOnly: z.boolean().optional(),
  /** First balloon line, when the generic "Here is X" doesn't fit ("To create an invoice, click New."). */
  message: z.string().optional(),
  /** Selectors for the field, when its label can't be found by accessible name. */
  element: ElementRef.optional(),
  /** Workflows that work on this field or page, offered in the same balloon ("Guide me: Edit an opportunity"). */
  related: z.array(z.object({ processId: z.string(), title: z.string() })).optional(),
  /** The field sits in a tab or section that is closed on arrival: click this first (seen during discovery). */
  reveal: z.object({ label: z.string(), role: z.string(), element: ElementRef.optional() }).optional(),
  /**
   * The field belongs to one record ("Location in a Purchase Receipt") and the user isn't on one: ask which
   * record (name/number, looked up in the list) or let them pick it from the list; then highlight the field.
   */
  record: z.object({
    /** What the user calls the record, in their words when they gave them ("Purchase Receipt"). */
    object: z.string(),
    listUrl: z.string(),
    listTitle: z.string(),
    /** A name/number the question already gave ("PR-1042"): look it up straight away. */
    name: z.string().optional(),
  }).optional(),
});
export type Navigate = z.infer<typeof Navigate>;

export const Answer = z.object({
  question: z.string(),
  appId: z.string().nullable(),
  matched: z.object({ processId: z.string(), title: z.string(), confidence: z.enum(["high", "medium", "low"]) }).nullable(),
  explanation: z.object({ text: z.string(), source: z.enum(["glossary", "process", "ai", "none"]) }),
  steps: z.array(z.string()),
  canGuide: z.boolean(),
  alternatives: z.array(z.object({ processId: z.string(), title: z.string() })),
  answeredBy: z.enum(["deterministic", "ai"]),
  /**
   * The question names one known field: open its page directly and highlight it.
   * url is null when the page belongs to a record the user isn't on: then `record` (ask which one) / fallbackUrl (the list).
   */
  navigate: Navigate.optional(),
  /** Several fields fit the question about equally well: let the user pick (each one is a ready navigation). */
  navigateChoices: z.array(Navigate).max(4).optional(),
  /** Document-sourced items that answer the question (checklist, field tip, validation rule). */
  docItems: z.array(z.object({
    kind: z.enum(["checklist", "tip", "rule", "field"]), id: z.string(), title: z.string(), anchorLabel: z.string().optional(),
    /** The page the field is on, when it's not the current page ("Take me there"). */
    targetPage: z.string().optional(), targetTitle: z.string().optional(),
  })).default([]),
});
export type Answer = z.infer<typeof Answer>;

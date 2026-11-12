/**
 * Application Story data model (Milestone 1).
 *
 * Every schema here is a zod schema, so we get BOTH a TypeScript type (z.infer)
 * AND a runtime validator from one definition. Runtime validation matters because
 * data arrives from untrusted places: a browser page, a JSON file on disk, an LLM.
 *
 * Three ideas shape the whole model:
 *  1. Identity is separate from location. A UIElement has a stable internal `id`.
 *     Selector strings live in SelectorCandidate records that point at the element.
 *     Selectors can break and be replaced; the element's identity stays.
 *  2. Every claim says where it came from (`Provenance`) and how sure we are
 *     (`VerificationStatus` + `Confidence`). Browser facts, source-code facts,
 *     deterministic guesses, and AI guesses are never mixed silently.
 *  3. Observations are the evidence. Stories point back at observation IDs.
 */
import { z } from "zod";

// ---------------------------------------------------------------- IDs
// Prefixes make IDs self-describing in logs and JSON ("el_…" is obviously an element).
export const AppId = z.string().regex(/^app_[a-z0-9-]+$/);
export const PageId = z.string().regex(/^pg_[a-z0-9]+$/);
export const ElementId = z.string().regex(/^el_[a-z0-9]+(_\d+)?$/);
export const SelectorId = z.string().regex(/^sel_[a-z0-9]+$/);
export const ObservationId = z.string().regex(/^obs_[a-z0-9]+$/);
export const InteractionId = z.string().regex(/^int_[a-z0-9-]+$/);
export const ProcessId = z.string().regex(/^proc_[a-z0-9-]+$/);
export const StepId = z.string().regex(/^step_[a-z0-9-]+$/);

// ---------------------------------------------------------------- Evidence
/** Where a fact came from. */
export const Provenance = z.enum([
  "browser-observed", // seen directly in a live browser (DOM scan or interaction result)
  "source-code", // read from the app's source/config (e.g. a route table). Not used by M1 discovery yet.
  "config", // declared by a human in the discovery config (known routes, approved scenarios)
  "deterministic-inference", // derived by our rule-based code from observed facts
  "ai-inference", // proposed by an LLM
]);
export type Provenance = z.infer<typeof Provenance>;

/** How far a claim has been checked. */
export const VerificationStatus = z.enum([
  "verified", // an interaction was executed and its expected outcome was observed
  "observed", // seen in the browser, but no outcome was tested (e.g. a button exists)
  "unverified", // inferred or proposed, not checked against the browser
  "contradicted", // checked, and the browser disagreed
  "rejected", // failed validation (e.g. references an element that doesn't exist)
]);
export type VerificationStatus = z.infer<typeof VerificationStatus>;

export const Confidence = z.enum(["high", "medium", "low"]);

export const Evidence = z.object({
  provenance: Provenance,
  status: VerificationStatus,
  confidence: Confidence,
  observationIds: z.array(ObservationId).default([]),
  note: z.string().optional(),
});
export type Evidence = z.infer<typeof Evidence>;

/** A sentence about the app plus its evidence. Used for purposes, capabilities, unknowns. */
export const Claim = z.object({ text: z.string().min(1), evidence: Evidence });
export type Claim = z.infer<typeof Claim>;

// ---------------------------------------------------------------- Application
export const Environment = z.enum(["demo", "sandbox", "production"]);

export const Application = z.object({
  id: AppId,
  name: z.string(),
  baseUrl: z.string().url(),
  environment: Environment,
  discoveredAt: z.string(), // ISO timestamp
  pageIds: z.array(PageId),
});
export type Application = z.infer<typeof Application>;

// ---------------------------------------------------------------- Frames
/** One hop in the frame chain from the top document down to the element's document. */
export const FrameHop = z.object({
  urlTemplate: z.string(), // e.g. "http://localhost:4311/widget/help"
  /** Spec 9.2: CSS selector of the <iframe> element, generated in the document that contains it. */
  selector: z.string().optional(),
  origin: z.string(),
  iframeName: z.string().optional(),
  iframeTitle: z.string().optional(),
});
export type FrameHop = z.infer<typeof FrameHop>;

// ---------------------------------------------------------------- Page
export const PageLink = z.object({
  fromPageId: PageId,
  toPageId: PageId.nullable(), // null = target not scanned (external or over budget)
  toUrlTemplate: z.string(),
  viaElementId: ElementId.optional(),
  kind: z.enum(["link-href", "observed-navigation"]),
  evidence: Evidence,
});
export type PageLink = z.infer<typeof PageLink>;

export const Page = z.object({
  id: PageId,
  appId: AppId,
  /** Normalized URL path, e.g. "/accounts/{id}". Variations of one template are ONE page. */
  urlTemplate: z.string(),
  exampleUrls: z.array(z.string()), // query VALUES stripped; only keys kept
  queryKeys: z.array(z.string()),
  title: z.string(),
  headings: z.array(z.string()),
  landmarks: z.array(z.string()), // e.g. ["navigation 'Main'", "main", "form 'New Opportunity'"]
  frames: z.array(z.array(FrameHop)), // every non-top frame path scanned on this page
  /** record-open: reached by clicking the first row of a list (record pages whose rows aren't links). */
  discoveredVia: z.enum(["config-route", "link", "observed-navigation", "record-open"]),
  /** Other URL templates that redirect to this page (e.g. Salesforce /lightning/o/X/home → /lightning/o/X/list). */
  aliases: z.array(z.string()).default([]),
  /** How confident we are that all example URLs really are the same page. */
  templateCheck: z.object({
    examplesCompared: z.number().int(),
    similarity: z.number().min(0).max(1).nullable(), // Jaccard of element signatures; null if only 1 example
    note: z.string(),
  }),
  elementIds: z.array(ElementId),
  outgoingLinks: z.array(PageLink),
  scanObservationIds: z.array(ObservationId),
});
export type Page = z.infer<typeof Page>;

// ---------------------------------------------------------------- UI element
export const ElementContext = z.object({
  landmark: z.string().optional(), // nearest nav/main/header/form/dialog/region
  form: z.string().optional(), // accessible name of the enclosing form
  heading: z.string().optional(), // nearest preceding heading text in the same section
  fieldset: z.string().optional(),
  dialog: z.string().optional(),
  /** Up to 4 ancestors, nearest first. Stable attributes only. Crosses shadow boundaries. */
  ancestors: z.array(z.object({ tag: z.string(), role: z.string().optional(), attrs: z.record(z.string(), z.string()) })),
  shadowHosts: z.array(z.string()), // tag names of shadow hosts, outermost first
  inClosedShadowRoot: z.boolean(),
});

export const UIElement = z.object({
  id: ElementId,
  pageId: PageId,
  framePath: z.array(FrameHop), // [] = top document
  tag: z.string(),
  role: z.string(),
  accessibleName: z.string(), // truncated, never contains input values
  nameSource: z.enum(["aria-labelledby", "aria-label", "label", "title", "placeholder", "content", "alt", "value-attr", "none"]),
  /** Caption shown next to a field with no usable accessible name (e.g. "Start Date" beside an unlabeled calendar input). UI text only. */
  visualLabel: z.string().optional(),
  /** Candidate captions found near a field with no label (geometry, DOM, placeholder, column header), for review. UI text only. */
  labelHints: z.array(z.object({ text: z.string(), how: z.string() })).optional(),
  /** Who named this element when the page didn't: a reviewer's label (stored in the database, applied to the run). */
  labelSource: z.enum(["page", "review"]).optional(),
  inputType: z.string().optional(),
  aria: z.record(z.string(), z.string()), // relevant aria-* attributes (no free text values from users)
  stableAttributes: z.record(z.string(), z.string()),
  unstableAttributes: z.array(z.string()), // attribute NAMES we judged dynamic (values not kept)
  href: z.string().optional(), // path + query keys only
  context: ElementContext,
  state: z.object({
    visible: z.boolean(),
    enabled: z.boolean(),
    required: z.boolean(),
    readonly: z.boolean(),
    hasValue: z.boolean().nullable(), // null for sensitive fields: we don't even look
  }),
  sensitive: z.boolean(), // password/token/payment-like field: name kept, value never read
  /** Choices the control offers (select options, a controlled listbox's options): UI labels only. */
  options: z.array(z.string()).optional(),
  selectorIds: z.array(SelectorId),
  evidence: Evidence,
});
export type UIElement = z.infer<typeof UIElement>;

// ---------------------------------------------------------------- Selector candidate
/**
 * picker-* = Studio element-picker spec (CSS is the identifying selector; XPath/jQuery are alternates).
 * test-id … role-name = earlier semantic candidates kept as fallbacks. css-path = pre-spec structural
 * path (no longer generated; kept so older runs still parse).
 */
export const SelectorStrategy = z.enum(["picker-css", "picker-xpath", "picker-jquery", "test-id", "id", "name", "aria-label", "role-name", "css-path"]);

export const SelectorCandidate = z.object({
  id: SelectorId,
  elementId: ElementId,
  strategy: SelectorStrategy,
  /** For CSS strategies: CSS valid inside the innermost root. For role-name: JSON {role,name}. */
  value: z.string(),
  /** CSS selectors for each shadow host to enter first (outermost first). */
  shadowHostPath: z.array(z.string()),
  validation: z.object({
    matchCount: z.number().int(), // how many elements the selector matched in the scan
    unique: z.boolean(),
    resolvesToTarget: z.boolean(), // the single match IS the element we built it from
    stableAcrossReload: z.boolean().nullable(), // null = reload check not run
  }),
  rank: z.number().int(), // 1 = best; lower is preferred when locating the element
});
export type SelectorCandidate = z.infer<typeof SelectorCandidate>;

// ---------------------------------------------------------------- Interactions & observations
/**
 * click/fill/select/check map to native controls. "choose" opens a custom combobox (button + listbox,
 * e.g. Salesforce lightning-combobox) and picks an option. "lookup" types into a search field and
 * picks a matching suggestion (e.g. Salesforce "Account Name").
 */
export const ActionKind = z.enum(["click", "fill", "select", "check", "choose", "lookup", "navigate"]);
export const Risk = z.enum(["safe", "input", "mutating", "destructive", "external"]);
export type Risk = z.infer<typeof Risk>;

/** How to find an element in a scenario without knowing its ID in advance. */
export const ElementQuery = z.object({
  role: z.string(),
  name: z.string(),
  /** "prefix": accessible name starts with `name` (for records named "Adap Test Opportunity <run>"). */
  match: z.enum(["exact", "prefix"]).default("exact"),
  /** The n-th visible match (1-based) in reading order, when the same label appears more than once ("New" per list). */
  nth: z.number().int().min(1).optional(),
});

export const Expectation = z.object({
  urlTemplate: z.string().optional(),
  /** Alternative acceptable templates (e.g. Salesforce opens /lightning/r/{recordId}/view first). */
  urlTemplateAnyOf: z.array(z.string()).optional(),
  textVisible: z.string().optional(),
  elementVisible: ElementQuery.optional(),
  validationMessageIncludes: z.string().optional(),
});
export type Expectation = z.infer<typeof Expectation>;

/** An action we intend to perform, and the policy decision about it. */
export const UserInteraction = z.object({
  id: InteractionId,
  scenarioId: z.string().optional(), // set when part of an approved scenario
  /** "assisted": done by a reviewer driving the browser through the assist bridge (same safety policy as approved scenarios). */
  source: z.enum(["approved-scenario", "safe-probe", "assisted"]),
  pageId: PageId,
  targetElementId: ElementId.nullable(),
  targetQuery: ElementQuery.optional(),
  action: ActionKind,
  /** Sample data used. Never real data. Redacted for sensitive targets. */
  inputSample: z.string().optional(),
  risk: Risk,
  decision: z.enum(["executed", "skipped-not-approved", "skipped-environment", "skipped-target-not-found"]),
  decisionReason: z.string(),
  expectation: Expectation.optional(),
});
export type UserInteraction = z.infer<typeof UserInteraction>;

export const UiState = z.object({
  pageId: PageId.nullable(),
  url: z.string(), // sanitized: path + query keys
  urlTemplate: z.string(),
  title: z.string(),
  visibleElementCount: z.number().int(),
});

export const PageScanObservation = z.object({
  id: ObservationId,
  kind: z.literal("page-scan"),
  at: z.string(),
  pageId: PageId,
  url: z.string(),
  elementIds: z.array(ElementId),
  frameCount: z.number().int(),
  reloadCheck: z.boolean(), // was this the second load used for stability checks?
  notes: z.array(z.string()),
});

export const InteractionObservation = z.object({
  id: ObservationId,
  kind: z.literal("interaction"),
  at: z.string(),
  interactionId: InteractionId,
  before: UiState,
  after: UiState.nullable(), // null when not executed
  urlChanged: z.boolean(),
  navigatedToPageId: PageId.nullable(),
  newlyVisibleElementIds: z.array(ElementId),
  newlyHiddenElementIds: z.array(ElementId),
  validationMessages: z.array(z.string()),
  outcome: z.enum(["expectation-met", "expectation-failed", "no-expectation", "error", "not-executed"]),
  outcomeDetail: z.string(),
});

export const Observation = z.discriminatedUnion("kind", [PageScanObservation, InteractionObservation]);
export type PageScanObservation = z.infer<typeof PageScanObservation>;
export type InteractionObservation = z.infer<typeof InteractionObservation>;
export type Observation = z.infer<typeof Observation>;

// ---------------------------------------------------------------- Processes & stories
export const ProcessStep = z.object({
  id: StepId,
  order: z.number().int().min(1),
  elementId: ElementId,
  action: ActionKind,
  description: z.string(),
  /** "sequence" must happen in order; "any-order" steps in the same group can be done in any order. */
  ordering: z.enum(["sequence", "any-order"]),
  group: z.string().optional(),
  expectedResult: z.string().optional(),
  evidence: Evidence,
  /** Set by the validator: is there an executed interaction on this element with this action? */
  support: z.enum(["observed", "unsupported", "unchecked"]).default("unchecked"),
});
export type ProcessStep = z.infer<typeof ProcessStep>;

export const Process = z.object({
  id: ProcessId,
  name: z.string(),
  goal: z.string(),
  startPageId: PageId,
  prerequisites: z.array(Claim),
  steps: z.array(ProcessStep).min(1),
  expectedOutcome: Claim,
  alternativePaths: z.array(Claim),
  validationFailures: z.array(Claim),
  evidence: Evidence,
});
export type Process = z.infer<typeof Process>;

export const PageStory = z.object({
  pageId: PageId,
  purpose: Claim,
  capabilities: z.array(Claim),
  importantElements: z.array(z.object({ elementId: ElementId, purpose: Claim })),
  unknowns: z.array(Claim),
});
export type PageStory = z.infer<typeof PageStory>;

/** The part of a story produced by ONE generator. */
export const StorySection = z.object({
  pages: z.array(PageStory),
  processes: z.array(Process),
  unknowns: z.array(Claim),
  assumptions: z.array(Claim),
});
export type StorySection = z.infer<typeof StorySection>;

export const ApplicationStory = z.object({
  appId: AppId,
  generatedAt: z.string(),
  /** Always present. Built only from observations by deterministic code. */
  baseline: StorySection,
  baselineGenerator: z.object({ name: z.string(), limitations: z.array(z.string()) }),
  /** Present only when an LLM provider ran. Kept apart from the baseline on purpose. */
  aiSuggestions: StorySection.nullable(),
  aiGenerator: z.object({ provider: z.string(), model: z.string() }).nullable(),
});
export type ApplicationStory = z.infer<typeof ApplicationStory>;

// ---------------------------------------------------------------- Validation report
export const ValidationIssue = z.object({
  severity: z.enum(["error", "warning"]),
  section: z.enum(["baseline", "aiSuggestions", "schema"]),
  path: z.string(), // e.g. "aiSuggestions.processes[0].steps[2].elementId"
  message: z.string(),
});
export type ValidationIssue = z.infer<typeof ValidationIssue>;

export const ValidationReport = z.object({
  ok: z.boolean(),
  checkedAt: z.string(),
  issues: z.array(ValidationIssue),
  /** Items removed from the story because they failed validation (kept here for inspection). */
  rejectedItems: z.array(z.object({
    section: z.enum(["baseline", "aiSuggestions"]),
    kind: z.enum(["process", "page", "important-element", "step"]),
    id: z.string(),
    reasons: z.array(z.string()),
    data: z.unknown(),
  })),
  unsupportedStepIds: z.array(z.string()),
});
export type ValidationReport = z.infer<typeof ValidationReport>;

// ---------------------------------------------------------------- Discovery run bundle
export const DiscoveryRun = z.object({
  runId: z.string(),
  application: Application,
  pages: z.array(Page),
  elements: z.array(UIElement),
  selectors: z.array(SelectorCandidate),
  interactions: z.array(UserInteraction),
  observations: z.array(Observation),
});
export type DiscoveryRun = z.infer<typeof DiscoveryRun>;

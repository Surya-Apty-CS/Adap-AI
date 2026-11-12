/**
 * Application configuration for discovery: what to explore and what we are ALLOWED to do.
 * Stored per tenant and application in the database (table app_configs), never in the repository;
 * only the built-in demo config lives in code.
 * Scenarios are human-approved interaction scripts. Targets are given as role + accessible
 * name (what a user sees), never as selectors, so scenarios survive markup changes.
 */
import { z } from "zod";
import { Checklist, DocSource, FieldTip, ValidationRule } from "./knowledge.js";
import { ElementQuery, Environment, Expectation } from "./model.js";

export const ScenarioStep = z.object({
  /**
   * "open-record": open a record from the list on screen by clicking the row whose text contains
   * target.name. Only for records this tool created: the name must start with the testDataPrefix.
   */
  action: z.enum(["click", "fill", "select", "check", "choose", "lookup", "open-record"]),
  /** Role + accessible name, or the field's visible label (some apps name every dropdown "Select One"). */
  target: ElementQuery,
  /**
   * Safe, fake sample data only. Placeholders resolved at run time:
   *   {{run}}      short run ID, so repeated runs create distinguishable records
   *   {{date:+N}}  today + N days, formatted in the app user's locale when the app exposes it
   */
  value: z.string().optional(),
  /** Accept the browser confirm() dialog this step opens (e.g. "Delete this record?"). Default: dismiss. */
  acceptDialog: z.boolean().default(false),
  /** Skip this step, without stopping the scenario, when its target isn't on screen (a confirmation button that may not appear). */
  optional: z.boolean().optional(),
  expect: Expectation.optional(),
});

export const Scenario = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string(),
  startPath: z.string(),
  /**
   * "process": a task users perform (becomes a Process in the story when it succeeds).
   * "validation-check": a deliberate negative test (e.g. save with empty fields); its messages are
   * attached to related processes as validation failures instead of becoming a process.
   */
  purpose: z.enum(["process", "validation-check"]).default("process"),
  /**
   * Destructive steps (Delete…) in a sandbox run ONLY when this is true AND an earlier step of the same
   * scenario opened a record whose name starts with the config's testDataPrefix ("Adap Test…").
   * Records we didn't create are never deleted.
   */
  ownedRecordsOnly: z.boolean().default(false),
  /** Must be true before any mutating/destructive step runs. */
  approved: z.boolean(),
  /** Reset the demo data before running (only possible in a controlled environment). */
  resetBefore: z.boolean().default(false),
  steps: z.array(ScenarioStep).min(1),
});
export type Scenario = z.infer<typeof Scenario>;

/**
 * Catalog: human-written business text for the knowledge pack. Keyed by scenario ID for processes.
 * `textSource: "draft"` marks text written without the client's input (generic, needs review).
 */
export const Catalog = z.object({
  textSource: z.enum(["catalog", "draft"]).default("catalog"),
  processes: z.record(z.string(), z.object({
    title: z.string(),
    summary: z.string(),
    description: z.string(),
    aliases: z.array(z.string()).default([]),
    verbs: z.array(z.string()),
    terms: z.array(z.string()).default([]),
    /** Extra help per field/button, keyed by accessible name. */
    stepHints: z.record(z.string(), z.string()).default({}),
    /** What the user sees when it worked (e.g. 'A green "was created" message appears…'). */
    outcome: z.string().optional(),
    /** Override the instruction for a choose-record step. */
    chooseRecordText: z.string().optional(),
  })).default({}),
  glossary: z.array(z.object({ term: z.string(), aliases: z.array(z.string()).default([]), definition: z.string() })).default([]),
  /** Short purpose per page template. */
  pagePurposes: z.record(z.string(), z.string()).default({}),
});
export type Catalog = z.infer<typeof Catalog>;

/** Content written from customer documents (checklists, field tips, validation rules). */
export const ContentBundle = z.object({
  sources: z.array(DocSource).default([]),
  checklists: z.array(Checklist).default([]),
  tips: z.array(FieldTip).default([]),
  rules: z.array(ValidationRule).default([]),
  glossary: z.array(z.object({ term: z.string(), aliases: z.array(z.string()).default([]), definition: z.string() })).default([]),
});
export type ContentBundle = z.input<typeof ContentBundle>;

export const DiscoveryConfig = z.object({
  appId: z.string().regex(/^app_[a-z0-9-]+$/),
  appName: z.string(),
  baseUrl: z.string().url(),
  environment: Environment,
  /** Known routes to start from (e.g. from a route table or sitemap). */
  knownRoutes: z.array(z.string()),
  /** If non-empty, only crawl URLs whose pathname matches one of these (scope control). */
  allowUrlPatterns: z.array(z.string()).default([]),
  /** Never visit URLs matching these (GET links can still have side effects in badly built apps). */
  denyUrlPatterns: z.array(z.string()).default(["logout", "signout", "delete", "remove"]),
  /** Extra URL template rules: regex source → replacement, applied to the pathname. */
  templateRules: z.array(z.object({ pattern: z.string(), replace: z.string() })).default([]),
  maxPages: z.number().int().default(20),
  maxExamplesPerTemplate: z.number().int().default(2),
  maxSafeProbesPerPage: z.number().int().default(6),
  /** Forms to open per page ("New …", "Add …", "Edit"; including those inside menus). Never saved. */
  maxFormOpenersPerPage: z.number().int().default(20),
  /** Extra probes per page that only reveal UI (filter/sort/menu panels, tabs, dropdown options). */
  maxRevealProbesPerPage: z.number().int().default(8),
  /** How deep to follow what a reveal opens (Filter → Add Filter → field dropdown = 3). 0 turns drill-down off. */
  revealDepth: z.number().int().min(0).max(3).default(2),
  /** Login: reuse a saved Playwright session (cookies + storage). Created by `pnpm app:login`. */
  auth: z.object({
    storageStatePath: z.string(),
    loginCommand: z.string(),
    /** Regex on the URL path of the app's own login pages (same-origin logins, e.g. "^/(pre-login|login)"). */
    loginPathPattern: z.string().optional(),
    /** Regex the URL path must match once logged in (e.g. "^/app"). */
    loggedInPathPattern: z.string().optional(),
  }).optional(),
  /** Names of every record discovery creates start with this; only such records may be deleted. */
  testDataPrefix: z.string().default("Adap Test"),
  /**
   * full: crawl the whole app (bounded by allow/deny + maxPages).
   * scoped: start only from knownRoutes + scenario start pages, follow links at most `relatedDepth`
   * hops: the use-case pages and the pages related to them (customer-documented scope).
   */
  crawl: z.enum(["full", "scoped"]).default("full"),
  relatedDepth: z.number().int().min(0).default(1),
  /** Crawl-priority terms. Empty = derived from the content (documents). */
  priorityTerms: z.array(z.string()).default([]),
  /** Propose "Create …" use cases from "New …" forms discovery opens (never saved). */
  proposeUseCases: z.boolean().default(true),
  /** Elements that mean "still loading" (spinners). settle() waits until none is visible. */
  busySelectors: z.array(z.string()).default([]),
  /** Studio picker spec: per-application attribute priority list (undefined → id, class, href, src). */
  selectorAttributePriority: z.array(z.string()).optional(),
  /** Opt-in, NOT in the spec: skip generated-looking attribute values when building selectors. */
  excludeDynamicSelectorValues: z.boolean().default(false),
  /** Opt-in, NOT in the spec: judge shadow-DOM uniqueness inside the shadow root instead of the document. */
  shadowSearchRoot: z.enum(["document", "shadow-root"]).default("document"),
  actionTimeoutMs: z.number().int().default(5000),
  /** Endpoint that resets demo data (controlled environment only). */
  resetEndpoint: z.string().optional(),
  scenarios: z.array(Scenario).default([]),
  catalog: Catalog.default({ textSource: "draft", processes: {}, glossary: [], pagePurposes: {} }),
  content: ContentBundle.default({ sources: [], checklists: [], tips: [], rules: [], glossary: [] }),
});
export type DiscoveryConfig = z.infer<typeof DiscoveryConfig>;

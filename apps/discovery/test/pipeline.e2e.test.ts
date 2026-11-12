/** End-to-end: real Chromium + the demo CRM + the full pipeline. Run with `pnpm test:e2e`. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DemoServer, startDemoServer } from "@adap/demo-crm";
import { demoConfig } from "../src/demo.config.js";
import { type PipelineResult, runPipeline } from "../src/pipeline.js";

let server: DemoServer;
let result: PipelineResult;

beforeAll(async () => {
  server = await startDemoServer(4390);
  result = await runPipeline(demoConfig(server.baseUrl), { ai: null });
}, 900_000);
afterAll(() => server?.close());

describe("discovery pipeline on the demo CRM", () => {
  it("discovers every page template, merging URL variations", () => {
    const templates = result.run.pages.map((p) => p.urlTemplate).sort();
    expect(templates).toEqual(["/", "/accounts", "/accounts/new", "/accounts/{id}", "/accounts/{id}/edit", "/contacts", "/opportunities", "/opportunities/new", "/opportunities/{id}", "/opportunities/{id}/edit", "/settings"]);
    const acct = result.run.pages.find((p) => p.urlTemplate === "/accounts/{id}")!;
    expect(acct.templateCheck.examplesCompared).toBe(2);
    expect(acct.templateCheck.similarity).toBeGreaterThanOrEqual(0.8);
  });

  it("inventories cross-origin iframe and shadow-root elements", () => {
    const els = result.run.elements;
    expect(els.some((e) => e.framePath.length && e.accessibleName === "Contact support" && e.framePath[0]!.origin !== new URL(server.baseUrl).origin)).toBe(true);
    expect(els.some((e) => e.accessibleName === "Stage" && e.context.shadowHosts.includes("crm-stage-picker"))).toBe(true);
    expect(els.some((e) => e.accessibleName === "Toggle dark theme" && e.context.inClosedShadowRoot)).toBe(true);
  });

  it("follows the picker spec for random IDs, and the reload check catches it", () => {
    const name = result.run.elements.find((e) => e.accessibleName === "Opportunity Name")!;
    expect(name.unstableAttributes).toContain("id");
    const sels = result.run.selectors.filter((s) => s.elementId === name.id);
    const picker = sels.find((s) => s.strategy === "picker-css")!;
    // Spec default priority puts `id` first and has no dynamic-value filter → anchors on input-NNNN.
    expect(picker.value).toMatch(/^input\[id="input-\d+"\]$/);
    expect(picker.validation.stableAcrossReload).toBe(false);
    // A validated, reload-stable fallback still exists, so the element stays reachable.
    expect(sels.some((s) => s.strategy === "name" && s.validation.stableAcrossReload === true)).toBe(true);
  });

  it("never stores sensitive values or prefilled personal data", () => {
    const json = JSON.stringify(result);
    expect(json).not.toContain("sk_demo_");
    expect(json).not.toContain("jordan.demo@example.com");
    expect(result.run.elements.filter((e) => e.sensitive).map((e) => e.accessibleName).sort()).toEqual(["API token", "New password"]);
  });

  it("runs approved scenarios, refuses unapproved destructive ones", () => {
    const del = result.run.interactions.find((i) => i.scenarioId === "delete-account")!;
    expect(del.decision).toBe("skipped-not-approved");
    expect(result.run.interactions.some((i) => i.source === "safe-probe" && i.decision === "executed" && ["destructive", "mutating", "external"].includes(i.risk))).toBe(false);
  });

  it("produces a verified 'Create an opportunity' story with validation failures attached", () => {
    const p = result.story.baseline.processes.find((x) => x.id === "proc_create-opportunity")!;
    expect(p.evidence.status).toBe("verified");
    expect(p.steps).toHaveLength(8);
    expect(p.steps.map((s) => s.action)).toEqual(["fill", "select", "fill", "select", "choose", "lookup", "fill", "click"]);
    expect(p.steps.every((s) => s.support === "observed")).toBe(true);
    expect(p.validationFailures.map((v) => v.text).join(" ")).toContain("Opportunity Name is required");
    expect(result.story.baseline.processes.map((x) => x.id)).not.toContain("proc_save-empty-opportunity");
    expect(result.report.ok).toBe(true);
  });
});

describe("use cases discovered from the app; documents mapped onto it", () => {
  it("proposes Create Contact from the New Contact form without saving anything", () => {
    const p = result.knowledge.processes.find((x) => x.id === "discovered-create-contact")!;
    expect(p.source).toBe("discovered");
    expect(p.steps.map((s) => s.instruction)).toEqual(["Click **New Contact**.", "Enter **First Name**.", "Enter **Last Name**.", "Click **Save**."]);
    // The probe opened the form but never pressed Save.
    const saves = result.run.interactions.filter((i) => i.source === "safe-probe" && i.decision === "executed" && result.run.elements.find((e) => e.id === i.targetElementId)?.accessibleName === "Save");
    expect(saves).toEqual([]);
  });

  it("maps documented fields onto discovered pages (coverage)", () => {
    const cov = new Map(result.knowledge.coverage.map((c) => [c.label, c]));
    expect(cov.get("Handover Notes")).toMatchObject({ found: true, pageTemplates: ["/opportunities/{id}/edit"] });
    expect(cov.get("Industry")?.found).toBe(true);
  });
});

describe("scoped discovery in a sandbox: owned-record deletes only", () => {
  let sandboxServer: DemoServer;
  let scoped: PipelineResult;
  beforeAll(async () => {
    sandboxServer = await startDemoServer(4392);
    const base = demoConfig(sandboxServer.baseUrl);
    const cfg = {
      ...base,
      environment: "sandbox" as const,
      crawl: "scoped" as const,
      relatedDepth: 0,
      knownRoutes: ["/accounts"],
      scenarios: [
        base.scenarios.find((s) => s.id === "create-account")!,
        { id: "delete-own-account", title: "Delete the account we created", startPath: "/accounts", purpose: "process" as const, approved: true, resetBefore: false, ownedRecordsOnly: true,
          steps: [
            // Opened from its list row (as in apps whose rows are not links); a confirmation that never appears is skipped.
            { action: "open-record" as const, target: { role: "row", name: "Adap Test Account", match: "prefix" as const }, acceptDialog: false },
            { action: "click" as const, target: { role: "button", name: "Yes, continue", match: "exact" as const }, acceptDialog: false, optional: true },
            { action: "click" as const, target: { role: "button", name: "Delete account", match: "exact" as const }, acceptDialog: true, expect: { urlTemplate: "/accounts" } },
          ] },
        { id: "open-other-row", title: "Try to open an existing account from its row", startPath: "/accounts", purpose: "process" as const, approved: true, resetBefore: false, ownedRecordsOnly: true,
          steps: [{ action: "open-record" as const, target: { role: "row", name: "Initech", match: "prefix" as const }, acceptDialog: false }] },
        { id: "delete-other-account", title: "Try to delete an existing account", startPath: "/accounts", purpose: "process" as const, approved: true, resetBefore: false, ownedRecordsOnly: true,
          steps: [
            { action: "click" as const, target: { role: "link", name: "Initech", match: "exact" as const }, acceptDialog: false, expect: { urlTemplate: "/accounts/{id}" } },
            { action: "click" as const, target: { role: "button", name: "Delete account", match: "exact" as const }, acceptDialog: true },
          ] },
      ],
    };
    scoped = await runPipeline(cfg, { ai: null });
  }, 900_000);
  afterAll(() => sandboxServer?.close());

  it("crawls only the use-case pages (no link-following at depth 0)", () => {
    const crawled = scoped.run.pages.filter((p) => p.discoveredVia !== "observed-navigation").map((p) => p.urlTemplate);
    expect(crawled).toEqual(["/accounts"]);
    expect(scoped.run.pages.map((p) => p.urlTemplate)).not.toContain("/settings");
  });

  it("deletes the record it created and refuses to delete someone else's", async () => {
    const own = scoped.run.interactions.filter((i) => i.scenarioId === "delete-own-account");
    expect(own.map((i) => i.decision)).toEqual(["executed", "executed"]);
    const other = scoped.run.interactions.filter((i) => i.scenarioId === "delete-other-account");
    expect(other.map((i) => i.decision)).toEqual(["executed", "skipped-environment"]);
    expect(other[1]!.decisionReason).toMatch(/no "Adap Test…" record was opened/);
    const row = scoped.run.interactions.filter((i) => i.scenarioId === "open-other-row");
    expect(row.map((i) => i.decision)).toEqual(["skipped-target-not-found"]);
    expect(row[0]!.decisionReason).toMatch(/Only records named "Adap Test…"/);
    const html = await (await fetch(`${sandboxServer.baseUrl}/accounts`)).text();
    expect(html).toContain("Initech");
    expect(html).not.toContain("Adap Test Account");
  });
});


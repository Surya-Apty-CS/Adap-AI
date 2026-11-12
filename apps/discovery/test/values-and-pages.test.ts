import { describe, expect, it } from "vitest";
import { demoConfig } from "../src/demo.config.js";
import { DiscoveryConfig } from "../src/config.js";
import { RunState } from "../src/state.js";
import { fieldLabel } from "../src/knowledge.js";
import { fixtureInput } from "./fixtures.js";
import { toUrlTemplate } from "../src/url-template.js";
import { formatDate, resolveValue } from "../src/values.js";

describe("scenario value placeholders", () => {
  const today = new Date(2026, 9, 27); // 27 Oct 2026
  it.each([
    ["M/d/yyyy", "11/26/2026"],
    ["dd/MM/yyyy", "26/11/2026"],
    ["MMM d, yyyy", "Nov 26, 2026"],
    ["yyyy-MM-dd", "2026-11-26"],
  ])("{{date:+30}} in %s → %s", (fmt, want) => expect(resolveValue("{{date:+30}}", { runTag: "x", dateFormat: fmt, today })).toBe(want));
  it("inserts the run tag", () => expect(resolveValue("Opp {{run}}", { runTag: "1027", dateFormat: "", today })).toBe("Opp 1027"));
  it("formats long month names", () => expect(formatDate(today, "MMMM d")).toBe("October 27"));
});

describe("page identity across origins", () => {
  it("keeps off-app pages separate from app pages with the same path", () => {
    const s = new RunState(demoConfig("http://localhost:4310"));
    const app = s.pageFor("http://localhost:4310/login", "link").page;
    const other = s.pageFor("https://login.example.com/login", "observed-navigation").page;
    expect(app.id).not.toBe(other.id);
    expect(other.urlTemplate).toBe("https://login.example.com/login");
  });
});

describe("platform URL templates (Salesforce Lightning)", () => {
  it("templates Lightning record URLs", () => {
    expect(toUrlTemplate("https://org.lightning.force.com/lightning/r/Opportunity/006Ht00000A1b2cXYZ/view").template).toBe("/lightning/r/Opportunity/{recordId}/view");
    expect(toUrlTemplate("https://org.lightning.force.com/lightning/o/Opportunity/list?filterName=Recent").template).toBe("/lightning/o/Opportunity/list");
  });
});

// An app with a same-origin, two-step login (pre-login, then login) and the app under /app.
const loginApp = () => DiscoveryConfig.parse({
  appId: "app_example", appName: "Example", baseUrl: "https://sandbox.example.com", environment: "sandbox", knownRoutes: ["/app"],
  auth: { storageStatePath: ".auth/example.json", loginCommand: "pnpm app:login", loginPathPattern: "^/(pre-login|login)", loggedInPathPattern: "^/app" },
});

describe("resuming after a sandbox logout", () => {
  it("recognises the app's login pages, including /login after an in-app redirect", () => {
    const st = new RunState(loginApp());
    expect(st.isLoginUrl("https://sandbox.example.com/login?returnUrl=%2Fapp")).toBe(true);
    expect(st.isLoginUrl("https://sandbox.example.com/pre-login")).toBe(true);
    expect(st.isLoginUrl("https://sandbox.example.com/app/invoices")).toBe(false);
  });

  it("seeds from a previous run and drops everything recorded on a login page", () => {
    const prev = structuredClone(fixtureInput().run);
    prev.pages.push({ ...prev.pages[1]!, id: "pg_login", urlTemplate: "/login", elementIds: ["el_login"] });
    prev.elements.push({ ...prev.elements[0]!, id: "el_login", pageId: "pg_login" });
    prev.interactions.push({ id: "int_probe-99", source: "safe-probe", pageId: "pg_login", targetElementId: "el_login", action: "click", risk: "safe", decision: "executed", decisionReason: "" });
    const st = new RunState(loginApp());
    st.seed(prev);
    expect([...st.pages.keys()]).not.toContain("pg_login");
    expect(st.elements.has("el_login")).toBe(false);
    expect(st.interactions.some((i) => i.id === "int_probe-99")).toBe(false);
    expect(st.interactions.length).toBe(fixtureInput().run.interactions.length);
    expect(st.newObservationId() > (prev.observations.map((o) => o.id).sort().at(-1) ?? "")).toBe(true); // no ID reuse
  });

  it("labels placeholder-named controls from their wrapper key", () => {
    const ancestors: { tag: string; attrs: Record<string, string> }[] = [{ tag: "div", attrs: {} }, { tag: "p-dropdown", attrs: { id: "contactType", name: "contactType" } }];
    expect(fieldLabel({ accessibleName: "Select One", stableAttributes: {}, context: { ancestors, shadowHosts: [], inClosedShadowRoot: false } })).toBe("Contact Type");
    expect(fieldLabel({ accessibleName: "First Name", stableAttributes: {}, context: { ancestors, shadowHosts: [], inClosedShadowRoot: false } })).toBe("First Name");
  });
});

describe("reviewed labels", () => {
  it("name an unlabeled field, and win over a name that is the field's current value", async () => {
    const { applyLabels } = await import("../src/labels.js");
    const base = { stableAttributes: {}, context: { ancestors: [] } } as never;
    const blank = { ...(base as object), id: "el_a1", accessibleName: "" } as never as Parameters<typeof applyLabels>[0] extends Iterable<infer T> ? T : never;
    const valued = { ...(base as object), id: "el_a2", accessibleName: "Net 30" } as typeof blank;
    expect(fieldLabel(blank)).toBe("");
    expect(applyLabels([blank, valued], new Map([["el_a1", "Start Date"], ["el_a2", "Payment Terms"]]))).toBe(2);
    expect(fieldLabel(blank)).toBe("Start Date");
    expect(fieldLabel(valued)).toBe("Payment Terms");
  });
});

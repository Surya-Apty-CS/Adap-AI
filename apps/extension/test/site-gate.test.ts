/** The extension is off outside its tenant's sites: button disabled, side panel disabled; on for allowed tabs. */
import { beforeAll, describe, expect, it } from "vitest";
import { tenantSites } from "../build.js";

type Listener = (...a: unknown[]) => void;
const calls: string[] = [];
const listeners: Record<string, Listener> = {};
const tabs: Record<number, string | undefined> = { 1: "https://app.example.com/home", 2: "https://www.google.com/", 3: undefined };

beforeAll(async () => {
  (globalThis as Record<string, unknown>).__ADAP_SITES__ = ["https://app.example.com"];
  (globalThis as Record<string, unknown>).chrome = {
    action: {
      disable: async (tabId?: number) => { calls.push(`action.disable ${tabId ?? "all"}`); },
      enable: async (tabId: number) => { calls.push(`action.enable ${tabId}`); },
    },
    sidePanel: { setOptions: async (o: { tabId?: number; enabled: boolean }) => { calls.push(`panel ${o.tabId ?? "all"} ${o.enabled}`); } },
    tabs: {
      query: async () => Object.entries(tabs).map(([id, url]) => ({ id: Number(id), url })),
      get: async (id: number) => ({ id, url: tabs[id] }),
      onUpdated: { addListener: (f: Listener) => { listeners.updated = f; } },
      onActivated: { addListener: (f: Listener) => { listeners.activated = f; } },
      onReplaced: { addListener: (f: Listener) => { listeners.replaced = f; } },
    },
  };
  const { startSiteGate } = await import("../src/site-gate.js");
  startSiteGate();
  await new Promise((r) => setTimeout(r, 10));
});

describe("site gate", () => {
  it("turns the button and panel off everywhere, then on only for tabs on the tenant's sites", () => {
    expect(calls.slice(0, 2)).toEqual(["action.disable all", "panel all false"]);
    expect(calls).toContain("panel 1 true");
    expect(calls).toContain("action.enable 1");
    expect(calls).toContain("panel 2 false");
    expect(calls).toContain("action.disable 2");
    expect(calls).toContain("action.disable 3"); // no URL known: off
  });

  it("follows navigation: leaving the tenant's site turns the tab off, coming back turns it on", async () => {
    calls.length = 0;
    listeners.updated!(1, { url: "https://www.google.com/" }, { id: 1, url: "https://www.google.com/" });
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toEqual(["panel 1 false", "action.disable 1"]);
    calls.length = 0;
    listeners.updated!(1, { status: "complete" }, { id: 1, url: "https://app.example.com/x" });
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toEqual(["panel 1 true", "action.enable 1"]);
  });

  it("switching tabs and a swapped-in (prerendered) tab are checked from the tab's current URL", async () => {
    calls.length = 0;
    listeners.activated!({ tabId: 2 });
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toEqual(["panel 2 false", "action.disable 2"]);
    calls.length = 0;
    tabs[7] = "https://app.example.com/new";
    listeners.replaced!(7, 6);
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toEqual(["panel 7 true", "action.enable 7"]);
  });

  it("refuses side-panel requests about a tab outside the sites; content-script and tab-less messages pass", async () => {
    const { panelRequestAllowed } = await import("../src/site-gate.js");
    const urlOf = async (id: number) => tabs[id];
    expect(await panelRequestAllowed({ type: "ask", tabId: 2, question: "x" }, {}, urlOf)).toBe(false);
    expect(await panelRequestAllowed({ type: "ask", tabId: 1, question: "x" }, {}, urlOf)).toBe(true);
    expect(await panelRequestAllowed({ type: "ask", tabId: 99 }, {}, async () => { throw new Error("no tab"); })).toBe(false);
    expect(await panelRequestAllowed({ type: "guide:step-done", stepId: "s" }, { tab: { id: 1 } }, urlOf)).toBe(true);
    expect(await panelRequestAllowed({ type: "content:get" }, {}, urlOf)).toBe(true);
  });

  it("allowedUrl uses the sites fixed into the build", async () => {
    const { allowedUrl } = await import("../src/site-gate.js");
    expect(allowedUrl("https://app.example.com/a")).toBe(true);
    expect(allowedUrl("https://other.example.com/a")).toBe(false);
  });
});

describe("tenant builds", () => {
  it("a tenant's sites come from the code config plus database origins, ports dropped", () => {
    expect(tenantSites("local")).toEqual(["http://localhost", "http://127.0.0.1"]); // the demo's 4310 and any other port
    expect(tenantSites("local", ["http://localhost:4310", "https://extra.example.com:8443"])).toEqual(["http://localhost", "http://127.0.0.1", "https://extra.example.com"]);
  });
  it("an unknown tenant fails", () => {
    expect(() => tenantSites("nope")).toThrow(/Unknown tenant/);
  });
});

/**
 * The real extension in real Chromium, guiding a "user" (Playwright) through the demo CRM.
 * Discovery → knowledge pack → answer server → extension balloons → completion.
 */
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page, type Worker } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DemoServer, startDemoServer } from "@adap/demo-crm";
import { demoConfig } from "@adap/discovery/demo-config";
import { runPipeline } from "@adap/discovery/pipeline";
import { type AnswerServer, startAnswerServer } from "@adap/server";
import type { Answer } from "@adap/shared";
import { buildExtension } from "../build.js";

let demo: DemoServer, answers: AnswerServer, ctx: BrowserContext, sw: Worker;

const CONTACT_STORY = {
  appId: "app_demo-crm",
  pages: [{ template: "/contacts", name: "Contacts", purpose: "Everyone you deal with at your customers.", areas: [] }],
  processes: [{
    id: "add-contact-story", title: "Add a contact", summary: "Add a person to the contact list.",
    description: "Contacts are added from the Contacts page with the New Contact form.",
    aliases: ["add a contact", "new contact person"], verbs: ["add", "create", "new"], startPage: "/contacts",
    steps: [
      { id: "1", say: "Click **New Contact** above the list.", action: "click", target: { label: "New Contact", role: "button", area: "Contacts" }, expect: "The New Contact form opens." },
      { id: "2", say: "Enter the **First Name**.", action: "fill", target: { label: "First Name", role: "textbox", area: "New Contact" } },
      { id: "3", say: "Enter the **Last Name**.", action: "fill", target: { label: "Last Name", role: "textbox", area: "New Contact" } },
      { id: "4", say: "Choose the **Contact Type**.", action: "select", target: { label: "Contact Type", role: "combobox", area: "New Contact" }, options: ["Customer", "Billing", "Employee"] },
      { id: "5", say: "Check the details, then press Done.", action: "read" },
    ],
    outcome: "The contact appears in the list.", frequency: "repeatable", confidence: "high",
  }, {
    // A one-word window name ("Contact"): the open "New Contact" window only loosely matches it, so the guide asks.
    id: "email-address-story", title: "Note an email address", summary: "Keep an email address on file.", description: "From the Contacts page.",
    aliases: [], verbs: ["note"], startPage: "/contacts",
    steps: [
      { id: "1", say: "Click **New Contact** above the list.", action: "click", target: { label: "New Contact", role: "button", area: "Contacts" } },
      { id: "2", say: "Enter the **Email**.", action: "fill", target: { label: "Email", role: "textbox", area: "Contact" } },
      { id: "3", say: "Check it, then press Done.", action: "read" },
    ],
    outcome: "Saved.", frequency: "repeatable", confidence: "medium",
  }],
};

beforeAll(async () => {
  demo = await startDemoServer(4340);
  const { knowledge } = await runPipeline(demoConfig(demo.baseUrl), { ai: null });
  const out = mkdtempSync(join(tmpdir(), "adap-k-"));
  mkdirSync(join(out, knowledge.appId, "latest"), { recursive: true });
  writeFileSync(join(out, knowledge.appId, "latest", "knowledge.json"), JSON.stringify(knowledge));
  // A story written in on-screen words only: no element IDs, no selectors (dev mode reads stories.json).
  writeFileSync(join(out, knowledge.appId, "latest", "stories.json"), JSON.stringify(CONTACT_STORY));
  answers = await startAnswerServer({ port: 4501, outDir: out, ai: null });
  const dist = await buildExtension();
  ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "adap-profile-")), {
    channel: "chromium", // full Chromium (headless shell can't load extensions)
    headless: true,
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
  });
  sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
  await sw.evaluate((u: string) => chrome.storage.local.set({ serverUrl: u }), answers.url);
}, 900_000);

afterAll(async () => { await ctx?.close(); await answers?.close(); await demo?.close(); });

async function openTab(path: string): Promise<{ page: Page; tabId: number }> {
  await fetch(`${demo.baseUrl}/__reset`, { method: "POST" });
  const page = await ctx.newPage();
  await page.goto(`${demo.baseUrl}${path}`);
  const tabId = await sw.evaluate(async (url: string) => (await chrome.tabs.query({})).find((t) => t.url === url)!.id!, page.url());
  return { page, tabId };
}
/** The background's test hook (see background.ts). */
type Hook = { start(id: number, p: string): Promise<unknown>; session(id: number): Promise<{ status: string; completed: string[] } | null>; ask(id: number, q: string): Promise<Answer>; showMe(id: number, label: string): Promise<boolean>; startToPage(id: number, t: string, l: string): Promise<unknown>; goToField(id: number, n: unknown, question?: string): Promise<void>; goToRecord(id: number, n: unknown, question: string, name?: string): Promise<void> };
const hook = () => (globalThis as unknown as { __adapTest: Hook }).__adapTest;
const session = (tabId: number) => sw.evaluate((id: number) => (globalThis as unknown as { __adapTest: Hook }).__adapTest.session(id), tabId);
const start = (tabId: number, processId: string) =>
  sw.evaluate(([id, p]: [number, string]) => (globalThis as unknown as { __adapTest: Hook }).__adapTest.start(id, p), [tabId, processId] as [number, string]);
void hook;
const balloon = (page: Page) => page.locator("[data-adap-instruction]");
const expectBalloon = (page: Page, text: string) => expect.poll(() => balloon(page).innerText().catch(() => ""), { timeout: 15_000 }).toContain(text);

describe("extension on the demo CRM", () => {
  it("answers in three parts: explanation, steps from the current page, guide available", async () => {
    const { page, tabId } = await openTab("/settings");
    const a = await sw.evaluate((id: number) => (globalThis as unknown as { __adapTest: Hook }).__adapTest.ask(id, "How do I edit my opportunity?"), tabId);
    expect(a.matched?.processId).toBe("edit-opportunity");
    expect(a.explanation.text).toMatch(/opportunity is a potential sale/i);
    expect(a.steps.join(" ")).toContain("Opportunities** in the navigation bar");
    expect(a.canGuide).toBe(true);
    await page.close();
  });

  it("guides an edit from Settings, re-planning across pages, until it is done", async () => {
    const { page, tabId } = await openTab("/settings");
    await start(tabId, "edit-opportunity");

    await expectBalloon(page, "Opportunities in the navigation bar");
    await page.getByRole("link", { name: "Opportunities", exact: true }).click();
    await expectBalloon(page, "Open the opportunity you want to edit");
    await page.getByRole("link", { name: "Acme renewal" }).click();
    await expectBalloon(page, "Click the Edit link");
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    await expectBalloon(page, "Choose a value for Stage");
    await page.getByLabel("Stage").selectOption("Closed Won");
    await expectBalloon(page, "Click Save");
    await page.getByRole("button", { name: "Save" }).click();

    await expect.poll(async () => (await session(tabId))?.status, { timeout: 15_000 }).toBe("complete");
    expect(await page.getByText("was saved").isVisible()).toBe(true);
    await expect.poll(() => balloon(page).count()).toBe(0);
    await page.close();
  });

  it("Guide me closes the modal hiding the first step (not a panel beside it), then points at the step", async () => {
    const { page, tabId } = await openTab("/accounts/1");
    // Something the user left open: a full-screen modal with its own close button.
    await page.evaluate(() => {
      const m = document.createElement("div");
      m.id = "leftover"; m.setAttribute("role", "dialog"); m.setAttribute("aria-modal", "true");
      m.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center";
      m.innerHTML = `<div style="background:#fff;padding:24px"><h2>Tip of the day</h2><button aria-label="Close">×</button></div>`;
      m.querySelector("button")!.addEventListener("click", () => m.remove());
      // And a small help panel in a corner, away from the target: it hides nothing, so it stays open.
      const help = document.createElement("div");
      help.id = "help"; help.setAttribute("role", "dialog");
      help.style.cssText = "position:fixed;right:8px;bottom:8px;width:160px;height:60px;background:#fff;z-index:9998";
      help.innerHTML = `<button aria-label="Close">×</button>`;
      help.querySelector("button")!.addEventListener("click", () => help.remove());
      document.body.append(help);
      document.body.append(m);
    });
    await start(tabId, "create-opportunity");
    await expect.poll(() => page.locator("#leftover").count(), { timeout: 10_000 }).toBe(0);
    expect(await page.locator("#help").count()).toBe(1);
    await expectBalloon(page, "Click New Opportunity");
    await expect.poll(() => page.locator("adap-guide[data-kind=step]").getAttribute("data-anchored")).toBe("true");
    await page.close();
  });

  it("a balloon left over the target doesn't count as hiding it: a side drawer stays open", async () => {
    const { page, tabId } = await openTab("/accounts/1");
    await page.evaluate(() => {
      const t = [...document.querySelectorAll("a")].find((a) => a.textContent?.trim() === "New Opportunity")!.getBoundingClientRect();
      const stale = document.createElement("adap-guide"); // an old balloon with its own shadow root, right over the target
      stale.attachShadow({ mode: "open" }).innerHTML = `<div style="position:fixed;left:${t.left}px;top:${t.top}px;width:${t.width}px;height:${t.height}px"></div>`;
      document.documentElement.append(stale);
      const drawer = document.createElement("div");
      drawer.id = "drawer"; drawer.setAttribute("role", "dialog"); drawer.setAttribute("aria-modal", "true");
      drawer.style.cssText = "position:fixed;right:0;top:0;width:180px;height:100vh;background:#fff;z-index:9998";
      drawer.innerHTML = `<button aria-label="Close">×</button>`;
      drawer.querySelector("button")!.addEventListener("click", () => drawer.remove());
      document.body.append(drawer);
    });
    await start(tabId, "create-opportunity");
    await expectBalloon(page, "Click New Opportunity");
    expect(await page.locator("#drawer").count()).toBe(1);
    await page.close();
  });

  it("a full-screen overlay (no modal flag) over a target below the fold is closed", async () => {
    const { page, tabId } = await openTab("/accounts/1");
    await page.evaluate(() => {
      const spacer = document.createElement("div"); spacer.style.height = "3000px"; document.body.prepend(spacer);
      window.scrollTo(0, 0);
      const o = document.createElement("div");
      o.id = "overlay"; o.setAttribute("role", "dialog");
      o.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:9999";
      o.innerHTML = `<button aria-label="Close">×</button>`;
      o.querySelector("button")!.addEventListener("click", () => o.remove());
      document.body.append(o);
    });
    await start(tabId, "create-opportunity");
    await expect.poll(() => page.locator("#overlay").count(), { timeout: 10_000 }).toBe(0);
    await page.close();
  });

  it("guides a create from an account page: auto-skips the pre-filled Account, skips optional steps", async () => {
    const { page, tabId } = await openTab("/accounts/1");
    await start(tabId, "create-opportunity");

    await expectBalloon(page, "Click New Opportunity");
    await page.getByRole("link", { name: "New Opportunity" }).click();
    await expectBalloon(page, "Enter Opportunity Name");
    await page.getByLabel("Opportunity Name").fill("Guided deal");
    await page.keyboard.press("Tab");
    // Account was pre-selected by the link (?account=1): skipped without asking.
    await expectBalloon(page, "Pick a date for Close Date"); // date inputs get a date verb
    expect((await session(tabId))!.completed).toContain("create-opportunity-2");
    await page.getByLabel("Close Date").fill("2026-12-31");
    await page.keyboard.press("Tab");
    await expectBalloon(page, "Choose a value for Stage");
    await page.locator("crm-stage-picker select").selectOption("Proposal"); // inside a shadow root
    for (const optional of ["Lead source", "Campaign", "Description"]) {
      await expectBalloon(page, optional);
      await page.locator("[data-adap-card] button[data-act=skip]").click();
    }
    await expectBalloon(page, "Click Save");
    await page.getByRole("button", { name: "Save" }).click();
    await expect.poll(async () => (await session(tabId))?.status, { timeout: 15_000 }).toBe("complete");
    expect(await page.getByText('"Guided deal" was created').isVisible()).toBe(true);
    await page.close();
  });
});

describe("document-sourced guidance (demo content on demo fixture fields, no AI)", () => {
  const card = (page: Page, id: string) => page.locator(`[id="${id}"]`);
  /** Balloon text lives in the host's shadow root: read the inner card. */
  const textOf = (page: Page, id: string) => card(page, id).locator("[data-adap-card]").innerText().catch(() => "");
  const ask = (tabId: number, q: string) => sw.evaluate(([id, qq]: [number, string]) => (globalThis as unknown as { __adapTest: Hook }).__adapTest.ask(id, qq), [tabId, q] as [number, string]);

  it("answers a documented question with the tip and a Show me action", async () => {
    const { page, tabId } = await openTab("/opportunities/101/edit");
    const a = await ask(tabId, "What do I put in Handover Notes for a renewal?");
    expect(a.docItems[0]).toMatchObject({ kind: "tip", id: "handover-notes-renewal", anchorLabel: "Handover Notes" });
    expect(a.navigate).toMatchObject({ label: "Handover Notes", tipId: "handover-notes-renewal" }); // on this page: highlight
    expect(await sw.evaluate(([id, l]: [number, string]) => (globalThis as unknown as { __adapTest: Hook }).__adapTest.showMe(id, l), [tabId, "Handover Notes"] as [number, string])).toBe(true);
    await expect.poll(() => card(page, "adap-doc-show").locator("[data-adap-instruction]").innerText().catch(() => "")).toContain("Handover Notes");
    await page.close();
  });

  it("a dropdown opening over the highlight: the ring's edge under it is left out, and comes back when it closes", async () => {
    const { page, tabId } = await openTab("/opportunities/new");
    // Like a component library's dropdown: the list floats over the page right under the field.
    await page.addStyleTag({ content: ".combo{position:relative} #src-list{position:absolute;top:100%;left:0;right:0;margin:0;background:#fff;border:1px solid #ccc;z-index:10}" });
    const host = card(page, "adap-doc-show");
    expect(await sw.evaluate(([id, l]: [number, string]) => (globalThis as unknown as { __adapTest: Hook }).__adapTest.showMe(id, l), [tabId, "Lead source"] as [number, string])).toBe(true);
    await expect.poll(() => host.getAttribute("data-ring-cut")).toBe("");
    await page.getByRole("combobox", { name: "Lead source" }).click();
    await expect.poll(() => host.getAttribute("data-ring-cut")).toContain("bottom");
    const shown = (side: string) => host.locator(`.edge[data-edge=${side}]`).isVisible();
    expect(await shown("bottom")).toBe(false);
    expect(await shown("top")).toBe(true);
    // Written only on change: the app's observers don't get a record every frame.
    const writes = await page.evaluate(() => new Promise<number>((done) => {
      let n = 0;
      const mo = new MutationObserver((r) => { n += r.length; });
      mo.observe(document.getElementById("adap-doc-show")!, { attributes: true, attributeFilter: ["data-ring-cut"] });
      setTimeout(() => { mo.disconnect(); done(n); }, 600);
    }));
    expect(writes).toBe(0);
    // Nothing of ours lies over the list's first option.
    const opt = await page.getByRole("option", { name: "Web" }).boundingBox();
    const over = await page.evaluate(([x, y]) => document.elementsFromPoint(x!, y!)[0]?.localName, [opt!.x + 5, opt!.y + 2]);
    expect(over).not.toBe("adap-guide");
    await page.getByRole("option", { name: "Web" }).click();
    await expect.poll(() => host.getAttribute("data-ring-cut")).toBe("");
    await page.close();
  });

  it("a dropdown whose list sits inside a padded floating panel: the panel, not just the list, cuts the ring", async () => {
    const { page, tabId } = await openTab("/opportunities/new");
    // Like many component libraries: aria-controls names the inner list; the floating panel around it (padding,
    // a search box) is what lies over the field's edge. The list itself starts well below the ring.
    await page.addStyleTag({ content: ".combo{position:relative} .pnl{position:absolute;top:100%;left:0;right:0;padding:18px 8px 8px;background:#fff;border:1px solid #ccc;z-index:10} .pnl:has(> #src-list[hidden]){display:none} #src-list{margin:0;padding:0}" });
    await page.evaluate(() => { const ul = document.getElementById("src-list")!; const pnl = document.createElement("div"); pnl.className = "pnl"; ul.before(pnl); pnl.append(ul); });
    const host = card(page, "adap-doc-show");
    expect(await sw.evaluate(([id, l]: [number, string]) => (globalThis as unknown as { __adapTest: Hook }).__adapTest.showMe(id, l), [tabId, "Lead source"] as [number, string])).toBe(true);
    await expect.poll(() => host.getAttribute("data-ring-cut")).toBe("");
    await page.getByRole("combobox", { name: "Lead source" }).click();
    await expect.poll(() => host.getAttribute("data-ring-cut")).toContain("bottom");
    expect(await host.locator(".edge[data-edge=bottom]").isVisible()).toBe(false);
    expect(await host.locator(".edge[data-edge=top]").isVisible()).toBe(true);
    await page.getByRole("option", { name: "Web" }).click();
    await expect.poll(() => host.getAttribute("data-ring-cut")).toBe("");
    await page.close();
  });

  it("a dropdown in a zero-height floating wrapper: the wrapper isn't taken for the panel, the list still cuts the ring", async () => {
    const { page, tabId } = await openTab("/opportunities/new");
    // A portal-style wrapper (absolute, no height) around a static list that lies over the field's edge.
    await page.addStyleTag({ content: ".combo{position:relative} .wrap{position:absolute;top:100%;left:0;right:0;height:0;z-index:10} .wrap:has(> #src-list[hidden]){display:none} #src-list{margin:0;background:#fff;border:1px solid #ccc}" });
    await page.evaluate(() => { const ul = document.getElementById("src-list")!; const w = document.createElement("div"); w.className = "wrap"; ul.before(w); w.append(ul); });
    const host = card(page, "adap-doc-show");
    expect(await sw.evaluate(([id, l]: [number, string]) => (globalThis as unknown as { __adapTest: Hook }).__adapTest.showMe(id, l), [tabId, "Lead source"] as [number, string])).toBe(true);
    await page.getByRole("combobox", { name: "Lead source" }).click();
    await expect.poll(() => host.getAttribute("data-ring-cut")).toContain("bottom");
    await page.getByRole("option", { name: "Web" }).click();
    await expect.poll(() => host.getAttribute("data-ring-cut")).toBe("");
    await page.close();
  });

  it("Employee contact type disables Save until it's changed", async () => {
    const { page } = await openTab("/accounts/1/edit");
    const save = page.getByRole("button", { name: "Save", exact: true });
    await page.getByLabel("Contact Type").selectOption("Employee");
    await expect.poll(() => save.isDisabled()).toBe(true);
    await expect.poll(() => textOf(page, "adap-doc-rule-employee-contact-type")).toContain("Employee");
    await page.getByLabel("Contact Type").selectOption("Billing");
    await expect.poll(() => save.isDisabled()).toBe(false);
    await expect.poll(() => card(page, "adap-doc-rule-employee-contact-type").count()).toBe(0);
    await page.close();
  });

  it("Handover Notes: reminder before Create Quote, template appended, released when complete", async () => {
    const { page } = await openTab("/opportunities/101/edit");
    const notes = page.getByLabel("Handover Notes");
    const status = page.locator("#quote-status");
    const reminder = card(page, "adap-doc-rem-handover-notes-renewal:before-create-quote");

    // Not a renewal: no reminder, the click goes through.
    await page.getByRole("button", { name: "Create Quote" }).click();
    await expect.poll(() => status.innerText()).toBe("Quote created.");

    await page.reload();
    await page.getByLabel("Sales Type").selectOption("Renewal");
    await page.getByRole("button", { name: "Create Quote" }).click();
    await expect.poll(() => textOf(page, "adap-doc-rem-handover-notes-renewal:before-create-quote")).toContain("Before creating the quote");
    expect(await status.innerText()).toBe(""); // the click was paused

    await reminder.getByRole("button", { name: "Go to Handover Notes" }).click();
    const tip = card(page, "adap-doc-tip-handover-notes-renewal");
    await tip.getByRole("button", { name: "Insert template" }).click();
    const v = await notes.inputValue();
    expect(v.startsWith("Customer prefers email contact.\n1. Current scope:")).toBe(true); // existing note kept

    // A bare template is not complete: still reminded.
    await page.getByRole("button", { name: "Create Quote" }).click();
    await expect.poll(() => reminder.count()).toBe(1);
    expect(await status.innerText()).toBe("");
    await reminder.getByRole("button", { name: "Continue anyway" }).click(); // non-restrictive
    await expect.poll(() => status.innerText()).toBe("Quote created.");

    // Answered notes: no reminder.
    await page.reload();
    await page.getByLabel("Sales Type").selectOption("Renewal");
    await notes.fill("Customer prefers email contact.\n1. Current scope: weekly service\n2. Contract term (months): 24\n3. Pricing change (Yes/No): No\n4. Decision maker: J. Smith\n5. Open risks: none");
    await page.getByRole("button", { name: "Create Quote" }).click();
    await expect.poll(() => status.innerText()).toBe("Quote created.");
    await page.close();
  });

  it("Handover Notes: second reminder when the stage reaches Quote Ready", async () => {
    const { page } = await openTab("/opportunities/101/edit");
    await page.getByLabel("Sales Type").selectOption("Renewal");
    await page.getByLabel("Stage").selectOption("Quote Ready");
    await expect.poll(() => textOf(page, "adap-doc-rem-handover-notes-renewal:at-quote-ready")).toContain("Quote Ready");
    await page.close();
  });
});

describe("direct navigation to a named field (no step-by-step guide)", () => {
  const go = async (tabId: number, q: string) => {
    const a = await sw.evaluate(([id, qq]: [number, string]) => (globalThis as unknown as { __adapTest: Hook }).__adapTest.ask(id, qq), [tabId, q] as [number, string]);
    // Like the side panel: the question goes along, to be asked again after a record is picked.
    await sw.evaluate(([id, n, qq]: [number, unknown, string]) => (globalThis as unknown as { __adapTest: Hook }).__adapTest.goToField(id, n, qq), [tabId, a.navigate, q] as [number, unknown, string]);
    return a;
  };
  const pointText = (page: Page) => page.locator('[id="adap-doc-point"] [data-adap-card]').innerText().catch(() => "");
  /** The field's balloon points at it: named after it, anchored, and not the "couldn't find" note. */
  const pointedAt = async (page: Page, label: string) => {
    await expect.poll(() => pointText(page), { timeout: 15_000 }).toContain(label);
    expect(await page.locator('[id="adap-doc-point"]').getAttribute("data-anchored")).toBe("true");
    expect(await pointText(page)).not.toContain("I couldn't find");
  };

  it("opens the field's page in the same tab and points at the field, with no 'you're here' or path text", async () => {
    const { page, tabId } = await openTab("/settings");
    await go(tabId, "Where do I set the contact type?");
    await expect.poll(() => page.url(), { timeout: 15_000 }).toBe(`${demo.baseUrl}/accounts/new`);
    await pointedAt(page, "Contact Type");
    const t = await pointText(page);
    for (const gone of ["You're on", "Here is", "Path from", "Also on"]) expect(t).not.toContain(gone);
    expect((await session(tabId))).toBeNull(); // no step-by-step guide was started
    await page.close();
  });

  it("a page: it just opens, with no balloon on it", async () => {
    const { page, tabId } = await openTab("/settings");
    const a = await go(tabId, "take me to the opportunities page");
    expect(a.navigate?.pageOnly).toBe(true);
    await expect.poll(() => page.url(), { timeout: 15_000 }).toBe(`${demo.baseUrl}/opportunities`);
    await page.waitForTimeout(1500);
    expect(await page.locator('[id="adap-doc-point"]').count()).toBe(0);
    await page.close();
  });

  it("a page you're already on: no balloon and no reload", async () => {
    const { page, tabId } = await openTab("/opportunities");
    await page.evaluate(() => { (window as unknown as { stay: boolean }).stay = true; });
    await go(tabId, "take me to the opportunities page");
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => (window as unknown as { stay?: boolean }).stay)).toBe(true); // not reloaded
    expect(await page.locator('[id="adap-doc-point"]').count()).toBe(0);
    await page.close();
  });

  it("offers the workflow done with that field in the same balloon, and starts it from there", async () => {
    const { page, tabId } = await openTab("/settings");
    const a = await go(tabId, "Where do I set the contact type?");
    await pointedAt(page, "Contact Type");
    const related = a.navigate?.related ?? [];
    // The form's own workflow (Create an account) and the one that sets the same field elsewhere (Add a contact).
    expect(related.map((r) => r.processId)).toEqual(expect.arrayContaining(["create-account", "add-contact-story"]));
    expect(await pointText(page)).toMatch(/guided workflows? for this/i);
    const guideMe = page.locator('[id="adap-doc-point"]').getByRole("button", { name: /^Guide me: / });
    await expect.poll(() => guideMe.count()).toBe(related.length);
    await guideMe.filter({ hasText: "Create an account" }).click();
    await expect.poll(async () => (await session(tabId) as { status: string; processId?: string } | null)?.status, { timeout: 15_000 }).toBe("running");
    expect((await session(tabId) as unknown as { processId: string }).processId).toBe("create-account");
    await expect.poll(() => balloon(page).innerText().catch(() => ""), { timeout: 15_000 }).not.toBe(""); // the guide's first step balloon
    await page.close();
  });

  it("uses the record you're on for record pages, and offers the field's guidance", async () => {
    const { page, tabId } = await openTab("/opportunities/101");
    await go(tabId, "handover notes");
    await expect.poll(() => page.url(), { timeout: 15_000 }).toBe(`${demo.baseUrl}/opportunities/101/edit`);
    await pointedAt(page, "Handover Notes");
    await page.locator('[id="adap-doc-point"]').getByRole("button", { name: "Show guidance" }).click();
    await expect.poll(() => page.locator('[id="adap-doc-tip-handover-notes-renewal"] [data-adap-card]').innerText().catch(() => "")).toContain("1. Current scope");
    await page.close();
  });

  it("record page without a record: opens the list, then highlights the field once the user opens a record", async () => {
    const { page, tabId } = await openTab("/settings");
    await go(tabId, "handover notes");
    await expect.poll(() => page.url(), { timeout: 15_000 }).toBe(`${demo.baseUrl}/opportunities`);
    await expect.poll(() => pointText(page), { timeout: 15_000 }).toContain("Pick an Opportunity");
    await page.locator('a[href="/opportunities/101"]').first().click(); // the user picks a record
    await expect.poll(() => page.url(), { timeout: 15_000 }).toBe(`${demo.baseUrl}/opportunities/101/edit`);
    await pointedAt(page, "Handover Notes");
    await page.close();
  });

  it("field inside an iframe: highlighted there, and the top page doesn't claim it's missing", async () => {
    const { page, tabId } = await openTab("/opportunities");
    await go(tabId, "where is search help");
    const frame = page.frameLocator('iframe[name="help"]');
    const card = frame.locator('[id="adap-doc-point"] [data-adap-card]');
    await expect.poll(() => card.innerText().catch(() => ""), { timeout: 15_000 }).toContain("Search help");
    expect(await frame.locator('[id="adap-doc-point"]').getAttribute("data-anchored")).toBe("true");
    expect(await card.innerText()).not.toContain("I couldn't find");
    await page.waitForTimeout(9_000); // past the old 8 s search, after which the top frame used to claim it was missing
    expect(await page.locator('[id="adap-doc-point"]').count()).toBe(0);
    await page.close();
  });

  it("a redirect on the way doesn't use up the highlight; it shows when the page is finally reached", async () => {
    const { page, tabId } = await openTab("/settings");
    let redirected = false;
    await page.route(`${demo.baseUrl}/accounts/new`, (r) => { if (redirected) return r.continue(); redirected = true; return r.fulfill({ status: 302, headers: { location: "/contacts" } }); });
    await go(tabId, "Where do I set the contact type?");
    await expect.poll(() => page.url(), { timeout: 15_000 }).toBe(`${demo.baseUrl}/contacts`);
    await page.waitForTimeout(1500);
    expect(await page.locator('[id="adap-doc-point"]').count()).toBe(0); // not shown on the wrong page
    await page.goto(`${demo.baseUrl}/accounts/new`); // e.g. after signing in, the user arrives
    await pointedAt(page, "Contact Type");
    await page.close();
  });

  it("record by name: finds it in the list, opens it, then highlights the field on the record", async () => {
    const { page, tabId } = await openTab("/settings");
    const a = await sw.evaluate(([id, q]: [number, string]) => (globalThis as unknown as { __adapTest: Hook }).__adapTest.ask(id, q), [tabId, "open handover notes in opportunity"] as [number, string]);
    expect(a.navigate).toMatchObject({ url: null, record: { object: "Opportunity" } });
    await sw.evaluate(([id, n, q]: [number, unknown, string]) => (globalThis as unknown as { __adapTest: Hook }).__adapTest.goToRecord(id, n, q, "Acme renewal"),
      [tabId, a.navigate, "open handover notes in opportunity"] as [number, unknown, string]);
    await expect.poll(() => page.url(), { timeout: 20_000 }).toBe(`${demo.baseUrl}/opportunities/101/edit`);
    await pointedAt(page, "Handover Notes");
    await page.close();
  });

  it("a field behind a tab: opens the tab, then highlights it", async () => {
    const { page, tabId } = await openTab("/opportunities");
    const a = await go(tabId, "where do I turn off emails about new opportunities");
    expect(a.navigate).toMatchObject({ label: "Email me about new opportunities", reveal: { label: "Notifications" } });
    await expect.poll(() => page.url(), { timeout: 15_000 }).toBe(`${demo.baseUrl}/settings`);
    await pointedAt(page, "Email me about new opportunities");
    expect(await page.getByRole("tab", { name: "Notifications" }).getAttribute("aria-selected")).toBe("true");
    await page.close();
  });

  it("unsaved input: asks before leaving; Stay keeps the page, Leave goes", async () => {
    const { page, tabId } = await openTab("/accounts/new");
    await page.getByLabel("Account Name").fill("Half-typed account");
    await go(tabId, "where do I set the display name");
    const leave = page.locator('[id="adap-doc-leave"] [data-adap-card]');
    await expect.poll(() => leave.innerText().catch(() => ""), { timeout: 15_000 }).toContain("Unsaved changes");
    expect(await leave.innerText()).toContain("Account Name");
    await leave.getByRole("button", { name: "Stay here" }).click();
    await page.waitForTimeout(800);
    expect(page.url()).toBe(`${demo.baseUrl}/accounts/new`);
    expect(await page.getByLabel("Account Name").inputValue()).toBe("Half-typed account");
    await go(tabId, "where do I set the display name");
    await expect.poll(() => leave.innerText().catch(() => ""), { timeout: 15_000 }).toContain("Unsaved changes");
    await leave.getByRole("button", { name: "Leave" }).click();
    await expect.poll(() => page.url(), { timeout: 15_000 }).toBe(`${demo.baseUrl}/settings`);
    await pointedAt(page, "Display name");
    await page.close();
  });

  it("field not on the page: one note from the top frame, without a false 'Here is'", async () => {
    const { page, tabId } = await openTab("/contacts");
    await sw.evaluate(([id, url]: [number, string]) => (globalThis as unknown as { __adapTest: Hook }).__adapTest.goToField(id, {
      label: "Nonexistent Field", targetTemplate: "/contacts", targetTitle: "Contacts", url, path: [], alsoOn: [],
    }), [tabId, `${demo.baseUrl}/contacts`] as [number, string]);
    await expect.poll(() => pointText(page), { timeout: 25_000 }).toContain("I couldn't find Nonexistent Field");
    expect(await pointText(page)).not.toContain("Here is");
    await page.close();
  });
});

describe("self-healing: a step whose element changed is re-found by its label, learned and served", () => {
  it("heals the changed element, learns it from use, and the next plan carries the fix and the step's scores", async () => {
    const { page, tabId } = await openTab("/accounts");
    // A release changed the page: the "New Account" link is now a button elsewhere, with nothing the stored selectors know.
    await page.evaluate(() => {
      const old = [...document.querySelectorAll("a")].find((a) => a.textContent?.trim() === "New Account")!;
      const b = document.createElement("button");
      b.type = "button"; b.textContent = "New Account";
      b.addEventListener("click", () => { location.href = "/accounts/new"; });
      old.closest("main, body")!.prepend(b);
      old.remove();
    });
    await start(tabId, "create-account");
    await expectBalloon(page, "New Account");
    const host = page.locator("adap-guide[data-kind=step]");
    await expect.poll(() => host.getAttribute("data-healed"), { timeout: 15_000 }).toBe("deterministic");
    expect(await host.getAttribute("data-anchored")).toBe("true");
    expect(await page.locator("adap-guide .detail").first().innerText()).toContain("found it by its label");
    await page.getByRole("button", { name: "New Account" }).click();
    await expectBalloon(page, "Account Name");
    // The verdict and the step events reached the server: the next plan carries the fix and the scores.
    const plan = async () => {
      const r = await fetch(`${answers.url}/api/plan`, { method: "POST", body: JSON.stringify({ processId: "create-account", pageUrl: `${demo.baseUrl}/accounts` }) });
      return ((await r.json()) as { steps: { id: string; healed?: { decidedBy: string }; stats?: { shown: number; completionRate: number }; element?: { selectors: { strategy: string; value: string }[] } }[] }).steps[0]!;
    };
    await expect.poll(async () => (await plan()).healed?.decidedBy, { timeout: 10_000 }).toBe("deterministic");
    const first = await plan();
    expect(first.element!.selectors.some((x) => x.strategy === "role-name" && x.value.includes('"button"'))).toBe(true);
    // Step events go in batches: shown first, the completion a moment later.
    await expect.poll(async () => (await plan()).stats?.completionRate ?? 0, { timeout: 10_000 }).toBe(1);
    expect((await plan()).stats!.shown).toBe(1);
    await page.close();
  });
});

describe("stories: guidance from on-screen words when no selector exists", () => {
  const anchored = (page: Page) => page.locator("#adap-guide-root").getAttribute("data-anchored").catch(() => null);
  it("finds each element by label, role and screen area, and completes the guide", async () => {
    const { page, tabId } = await openTab("/contacts");
    const a = await sw.evaluate(([id, q]: [number, string]) => (globalThis as unknown as { __adapTest: Hook }).__adapTest.ask(id, q), [tabId, "how do I add a contact"] as [number, string]);
    expect(a.matched?.processId).toBe("add-contact-story");
    await start(tabId, "add-contact-story");

    await expectBalloon(page, "Click New Contact above the list");
    await expect.poll(() => anchored(page)).toBe("true"); // found without any selector
    await page.getByRole("button", { name: "New Contact" }).click();

    await expectBalloon(page, "Enter the First Name");
    await expect.poll(() => anchored(page)).toBe("true");
    await page.getByLabel("First Name").fill("Dana");
    await page.getByLabel("Last Name").focus();

    await expectBalloon(page, "Enter the Last Name");
    await page.getByLabel("Last Name").fill("Lee");
    await page.getByLabel("Contact Type").focus();

    await expectBalloon(page, "Choose the Contact Type");
    expect(await page.locator('[id="adap-guide-root"] [data-adap-card]').innerText()).toContain("Customer, Billing, Employee");
    await page.getByLabel("Contact Type").selectOption("Billing");

    await expectBalloon(page, "Check the details");
    await page.locator('[id="adap-guide-root"] button[data-act="done"]').click();
    await expect.poll(async () => (await session(tabId))?.status, { timeout: 15_000 }).toBe("complete");
    await page.close();
  });

  it("partway through on the same page: the form is open and a field filled, so the guide starts at the next field", async () => {
    const { page, tabId } = await openTab("/contacts");
    await page.getByRole("button", { name: "New Contact" }).click();
    await page.getByLabel("First Name").fill("Dana");
    await start(tabId, "add-contact-story");

    // Not "Click New Contact" (the form is open), not "First Name" (filled): Last Name.
    await expectBalloon(page, "Enter the Last Name");
    await expect.poll(() => anchored(page)).toBe("true");
    expect(await page.locator("#contact-dialog").isVisible()).toBe(true); // the form the user is in stays open
    expect(await page.getByLabel("First Name").inputValue()).toBe("Dana");
    // The opener counts as done, so a re-plan doesn't send the user back to it.
    expect((await session(tabId))?.completed).toContain("add-contact-story-1");
    await page.close();
  });

  it("an open window whose name only loosely matches: a balloon asks where to start, and the pick is where it starts", async () => {
    const { page, tabId } = await openTab("/contacts");
    await page.getByRole("button", { name: "New Contact" }).click();
    await start(tabId, "email-address-story");
    const pick = page.locator('[id="adap-guide-root"] button', { hasText: "Continue: Enter the Email" });
    await expect.poll(() => pick.count(), { timeout: 15_000 }).toBe(1);
    expect(await page.locator('[id="adap-guide-root"] button', { hasText: "Start from the beginning" }).count()).toBe(1);
    expect(await page.locator("#contact-dialog").isVisible()).toBe(true); // nothing is closed while asking
    await pick.click();
    await expectBalloon(page, "Enter the Email");
    await expect.poll(() => anchored(page)).toBe("true");
    expect((await session(tabId))?.completed).toContain("email-address-story-1");
    await page.close();
  });
});


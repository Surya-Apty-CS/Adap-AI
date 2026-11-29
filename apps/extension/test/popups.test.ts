// @vitest-environment jsdom
/** Before a guide: open windows that would hide the balloon are closed, safely. */
import { beforeEach, describe, expect, it } from "vitest";
import { areaNames, closePopups, holds, openContainers, openPopups, windowTitle } from "../src/popups.js";

const add = (html: string) => { const d = document.createElement("div"); d.innerHTML = html; document.body.append(d.firstElementChild!); };
// jsdom has no layout: by default the target is hidden and every window hides it (the geometry has its own e2e).
const run = (opts: Partial<Parameters<typeof closePopups>[0]> = {}) =>
  closePopups({ keep: () => false, unsaved: () => false, targetHidden: () => true, hidesTarget: () => true, settleMs: 5, ...opts });

beforeEach(() => { document.body.innerHTML = ""; });

describe("closing what covers the page", () => {
  it("closes a modal with its own close button", async () => {
    add(`<div role="dialog" aria-modal="true" id="m"><h2>New Task</h2><button aria-label="Close">x</button><button>Save</button></div>`);
    document.querySelector("#m button")!.addEventListener("click", () => document.querySelector("#m")!.remove());
    expect(await run()).toMatchObject({ closed: 1, left: 0 });
  });
  it("prefers Close over Cancel, and never presses Save", async () => {
    add(`<div role="dialog" id="m"><button id="save">Save</button><button id="cancel">Cancel</button><button id="x" title="Close">×</button></div>`);
    const pressed: string[] = [];
    for (const b of document.querySelectorAll("#m button")) b.addEventListener("click", () => { pressed.push(b.id); if (b.id !== "save") document.querySelector("#m")?.remove(); });
    await run();
    expect(pressed).toEqual(["x"]);
  });
  it("closes one that only listens for Escape", async () => {
    add(`<div role="dialog" id="m"><p>Tip of the day</p></div>`);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") document.querySelector("#m")?.remove(); }, { once: true });
    expect(await run()).toMatchObject({ closed: 1 });
  });
  it("closes the app's own popup panels (profile selectors) as well", async () => {
    add(`<div class="lib-overlay" id="p"><button aria-label="Close">x</button></div>`);
    document.querySelector("#p button")!.addEventListener("click", () => document.querySelector("#p")!.remove());
    expect(openPopups()).toHaveLength(0);
    expect(await run({ extra: [".lib-overlay"] })).toMatchObject({ closed: 1 });
  });
});

describe("what stays open", () => {
  it("the window the guide's first step is in", async () => {
    add(`<div role="dialog" id="m"><input id="subject"><button aria-label="Close">x</button></div>`);
    const target = document.querySelector("#subject")!;
    expect(await run({ keep: (w) => w.contains(target) })).toMatchObject({ closed: 0, keptForGuide: 1 });
    expect(document.querySelector("#m")).not.toBeNull();
  });
  it("a window with unsaved input", async () => {
    add(`<div role="dialog" id="m"><input value="typed"><button aria-label="Close">x</button></div>`);
    expect(await run({ unsaved: () => true })).toMatchObject({ closed: 0, keptUnsaved: 1 });
    expect(document.querySelector("#m")).not.toBeNull();
  });
  it("a confirmation: its Yes/Delete is never clicked", async () => {
    add(`<div role="alertdialog" id="c"><p>Delete this record?</p><button id="yes">Yes</button><button id="no">No</button></div>`);
    let deleted = false;
    document.querySelector("#yes")!.addEventListener("click", () => { deleted = true; });
    const r = await run();
    expect(deleted).toBe(false);
    expect(r.left).toBe(1);
  });
  it("the guide's own balloon", async () => {
    const host = document.createElement("adap-guide"); host.setAttribute("role", "dialog"); document.body.append(host);
    expect(openPopups()).toHaveLength(0);
  });
});

describe("review cases", () => {
  // Most modal frameworks close the topmost window on Escape (a document listener).
  const escapeClosesTopmost = () => document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const wins = [...document.querySelectorAll("[role=dialog]")];
    wins.at(-1)?.remove();
  });
  it("Escape is never sent while a kept window (unsaved input) is open: it would close that one", async () => {
    add(`<div role="dialog" id="behind"><p>No close button</p></div>`);
    add(`<div role="dialog" id="kept"><input value="typed"></div>`);
    escapeClosesTopmost();
    const r = await run({ unsaved: (w) => w.id === "kept" });
    expect(document.querySelector("#kept")).not.toBeNull();
    expect(r.keptUnsaved).toBe(1);
  });
  it("the same for the window the guide's first step is in, wherever it sits", async () => {
    add(`<div role="dialog" id="kept"><input id="subject"></div>`);
    add(`<div role="dialog" id="front"><p>No close button</p></div>`);
    escapeClosesTopmost();
    await run({ keep: (w) => w.id === "kept" });
    expect(document.querySelector("#kept")).not.toBeNull();
  });
  it("a business action that says Close ('Close ticket') is never pressed; the window's own Close is", async () => {
    add(`<div role="dialog" id="m"><button id="biz" title="Close ticket">✓</button><button id="x" aria-label="Close">×</button></div>`);
    const pressed: string[] = [];
    for (const b of document.querySelectorAll("#m button")) b.addEventListener("click", () => { pressed.push(b.id); if (b.id === "x") document.querySelector("#m")?.remove(); });
    await run();
    expect(pressed).toEqual(["x"]);
  });
  it("a Cancel link to another page is not followed; a #-link Cancel is used", async () => {
    add(`<div role="dialog" id="m"><a id="away" href="/list">Cancel</a></div>`);
    let followed = false;
    document.querySelector("#away")!.addEventListener("click", (e) => { followed = true; e.preventDefault(); });
    await run();
    expect(followed).toBe(false);
    document.body.innerHTML = "";
    add(`<div role="dialog" id="m2"><a id="here" href="#">Cancel</a></div>`);
    document.querySelector("#here")!.addEventListener("click", (e) => { e.preventDefault(); document.querySelector("#m2")?.remove(); });
    expect(await run()).toMatchObject({ closed: 1 });
  });
  it("nested windows: the outer one holding the guide's window is kept and counted once", async () => {
    add(`<div role="dialog" id="outer"><div role="dialog" id="inner"><input id="t"></div><button aria-label="Close">x</button></div>`);
    const t = document.querySelector("#t")!;
    expect(await run({ keep: (w) => w.contains(t) })).toMatchObject({ keptForGuide: 1, closed: 0 });
  });
  it("an invalid profile selector is ignored", () => expect(() => openPopups(["::nope(", ".ok"])).not.toThrow());
});

describe("web components and frames", () => {
  const dialogWithShadowInput = () => {
    add(`<div role="dialog" id="m"><x-field></x-field><button aria-label="Close">x</button></div>`);
    const root = document.querySelector("x-field")!.attachShadow({ mode: "open" });
    root.innerHTML = `<input id="inner">`;
    document.querySelector("#m button")!.addEventListener("click", () => document.querySelector("#m")?.remove());
    return root.querySelector("#inner")!;
  };
  it("a guide target inside a component's shadow root keeps its window", async () => {
    const target = dialogWithShadowInput();
    expect(holds(document.querySelector("#m")!, target)).toBe(true);
    expect(await run({ keep: (w) => holds(w, target) })).toMatchObject({ keptForGuide: 1, closed: 0 });
  });
  it("unsaved input inside a component's shadow root keeps its window", async () => {
    const input = dialogWithShadowInput();
    expect(await run({ unsaved: (w) => holds(w, input) })).toMatchObject({ keptUnsaved: 1, closed: 0 });
    expect(document.querySelector("#m")).not.toBeNull();
  });
  it("a window with an embedded frame is left open, and no Escape is sent while it shows", async () => {
    add(`<div role="dialog" id="f"><iframe></iframe><button id="x" aria-label="Close">x</button></div>`);
    add(`<div role="dialog" id="other"><p>No close button</p></div>`);
    let clicked = false, escaped = false;
    document.querySelector("#x")!.addEventListener("click", () => { clicked = true; });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") escaped = true; });
    const r = await run();
    expect(clicked).toBe(false);
    expect(escaped).toBe(false);
    expect(r.left).toBeGreaterThanOrEqual(1);
    expect(document.querySelector("#f")).not.toBeNull();
  });
});

describe("only windows that hide the target", () => {
  it("target visible: nothing is closed", async () => {
    add(`<div role="dialog" id="help"><button aria-label="Close">x</button></div>`);
    let clicked = false;
    document.querySelector("#help button")!.addEventListener("click", () => { clicked = true; });
    expect(await run({ targetHidden: () => false })).toMatchObject({ closed: 0, left: 0 });
    expect(clicked).toBe(false);
  });
  it("a panel beside the target stays; the window over it is closed", async () => {
    add(`<div role="dialog" id="help"><button aria-label="Close">x</button></div>`);
    add(`<div role="dialog" id="over"><button aria-label="Close">x</button></div>`);
    for (const id of ["help", "over"]) document.querySelector(`#${id} button`)!.addEventListener("click", () => document.querySelector(`#${id}`)?.remove());
    let hidden = true;
    const r = await run({ targetHidden: () => hidden && !!document.querySelector("#over"), hidesTarget: (w) => w.id === "over" });
    hidden = false;
    expect(r.closed).toBe(1);
    expect(document.querySelector("#help")).not.toBeNull();
    expect(document.querySelector("#over")).toBeNull();
  });
  it("stops as soon as the target can be seen", async () => {
    add(`<div role="dialog" id="a"><button aria-label="Close">x</button></div>`);
    add(`<div role="dialog" id="b"><button aria-label="Close">x</button></div>`);
    for (const id of ["a", "b"]) document.querySelector(`#${id} button`)!.addEventListener("click", () => document.querySelector(`#${id}`)?.remove());
    const r = await run({ targetHidden: () => !!document.querySelector("#b") });
    expect(r.closed).toBe(1);
    expect(document.querySelector("#a")).not.toBeNull();
  });
});

describe("a window that stops hiding the target", () => {
  it("after an earlier close uncovers the target, it isn't closed or counted", async () => {
    add(`<div role="dialog" id="behind"><button aria-label="Close">x</button></div>`);
    add(`<div role="dialog" id="front"><button aria-label="Close">x</button></div>`);
    for (const id of ["behind", "front"]) document.querySelector(`#${id} button`)!.addEventListener("click", () => document.querySelector(`#${id}`)?.remove());
    const frontOpen = () => !!document.querySelector("#front");
    const r = await run({ targetHidden: () => true, hidesTarget: (w) => w.id === "front" || (w.id === "behind" && frontOpen()) });
    expect(r).toMatchObject({ closed: 1, left: 0 });
    expect(document.querySelector("#behind")).not.toBeNull();
  });
});

describe("what is open, for starting partway through", () => {
  it("a window's title: its label, else what it's labelled by, else its first heading", () => {
    add(`<div role="dialog" id="a" aria-label="New Task"><h2>Ignored</h2></div>`);
    add(`<div role="dialog" id="b" aria-labelledby="bt"><span id="bt">New  Appointment</span></div>`);
    add(`<div role="dialog" id="c"><h3>New Email</h3><p>body</p></div>`);
    expect(["a", "b", "c"].map((id) => windowTitle(document.querySelector(`#${id}`)!))).toEqual(["New Task", "New Appointment", "New Email"]);
  });
  it("a window with no name: an empty title; a missing labelled-by id falls back to the heading; the .modal-title class counts", () => {
    add(`<div role="dialog" id="n"><p>text</p></div>`);
    add(`<div role="dialog" id="g" aria-labelledby="gone"><h2>New Milestone</h2></div>`);
    add(`<div role="dialog" id="t"><div class="modal-title">New Issue</div></div>`);
    expect(["n", "g", "t"].map((id) => windowTitle(document.querySelector(`#${id}`)!))).toEqual(["", "New Milestone", "New Issue"]);
  });
  it("an area names a window when all its words are in the title (one word: at its start)", () => {
    expect(areaNames("New Task", "new task – details")).toBe(true);
    expect(areaNames("New Task", "Edit Profile")).toBe(false);
    expect(areaNames("New Task", "")).toBe(false);
    expect(areaNames(undefined, "New Task")).toBe(false);
    // One word: only at the start of the title ("Delete task?" is another window).
    expect(areaNames("Task", "Task details")).toBe(true);
    expect(areaNames("Task", "Delete task?")).toBe(false);
  });
  it("open menus count as something the user opened; a plain list doesn't", () => {
    add(`<ul role="menu" id="m"><li role="menuitem">New Task</li></ul>`);
    add(`<ul role="listbox" id="l"><li role="option">A</li></ul>`);
    expect(openContainers().map((e) => e.id)).toEqual(["m"]);
    expect(openPopups().map((e) => e.id)).toEqual([]);
  });
});

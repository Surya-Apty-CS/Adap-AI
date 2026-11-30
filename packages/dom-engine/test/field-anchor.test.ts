// @vitest-environment jsdom
/** Balloon anchors: fields hold on to their wrapper (layout-dependent, checked in a real browser); buttons and links stay exact. */
import { describe, expect, it } from "vitest";
import { balloonFocus, fieldAnchor, isFieldControl, listAnchor } from "../src/index.js";

const $ = (s: string) => document.querySelector(s)!;

describe("field anchor", () => {
  it("tells fields from things to click", () => {
    document.body.innerHTML = `<input id="t"><input id="b" type="submit"><select id="s"></select><textarea id="ta"></textarea>
      <div id="cb" role="combobox"></div><button id="rc" role="combobox"></button><button id="btn">Go</button><a id="a" href="#">Home</a>
      <div id="tab" role="tab"></div><div id="ce" contenteditable="true"></div><input id="h" type="hidden">`;
    for (const id of ["t", "s", "ta", "cb", "rc", "ce"]) expect(isFieldControl($(`#${id}`)), id).toBe(true);
    for (const id of ["b", "btn", "a", "tab", "h"]) expect(isFieldControl($(`#${id}`)), id).toBe(false);
  });

  it("buttons and links are anchored exactly as found", () => {
    document.body.innerHTML = `<div><button id="btn">Save</button><nav><a id="a" href="/x">Receipts</a></nav></div>`;
    expect(fieldAnchor($("#btn"))).toBe($("#btn"));
    expect(fieldAnchor($("#a"))).toBe($("#a"));
  });
});

describe("list anchor (options in open dropdowns)", () => {
  // jsdom has no layout: give every element a box so the size checks can run.
  const rect = { x: 0, y: 0, top: 0, left: 0, width: 200, height: 30, right: 200, bottom: 30, toJSON: () => ({}) } as DOMRect;
  const real = Element.prototype.getBoundingClientRect;
  const withBoxes = (f: () => void) => { Element.prototype.getBoundingClientRect = () => rect; try { f(); } finally { Element.prototype.getBoundingClientRect = real; } };
  const abs = "position:absolute", fixed = "position:fixed";

  it("frames the list for menu options and role-free floating lists; buttons and links elsewhere stay exact", () => withBoxes(() => {
    document.body.innerHTML = `
      <div id="menu" role="menu"><div role="menuitem" id="m1">Log a Call</div><div role="menuitem" id="m2"><span id="m2s">New Task</span></div></div>
      <ul id="dd" style="${abs}"><li><a href="#a" id="d1">Clone</a></li><li><a href="#b" id="d2">Print</a></li></ul>
      <ul id="page"><li><a href="#c" id="p1">Static</a></li><li><a href="#d" id="p2">List</a></li></ul>
      <nav><ul style="${abs}"><li><a href="#e" id="n1">Home</a></li><li><a href="#f" id="n2">Receipts</a></li></ul></nav>`;
    expect(listAnchor($("#m2"))).toBe($("#menu"));
    expect(listAnchor($("#m2s"))).toBe($("#menu"));
    expect(listAnchor($("#d2"))).toBe($("#dd"));
    expect(listAnchor($("#p2"))).toBe($("#p2")); // no floating box: an ordinary list on the page
    expect(listAnchor($("#n2"))).toBe($("#n2")); // navigation
  }));

  it("never widens a dialog footer's Save, also when the dialog sits inside a list row, nor a flyout's buttons", () => withBoxes(() => {
    document.body.innerHTML = `
      <div style="${fixed}"><div class="footer" style="${abs}"><button id="copy">Create a Copy</button><span class="p-button"><button id="save">Save</button></span></div></div>
      <ul id="rows" style="${abs}"><li><div style="${fixed}"><div class="footer"><button id="rsave">Save</button><button id="rcancel">Cancel</button></div></div></li><li><a href="#r" id="r2">Row 2</a></li></ul>
      <ul id="outer" style="${abs}"><li><a href="#o" id="o1">Open</a><div style="${abs}"><button id="fb1">One</button><button id="fb2">Two</button></div></li><li><a href="#p" id="o2">Close</a></li></ul>`;
    expect(listAnchor($("#save"))).toBe($("#save"));
    expect(listAnchor($("#rsave"))).toBe($("#rsave"));
    expect(listAnchor($("#fb1"))).toBe($("#fb1"));
    expect(listAnchor($("#o2"))).toBe($("#outer"));
  }));

  it("a nested submenu anchors to the inner list; a target in a shadow root whose <li> is outside stays exact", () => withBoxes(() => {
    document.body.innerHTML = `
      <ul id="top" style="${abs}"><li><a href="#a" id="t1">More</a><ul id="sub" style="${abs}"><li><a href="#b" id="s1">Print</a></li><li><a href="#c" id="s2">Export</a></li></ul></li><li><a href="#d" id="t2">Help</a></li></ul>
      <ul id="host-list" style="${abs}"><li><span id="host"></span></li><li><a href="#e" id="h2">Other</a></li></ul>`;
    const root = $("#host").attachShadow({ mode: "open" });
    root.innerHTML = `<a href="#x" id="inner">Inside</a>`;
    expect(listAnchor($("#s2"))).toBe($("#sub"));
    expect(listAnchor($("#t2"))).toBe($("#top"));
    const inner = root.querySelector("#inner")!;
    expect(listAnchor(inner)).toBe(inner);
  }));

  it("balloonFocus: points at an option the words name, frames the whole list when they don't, never both", () => withBoxes(() => {
    document.body.innerHTML = `
      <div id="menu" role="menu"><div role="menuitem" id="m1">Log a Call</div><div role="menuitem" id="m2"><span id="m2s">New Task</span></div><div role="menuitem" id="m3">Task</div></div>
      <ul id="dd" style="${abs}"><li><a href="#a" id="d1">Clone</a></li><li><a href="#b" id="d2">Print</a></li></ul>
      <button id="go">Save</button><input id="f">`;
    // Named: the option itself, the list kept clear of.
    expect(balloonFocus($("#m2s"), "Choose **New Task** from the menu.")).toEqual({ anchor: $("#m2"), list: $("#menu") });
    expect(balloonFocus($("#d2"), "Click Print.")).toEqual({ anchor: $("#d2"), list: $("#dd") });
    // Not fixed by the words: the user picks, the whole list.
    expect(balloonFocus($("#m1"), "Choose the type of activity.")).toEqual({ anchor: $("#menu"), list: null });
    // The words name a different option than the one found: that one ("New Task" contains "Task", so it wins).
    expect(balloonFocus($("#m1"), "Pick New Task")).toEqual({ anchor: $("#m2"), list: $("#menu") });
    // The guide found the list itself.
    expect(balloonFocus($("#menu"), "Select Log a Call")).toEqual({ anchor: $("#m1"), list: $("#menu") });
    expect(balloonFocus($("#menu"), "Select an activity")).toEqual({ anchor: $("#menu"), list: null });
    // Whole words only: "printer" does not name "Print".
    expect(balloonFocus($("#d1"), "Send to the printer")).toEqual({ anchor: $("#dd"), list: null });
    // Not in a list: buttons exact, fields their wrapper.
    expect(balloonFocus($("#go"), "Click Save")).toEqual({ anchor: $("#go"), list: null });
    expect(balloonFocus($("#f"), "Type a name").list).toBeNull();
  }));
  it("balloonFocus: several named options are a choice; a subtitle doesn't hide an option's name; the instruction outranks the title", () => withBoxes(() => {
    document.body.innerHTML = `
      <div id="lb" role="listbox"><div role="option" id="lo">Low</div><div role="option" id="me">Medium</div><div role="option" id="hi">High</div></div>
      <div id="res" role="listbox"><div role="option" id="acme"><span>Acme Corp</span><span>Account, Boston</span></div><div role="option" id="beta"><span>Beta LLC</span><span>Account, Austin</span></div></div>
      <div id="menu" role="menu"><div role="menuitem" id="m1">Log a Call</div><div role="menuitem" id="m2">New Task</div></div>`;
    expect(balloonFocus($("#lo"), "Choose Medium or High").anchor).toBe($("#lb"));
    expect(balloonFocus($("#hi"), "Choose Medium or High").anchor).toBe($("#lb"));
    expect(balloonFocus($("#beta"), "Select Acme Corp")).toEqual({ anchor: $("#acme"), list: $("#res") });
    // A subtitle word alone names nothing.
    expect(balloonFocus($("#acme"), "Select the account").anchor).toBe($("#res"));
    // The process title names another option; the instruction decides.
    expect(balloonFocus($("#m2"), ["Choose Log a Call", "Create a New Task"]).anchor).toBe($("#m1"));
    // The instruction names none: the title decides.
    expect(balloonFocus($("#m1"), ["Choose the activity", "New Task"]).anchor).toBe($("#m2"));
  }));
});

// @vitest-environment jsdom
/** Balloon anchors: fields hold on to their wrapper (layout-dependent, checked in a real browser); buttons and links stay exact. */
import { describe, expect, it } from "vitest";
import { fieldAnchor, isFieldControl, listAnchor } from "../src/index.js";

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
});

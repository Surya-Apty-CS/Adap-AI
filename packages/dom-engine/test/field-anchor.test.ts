// @vitest-environment jsdom
/** Balloon anchors: fields hold on to their wrapper (layout-dependent, checked in a real browser); buttons and links stay exact. */
import { describe, expect, it } from "vitest";
import { fieldAnchor, isFieldControl } from "../src/index.js";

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

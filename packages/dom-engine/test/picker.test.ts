// @vitest-environment jsdom
/**
 * Studio element-picker selector spec: the worked examples of section 11 reproduced exactly,
 * plus writers, formats, shadow DOM and target selection rules.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { adjustTarget, generatePickerSelectors, jqueryAll, pickTarget, relatedElement, resolveSlot, writeCss, writeXpath, xpathLiteral, type Pattern } from "../src/picker/index.js";

beforeEach(() => { document.body.innerHTML = ""; });
const css = (el: Element, opts = {}) => generatePickerSelectors(el, { formats: ["css"], ...opts }).css;
const $ = (s: string) => document.querySelector(s)!;
const one = (sel: string) => Array.from(document.querySelectorAll(sel));

describe("spec section 11: worked examples", () => {
  it("#1 href anchor, value kept, '/' escaped", () => {
    document.body.innerHTML = `<ul><li><a href="/a">Home</a></li><li><a href="/b">Reports</a></li></ul>`;
    const s = css($('a[href="/b"]'));
    expect(s).toBe('a[href="\\/b"]');
    expect(one(s)).toEqual([$('a[href="/b"]')]);
  });

  it("#2 id tried first, value stripped", () => {
    document.body.innerHTML = `<button id="save" class="btn primary">Save</button><button class="btn">Cancel</button>`;
    expect(css($("#save"))).toBe("button[id]");
  });

  it("#3 classes sorted shortest-first, longest dropped while unique", () => {
    document.body.innerHTML = `<button class="btn primary big">A</button><button class="btn">B</button>`;
    expect(css($("button"))).toBe("button.btn.big");
  });

  it("#4 class not unique → href added; classes shrink to one", () => {
    document.body.innerHTML = `<a class="a b c d" href="/x/1">1</a><a class="a b c d" href="/x/2">2</a>`;
    expect(css($('a[href="/x/2"]'))).toBe('a[href="\\/x\\/2"].a');
  });

  it("#5 custom priority: title before name", () => {
    document.body.innerHTML = `<input title="User" name="user"><input title="Password" name="pass">`;
    expect(css($('[name="pass"]'), { attributePriority: ["title", "name"] })).toBe('input[title="Password"]');
  });

  it("#6 grid cell: built path anchors on #main, then simplifies", () => {
    const grid = `<table class="grid"><tbody><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></tbody></table>`;
    document.body.innerHTML = `<div id="main">${grid}</div><div id="side">${grid}</div>`;
    const td = $("#main tr:nth-child(2) td:nth-child(2)");
    expect(css(td)).toBe('div[id="main"] :nth-of-type(2) :nth-of-type(2)');
  });

  it("#7 toolbar collapses to a bare nth-of-type in a tiny snippet", () => {
    document.body.innerHTML = `<section class="toolbar"><button>1</button><button>2</button><button>3</button></section><section class="other"></section>`;
    expect(css($(".toolbar button:nth-child(3)"))).toBe(":nth-of-type(3)");
  });

  it("#8 shadow DOM: local climb only, no simplification; hosts recorded separately", () => {
    document.body.innerHTML = `<x-card></x-card>`;
    const root = $("x-card").attachShadow({ mode: "open" });
    root.innerHTML = `<section class="card"><div class="row"><button class="go">Go</button><button class="stop">Stop</button></div></section>`;
    const r = generatePickerSelectors(root.querySelector(".stop")!);
    expect(r.css).toBe("section.card div.row button.stop");
    expect(r.shadowHosts).toEqual(["x-card"]);
    expect(r.xpath).toBe(""); // spec 8.3
  });
});

describe("options", () => {
  it("opt-in: dynamic values are skipped (not in the spec)", () => {
    document.body.innerHTML = `<form><input id="input-4821" name="fullName"><input id="input-9911" name="email"></form>`;
    expect(css($('[name="fullName"]'))).toBe('input[id="input-4821"]'); // spec behaviour: anchors on the random id
    expect(css($('[name="fullName"]'), { excludeDynamicValues: true })).toBe('input[name="fullName"]');
  });

  it("opt-in: shadow-root search root allows simplification inside shadow DOM", () => {
    document.body.innerHTML = `<x-card></x-card>`;
    const root = $("x-card").attachShadow({ mode: "open" });
    root.innerHTML = `<section class="card"><div class="row"><button class="go">Go</button><button class="stop">Stop</button></div></section>`;
    expect(css(root.querySelector(".stop")!, { shadowSearchRoot: "shadow-root" })).toBe("button.stop");
  });

  it("an empty priority list means natural attribute order", () => {
    document.body.innerHTML = `<input name="a" id="x"><input name="b" id="y">`;
    expect(css($("#y"), { attributePriority: [] })).toBe('input[name="b"]');
  });

  it("long or multi-line values become presence-only", () => {
    document.body.innerHTML = `<div data-x="${"v".repeat(600)}"></div><div></div>`;
    expect(css($("div[data-x]"))).toBe("div[data-x]");
  });
});

describe("other formats", () => {
  it("XPath: same climb, XPath writing, text conditions", () => {
    document.body.innerHTML = `<ul><li><a href="/a">Home</a></li><li><a href="/b">Reports</a></li></ul>`;
    const xp = generatePickerSelectors($('a[href="/b"]')).xpath;
    expect(xp).toBe('.//a[@href="/b"]');
    const r = document.evaluate(xp, document, null, 7, null);
    expect(r.snapshotLength).toBe(1);
  });

  it("jQuery: text-only, parent-scoped; empty when text can't make it unique", () => {
    document.body.innerHTML = `<div><span>Save</span><span>Cancel</span></div>`;
    expect(generatePickerSelectors($("span:nth-child(2)")).jquery).toBe('span:contains("Cancel")');
    document.body.innerHTML = `<div><span>Save</span><span>Save</span></div>`;
    expect(generatePickerSelectors($("span")).jquery).toBe("");
    expect(jqueryAll(document, 'span:contains("Save")')).toHaveLength(2);
  });

  it("writers: escaping, invalid class identifiers, xpath literals", () => {
    const p: Pattern = { tag: "a", attrs: [{ name: "href", value: "/x?y=1" }], classes: ["2col", "ok"], relation: "descendant", texts: [], descendants: [] };
    expect(writeCss([p])).toBe('a[href="\\/x\\?y\\=1"][class~="2col"].ok');
    expect(writeXpath([p])).toContain('[@href="/x?y=1"]');
    expect(xpathLiteral(`a"b'c`)).toBe(`concat("a", '"', "b'c")`);
  });
});

describe("spec section 4: choosing the target", () => {
  it("ignores programmatic clicks", () => {
    document.body.innerHTML = `<button>Go</button>`;
    let picked: Element | null | undefined;
    document.addEventListener("click", (e) => (picked = pickTarget(e)), { once: true });
    ($("button") as HTMLButtonElement).click(); // isTrusted = false
    expect(picked).toBeNull();
  });

  it("slots resolve to their parent or host", () => {
    document.body.innerHTML = `<x-host><span>light</span></x-host>`;
    const root = $("x-host").attachShadow({ mode: "open" });
    root.innerHTML = `<div><slot name="a"></slot></div><slot></slot>`;
    expect(resolveSlot(root.querySelector("slot:not([name])")!)).toBe($("x-host"));
    expect(resolveSlot(root.querySelector('slot[name="a"]')!)).toBe(root.querySelector("div"));
  });

  it("input-only mode moves to the nearest enclosing input-type element, or nothing", () => {
    document.body.innerHTML = `<label><span id="s">Name</span></label><div contenteditable="true"><b id="b">x</b></div><button id="btn"><i id="i">*</i></button>`;
    const input = document.createElement("x-field");
    document.body.append(input);
    const root = input.attachShadow({ mode: "open" });
    root.innerHTML = `<textarea><\/textarea>`;
    expect(adjustTarget($("#b"), { inputOnly: true })).toBe($("[contenteditable]"));
    expect(adjustTarget($("#i"), { inputOnly: true })).toBeNull(); // a button is not input-type
    expect(adjustTarget(root.querySelector("textarea")!, { inputOnly: true })).toBe(root.querySelector("textarea"));
    expect(adjustTarget($("#s"))).toBe($("#s")); // input-only off: unchanged
  });

  it("related elements stop at body and enter shadow roots via the host", () => {
    document.body.innerHTML = `<div id="a"><x-h></x-h></div><div id="b"></div>`;
    const root = $("x-h").attachShadow({ mode: "open" });
    root.innerHTML = `<p>inside</p>`;
    expect(relatedElement($("#a"), "parent")).toBe(document.body);
    expect(relatedElement(document.body, "parent")).toBeNull();
    expect(relatedElement($("x-h"), "firstChild")).toBe(root.querySelector("p"));
    expect(relatedElement(root.querySelector("p")!, "parent")).toBe($("x-h"));
    expect(relatedElement($("#a"), "next")).toBe($("#b"));
  });
});

describe("validation of stored picker selectors", () => {
  it("resolves jQuery selectors inside shadow roots via the host chain", async () => {
    const { scanDocument } = await import("../src/index.js");
    document.body.innerHTML = `<x-t></x-t><button>Other</button>`;
    const root = $("x-t").attachShadow({ mode: "open" });
    root.innerHTML = `<button>Toggle theme</button>`;
    const el = scanDocument(document, { useLayout: false }).elements.find((e) => e.accessibleName === "Toggle theme")!;
    expect(el.candidates.find((c) => c.strategy === "picker-jquery")).toMatchObject({ value: 'button:contains("Toggle theme")', shadowHostPath: ["x-t"], unique: true, resolvesToTarget: true });
  });
});

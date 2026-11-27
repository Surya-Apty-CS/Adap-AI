// @vitest-environment jsdom
/**
 * Element extraction tests. jsdom has no layout engine, so scans use { useLayout: false }
 * (visibility then comes from hidden/display/visibility only).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { scanDocument } from "../src/index.js";

const scan = () => scanDocument(document, { useLayout: false });
const byName = (name: string) => scan().elements.find((e) => e.accessibleName === name);

beforeEach(() => { document.body.innerHTML = ""; document.title = "Test"; });

describe("element extraction", () => {
  it("finds interactive elements with roles and accessible names from every naming source", () => {
    document.body.innerHTML = `
      <nav aria-label="Main"><a href="/a">Accounts</a></nav>
      <form aria-label="Lead">
        <label for="f1">First name</label><input id="f1" name="first">
        <input aria-label="Last name" name="last">
        <span id="lbl">Company</span><input aria-labelledby="lbl" name="company">
        <input placeholder="Search…" type="search">
        <select name="src"><option>Web</option></select>
        <input type="hidden" name="csrf" value="x">
        <button type="submit">Save lead</button>
        <input type="submit" value="Submit form">
      </form>
      <div role="button" tabindex="0">Custom</div>
      <p>not interactive</p>`;
    const s = scan();
    const pairs = s.elements.map((e) => [e.role, e.accessibleName, e.nameSource]);
    expect(pairs).toEqual([
      ["link", "Accounts", "content"],
      ["textbox", "First name", "label"],
      ["textbox", "Last name", "aria-label"],
      ["textbox", "Company", "aria-labelledby"],
      ["searchbox", "Search…", "placeholder"],
      ["combobox", "", "none"],
      ["button", "Save lead", "content"],
      ["button", "Submit form", "value-attr"],
      ["button", "Custom", "content"],
    ]);
    // hidden input excluded; context captured
    expect(s.elements.find((e) => e.accessibleName === "First name")!.context.form).toBe("Lead");
    expect(s.elements[0]!.context.landmark).toBe("navigation 'Main'");
    expect(s.landmarks).toContain("form 'Lead'");
  });

  it("never returns input values, and marks sensitive fields", () => {
    document.body.innerHTML = `
      <label for="e">Email</label><input id="e" value="jane.doe@example.com">
      <label for="p">Password</label><input id="p" type="password" value="hunter2-secret">
      <label for="t">API token</label><input id="t" value="sk_live_abcdefghijklmnopqrstuvwxyz123456">
      <a href="/reset?token=abc123secret">Reset</a>`;
    const s = scan();
    // navigateHref is the one deliberate exception: the raw link target, kept in memory so the
    // crawler can follow it, and never written to persisted records (see apps/discovery/src/state.ts).
    const json = JSON.stringify(s, (k, v) => (k === "navigateHref" ? undefined : v));
    for (const secret of ["jane.doe@example.com", "hunter2-secret", "sk_live_abcdefghijklmnop", "abc123secret"]) expect(json).not.toContain(secret);
    expect(byName("Password")!.sensitive).toBe(true);
    expect(byName("Password")!.state.hasValue).toBeNull();
    expect(byName("API token")!.sensitive).toBe(true);
    expect(byName("Email")!.sensitive).toBe(false);
    expect(byName("Email")!.state.hasValue).toBe(true); // a boolean, not the value
    expect(byName("Reset")!.href).toMatch(/\/reset\?token=\*$/);
  });

  it("masks emails and phone numbers that appear in labels", () => {
    document.body.innerHTML = `<a href="/c/1">Call +1 (555) 123-4567 or mail jo@corp.io</a>`;
    expect(scan().elements[0]!.accessibleName).toBe("Call [phone] or mail [email]");
  });

  it("reports hidden and disabled state", () => {
    document.body.innerHTML = `<button hidden>Gone</button><div style="display:none"><button>Inside hidden</button></div><button disabled>Off</button><fieldset disabled><input aria-label="In disabled fieldset"></fieldset>`;
    expect(byName("Gone")!.state.visible).toBe(false);
    expect(byName("Inside hidden")!.state.visible).toBe(false);
    expect(byName("Off")!.state.enabled).toBe(false);
    expect(byName("In disabled fieldset")!.state.enabled).toBe(false);
  });

  it("flags dynamic attribute values and keeps stable ones", () => {
    document.body.innerHTML = `<label for="input-4821">Name</label><input id="input-4821" name="fullName" data-testid="name-field">`;
    const el = byName("Name")!;
    expect(el.unstableAttributes).toContain("id");
    expect(el.stableAttributes).toMatchObject({ name: "fullName", "data-testid": "name-field" });
    expect(el.candidates.map((c) => c.strategy)).not.toContain("id");
  });

  it("descends into open shadow roots and records the host path", () => {
    document.body.innerHTML = `<x-picker></x-picker>`;
    const root = document.querySelector("x-picker")!.attachShadow({ mode: "open" });
    root.innerHTML = `<label for="stage">Stage</label><select id="stage"><option>A</option></select>`;
    const el = byName("Stage")!;
    expect(el.role).toBe("combobox");
    expect(el.context.shadowHosts).toEqual(["x-picker"]);
    const idCand = el.candidates.find((c) => c.strategy === "id")!;
    expect(idCand.shadowHostPath).toEqual(["x-picker"]); // host selector generated by the picker spec (9.1)
    // Inside shadow DOM the spec runs no simplification (9.1), so the id value stays.
    expect(el.candidates[0]).toMatchObject({ strategy: "picker-css", value: 'select[id="stage"]', shadowHostPath: ["x-picker"], unique: true, resolvesToTarget: true });
    expect(idCand).toMatchObject({ unique: true, resolvesToTarget: true });
  });

  it("sees closed shadow roots only when the capture shim registered them", () => {
    document.body.innerHTML = `<x-toggle></x-toggle>`;
    const host = document.querySelector("x-toggle")!;
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<button>Toggle theme</button>`;
    expect(byName("Toggle theme")).toBeUndefined();
    const roots = new WeakMap<Element, ShadowRoot>([[host, root]]);
    Object.defineProperty(window, "__adapClosedRoots", { value: roots, configurable: true });
    const el = byName("Toggle theme")!;
    expect(el.context.inClosedShadowRoot).toBe(true);
    delete (window as { __adapClosedRoots?: unknown }).__adapClosedRoots;
  });
});

describe("hostile DOM APIs (emulated, synthetic shadow roots)", () => {
  it("names elements even when ShadowRoot.getElementById throws", () => {
    document.body.innerHTML = `<x-field></x-field>`;
    const root = document.querySelector("x-field")!.attachShadow({ mode: "open" });
    root.innerHTML = `<span id="lbl">Account Name</span><input aria-labelledby="lbl">`;
    Object.defineProperty(root, "getElementById", { value: () => { throw new Error('Disallowed method "getElementById" on ShadowRoot.'); } });
    const el = scanDocument(document, { useLayout: false }).elements[0]!;
    expect(el.accessibleName).toBe("Account Name");
    expect(el.nameSource).toBe("aria-labelledby");
  });

  it("skips one broken element instead of failing the whole scan", () => {
    document.body.innerHTML = `<button id="bad">Bad</button><button>Good</button>`;
    // `matches` is used for the enabled/disabled check on every element.
    Object.defineProperty(document.getElementById("bad")!, "matches", { value: () => { throw new Error("boom"); } });
    const s = scanDocument(document, { useLayout: false });
    expect(s.elements.map((e) => e.accessibleName)).toEqual(["Good"]);
    expect(s.notes.join(" ")).toContain("1 element(s) could not be analysed");
  });

  it("sanitizes javascript: links to just the scheme", () => {
    document.body.innerHTML = `<a href="javascript:void(0)">Menu</a>`;
    expect(scanDocument(document, { useLayout: false }).elements[0]!.href).toBe("javascript:");
  });
});

describe("name cleanup", () => {
  it("collapses text repeated for assistive technology", () => {
    document.body.innerHTML = `<button>To Do List<span>To Do List</span><span>To Do List</span></button><button>Save</button>`;
    expect(scanDocument(document, { useLayout: false }).elements.map((e) => e.accessibleName)).toEqual(["To Do List", "Save"]);
  });
});

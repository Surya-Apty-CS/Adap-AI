import { describe, expect, it } from "vitest";
import { classifyRisk } from "../src/risk.js";
import { sanitizedUrl, toUrlTemplate } from "../src/url-template.js";

describe("URL templates", () => {
  it.each([
    ["http://x/accounts/42", "/accounts/{id}"],
    ["http://x/accounts/42/", "/accounts/{id}"],
    ["http://x/opportunities/new?account=1", "/opportunities/new"],
    ["http://x/lightning/r/Opportunity/006Ht00000A1b2cXYZ/view", "/lightning/r/Opportunity/{recordId}/view"],
    ["http://x/u/3f2b8c1e-1234-4abc-9def-0123456789ab", "/u/{uuid}"],
    ["http://x/reports/2026-10-27", "/reports/{date}"],
    ["http://x/settings", "/settings"],
    ["http://x/", "/"],
  ])("%s → %s", (url, template) => expect(toUrlTemplate(url).template).toBe(template));

  it("keeps query keys but drops values", () => {
    expect(toUrlTemplate("http://x/a?b=1&a=2").queryKeys).toEqual(["a", "b"]);
    expect(sanitizedUrl("http://x/a?token=secret&id=5")).toBe("/a?id=*&token=*");
  });
});

describe("risk classification", () => {
  const el = (role: string, accessibleName: string, extra: Record<string, unknown> = {}) =>
    ({ role, accessibleName, tag: role === "link" ? "a" : "button", aria: {}, context: { ancestors: [], shadowHosts: [], inClosedShadowRoot: false }, ...extra }) as Parameters<typeof classifyRisk>[0];
  it.each([
    [el("button", "Delete account"), "destructive"],
    [el("button", "Log out"), "destructive"],
    [el("link", "Sign out"), "destructive"],
    [el("button", "Save"), "mutating"],
    [el("button", "Do the thing"), "mutating"], // unknown → conservative
    [el("button", "Contact support"), "external"],
    [el("tab", "Profile"), "safe"],
    [el("button", "Menu", { aria: { "aria-expanded": "false" } }), "safe"],
    [el("link", "Accounts"), "safe"],
    [el("textbox", "Delete reason"), "input"], // typing is not deleting
    [el("button", "Search", { context: { landmark: "search 'Help'", ancestors: [], shadowHosts: [], inClosedShadowRoot: false } }), "safe"],
  ])("%#: %o → %s", (e, risk) => expect(classifyRisk(e)).toBe(risk));
});

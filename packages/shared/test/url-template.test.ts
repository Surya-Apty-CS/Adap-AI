/** Page identity from URLs. Element IDs hash the page template, so existing outputs must never change. */
import { describe, expect, it } from "vitest";
import { rawRoute, toUrlTemplate } from "../src/url-template.js";

describe("toUrlTemplate: outputs pinned (element IDs and reviewed labels depend on them)", () => {
  it.each([
    ["https://x/accounts/12", "/accounts/{id}"],
    ["https://x/accounts/12/", "/accounts/{id}"],
    ["https://x/", "/"],
    ["https://x/page#section-2", "/page"], // a plain anchor is not a route
    ["https://x/app/purchasing/inventory/details/4521/locations", "/app/purchasing/inventory/details/{id}/locations"],
    ["https://org.lightning.force.com/lightning/r/Opportunity/006Ht00000A1b2cXYZ/view", "/lightning/r/Opportunity/{recordId}/view"],
    ["https://org.lightning.force.com/lightning/o/Opportunity/list?filterName=Recent", "/lightning/o/Opportunity/list"],
    ["https://x/a/3f2b8c1e-1d2c-4b5a-9e8f-0a1b2c3d4e5f", "/a/{uuid}"],
    ["https://x/cal/2026-11-12", "/cal/{date}"],
  ])("%s → %s", (url, template) => expect(toUrlTemplate(url).template).toBe(template));

  it("template rules as a plain list still work", () => {
    expect(toUrlTemplate("https://x/p/abc-123", [{ pattern: "/p/[^/]+$", replace: "/p/{slug}" }]).template).toBe("/p/{slug}");
  });
});

describe("hash routes and page-identifying query keys", () => {
  it("keeps hash routes as part of the page", () => {
    expect(toUrlTemplate("https://x/#/contacts/12").template).toBe("/#/contacts/{id}");
    expect(toUrlTemplate("https://x/app/#!/contacts/12/edit?tab=2").template).toBe("/app#/contacts/{id}/edit");
    expect(rawRoute("https://x/#/contacts/12")).toBe("/#/contacts/12");
  });

  it("names pages by the configured query keys only", () => {
    const rules = { pageQueryKeys: ["module", "action", "record"] };
    expect(toUrlTemplate("https://x/index.php?module=Accounts&action=EditView&record=42&sort=a", rules).template).toBe("/index.php?action=EditView&module=Accounts&record={id}");
    expect(rawRoute("https://x/index.php?module=Accounts&action=EditView&record=42&sort=a", rules)).toBe("/index.php?action=EditView&module=Accounts&record=42");
    expect(toUrlTemplate("https://x/index.php?module=Accounts&action=index").template).toBe("/index.php"); // no rules: unchanged behaviour
  });
});

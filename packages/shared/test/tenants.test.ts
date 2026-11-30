/** Tenant config in code: the allow-list the extension is built with. */
import { describe, expect, it } from "vitest";
import { DEFAULT_TENANT, siteOf, tenantConfig, TENANTS, urlAllowed } from "../src/tenants.js";

describe("tenant config", () => {
  it("has unique tenant and app ids, and every app has at least one URL that parses", () => {
    expect(new Set(TENANTS.map((t) => t.id)).size).toBe(TENANTS.length);
    const apps = TENANTS.flatMap((t) => t.apps.map((a) => `${t.id}/${a.id}`));
    expect(new Set(apps).size).toBe(apps.length);
    for (const t of TENANTS) for (const a of t.apps) {
      expect(a.urls.length).toBeGreaterThan(0);
      for (const u of a.urls) expect(() => new URL(u)).not.toThrow();
    }
    expect(tenantConfig(DEFAULT_TENANT)).toBeDefined();
  });
});

describe("urlAllowed", () => {
  const sites = ["https://app.example.com", "http://localhost", "https://*.example.org"];
  it("matches scheme and host, any path and port", () => {
    expect(urlAllowed("https://app.example.com/invoices/42?x=1", sites)).toBe(true);
    expect(urlAllowed("http://localhost:4310/accounts", sites)).toBe(true);
    expect(urlAllowed("http://localhost:9999/", sites)).toBe(true);
    expect(urlAllowed("https://a.b.example.org/x", sites)).toBe(true);
    expect(urlAllowed("https://example.org/", sites)).toBe(true);
  });
  it("rejects other sites, other schemes, look-alikes and non-URLs", () => {
    expect(urlAllowed("https://www.google.com/", sites)).toBe(false);
    expect(urlAllowed("http://app.example.com/", sites)).toBe(false);
    expect(urlAllowed("https://app.example.com.evil.com/", sites)).toBe(false);
    expect(urlAllowed("https://evilexample.org/", sites)).toBe(false);
    expect(urlAllowed("chrome://extensions/", sites)).toBe(false);
    expect(urlAllowed(undefined, sites)).toBe(false);
    expect(urlAllowed("not a url", sites)).toBe(false);
    expect(urlAllowed("https://app.example.com/", [])).toBe(false);
    expect(urlAllowed("https://app.example.com@evil.com/", sites)).toBe(false); // the host is evil.com
    expect(urlAllowed("https://evil.com@app.example.com/", sites)).toBe(true); // the host is app.example.com
    expect(urlAllowed("https://app.example.com./", sites)).toBe(false);
    for (const u of ["blob:https://app.example.com/1", "view-source:https://app.example.com/", "about:blank", "file:///etc/hosts", "chrome-extension://abc/sidepanel.html"])
      expect(urlAllowed(u, sites)).toBe(false);
  });
  it("IPv6 hosts match", () => {
    expect(urlAllowed("http://[::1]:8080/x", [siteOf("http://[::1]:80")])).toBe(true);
  });
  it("siteOf keeps scheme and host, drops port and path", () => {
    expect(siteOf("http://localhost:4310/x")).toBe("http://localhost");
    expect(siteOf("HTTPS://App.Example.com/a")).toBe("https://app.example.com");
    expect(siteOf("https://*.example.org")).toBe("https://*.example.org");
    expect(siteOf("http://[::1]:80/x")).toBe("http://[::1]");
    expect(siteOf("https://bücher.example/")).toBe("https://xn--bcher-kva.example");
    expect(() => siteOf("https://user@app.example.com")).toThrow(/user names/);
    expect(() => siteOf("nonsense")).toThrow(/Not a URL/);
  });
});

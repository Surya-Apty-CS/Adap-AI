/**
 * pnpm app:login --tenant <id> --app <appId>     (the app's config comes from the database)
 *
 * Opens a visible browser at the app. YOU log in, however many steps it takes (for example email +
 * company code, then the password page, maybe MFA). The browser stays open until you press Enter in
 * this terminal. Then we check you're really inside the app (not on a login page) and save the
 * session: cookies + localStorage (Playwright storage state) + sessionStorage (some apps keep their
 * login token there; Playwright doesn't save it). Files are git-ignored, mode 600.
 * Your password never passes through this tool.
 */
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline/promises";
import { chromium } from "playwright";
import { resolveConfig } from "../config-source.js";

const args = process.argv.slice(2);
const resolved = await resolveConfig(args).catch((e: Error) => { console.error(e.message); return process.exit(1); });
const cfg = resolved.config;
if (!cfg) { console.error("Usage: pnpm app:login --tenant <id> --app <appId>   (the demo app needs no login)"); process.exit(1); }
if (!cfg.auth) { console.error(`${cfg.appId} doesn't use a login.`); process.exit(1); }
const auth = cfg.auth;
const origin = new URL(cfg.baseUrl).origin;
const loginRe = auth.loginPathPattern ? new RegExp(auth.loginPathPattern, "i") : null;
const appRe = auth.loggedInPathPattern ? new RegExp(auth.loggedInPathPattern, "i") : null;

// ADAP_LOGIN_HEADLESS=1 is for automated tests only (nobody can log in to a headless window).
const browser = await chromium.launch({ headless: process.env.ADAP_LOGIN_HEADLESS === "1" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
let closed = false;
browser.on("disconnected", () => { closed = true; });
await page.goto(new URL(cfg.knownRoutes[0] ?? "/", cfg.baseUrl).href);

const rl = createInterface({ input: process.stdin, output: process.stdout });
const where = () => { try { return new URL(page.url()); } catch { return null; } };
const inside = () => {
  const u = where();
  return !!u && u.origin === origin && !loginRe?.test(u.pathname) && (!appRe || appRe.test(u.pathname));
};

console.log(`\nA browser window is open at ${cfg.appName}.`);
console.log("Log in completely in that window (every step: email, company code, password, MFA…).");
try {
  for (;;) {
    await rl.question("When you can see the application itself, come back here and press Enter… ");
    if (closed) throw new Error("The browser window was closed before the session was saved. Nothing saved.");
    // Give single-page apps a moment to finish their own redirects before judging.
    await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
    await page.waitForTimeout(1500);
    if (inside()) break;
    const u = where();
    console.log(`  Still not inside the app (the browser shows ${u ? u.origin + u.pathname : "an unknown page"}). Finish logging in, then press Enter again.`);
  }

  mkdirSync(dirname(auth.storageStatePath), { recursive: true });
  await ctx.storageState({ path: auth.storageStatePath });
  chmodSync(auth.storageStatePath, 0o600);
  const sessionStore = await page.evaluate(() => {
    const o: Record<string, string> = {};
    for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i)!; o[k] = sessionStorage.getItem(k) ?? ""; }
    return o;
  }).catch(() => ({}));
  const sessionFile = auth.storageStatePath.replace(/\.json$/, ".session.json");
  writeFileSync(sessionFile, JSON.stringify({ origin, items: sessionStore }), { mode: 0o600 });
  console.log(`\nSession saved (${auth.storageStatePath}${Object.keys(sessionStore).length ? ` + ${Object.keys(sessionStore).length} sessionStorage item(s)` : ""}).`);
  console.log(`Now run: pnpm discover --tenant ${resolved.tenant} --app ${cfg.appId}   (add --resume to continue a previous run)`);
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  rl.close();
  await browser.close().catch(() => {});
}

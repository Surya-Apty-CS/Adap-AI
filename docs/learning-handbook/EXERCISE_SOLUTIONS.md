# Exercise Solutions

Solutions for the end-of-chapter exercises. Try each exercise before reading its solution. Code solutions were run before being published; where an exercise targets the repository, the solution notes how it was verified.

- [Chapter 1 — Computer Science & Web Fundamentals](#chapter-1--computer-science--web-fundamentals)

---

## Chapter 1 — Computer Science & Web Fundamentals

Exercises: [01_COMPUTER_SCIENCE_AND_WEB_FUNDAMENTALS.md §9](01_COMPUTER_SCIENCE_AND_WEB_FUNDAMENTALS.md#9-exercises)

### 1.1 — Why the help widget is on port 4311

An origin is scheme + host + **port**, so `http://localhost:4311` is a different origin from `http://localhost:4310`. That makes the help widget a **cross-origin iframe**: the app's JavaScript (and the analyzer injected into the top frame) cannot read `iframe.contentDocument`; it is `null`. This reproduces the hardest real-world case (embedded third-party widgets) on a single machine, so tests prove that discovery scans **each frame separately** and records a **frame path** for elements inside it, and that the extension's content script, injected into every frame with `all_frames`, can find elements there.

If the widget moved to `http://localhost:4310/widget/help`, it would be **same-origin**: the parent could reach into it directly, and the tests would no longer exercise the cross-origin code paths (frame-by-frame scanning, `frameMatches()` in `content.ts`, `match_origin_as_fallback`). Bugs in those paths would go unnoticed until a real customer app.

### 1.2 — Why `Access-Control-Allow-Origin: *` is acceptable

CORS stops *other websites' scripts* from reading responses with *the user's ambient credentials*. Ambient credentials are cookies (and HTTP auth), which browsers attach automatically. Adap AI's server authenticates with an `Authorization: Bearer` API key that the extension adds **explicitly** from `chrome.storage.local`. A malicious page has no access to that key, so even if it can call the server, it can only make unauthenticated requests, which get `401`. The wildcard therefore leaks nothing that isn't already public (health and status).

If authentication moved to a **session cookie**:
1. Browsers refuse `Allow-Origin: *` together with `Access-Control-Allow-Credentials: true`. The server would have to name an exact origin (`chrome-extension://<extension-id>`) and must **not** reflect arbitrary `Origin` headers.
2. The cookie would need `HttpOnly`, `Secure`, and a suitable `SameSite` value. Because a `chrome-extension://` page calling an `https` API is cross-site, `SameSite=None; Secure` would likely be required, which brings **CSRF** back into play: add CSRF tokens or check the `Origin` header on state-changing requests.
3. `fetch` calls would need `credentials: "include"`.

### 1.3 — Why `chrome.storage.session`

MV3 background scripts are **service workers that Chrome stops when idle** (about 30 seconds without events) and restarts on the next event. A module-level `let session` would be reset to its initial value on every restart. Failure scenario: the user starts a guide, then spends a minute filling in a long form; the worker is stopped; the next `guide:step-done` message wakes a fresh worker whose `session` is `undefined`. The guide silently stops advancing, and the side panel shows nothing. It's hard to reproduce while debugging, because an open DevTools window keeps the worker alive.

`chrome.storage.local` would survive worker restarts but is **persisted to disk and survives browser restarts**. Guide sessions are keyed by `tabId`, and tab IDs are reused after a restart, so a new tab could inherit a stale guide from an old one. Sessions would also pile up on disk. `chrome.storage.session` has exactly the right lifetime: it survives worker restarts, lives in memory, and is cleared when the browser closes. `background.ts` additionally removes a session when its tab closes (`tabs.onRemoved`).

### 1.4 — A tiny, safe JSON server

```js
import http from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";

const MAX_BODY = 1024;
const sha256 = (s) => createHash("sha256").update(s).digest();
const KEY_HASH = sha256("demo-key"); // in real life: loaded from config/DB, never the plaintext

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type, authorization",
  "access-control-allow-methods": "POST, OPTIONS",
};
const send = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json", ...CORS });
  res.end(status === 204 ? undefined : JSON.stringify(body));
};

function authenticate(req) {
  const h = req.headers.authorization ?? "";
  if (!h.startsWith("Bearer ")) return false;
  const got = sha256(h.slice(7).trim());
  return timingSafeEqual(got, KEY_HASH); // both are 32 bytes, so lengths always match
}

async function readJson(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (Buffer.byteLength(raw) > MAX_BODY) throw new HttpError(413, "Request too large.");
  }
  try { return JSON.parse(raw || "{}"); } catch { throw new HttpError(400, "Invalid JSON."); }
}

export const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") return send(res, 204);
  const { pathname } = new URL(req.url ?? "/", "http://localhost");
  try {
    if (req.method !== "POST" || pathname !== "/api/echo") throw new HttpError(404, "Not found.");
    if (!authenticate(req)) throw new HttpError(401, "Missing or invalid API key.");   // before the body
    const body = await readJson(req);
    send(res, 200, { youSent: body });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(e);                     // details in the log only
    send(res, status, { error: status === 500 ? "Internal error." : e.message });
  }
});
server.listen(3000, "127.0.0.1");
```

Verified output (preflight, no auth, ok, bad JSON, too big, unknown path):

```
preflight    204
no auth      401 {"error":"Missing or invalid API key."}
ok           200 {"youSent":{"a":1}}
bad json     400 {"error":"Invalid JSON."}
too big      413 {"error":"Request too large."}
not found    404 {"error":"Not found."}
```

Points to notice:
- **`timingSafeEqual`** compares in constant time, so response timing reveals nothing about how many bytes matched. (Adap AI avoids the issue differently: it looks up the hash in an indexed database column instead of comparing in JavaScript.)
- **`Buffer.byteLength`** counts bytes, not UTF-16 characters. `raw.length` (as in `server.ts`) undercounts multi-byte text, which is harmless for a generous 64 KB limit but worth knowing.
- The route check runs before auth so unknown paths return `404` rather than `401`. Either order is defensible; Adap AI does the same.

### 1.5 — Debounce, coalesce and a cancellable wait

```js
export function debounce(fn, ms) {
  let t = null;
  return (...args) => { clearTimeout(t); t = setTimeout(() => { t = null; fn(...args); }, ms); };
}
export function coalesce(fn, ms) {
  let t = null;
  return (...args) => { if (t) return; t = setTimeout(() => { t = null; fn(...args); }, ms); };
}

export async function waitForElement(find, { timeoutMs = 8000, everyMs = 300, signal } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (!signal?.aborted) {
    const el = find();
    if (el) return el;
    if (Date.now() + everyMs > deadline) return null;
    await new Promise((resolve) => {
      const t = setTimeout(done, everyMs);
      function done() { clearTimeout(t); signal?.removeEventListener("abort", done); resolve(); }
      signal?.addEventListener("abort", done, { once: true });
    });
  }
  return null; // aborted: a newer request superseded this one
}

// Proof: a call every 50 ms for 1 s, with a 200 ms window
let d = 0, c = 0;
const dfn = debounce(() => d++, 200), cfn = coalesce(() => c++, 200);
const iv = setInterval(() => { dfn(); cfn(); }, 50);
await new Promise((r) => setTimeout(r, 1000));
clearInterval(iv);
console.log("during stream: debounce", d, "coalesce", c);
await new Promise((r) => setTimeout(r, 300));
console.log("after quiet:   debounce", d, "coalesce", c);
```

Verified output:

```
during stream: debounce 0 coalesce 4
after quiet:   debounce 1 coalesce 5
found: el
timeout: null
aborted: null 124ms
```

**Debounce never fired while calls kept coming** (it fired once after they stopped), while **coalesce fired every ~200 ms** (plus once for the burst still pending when the stream ended). That's why `doc-guides.ts` coalesces DOM-mutation checks (a busy page might never be quiet) and `background.ts` debounces navigation events (a redirect chain ends quickly and only the final page matters).

`waitForElement` with an `AbortSignal` is the standard-API version of `content.ts`'s `showToken`. Aborting wakes the sleeping wait immediately (124 ms instead of the 1000 ms interval), whereas the token version notices on its next tick. The token is simpler and fine for a 300 ms interval.

### 1.6 — "The message port closed before a response was received"

```ts
chrome.runtime.onMessage.addListener(async (msg, sender, sendResponse) => {   // ← bug 1
  if (msg.type === "stats") {
    const s = await api<{ calls: number }>("/api/stats", {});                  // ← bug 2 (+ bug 3)
    sendResponse({ ok: true, stats: s });
  }
});
```

1. **The listener is `async`, so it returns a Promise, not `true`.** Chrome keeps the reply channel open only when the listener returns literally `true` (or calls `sendResponse` synchronously). Returning a Promise isn't treated that way in Chrome, unlike Firefox's `browser.runtime`, so the channel closes immediately. The caller gets `undefined` and the warning; the later `sendResponse` goes nowhere.
2. **No error handling.** If `api()` throws, `sendResponse` is never called and the error becomes an unhandled rejection.
3. **The route doesn't exist.** The answer server has no `/api/stats`. It answers `404 Not found.`, so `api()` throws on every call, triggering bug 2.

Fix, following the pattern `background.ts` already uses:

```ts
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type !== "stats") return;            // not ours: return undefined, don't hold the channel open
  void (async () => {
    try { sendResponse({ ok: true, stats: await api<{ calls: number }>("/api/stats", {}) }); }
    catch (e) { sendResponse({ ok: false, error: (e as Error).message }); }
  })();
  return true;                                  // keep the channel open for the async response
});
```

…and add `/api/stats` to `server.ts` (behind auth, e.g. returning `store.aiCalls.summary(principal.tenantId)`), plus a `{ type: "stats" }` member in the `ToBackground` union so the compiler checks both sides. Better still, add a `case "stats"` to the **existing** listener's `switch` instead of registering a second listener: two listeners that both return `true` for messages they don't handle can leave callers waiting.

### 1.7 — Serving the answer server at `https://guide.example.com`

**Target shape**

```
 Chrome extension ──HTTPS 443──► DNS: guide.example.com → load balancer (A/ALIAS record)
                                   │ TLS terminated here (managed certificate, auto-renewed; HSTS)
                                   │ health checks: GET /api/health
                                   ▼  private network, HTTP :4500
                      ┌─ answer server instance A ─┐   ≥ 2 instances in different zones
                      └─ answer server instance B ─┘   (stateless: any instance serves any request)
                                   │                 │
                     Postgres (managed, TLS) ◄───────┘ via a connection pooler (e.g. PgBouncer)
                     Shared rate-limit store (Redis) / or gateway rate limiting
                     Anthropic API (HTTPS, outbound)
```

**Decisions**
- **DNS & TLS:** `guide.example.com` points at a load balancer that terminates TLS 1.2+ with a managed certificate. Port 443 is public; instances listen on 4500 on a private network only. The `server.listen(port, "127.0.0.1")` line must become configurable (e.g. `0.0.0.0` inside a private subnet), and file mode with no auth must be impossible in production (refuse to start without `DATABASE_URL`).
- **Instances:** at least two, for availability. The server is already **stateless per request** (§5.5: `/api/plan` receives `completedStepIds`; packs come from the database), so horizontal scaling works without sticky sessions.
- **Rate limiter:** `RateLimiter` is an in-memory `Map` per process. With N instances, each tenant effectively gets N × 120 requests/min, and limits reset on deploy. Move it to a shared store (Redis `INCR` + `EXPIRE` per tenant per minute, or a token bucket) or to the API gateway/load balancer.
- **Database connections:** each instance opens a `pg.Pool` of up to 10. N instances × 10 must stay under the database's connection limit; use a pooler.
- **CORS:** replace `*` with the extension's exact origin(s), `chrome-extension://<id>` (one per published extension ID), as defence in depth.
- **How the extension finds the server:** today `serverUrl` comes from the side-panel setting with a `localhost` default (`background.ts` `DEFAULT_SERVER`). For customers: bake the production URL in at build time (`ext:build` already writes per-tenant data into the manifest), or use enterprise-managed policy storage. The extension may also need the server's origin in `host_permissions`, depending on how CORS is configured.

**Risks and mitigations**
1. **API key extraction.** Anyone with the installed extension can read the tenant key and call the API as that tenant. Mitigate: per-user SSO tokens (OIDC; the `AuthProvider` interface is already in place), short-lived tokens, per-key rate limits and anomaly alerts, and easy key rotation (`revoked_at` exists).
2. **LLM latency, outages or cost spikes.** Mitigate: request timeouts on Claude calls, a circuit breaker, and the existing deterministic fallback (`/api/ask` already catches AI errors and serves the deterministic answer); budget alerts from the `ai_calls` table.
3. *(bonus)* **Audit and AI-cost tables growing without bound:** partition by month or apply retention policies.

### 1.8 — Tests for the server's error paths

Add `apps/server/test/server-errors.test.ts` (a separate file with its own port, because Vitest runs test files in parallel):

```ts
/** Error paths of the answer server's request lifecycle. */
import { cpSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startAnswerServer, type AnswerServer } from "../src/server.js";

let s: AnswerServer;
const fixture = fileURLToPath(new URL("../../../packages/guide-core/test/fixtures/demo-knowledge.json", import.meta.url));
beforeAll(async () => {
  const out = mkdtempSync(join(tmpdir(), "adap-srv-err-"));
  mkdirSync(join(out, "app_demo-crm", "latest"), { recursive: true });
  cpSync(fixture, join(out, "app_demo-crm", "latest", "knowledge.json"));
  s = await startAnswerServer({ port: 4503, outDir: out, ai: null }); // own port: test files run in parallel
});
afterAll(() => s?.close());

const raw = (path: string, init: RequestInit) =>
  fetch(`${s.url}${path}`, init).then(async (r) => ({ status: r.status, headers: r.headers, text: await r.text() }));

describe("answer server error paths", () => {
  it("answers the CORS preflight without authentication", async () => {
    const r = await raw("/api/ask", { method: "OPTIONS" });
    expect(r.status).toBe(204);
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(r.headers.get("access-control-allow-headers")).toContain("authorization");
  });

  it("returns 404 for unknown paths", async () => {
    const r = await raw("/api/nope", { method: "POST", body: "{}" });
    expect(r.status).toBe(404);
    expect(JSON.parse(r.text).error).toBe("Not found.");
  });

  it("returns 400 for malformed JSON", async () => {
    const r = await raw("/api/ask", { method: "POST", body: "{oops" });
    expect(r.status).toBe(400);
    expect(JSON.parse(r.text).error).toBe("Invalid JSON.");
  });

  it("returns 413 for bodies over 64 KB", async () => {
    const r = await raw("/api/ask", { method: "POST", body: JSON.stringify({ question: "x".repeat(70 * 1024) }) });
    expect(r.status).toBe(413);
  });

  it("returns 400 naming the field when the schema is violated", async () => {
    const r = await raw("/api/ask", { method: "POST", body: JSON.stringify({ question: "   " }) });
    expect(r.status).toBe(400);
    expect(JSON.parse(r.text).error).toMatch(/^Invalid request: question /);
  });
});
```

**Verified:** this file was run against the server at commit `64069ba` (5/5 passing) and then removed, so the exercise remains open in the repository.

Why each case works:
- No `Authorization` header is needed: with `outDir` and no database, the server runs in **file mode** with `LocalDevAuth`. The 401 and 429 paths need database mode; `apps/server/test/server-db.test.ts` already covers them using an in-memory PGlite database.
- The schema case uses `"   "`: `AskBody` trims (`z.string().trim().min(1)`), so whitespace-only input fails `min(1)`, and `parse()` formats the issue as `question <message>`.
- The 413 body exceeds the limit while it's still streaming; the server responds without reading the rest.

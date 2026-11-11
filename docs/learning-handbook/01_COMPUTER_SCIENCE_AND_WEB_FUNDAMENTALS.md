# Chapter 1 — Computer Science & Web Fundamentals

> **Goal:** understand what happens between "user presses Enter" and "answer appears", at the level of engines, networks and events. Each idea is shown in a standalone example and then in the Adap AI code.
>
> **Prerequisites:** none. **Next:** [Chapter 2 — JavaScript Deep Dive](02_JAVASCRIPT_DEEP_DIVE.md) goes deeper into the event loop, promises and DOM APIs introduced here.
>
> **Code you'll read:** `apps/server/src/server.ts`, `apps/extension/src/background.ts`, `apps/extension/src/content.ts`, `apps/extension/src/doc-guides.ts`, `apps/discovery/src/browser.ts`, `apps/discovery/src/cli/login.ts`, `fixtures/demo-crm/server.ts`.

## Contents

1. [JavaScript engines and runtimes](#1-javascript-engines-and-runtimes)
2. [How a browser loads a page](#2-how-a-browser-loads-a-page)
3. [The HTTP / HTTPS request lifecycle](#3-the-http--https-request-lifecycle)
4. [DNS, IP addresses, ports and origins](#4-dns-ip-addresses-ports-and-origins)
5. [State on a stateless web: sessions, cookies, storage and tokens](#5-state-on-a-stateless-web-sessions-cookies-storage-and-tokens)
6. [Synchronous vs asynchronous code](#6-synchronous-vs-asynchronous-code)
7. [Event-driven architecture](#7-event-driven-architecture)
8. [Chapter summary](#8-chapter-summary)
9. [Exercises](#9-exercises)

### The running example

Throughout this chapter we follow one request, **Flow A** from the [Architecture Guide](ARCHITECTURE_GUIDE.md#flow-a--ask-a-question): a user on the demo CRM (`http://localhost:4310`) opens the Adap side panel, types *"How do I create an opportunity?"* and presses Enter. Here is that journey with the topic of this chapter that explains each part:

```
 Side panel (JS in Chrome's V8)                           §1 engines, §6 async
   │  chrome.runtime.sendMessage({type:"ask"})            §7 events / messages
   ▼
 Service worker  ── fetch("http://localhost:4500/api/ask") ── §3 HTTP, §4 DNS/ports
   │  Authorization: Bearer adap_…                        §5 tokens vs cookies
   ▼
 Node.js server (V8 + libuv) — http "request" event        §1, §7
   │  await readJson(req) → zod → answerQuestion()         §6
   ▼
 200 JSON  →  service worker  →  sendResponse → side panel renders  §7
```

---

## 1. JavaScript engines and runtimes

### 1.1 What is it?

A **JavaScript engine** is the program that reads JavaScript source code and executes it. Chrome and Node.js both use **V8**; Firefox uses SpiderMonkey; Safari uses JavaScriptCore.

A **runtime** is an engine plus the extra APIs that make it useful in one environment:

| Runtime | Engine | Extra APIs it adds |
|---|---|---|
| Chrome web page | V8 | `document`, `window`, `fetch`, timers, DOM events |
| Chrome extension service worker | V8 | `chrome.*` APIs, `fetch`, **no** `document` |
| Node.js | V8 | `fs`, `http`, `process`, `Buffer`, timers (via **libuv**) |

**Analogy:** the engine is a car's motor; the runtime is the whole car. A delivery van and a sports car can share a motor but have very different equipment. `document` is equipment the browser car has and the Node car doesn't.

### 1.2 Why does it exist?

Computers execute machine code, not JavaScript. Something has to translate. Early engines were simple *interpreters* (read a line, do it), which was slow. Modern web apps are large, so engines now combine interpretation with **just-in-time (JIT) compilation** to reach near-native speed on code that runs often.

### 1.3 How it works internally

V8's pipeline, simplified:

```
 source text ──parse──► AST ──Ignition──► bytecode ──(runs, collects type feedback)
                                              │
                                   "hot" function?
                                              ▼
                         Sparkplug / Maglev / TurboFan ──► optimized machine code
                                              │
                         assumption broken (e.g. a new object shape)?
                                              ▼
                                     deoptimize → back to bytecode
```

1. **Parsing** turns text into an *Abstract Syntax Tree*. V8 parses lazily: inner functions are fully parsed only when first called.
2. **Ignition** (the interpreter) compiles the AST to compact *bytecode* and runs it, recording *type feedback*: "this `+` always saw two integers".
3. Functions that run often get handed to optimizing compilers (Sparkplug → Maglev → **TurboFan**), which use the feedback to emit fast machine code.
4. Optimized code is **speculative**. If an assumption breaks (a property that was always a number becomes a string), V8 **deoptimizes** back to bytecode.
5. **Hidden classes (shapes)** and **inline caches** make property access fast: objects created with the same properties in the same order share a shape, so `obj.x` becomes a fixed memory offset.
6. A **garbage collector** reclaims memory that is no longer reachable (details in Chapter 2).

**One thread, many contexts.** Each runtime runs your JavaScript on a single main thread with its own heap. Separate *contexts* (a page, an iframe, an extension's content-script "isolated world", a service worker) do **not** share variables. They communicate by passing messages, which are copied (structured-cloned or JSON-serialized), never shared.

**TypeScript is not run by any engine.** It is compiled (types stripped) to JavaScript first. Adap AI uses **tsx** to do this on the fly for Node scripts and **esbuild** to bundle for the browser (Chapter 3 and 14).

### 1.4 Practical example

Shapes in action, and why consistent object construction matters:

```js
// Same properties, same order → same hidden class → monomorphic, fast access.
function makePoint(x, y) { return { x, y }; }
const pts = Array.from({ length: 1e6 }, (_, i) => makePoint(i, i));

function sumX(arr) { let s = 0; for (const p of arr) s += p.x; return s; }
console.time("mono"); sumX(pts); console.timeEnd("mono");

// Mixed construction → several shapes at the same call site → slower lookups.
const mixed = pts.map((p, i) => (i % 3 === 0 ? { y: p.y, x: p.x } : i % 3 === 1 ? { x: p.x, y: p.y, z: 0 } : p));
console.time("poly"); sumX(mixed); console.timeEnd("poly");
```

Contexts don't share memory:

```js
// In a browser console on a page with a same-origin iframe:
window.secret = 42;
frames[0].secret;          // undefined — the iframe has its own global object
frames[0].postMessage({ secret: 42 }, location.origin); // communicate by copying data
```

### 1.5 Adap AI implementation

Adap AI runs JavaScript in **five different contexts**, and much of the architecture follows from the fact that they can't share memory:

| Context | Runtime | Files | Talks to others by |
|---|---|---|---|
| CLI tools, discovery, answer server | Node.js (V8 + libuv) via `tsx` | `apps/discovery`, `apps/server` | HTTP, files, Postgres |
| Analyzer inside target pages | Page's V8 context, injected by Playwright | `packages/dom-engine/src/browser-entry.ts` | `page.evaluate()` return values (serialized) |
| Extension service worker | V8, no DOM | `apps/extension/src/background.ts` | `chrome.runtime` messages, `fetch` |
| Content script, every frame | V8 *isolated world*: shares the page's DOM, not its JS globals | `apps/extension/src/content.ts` | `chrome.runtime` / `chrome.tabs` messages |
| Side panel | V8 extension page with a DOM | `apps/extension/src/sidepanel.ts` | `chrome.runtime` messages |

**Code crossing the Node → browser boundary.** Playwright sends functions to the page as *source text*, not as live functions. That's why the closed-shadow-root shim warns that it must be self-contained:

```ts
// packages/dom-engine/src/shadow-shim.ts
/**
 * ...
 * Must be self-contained: Playwright serializes this function's source text.
 */
export function installClosedShadowRootCapture(): void {
  const w = window as Window & { __adapClosedRoots?: WeakMap<Element, ShadowRoot> };
  if (w.__adapClosedRoots) return;
  ...
}
```

If this function referenced an imported helper, the browser would throw `ReferenceError`: the helper exists in Node's heap, not the page's.

For larger code, discovery **bundles** the whole analyzer into one string with esbuild and injects it into each frame:

```ts
// apps/discovery/src/bundle.ts
let cached: Promise<string> | null = null;
export function analyzerBundle(): Promise<string> {
  cached ??= build({ entryPoints: [BROWSER_ENTRY], bundle: true, format: "iife", write: false, target: "chrome120", minify: false })
    .then((r) => r.outputFiles[0]!.text);
  return cached;
}
```

`format: "iife"` (an immediately-invoked function expression) wraps everything in one function scope so the analyzer's variables don't leak into the page's globals. It exposes only `window.__adap` (`browser-entry.ts`).

**Different bundle formats for different contexts** (`apps/extension/build.ts`):

```ts
build({ ...common, entryPoints: [`${EXT_DIR}src/background.ts`], outfile: `${DIST}background.js`, format: "esm" }),  // manifest: "type": "module"
build({ ...common, entryPoints: [`${EXT_DIR}src/content.ts`],    outfile: `${DIST}content.js`,    format: "iife" }), // content scripts are classic scripts
build({ ...common, entryPoints: [`${EXT_DIR}src/sidepanel.ts`],  outfile: `${DIST}sidepanel.js`,  format: "iife" }),
```

Content scripts declared in a manifest are loaded as classic scripts, not ES modules, so they need a single self-contained IIFE file.

**Keeping a context small.** The service worker imports one file instead of the package index, to avoid pulling a dependency into a context that doesn't need it:

```ts
// apps/extension/src/background.ts
import { toUrlTemplate } from "@adap/shared/url-template"; // not the index: that pulls in zod
```

### 1.6 Alternatives & trade-offs

| Choice | Adap AI | Alternative | Trade-off |
|---|---|---|---|
| Running TypeScript on Node | `tsx` (transpile on the fly, no type check) | `tsc` build step, Node's native type stripping, Bun/Deno | `tsx` = zero build step and fast iteration; type errors are caught separately by `pnpm typecheck`. A compiled build is faster to start in production. |
| Getting code into a page | Serialized function / IIFE bundle string | Chrome DevTools Protocol (CDP) scripts, extension content scripts | `page.evaluate` is simple and works per frame; CDP gives more power (trusted input, accessibility tree) at the cost of complexity (ADR 0002). |
| Runtime for the server | Node.js | Deno, Bun, Go, Python | Same language and schemas as the extension (shared `zod` types) outweigh raw throughput for this workload. |

**Performance note:** JIT warm-up means the first calls to a function are slow. Benchmarks must warm up first, and short-lived CLI runs never reach peak speed.
**Security note:** isolated worlds protect the extension from the page: a malicious page can't overwrite `chrome.runtime.sendMessage` in the content script's world. They share the DOM, though, so any DOM data must be treated as untrusted input.

### 1.7 Common mistakes & debugging

| Symptom | Cause | Fix |
|---|---|---|
| `ReferenceError: X is not defined` inside `page.evaluate` | The function closed over a Node variable or import | Pass data as an argument (`page.evaluate(fn, arg)`); inline helpers or inject a bundle |
| `document is not defined` in the service worker | Service workers have no DOM | Do DOM work in the content script or side panel |
| A content script can't see `window.someAppGlobal` | Isolated world | Read from the DOM, or inject a script into the page's main world (Adap AI avoids this) |
| A huge extension bundle | Importing a package index that re-exports everything | Import the specific subpath (as `background.ts` does) |
| A hot loop suddenly slows down | Deoptimization from mixed types/shapes | Keep object shapes and argument types consistent; profile with `node --cpu-prof` |

### 1.8 Interview questions

1. **What's the difference between a JavaScript engine and a runtime?** *Engine executes the language (V8). Runtime = engine + host APIs (DOM in browsers; fs/http/libuv in Node).*
   - *Follow-up:* Why is `setTimeout` not part of the JavaScript language? *It's provided by the host. The language spec has no timers.*
2. **Is JavaScript interpreted or compiled?** *Both: V8 interprets bytecode first, then JIT-compiles hot code using type feedback, and can deoptimize.*
   - *Follow-up:* What triggers deoptimization? *A speculative assumption failing, e.g. a new type or object shape at an optimized site.*
3. **What are hidden classes?** *Internal shape descriptors that let V8 turn property lookups into fixed offsets. Adding properties in different orders creates different shapes.*
4. **Project-specific:** *Why must `installClosedShadowRootCapture` be self-contained?* *Playwright serializes its source text into the page; closures over Node variables don't survive.*
5. **Project-specific:** *Why are the extension's content and side-panel bundles IIFE but the background bundle ESM?* *The manifest declares the service worker as `type: module`; manifest content scripts load as classic scripts.*

---

## 2. How a browser loads a page

### 2.1 What is it?

The **page loading sequence** is everything a browser does between receiving a URL and showing an interactive page: finding the server, downloading HTML, building the DOM, fetching CSS and scripts, running scripts, and painting pixels.

**Analogy:** assembling furniture from a box that arrives in pieces. You start building with the instructions (HTML) before every part (images, scripts) has arrived. Some steps can't continue until a specific part arrives (a blocking script).

### 2.2 Why does it exist?

Networks are slow compared to CPUs. Browsers are designed to show *something* as soon as possible and keep working while resources stream in. Knowing the order of events tells you *when* it's safe to look for an element. That's the core problem for any tool, like Adap AI, that reads or highlights elements on someone else's page.

### 2.3 How it works internally

```
1. Navigation     URL → DNS → TCP (+TLS) → HTTP request → response headers      (§3, §4)
2. Parse HTML     bytes → tokens → DOM nodes, built incrementally
                    <link rel=stylesheet>  → fetched in parallel; blocks RENDERING (not parsing)
                    <script> (classic)     → STOPS the parser until downloaded + executed
                    <script defer>         → downloads in parallel, runs after parsing, in order
                    <script async>         → downloads in parallel, runs as soon as ready, any order
                    <script type=module>   → deferred by default
3. DOMContentLoaded   DOM fully built, deferred scripts done (images may still load)
4. Render         DOM + CSSOM → render tree → layout → paint → composite          (Chapter 6)
5. load               every subresource (images, iframes, styles) finished
6. After load     SPA frameworks fetch data, render more DOM, change the URL with history.pushState
```

`document.readyState` moves through `"loading"` → `"interactive"` (≈ DOMContentLoaded) → `"complete"` (≈ load).

**Single-page applications (SPAs)** change step 6 into the main event: the HTML is a shell, and most of the UI appears *after* `load`, driven by JavaScript and `fetch`. Navigation between "pages" often doesn't reload the document at all; the app swaps DOM and calls `history.pushState`. So **"the page has loaded" no longer means "the element exists"**.

### 2.4 Practical example

```html
<!doctype html>
<html>
<head>
  <script>console.log("1 inline head script, readyState =", document.readyState);</script>
  <script defer src="data:text/javascript,console.log('4 deferred script')"></script>
</head>
<body>
  <button id="b">Save</button>
  <script>console.log("2 end-of-body script, button exists:", !!document.getElementById("b"));</script>
  <script>
    document.addEventListener("DOMContentLoaded", () => console.log("5 DOMContentLoaded"));
    addEventListener("load", () => console.log("6 load"));
    console.log("3 still parsing");
    // SPA-style late UI: appears after load
    addEventListener("load", () => setTimeout(() => document.body.insertAdjacentHTML("beforeend", "<input id=late>"), 1000));
  </script>
</body>
</html>
```

Waiting for an element that renders late, without blocking:

```js
async function waitFor(selector, { timeoutMs = 8000, everyMs = 300 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const el = document.querySelector(selector);
    if (el) return el;
    await new Promise((r) => setTimeout(r, everyMs)); // yield to the browser between checks
  }
  return null;
}
```

### 2.5 Adap AI implementation

Adap AI deals with page loading at three points, each with a different strategy.

**(a) Discovery: decide when a page is "settled"** (`apps/discovery/src/browser.ts`):

```ts
export async function settle(page: Page, busySelectors: string[] = []): Promise<void> {
  await page.waitForLoadState("domcontentloaded").catch(() => {});
  // Apps with long-polling (e.g. Salesforce) never reach true network idle; the cap keeps us moving.
  await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
  if (busySelectors.length) {
    await page.waitForFunction(
      (sels) => !sels.some((s) => Array.from(document.querySelectorAll(s)).some((el) => (el as HTMLElement).checkVisibility?.() ?? true)),
      busySelectors, { timeout: 15000, polling: 250 },
    ).catch(() => {});
  }
  ...
}
```

Layered signals: DOM parsed → network quiet (capped at 3 s, because some apps keep a request open forever) → app-specific spinners gone. Every wait has a timeout and a `.catch`, so a slow page degrades the scan rather than crashing the run.

**(b) Discovery: run code *before* the page's own scripts.** Closed shadow roots can only be captured if `attachShadow` is wrapped before the app calls it. Playwright's `addInitScript` runs in every frame before any page script (`browser.ts` → `prepareContext`):

```ts
export async function prepareContext(ctx: BrowserContext): Promise<void> {
  // Runs before page scripts in every frame, so closed shadow roots get captured.
  await ctx.addInitScript(installClosedShadowRootCapture);
```

The pipeline uses the same hook to restore a saved `sessionStorage` *before* the app reads it (`pipeline.ts`, see §5).

**(c) Extension: content scripts at `document_idle`, then poll.** The manifest injects the content script after the DOM is ready:

```json
"run_at": "document_idle", "all_frames": true, "match_about_blank": true, "match_origin_as_fallback": true
```

But in an SPA the element for a step may appear seconds later, so `content.ts` polls for up to about 8 seconds:

```ts
// apps/extension/src/content.ts — onShow()
// Elements can render late (SPA, modals): poll for up to 8 s.
let el: Element | null = null;
for (let i = 0; i < 27 && token === showToken; i++) {
  el = isRecord ? findRecordList(step) : findElement(step);
  if (el) break;
  await new Promise((r) => setTimeout(r, 300));
}
```

`token === showToken` cancels the loop if a newer step arrives meanwhile (Chapter 2 covers this "latest wins" pattern).

**(d) SPA navigation without a page load.** The service worker listens to *both* full loads and history changes:

```ts
// apps/extension/src/background.ts
chrome.webNavigation.onCompleted.addListener(onNavigated);
chrome.webNavigation.onHistoryStateUpdated.addListener(onNavigated); // SPA routes
```

**(e) The side panel's own page** puts its script at the end of `<body>` (`sidepanel.html` line 49), so the elements it looks up with `getElementById` already exist when it runs.

### 2.6 Alternatives & trade-offs

| Approach | Pros | Cons | Used where |
|---|---|---|---|
| Wait for `load` / `networkidle` | Simple | Never fires on long-polling apps; SPAs render after it | Discovery, capped at 3 s |
| Fixed sleep (`waitForTimeout(1500)`) | Catches script redirects | Wastes time; still flaky | `login.ts`, `pipeline.ts`: only after login, where a script redirect to the login page is expected |
| Polling with timeout | Works for any late element; cancellable | Small CPU cost; latency up to the interval | `content.ts`, `doc-guides.ts` `pointAt` |
| `MutationObserver` | Reacts instantly to DOM changes | Can fire thousands of times; needs throttling | `doc-guides.ts` (§7) |
| Playwright auto-waiting locators | Built-in retry | Only in Playwright, not in the extension | Discovery scenario steps |

**Performance:** blocking `<script>` tags in `<head>` delay first paint; prefer `defer` or `type="module"`. **Security:** scripts injected by `addInitScript` run with the page's privileges; never inject code built from untrusted strings.

### 2.7 Common mistakes & debugging

- **"Element not found" only in production.** Locally the API is fast and the element exists at `DOMContentLoaded`; with real latency it doesn't. Wait for the element itself, not for a load event.
- **Waiting for `networkidle` forever** on apps with long-polling or analytics beacons. Always cap it.
- **Handling navigation only through `onCompleted`**, then missing SPA route changes. Also listen for `history.pushState` / `onHistoryStateUpdated`.
- **Running setup after the page's scripts.** Monkey-patching `attachShadow` after components are created captures nothing.
- **Debugging:** DevTools → Performance panel shows the DCL (DOMContentLoaded) and L (load) markers; Network panel's waterfall shows render-blocking resources; `document.readyState` in the console tells you the current phase.

### 2.8 Interview questions

1. **Difference between `DOMContentLoaded` and `load`?** *DCL: HTML parsed and deferred scripts run. Load: all subresources finished.*
2. **`async` vs `defer`?** *Both download in parallel. `defer` runs after parsing, in document order. `async` runs as soon as it's downloaded, in any order.*
   - *Follow-up:* Which suits an analytics snippet? *`async`: independent and order doesn't matter.*
3. **Why is "wait for page load" unreliable in SPAs?** *UI renders after load from async data; route changes don't reload the document.*
4. **How would you detect navigation in an SPA?** *`popstate`, wrapping `history.pushState`/`replaceState`, the Navigation API, or for extensions `webNavigation.onHistoryStateUpdated`.*
5. **Project-specific:** *Why does Adap AI cap `networkidle` at 3 seconds?* *Some enterprise apps keep long-polling connections open, so the network never goes idle; the cap trades completeness for progress, backed by busy-selector checks.*

---

## 3. The HTTP / HTTPS request lifecycle

### 3.1 What is it?

**HTTP (HyperText Transfer Protocol)** is the request–response protocol of the web. A client sends a **request** (method, path, headers, optional body); a server returns a **response** (status code, headers, optional body). **HTTPS** is HTTP inside an encrypted **TLS** connection.

**Analogy:** ordering at a counter. You state what you want (method + path), show your loyalty card (headers such as `Authorization`), hand over your order slip (body), and get back a numbered receipt saying whether it worked (status) with your food (body).

### 3.2 Why does it exist?

Clients and servers written by different people, in different languages, need a shared, simple way to ask for and send things. HTTP is text-based, stateless (each request stands alone) and extensible through headers. HTTPS adds **confidentiality** (nobody can read it), **integrity** (nobody can change it) and **authentication** (you're really talking to that server).

### 3.3 How it works internally

```
Client                                                       Server
  │ 1. DNS lookup: localhost → 127.0.0.1                        │   (§4)
  │ 2. TCP handshake: SYN → SYN-ACK → ACK                       │
  │ 3. (HTTPS) TLS handshake: hello, certificate, key exchange  │
  │ 4. Request ───────────────────────────────────────────────► │
  │    POST /api/ask HTTP/1.1                                   │
  │    Host: localhost:4500                                     │
  │    Content-Type: application/json                           │
  │    Authorization: Bearer adap_…                             │
  │                                                             │
  │    {"question":"How do I create an opportunity?",…}         │
  │                                                             │ 5. route → auth → parse → logic
  │ ◄────────────────────────────────────────────────── Response│
  │    HTTP/1.1 200 OK                                          │
  │    Content-Type: application/json                           │
  │    Access-Control-Allow-Origin: *                           │
  │                                                             │
  │    {"question":…,"matched":{…},"steps":[…]}                 │
  │ 6. Connection kept alive for the next request (keep-alive)  │
```

**Methods** express intent: `GET` (read, safe, cacheable), `POST` (create / process), `PUT`/`PATCH` (replace / modify), `DELETE`, `OPTIONS` (ask what's allowed; used for CORS preflight). **Safe** methods don't change state; **idempotent** methods (GET, PUT, DELETE) give the same result if repeated.

**Status code families:** `2xx` success · `3xx` redirect · `4xx` client error (your request is wrong) · `5xx` server error (we failed).

**Versions:** HTTP/1.1 sends one request at a time per connection. HTTP/2 multiplexes many streams over one TCP connection with binary framing. HTTP/3 runs over QUIC (UDP) to avoid TCP head-of-line blocking.

**TLS** (HTTPS): the server presents a **certificate** signed by a trusted Certificate Authority; client and server agree on symmetric keys through an asymmetric key exchange; the rest of the traffic is encrypted with those keys. TLS 1.3 needs one round trip.

**CORS (Cross-Origin Resource Sharing):** browsers block a page's JavaScript from reading responses from a *different origin* (§4) unless the server allows it with `Access-Control-Allow-*` headers. For "non-simple" requests (e.g. `Content-Type: application/json`, or an `Authorization` header), the browser first sends an **`OPTIONS` preflight** to ask permission. Chapter 7 goes deeper.

### 3.4 Practical example

A minimal JSON API on Node's built-in `http` module, showing the full request lifecycle:

```js
import http from "node:http";

const server = http.createServer(async (req, res) => {
  const send = (status, body) => {
    res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*" });
    res.end(JSON.stringify(body));
  };
  const url = new URL(req.url ?? "/", "http://localhost");        // req.url is only the path + query
  if (req.method === "GET" && url.pathname === "/health") return send(200, { ok: true });
  if (req.method !== "POST" || url.pathname !== "/echo") return send(404, { error: "Not found" });

  let raw = "";
  for await (const chunk of req) {                                  // the body arrives in chunks
    raw += chunk;
    if (raw.length > 10_000) return send(413, { error: "Too large" });
  }
  try { send(200, { youSent: JSON.parse(raw) }); }
  catch { send(400, { error: "Invalid JSON" }); }
});
server.listen(3000, "127.0.0.1");
```

```bash
curl -i http://127.0.0.1:3000/health
curl -i -X POST http://127.0.0.1:3000/echo -H 'content-type: application/json' -d '{"a":1}'
curl -i -X POST http://127.0.0.1:3000/echo -d '{oops'          # → 400
```

### 3.5 Adap AI implementation

**The client side** (service worker, `apps/extension/src/background.ts`):

```ts
async function api<T>(path: string, body: unknown): Promise<T> {
  // The tenant API key identifies the customer to the answer server (not an AI or app credential).
  const { apiKey } = await chrome.storage.local.get("apiKey");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (apiKey) headers.authorization = `Bearer ${apiKey as string}`;
  const res = await fetch(`${await serverUrl()}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Server error ${res.status}`);
  return (await res.json()) as T;
}
```

Notes: `fetch` only rejects on *network* failures, so `res.ok` (status 200–299) must be checked explicitly. The server's error message is surfaced to the user, with a fallback when the error body isn't JSON.

**The server side** (`apps/server/src/server.ts`): one handler implements the whole lifecycle in a deliberate order. Annotated:

```ts
const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") return send(res, 204, {});                    // ① CORS preflight: no auth needed
  const url = new URL(req.url ?? "/", "http://localhost");                    // ② parse path
  try {
    if (req.method === "GET" && url.pathname === "/") return send(res, 200, await statusPage(), "text/html; charset=utf-8");
    if (req.method === "GET" && url.pathname === "/api/health") return send(res, 200, { ok: true, ... });
    if (req.method !== "POST" || !["/api/ask", "/api/plan", "/api/content"].includes(url.pathname)) throw new HttpError(404, "Not found.");

    const principal = await auth.authenticate(req);                           // ③ who are you?        → 401
    if (!principal) throw new HttpError(401, "Missing or invalid API key. ...");
    if (!limiter.allow(principal.tenantId)) throw new HttpError(429, "...");   // ④ too many requests?  → 429
    const body = await readJson(req);                                          // ⑤ read body (≤ 64 KB) → 413 / 400
    ...                                                                         // ⑥ zod validate        → 400
                                                                               // ⑦ business logic → 200 JSON
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;                    // ⑧ one place maps errors
    if (status === 500) console.error(e);
    return send(res, status, { error: status === 500 ? "Internal error." : (e as Error).message });
  }
});
```

Design points worth saying in an interview:

- **Cheap checks first.** Authentication and rate limiting happen *before* reading the body, so an unauthenticated client can't make the server buffer 64 KB.
- **Bounded input.** `readJson` stops at `MAX_BODY = 64 * 1024` and throws `413 Payload Too Large`.
- **Errors are typed.** `HttpError` carries a status. Unknown errors become a generic `500` whose details go to the log, never to the client (no stack traces leak).
- **The status codes used:** `200`, `204`, `400`, `401`, `404`, `413`, `429`, `500`.
- **Loopback only.** `server.listen(port, "127.0.0.1")`: see §4.

**CORS headers** on every response (`send()`):

```ts
// The extension calls from a chrome-extension:// origin. Auth is by API key, not cookies.
"access-control-allow-origin": "*",
"access-control-allow-headers": "content-type, authorization",
"access-control-allow-methods": "GET, POST, OPTIONS",
```

**HTTPS in Adap AI:**

| Connection | Protocol today |
|---|---|
| Extension → answer server | Plain HTTP on `localhost` (development) |
| Server → Anthropic API | HTTPS (the SDK uses `https://api.anthropic.com`) |
| Server → Postgres (cloud) | TLS via `?sslmode=require` in `DATABASE_URL` (`.env.example`, Neon example) |
| Playwright → target app | Whatever the app uses: HTTPS for real apps, HTTP for the demo CRM |

> **FUTURE CONCEPT:** serving the answer server over HTTPS (TLS termination at a reverse proxy or load balancer) for a hosted deployment. Nothing in the repository does this yet; see the system design exercise and Chapter 14.

### 3.6 Alternatives & trade-offs

| Choice | Adap AI | Alternatives | Trade-off |
|---|---|---|---|
| HTTP server | `node:http`, hand-written routing | Express, Fastify, Hono | Zero dependencies and full visibility for 3 routes. A framework adds routing, middleware, schema-based validation and plugins, which pay off as routes grow (ADR 0001 originally proposed Fastify). |
| Payload format | JSON | Protocol Buffers, MessagePack | JSON is debuggable with `curl` and native to both sides; binary formats are smaller and faster but need tooling. |
| Style | RPC-ish POST endpoints (`/api/ask`) | Resource-oriented REST, GraphQL, tRPC | POST-with-body fits "ask a question" (it's a computation, not a resource). Downside: POST responses aren't HTTP-cacheable. Chapter 7. |
| CORS policy | `*` | Allow only `chrome-extension://<id>` | `*` is safe here *because no cookies are used*; restricting the origin is defence in depth. |

### 3.7 Common mistakes & debugging

- **Assuming `fetch` throws on 404/500.** It doesn't; check `res.ok`.
- **Calling `res.json()` on an error page** (HTML) → `SyntaxError`. Adap AI guards with `.catch(() => ({}))`.
- **Forgetting the `OPTIONS` handler.** The browser's preflight gets a 404 and the real request never runs; the console shows a CORS error even though your POST handler is fine.
- **Unbounded body reads.** A client can send gigabytes. Always cap.
- **Leaking internals in 500 responses.** Log details server-side and return a generic message.
- **Debugging:** `curl -i` shows status and headers; DevTools Network tab (for the extension: `chrome://extensions` → *service worker* → Inspect) shows the preflight as a separate request; `nc -l 4500` or `curl -v` shows raw bytes.

### 3.8 Interview questions

1. **Walk through what happens when you type a URL and press Enter.** *DNS → TCP → TLS → HTTP request → response → parse HTML → fetch subresources → render (connect §2–§4).*
2. **What makes a method idempotent? Is POST idempotent?** *Repeating it has the same effect as doing it once. POST is not, in general.*
   - *Follow-up:* How do you make a payment POST safe to retry? *An idempotency key stored server-side.*
3. **401 vs 403?** *401: we don't know who you are (missing/invalid credentials). 403: we know who you are and you're not allowed.*
4. **What is a CORS preflight and when is it sent?** *An `OPTIONS` request that asks permission for non-simple cross-origin requests (custom headers such as `Authorization`, JSON content type, methods other than GET/HEAD/POST).*
   - *Follow-up:* Does CORS protect the server? *No. It protects users' data in the browser. Non-browser clients ignore it; servers still need authentication.*
5. **HTTP/1.1 vs HTTP/2 vs HTTP/3?** *Keep-alive, one request at a time → multiplexed binary streams over TCP → QUIC over UDP (no TCP head-of-line blocking).*
6. **Project-specific:** *Why does the Adap server authenticate before reading the body?* *Reject cheap-to-detect bad requests before spending memory and CPU; it limits abuse.*
7. **Project-specific:** *Why is `Access-Control-Allow-Origin: *` acceptable for the answer server?* *Authentication uses a bearer API key sent explicitly, not ambient cookies, so another site can't ride on a user's credentials.*

---

## 4. DNS, IP addresses, ports and origins

### 4.1 What is it?

- An **IP address** identifies a machine on a network (`93.184.215.14`, IPv6 `2606:2800::1`). `127.0.0.1` (IPv6 `::1`) is **loopback**: "this same machine".
- **DNS (Domain Name System)** translates names (`app.example.com`) into IP addresses.
- A **port** (0–65535) identifies *which program* on that machine should receive the traffic. Defaults: HTTP 80, HTTPS 443, Postgres 5432.
- An **origin** is the triple **scheme + host + port**: `http://localhost:4310`. It's the browser's unit of trust.

**Analogy:** DNS is the phone book (name → street address = IP), the port is the apartment number in the building, and the origin is "the household" the browser treats as one trust unit.

### 4.2 Why does it exist?

Humans remember names, routers need numbers: DNS bridges that, and lets the number change without changing the name. Ports let many services share one machine. Origins exist because browsers run code from many sites in one program and must stop `evil.example` from reading your bank's pages (the **Same-Origin Policy**).

### 4.3 How it works internally

**DNS resolution** (cached at every layer, governed by each record's TTL):

```
browser cache → OS cache / hosts file (/etc/hosts: "127.0.0.1 localhost")
  → recursive resolver (ISP, 1.1.1.1, 8.8.8.8)
      → root servers ("who handles .com?")
      → TLD servers   ("who handles example.com?")
      → authoritative server → A record (IPv4) / AAAA record (IPv6)
```

Other record types: `CNAME` (alias), `MX` (mail), `TXT` (verification), `NS` (delegation).

**Ports and binding:** a server **listens** on an address + port. Binding to `127.0.0.1` accepts connections only from the same machine; binding to `0.0.0.0` (or `::`) accepts them from any network interface. Ports below 1024 usually require elevated privileges.

**Same origin?**

| URL A | URL B | Same origin? | Why |
|---|---|---|---|
| `http://localhost:4310/a` | `http://localhost:4310/b` | ✅ | Path doesn't matter |
| `http://localhost:4310` | `http://localhost:4311` | ❌ | Port differs |
| `http://localhost:4310` | `http://127.0.0.1:4310` | ❌ | Host *string* differs, even if it resolves to the same IP |
| `http://app.example.com` | `https://app.example.com` | ❌ | Scheme differs |
| `https://example.com` | `https://www.example.com` | ❌ | Host differs (but same *site*, which matters for cookies) |

### 4.4 Practical example

```js
// Origins in JavaScript
const u = new URL("http://localhost:4310/opportunities/101?tab=details");
u.origin;   // "http://localhost:4310"
u.host;     // "localhost:4310"
u.pathname; // "/opportunities/101"

// DNS lookup and a port check in Node
import { lookup } from "node:dns/promises";
import net from "node:net";
console.log(await lookup("localhost", { all: true }));   // may list both ::1 and 127.0.0.1
const s = net.connect(4500, "127.0.0.1")
  .on("connect", () => { console.log("port 4500 open"); s.end(); })
  .on("error", (e) => console.log("closed:", e.code)); // ECONNREFUSED → nothing listening
```

```bash
dig +short example.com A        # DNS A records
lsof -nP -iTCP:4500 -sTCP:LISTEN   # which process listens on port 4500 (macOS/Linux)
```

### 4.5 Adap AI implementation

**The local port map** (all on `localhost`):

| Port | Service | Defined in |
|---|---|---|
| 4310 | Demo CRM (target app) | `fixtures/demo-crm/server.ts` `startDemoServer(port = 4310, …)` |
| 4311 | Demo CRM help widget (cross-origin iframe) | same, `widgetPort = port + 1` |
| 4400 | Developer viewer | `apps/discovery/src/cli/view.ts` |
| 4500 | Answer server | `apps/server/src/config.ts` (`ADAP_SERVER_PORT`) |
| 5432 | Postgres (Docker) | `.env.example` |

**Ports create cross-origin iframes for testing.** The demo CRM embeds its help widget from the *next port*, which makes it a different origin on the same machine:

```ts
// fixtures/demo-crm/server.ts
export async function startDemoServer(port = 4310, widgetPort = port + 1): Promise<DemoServer> {
  const host = "localhost";
  const widgetOrigin = `http://${host}:${widgetPort}`;
  ...
// in the page:  <iframe name="help" title="Help center" src="${widget}/widget/help"></iframe>
```

This is how the test suite reproduces the hardest real-world case, an iframe that page JavaScript can't read, without a second domain. Discovery scans each frame separately, and every element records its **frame path** (Chapter 9).

**Origin is the key for "which app is this page?"** The server picks a knowledge pack by the page's origin:

```ts
// apps/server/src/knowledge-source.ts
export async function packFor(src: KnowledgeSource, tenantId: string, pageUrl?: string, appId?: string) {
  const all = await src.all(tenantId);
  let origin: string | null = null;
  try { origin = pageUrl ? new URL(pageUrl).origin : null; } catch { /* invalid url */ }
  return all.find((x) => x.pack.origin === origin) ?? (appId ? all.find((x) => x.pack.appId === appId) : undefined) ?? null;
}
```

And the content script uses origin + URL template to decide whether *this frame* is the one a step lives in:

```ts
// apps/extension/src/content.ts — frameMatches()
const hop = path.at(-1)!;
try { return location.origin + toUrlTemplate(location.href).template === hop.urlTemplate; } catch { return false; }
```

**Origins in the manifest.** The extension only runs where its manifest allows, listed as *both* host spellings because they are different origins:

```json
"host_permissions": ["http://localhost/*", "http://127.0.0.1/*"],
"content_scripts": [{ "matches": ["http://localhost/*", "http://127.0.0.1/*"], ... }]
```

Customer origins are added at build time from the database (`pnpm ext:build --tenant a,b` → `build.ts` `tenantOrigins`), so customer hostnames never appear in the source code.

**Binding to loopback.** The answer server listens on `127.0.0.1` only:

```ts
await new Promise<void>((r, j) => server.once("error", j).listen(port, "127.0.0.1", () => r()));
```

In file mode the server has *no authentication*, so binding to loopback is what keeps other machines on the network from reaching it.

### 4.6 Alternatives & trade-offs

| Topic | Adap AI | Alternative | Trade-off |
|---|---|---|---|
| Test cross-origin | Two ports on localhost | Two hostnames via `/etc/hosts` (`app.test`, `widget.test`) | Ports need no system config; hostnames test *cross-site* behaviour too (cookies with `SameSite`), which ports don't. |
| Identify the app | Exact origin match | Hostname suffix match, path prefix | Exact origin is unambiguous and safe; it fails for apps spread across several subdomains (then `appId` is the fallback in `packFor`). |
| Server binding | `127.0.0.1` | `0.0.0.0` behind a firewall / reverse proxy | Loopback is safe for dev. Hosting requires binding wider and adding TLS and auth in front (FUTURE CONCEPT). |

### 4.7 Common mistakes & debugging

- **`localhost` vs `127.0.0.1` treated as the same.** They're different origins for CORS, cookies, storage and extension matches.
- **`localhost` resolving to IPv6.** Some resolvers return `::1` first; a server bound only to `127.0.0.1` then refuses that attempt. Most clients fall back to IPv4, but if you see `ECONNREFUSED ::1:4500`, connect to `127.0.0.1` or bind to both.
- **`EADDRINUSE`.** Another process (often an old `pnpm demo`) holds the port; find it with `lsof -i :4310`.
- **Stale DNS after a change.** Caches honour the TTL; flush the OS cache or wait.
- **Comparing URLs as strings** instead of comparing `new URL(x).origin`. Trailing slashes and default ports (`:443`) break naive comparisons.

### 4.8 Interview questions

1. **What happens during a DNS lookup?** *Cache checks → recursive resolver → root → TLD → authoritative → A/AAAA; cached according to the TTL.*
2. **What is an origin and why does the browser care?** *Scheme+host+port; the Same-Origin Policy isolates data and scripts between origins.*
   - *Follow-up:* origin vs site? *Site = scheme + registrable domain (eTLD+1); `a.example.com` and `b.example.com` are same-site, cross-origin. `SameSite` cookies use *site*.*
3. **What's the difference between binding to `127.0.0.1` and `0.0.0.0`?** *Loopback only vs every interface.*
4. **TCP vs UDP?** *TCP: connection-oriented, ordered, reliable (HTTP/1.1, HTTP/2). UDP: connectionless, no guarantees, low latency (DNS, QUIC/HTTP/3).*
5. **Project-specific:** *How does the Adap test suite reproduce a cross-origin iframe on one machine?* *The demo CRM serves its widget on port 4311; a different port is a different origin.*
6. **Project-specific:** *How does the server know which application a question is about?* *It matches the origin of `pageUrl` against each knowledge pack's `origin`, with `appId` as a fallback.*

---

## 5. State on a stateless web: sessions, cookies, storage and tokens

### 5.1 What is it?

HTTP is **stateless**: each request carries everything the server needs, and the server doesn't inherently remember previous requests. **State mechanisms** let an app remember you:

| Mechanism | Lives in | Sent automatically? | Typical use |
|---|---|---|---|
| **Cookie** | Browser, per site/origin | ✅ with every matching request | Session IDs |
| **Server session** | Server (memory, Redis, DB), keyed by a cookie | — | Logged-in user, cart |
| **`localStorage`** | Browser, per origin, persists | ❌ | Preferences |
| **`sessionStorage`** | Browser, per origin *and tab*, cleared when the tab closes | ❌ | Per-tab state, some apps' auth tokens |
| **Bearer token / API key** | Wherever the client keeps it | ❌, sent explicitly in `Authorization` | API authentication |
| **JWT** | Like a bearer token, but self-contained and signed | ❌ | Stateless auth across services |

**Analogy:** a cookie is a wristband at a festival: shown automatically at every gate. A bearer token is a ticket you hand over deliberately at the gates you choose. A server session is the guest list at the door, looked up by the number on your wristband.

### 5.2 Why does it exist?

Logging in once and staying logged in requires the server to recognise later requests as coming from you. Statelessness makes servers simple and scalable (any server can handle any request), so state is pushed into tokens the client sends back.

### 5.3 How it works internally

**Cookie-based session:**

```
POST /login (user, password)
  ← 200 Set-Cookie: sid=abc123; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=3600
GET /dashboard
  → Cookie: sid=abc123            (browser attaches it automatically)
     server: sessions["abc123"] → user 42
```

Cookie attributes that matter for security:

- `HttpOnly`: JavaScript can't read it (mitigates token theft by XSS).
- `Secure`: sent only over HTTPS.
- `SameSite=Lax|Strict|None`: whether it's sent on cross-site requests (CSRF defence).
- `Domain` / `Path` / `Max-Age` / `Expires`: scope and lifetime.

**Because cookies are sent automatically, they enable CSRF** (a malicious site triggers a request that carries your cookie), and they're why `Access-Control-Allow-Origin: *` is **forbidden together with** `Access-Control-Allow-Credentials: true`.

**Bearer tokens** avoid CSRF (nothing is automatic) but must be stored somewhere JavaScript can read them, so XSS can steal them. Each choice moves the risk; neither removes it.

### 5.4 Practical example

```js
// Server: a cookie session vs an API key, side by side (node:http)
import http from "node:http";
import { randomBytes, createHash } from "node:crypto";

const sessions = new Map();                                    // sid → user
const apiKeyHashes = new Map([[sha256("demo-key"), "tenant-a"]]);
function sha256(s) { return createHash("sha256").update(s).digest("hex"); }

http.createServer((req, res) => {
  if (req.url === "/login") {                                  // cookie session
    const sid = randomBytes(16).toString("hex");
    sessions.set(sid, { user: "ada" });
    res.setHeader("set-cookie", `sid=${sid}; HttpOnly; SameSite=Lax; Path=/`);
    return res.end("logged in");
  }
  const sid = /(?:^|; )sid=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
  const auth = req.headers.authorization ?? "";
  const tenant = auth.startsWith("Bearer ") ? apiKeyHashes.get(sha256(auth.slice(7))) : undefined;
  res.end(JSON.stringify({ cookieUser: sessions.get(sid)?.user ?? null, apiTenant: tenant ?? null }));
}).listen(3001);
```

```js
// Browser storage
localStorage.setItem("theme", "dark");     // survives restarts, per origin
sessionStorage.setItem("draft", "…");      // this tab only
document.cookie;                            // only non-HttpOnly cookies are visible
```

### 5.5 Adap AI implementation

Adap AI deals with **three different kinds of "session"**. Keeping them apart is a good interview story.

**(1) The target app's login session: reused by discovery, never by the extension.**
Discovery must explore apps that require login, but it must never store passwords. The admin logs in manually once in a visible browser; `pnpm app:login` saves the resulting session (`apps/discovery/src/cli/login.ts`):

```ts
await ctx.storageState({ path: auth.storageStatePath });   // cookies + localStorage (Playwright "storage state")
chmodSync(auth.storageStatePath, 0o600);                    // readable by the owner only
// + sessionStorage, which storageState doesn't include, saved to <name>.session.json
```

The `.auth/` folder is in `.gitignore`. On the next run, the pipeline loads the cookies into a new browser context and restores `sessionStorage` *before the app's scripts run*, because some apps keep their login token there (`apps/discovery/src/pipeline.ts`):

```ts
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, ...(storageState ? { storageState } : {}) });
...
await ctx.addInitScript((s: { origin: string; items: Record<string, string> }) => {
  if (location.origin !== s.origin) return;                         // only the app's own origin
  for (const [k, v] of Object.entries(s.items)) if (sessionStorage.getItem(k) === null) sessionStorage.setItem(k, v);
}, saved);
```

Sessions expire. Discovery detects it by checking whether it has landed on the login page (`config.auth.loginPathPattern`, `RunState.isLoginUrl`). It then sets `state.sessionExpired`, stops cleanly, keeps what it collected, and tells the admin to log in again and `--resume`.

The **extension never touches the user's app session**: the content script works inside the page the user is already logged into and reads only labels and structure, never cookies or values.

**(2) Extension → answer server: bearer API keys, not cookies.**
`api()` in `background.ts` sends `Authorization: Bearer <key>` (key stored in `chrome.storage.local` from the side-panel settings). On the server (`apps/server/src/security/auth.ts` and `packages/persistence/src/store.ts`):

```ts
// create: shown once, only the hash is stored
const key = `adap_${randomBytes(24).toString("base64url")}`;
await this.db.query("INSERT INTO api_keys (id, tenant_id, key_hash, label) VALUES ($1, $2, $3, $4)", [id, tenantId, sha256(key), label]);

// verify: hash the presented key and look it up (revoked keys excluded)
"SELECT t.id, t.name FROM api_keys k JOIN tenants t ON t.id = k.tenant_id WHERE k.key_hash = $1 AND k.revoked_at IS NULL"
```

Why this design:

- **No cookies → no CSRF**, and the wildcard CORS header is acceptable (§3).
- **Hash-only storage:** a database leak doesn't reveal usable keys. SHA-256 is enough here because the keys are 24 random bytes (high entropy). Passwords, which are low-entropy, need slow hashes such as bcrypt or argon2.
- **Revocable:** `revoked_at` disables a key immediately; a self-contained JWT would stay valid until it expired.
- The key identifies a **tenant**, not an individual user. Per-user identity (OIDC/SSO) is a **FUTURE CONCEPT** noted in `auth.ts`.

**(3) The guide session: client-side state in `chrome.storage.session`.**

```ts
// apps/extension/src/background.ts
const key = (tabId: number) => `guide:${tabId}`;
const getSession = async (tabId: number) => ((await chrome.storage.session.get(key(tabId)))[key(tabId)] as GuideSession | undefined) ?? null;
async function saveSession(s: GuideSession): Promise<void> {
  await chrome.storage.session.set({ [key(s.tabId)]: s });
  ...
}
chrome.tabs.onRemoved.addListener((tabId) => void chrome.storage.session.remove(key(tabId)));
```

MV3 service workers are **stopped when idle** (after roughly 30 seconds without events), which wipes module variables. `chrome.storage.session` survives worker restarts, is held in memory (not written to disk), and is cleared when the browser closes: the right lifetime for "this guide in this tab". Settings that should persist (server URL, API key, checklist ticks) go to `chrome.storage.local` instead.

**Statelessness on the server is deliberate.** The server keeps no per-user session: each `/api/plan` request carries `processId`, `pageUrl` and `completedStepIds`, and `planWorkflow` is a pure function of those inputs plus the pack. Any server instance can answer any request. (The one piece of in-memory server state, the rate limiter, is discussed in Chapter 7 and the system-design exercise.)

### 5.6 Alternatives & trade-offs

| Need | Adap AI | Alternative | Trade-off |
|---|---|---|---|
| Extension auth | Tenant API key (bearer, hashed, revocable) | OIDC/SSO user tokens; JWT; cookies | API key is simple and fine for a pilot; it can't tell users apart, and a key in the extension is extractable by anyone who installs it. SSO gives per-user identity and expiry (FUTURE CONCEPT). |
| Discovery login | Human logs in once; storage state reused | Store username/password and script the login | Never storing passwords and supporting MFA beat full automation; the cost is a manual step when the session expires. |
| Guide state | `chrome.storage.session` | Server-side `executions` table | Client-side is fast and private. Server-side would allow resuming on another device and analytics (the table exists; not yet used at runtime). |
| Server state | Stateless, the client sends progress | Server sessions in Redis | Stateless scales horizontally and survives restarts; the request bodies are slightly larger. |

### 5.7 Common mistakes & debugging

- **Keeping state in service-worker globals.** Works in testing (the worker stays alive while DevTools is open), then fails in real use when Chrome stops the idle worker. Use `chrome.storage.session`.
- **Saving `storageState` but not `sessionStorage`.** Apps that keep tokens in `sessionStorage` look logged out. Adap AI saves both.
- **Committing session files.** They're as good as a password. `.auth/` and `tenant-data/` are git-ignored, and the files are created with mode `0600`.
- **Using fast hashes for passwords.** Fine for random API keys, wrong for human passwords.
- **`*` CORS combined with cookies.** Browsers reject `Allow-Origin: *` with credentials, and people "fix" it by reflecting any origin, which creates a security hole.
- **Debugging:** DevTools → Application tab shows cookies, local/session storage. For the extension: inspect the service worker and run `await chrome.storage.session.get(null)`.

### 5.8 Interview questions

1. **Why is HTTP stateless and how do apps keep you logged in?** *Each request stands alone; state travels in cookies or tokens and is looked up or verified server-side.*
2. **Cookies vs bearer tokens: security trade-offs?** *Cookies: automatic, so CSRF risk (mitigated by SameSite), and HttpOnly protects them from XSS. Tokens: no CSRF, but readable by JS, so XSS can steal them.*
3. **`localStorage` vs `sessionStorage` vs cookies?** *Persistence, scope (origin vs tab), and whether they're sent automatically.*
4. **JWT vs opaque token with a database lookup?** *JWT: no lookup, but hard to revoke before expiry. Opaque: revocable instantly, costs a lookup.*
   - *Follow-up:* Which does Adap AI use and why? *Opaque API keys, hashed: instant revocation, simple, tenant-scoped.*
5. **Why hash API keys, and why is SHA-256 OK for them but not for passwords?** *Random high-entropy keys can't be brute-forced; passwords can, so they need slow salted hashes.*
6. **Project-specific:** *Why does Adap AI store guide sessions in `chrome.storage.session`?* *MV3 service workers are terminated when idle; session storage survives that, but not a browser restart.*
7. **Project-specific:** *How does discovery log into apps without storing passwords?* *A human logs in once; the browser's storage state (cookies, localStorage, sessionStorage) is saved with owner-only permissions and replayed.*

---

## 6. Synchronous vs asynchronous code

### 6.1 What is it?

- **Synchronous (blocking):** each statement finishes before the next starts. `readFileSync` makes the thread wait for the disk.
- **Asynchronous (non-blocking):** start an operation, continue with other work, and handle the result later (callback, promise, `async/await`).

**Analogy:** a synchronous waiter takes your order, stands in the kitchen until it's cooked, and only then serves the next table. An asynchronous waiter hands the order to the kitchen and serves other tables; the kitchen rings a bell (an event) when it's ready.

### 6.2 Why does it exist?

JavaScript runs your code on **one thread**. If that thread waits for a network call, *nothing else* happens: in a browser the page freezes; in Node no other request is served. Async I/O lets one thread juggle thousands of slow operations, because most of the time is spent *waiting*, not computing.

### 6.3 How it works internally

```
          ┌──────────── your JS (one thread) ────────────┐
          │ call stack: runs one function at a time       │
          └───────────────▲───────────────┬───────────────┘
                          │ callbacks      │ start I/O / timer
          ┌───────────────┴───────────────▼───────────────┐
          │ Event loop: when the stack is empty, take the  │
          │ next task. Microtasks (promise reactions) run  │
          │ before the next macrotask (timer, I/O, event). │
          └───────────────▲───────────────────────────────┘
                          │ completions
          ┌───────────────┴───────────────────────────────┐
          │ Browser: network/timer threads                 │
          │ Node: libuv (OS async I/O + a thread pool for  │
          │ fs, dns.lookup, crypto, zlib)                  │
          └────────────────────────────────────────────────┘
```

- A **Promise** is a placeholder for a future value: *pending* → *fulfilled* or *rejected*.
- `await p` pauses *only the current async function*, returning control to the event loop until `p` settles.
- **Sequential vs parallel:** `await a(); await b();` takes the sum of the times; `await Promise.all([a(), b()])` takes the maximum.
- **CPU-bound work** (parsing a 50 MB JSON) still blocks, even inside an `async` function. Async helps with *waiting*, not with *computing*. For heavy computation use worker threads.

Chapter 2 covers microtask vs macrotask ordering in depth.

### 6.4 Practical example

```js
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";

// 1. Blocking vs non-blocking
const a = readFileSync("package.json", "utf8");      // thread waits
const b = await readFile("package.json", "utf8");    // thread free while the OS reads

// 2. Sequential vs parallel
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
console.time("seq");  await sleep(300); await sleep(300);              console.timeEnd("seq");  // ~600 ms
console.time("par");  await Promise.all([sleep(300), sleep(300)]);     console.timeEnd("par");  // ~300 ms

// 3. Retry with a delay (non-blocking)
async function retry(fn, attempts = 5, delayMs = 200) {
  for (let i = 0; i < attempts; i++) {
    try { return await fn(); } catch (e) { if (i === attempts - 1) throw e; await sleep(delayMs); }
  }
}

// 4. CPU-bound work blocks even when async
async function busy() { const end = Date.now() + 2000; while (Date.now() < end) {} } // freezes everything for 2 s
```

### 6.5 Adap AI implementation

**Streaming a request body without blocking** (`server.ts`). `for await` consumes the request stream chunk by chunk; between chunks the server can handle other requests:

```ts
const readJson = async (req: http.IncomingMessage): Promise<unknown> => {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY) throw new HttpError(413, "Request too large.");
  }
  try { return JSON.parse(raw || "{}"); } catch { throw new HttpError(400, "Invalid JSON."); }
};
```

**Parallel work with `Promise.all`:**

```ts
// apps/extension/build.ts — three independent bundles at once
await Promise.all([ build({...background}), build({...content}), build({...sidepanel}) ]);

// apps/server/src/knowledge-source.ts — load approved stories for every app in parallel
return Promise.all((await this.store.knowledge.latestAll(tenantId)).map(async (k) => ({
  pack: applyStories(k.pack, await this.store.stories.get(tenantId, k.appId, true)), version: k.version,
})));
```

**Retry loops: async waiting for something outside our control.**

```ts
// apps/extension/src/background.ts — the content script may not be ready right after a navigation
async function toTab(tabId: number, msg: ToContent): Promise<void> {
  for (let i = 0; i < 8; i++) {
    try { await chrome.tabs.sendMessage(tabId, msg); return; } catch { await new Promise((r) => setTimeout(r, 300)); }
  }
}
```

**Fire-and-forget, made explicit.** When a promise is intentionally not awaited, the code marks it with `void` and swallows the expected failure:

```ts
void chrome.runtime.sendMessage({ type: "guide:update", session: s, tabId: s.tabId } satisfies FromBackground).catch(() => {});
```

It fails harmlessly when the side panel is closed (no receiver). Without `.catch`, it would be an *unhandled rejection*; without `void`, linters and readers can't tell whether the missing `await` is a bug.

**Async message responses in extensions** (`background.ts`): Chrome closes the reply channel when the listener returns, *unless the listener returns `true`*:

```ts
chrome.runtime.onMessage.addListener((msg: ToBackground, sender, sendResponse) => {
  void (async () => {
    try { ... return sendResponse({ ok: true, answer: await api<Answer>("/api/ask", ...) }); }
    catch (e) { sendResponse({ ok: false, error: (e as Error).message }); }
  })();
  return true; // async response
});
```

**Where Adap AI chooses synchronous code, and why.** `FileKnowledgeSource` (file mode) uses `readFileSync` / `statSync` on the request path:

```ts
// apps/server/src/packs.ts
const mtime = statSync(f).mtimeMs;
let c = this.cache.get(f);
if (!c || c.mtime !== mtime) { c = { mtime, pack: KnowledgePack.parse(JSON.parse(readFileSync(f, "utf8"))) }; ... }
```

This blocks the event loop briefly on every request. It's acceptable *in development mode* (one user, small local files, parsed only when the mtime changes). Database mode, the production path, is fully async. Similarly, the CLIs use sync `fs` freely: a CLI does one thing at a time, so blocking costs nothing.

### 6.6 Alternatives & trade-offs

| Pattern | Pros | Cons | In Adap AI |
|---|---|---|---|
| Callbacks | Universal, low overhead | Nesting, error handling scattered | Chrome event listeners, `req.on("data")` in the demo CRM |
| Promises / `async-await` | Linear code, `try/catch` | Easy to forget `await`; hidden sequential waits | Almost everywhere |
| `Promise.all` | Parallel, fails fast | One rejection rejects all (use `allSettled` to keep the rest) | Builds, story loading |
| Polling | Works when there's no event to listen to | Wasted checks, added latency | `toTab`, element search |
| Sync I/O | Simple | Blocks every other request | Dev-mode pack loading, CLIs |
| Worker threads | True parallel CPU | Message-passing overhead | Not used: no heavy computation on the server |

### 6.7 Common mistakes & debugging

```js
// ❌ Forgot await: `answer` is a Promise, the try/catch never sees the error
try { const answer = api("/api/ask", body); render(answer); } catch {}

// ❌ Accidental sequential loop: N round-trips one after another
for (const id of ids) results.push(await fetchOne(id));
// ✅ Parallel (bounded concurrency matters for large N)
const results = await Promise.all(ids.map(fetchOne));

// ❌ async callback in forEach: forEach ignores the returned promises
ids.forEach(async (id) => await save(id));  // "done" logs before the saves finish

// ❌ Unhandled rejection from fire-and-forget
chrome.runtime.sendMessage(msg);            // throws "Receiving end does not exist" when nobody listens
```

**Debugging:** Node's `--trace-warnings` shows where unhandled rejections came from; DevTools' "Async" stack traces link an error to the code that scheduled it; `console.time` around awaits finds accidental sequential waits; a frozen UI or a server that stops responding points to sync or CPU work on the main thread (profile with the Performance panel or `node --cpu-prof`).

### 6.8 Interview questions

1. **How can single-threaded Node handle thousands of connections?** *Non-blocking I/O via libuv and the OS; the thread only runs callbacks when data is ready.*
2. **Does `async` make code run in parallel?** *No. It makes waiting non-blocking. CPU work still runs on one thread; use workers for parallel CPU.*
3. **`Promise.all` vs `Promise.allSettled` vs `Promise.race` vs `Promise.any`?**
4. **What's wrong with `array.forEach(async …)`?** *The promises aren't awaited; errors become unhandled.*
5. **When is synchronous I/O acceptable?** *Startup code and CLIs; never on a busy server's request path.*
6. **Project-specific:** *Why does Adap AI's `onMessage` listener return `true`?* *To keep the response channel open for an asynchronous `sendResponse`.*
7. **Project-specific:** *`toTab` retries 8 times every 300 ms. What failure does that handle, and what would be better?* *Content scripts not yet injected after a navigation. A handshake (the content script announces "ready") would avoid blind retries.*

---

## 7. Event-driven architecture

### 7.1 What is it?

In an **event-driven** design, components don't call each other in a fixed sequence; they **emit events** ("a request arrived", "the tab navigated", "the DOM changed") and other components **react** to the events they've subscribed to.

**Analogy:** a newsroom. Reporters don't phone each editor in turn; they post stories to a wire, and each desk (sports, politics) picks up what it cares about. Adding a new desk doesn't require changing any reporter.

### 7.2 Why does it exist?

User interfaces and servers spend their lives waiting for things they can't predict: clicks, network packets, timers, page navigations. Event-driven code expresses "when X happens, do Y" directly, keeps producers and consumers **decoupled**, and fits the single-threaded event loop (§6) perfectly.

### 7.3 How it works internally

Core pieces:

- **Event source / emitter:** produces events (`http.Server`, a DOM element, `chrome.webNavigation`).
- **Listener / handler:** a function registered for an event type.
- **Dispatch:** when an event occurs, the runtime queues a task; the event loop calls each listener.
- **Payload:** data describing what happened.

Common variations:

| Pattern | Meaning | Example |
|---|---|---|
| Observer | Objects subscribe directly to a subject | `addEventListener`, `MutationObserver` |
| Pub/sub | Publishers and subscribers meet through a channel/topic, unaware of each other | `chrome.runtime.sendMessage` broadcast, Redis pub/sub |
| Message passing | Typed messages between isolated components | Extension contexts, Web Workers, actors |
| Event bus / queue | Durable, asynchronous delivery between services | Kafka, SQS (system-design scale) |

**DOM event propagation:** *capture* phase (window → target) → *target* → *bubble* phase (target → window). `addEventListener(type, fn, { capture: true })` handles the event on the way *down*, before the page's own bubbling handlers can stop it.

**Taming noisy events:**

- **Debounce:** wait until events *stop* for N ms, then act once (search box, navigation bursts).
- **Throttle / coalesce:** act at most once per N ms while events keep coming (scroll, DOM mutations).

### 7.4 Practical example

```js
import { EventEmitter } from "node:events";

// 1. Observer / emitter
const bus = new EventEmitter();
bus.on("step-done", ({ stepId }) => console.log("advance after", stepId));
bus.on("step-done", ({ stepId }) => console.log("log analytics for", stepId)); // second, independent listener
bus.emit("step-done", { stepId: "fill-name" });

// 2. Debounce vs coalesce
function debounce(fn, ms) {            // runs once, ms after the LAST call
  let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}
function coalesce(fn, ms) {            // runs once, ms after the FIRST call in a burst; later calls join it
  let t = null; return () => { if (t) return; t = setTimeout(() => { t = null; fn(); }, ms); };
}

// 3. Browser: capture-phase listener sees the click before the app can stopPropagation()
document.addEventListener("click", (e) => console.log("saw click on", e.target), { capture: true });

// 4. Reacting to DOM changes
new MutationObserver((records) => console.log(records.length, "mutations"))
  .observe(document.body, { subtree: true, childList: true });
```

### 7.5 Adap AI implementation

Adap AI's runtime is **almost entirely event-driven**. No component runs a main loop; everything is a reaction.

**(a) The extension is a message-passing system with typed contracts.** `apps/extension/src/messages.ts` defines every message as a discriminated union (Chapter 3), so each handler `switch`es on `msg.type` with full type safety:

```ts
export type ToBackground =
  | { type: "ask"; tabId: number; question: string }
  | { type: "guide:start"; tabId: number; processId: string; showLabel?: string }
  | { type: "guide:step-done"; stepId: string; how: string }
  ...
export type ToContent =
  | { type: "guide:show"; step: WorkflowStep; index: number; total: number; title: string }
  | { type: "guide:hide" }
  ...
export type FromBackground = { type: "guide:update"; session: GuideSession | null; tabId: number };
```

Event flow during a guide:

```
 side panel ──"guide:start"──► service worker ──"guide:show"──► content scripts (every frame)
     ▲                              ▲    │                            │ user clicks / types
     └────"guide:update"────────────┘    │                            ▼
           (broadcast; panel re-renders)  └◄────"guide:step-done"──── DOM event listener
                                          ▲
                    chrome.webNavigation.onCompleted / onHistoryStateUpdated → replan
```

The service worker broadcasts `guide:update`; the side panel subscribes and filters by tab:

```ts
// apps/extension/src/sidepanel.ts
chrome.runtime.onMessage.addListener((m: FromBackground) => { if (m.type === "guide:update" && m.tabId === tabId) renderGuide(m.session); });
```

The worker doesn't know whether a panel is open (pub/sub decoupling). That's why the send is fire-and-forget with `.catch(() => {})` (§6).

**(b) MV3 requires listeners registered at the top level.** When Chrome wakes a stopped service worker for an event, it runs the script from the top and then delivers the event to listeners registered *synchronously* during that first run. `background.ts` registers everything at module top level:

```ts
chrome.webNavigation.onCompleted.addListener(onNavigated);
chrome.webNavigation.onHistoryStateUpdated.addListener(onNavigated);
chrome.tabs.onRemoved.addListener((tabId) => void chrome.storage.session.remove(key(tabId)));
chrome.runtime.onMessage.addListener((msg: ToBackground, sender, sendResponse) => { ... });
```

**(c) Debounce: navigation bursts → one re-plan.** A redirect chain or SPA route change fires several navigation events. Re-planning on each would send several `/api/plan` requests:

```ts
// apps/extension/src/background.ts
const timers = new Map<number, ReturnType<typeof setTimeout>>();
function onNavigated(details: { tabId: number; frameId: number }): void {
  if (details.frameId !== 0) return;                 // top frame only; iframes navigate too
  clearTimeout(timers.get(details.tabId));
  timers.set(details.tabId, setTimeout(() => void replan(details.tabId), 500));  // per-tab debounce
}
```

**(d) Coalesce: DOM mutations → at most one check per 300 ms.** Validation rules and tips must react to the page changing, but a busy app can produce thousands of mutations per second:

```ts
// apps/extension/src/doc-guides.ts
let timer: ReturnType<typeof setTimeout> | null = null;
const schedule = () => { if (timer) return; timer = setTimeout(() => { timer = null; try { check(); } catch { /* never break the page */ } }, 300); };

export async function startDocGuides(): Promise<void> {
  ...
  document.addEventListener("click", onClickCapture, true);  // capture: see clicks before the app does
  document.addEventListener("input", schedule, true);
  document.addEventListener("change", schedule, true);
  new MutationObserver(schedule).observe(document, { subtree: true, childList: true, attributes: true,
    attributeFilter: ["value", "aria-selected", "aria-checked", "hidden", "class"] });
  schedule();
}
```

Note the contrast with (c): `schedule` is **not** a debounce. It doesn't reset the timer, so during continuous mutations `check()` still runs every 300 ms instead of waiting forever for quiet. The `attributeFilter` narrows the observer to attributes that can change a rule's outcome, and `try/catch` honours the rule "our code must never break the host page".

**(e) Completion detection: DOM events with capture and cleanup** (`content.ts` `watch()`):

```ts
if (step.action === "click" || step.kind === "choose-record") {
  const h = () => done("clicked");
  el.addEventListener("click", h, { capture: true });
  offs.push(() => el.removeEventListener("click", h, { capture: true }));
} else {
  // Native controls fire "change" when the user commits a value; never mid-typing.
  ...
}
return () => offs.forEach((f) => f());     // the caller stores this and runs it before the next step
```

Every listener is paired with its removal, so stale handlers from earlier steps can't fire. Custom widgets that don't fire `change` fall back to polling (§6): events where they exist, polling where they don't.

**(f) Server and discovery events.** The answer server is an `http.Server` whose `request` event calls the handler. Discovery subscribes to Playwright events:

```ts
// apps/discovery/src/pipeline.ts
ctx.on("page", (p) => { if (p !== page) void p.close().catch(() => {}); });                 // new tabs → close
page.on("dialog", (d) => void ((state.acceptNextDialog ? d.accept() : d.dismiss()).catch(() => {})));  // confirm() → Cancel
```

The `dialog` handler is a **safety mechanism**: any `confirm("Delete?")` that a click opens is answered "Cancel" unless an approved scenario step explicitly allows it. It also exposes a simple hook, `state.onPageUpdated`, which writes a page digest whenever a page's data changes (an observer callback).

### 7.6 Alternatives & trade-offs

| Choice | Adap AI | Alternative | Trade-off |
|---|---|---|---|
| Extension coordination | One-shot `sendMessage` with typed unions | Long-lived ports (`chrome.runtime.connect`) | One-shot is simple and survives worker restarts; ports allow streaming but die with the worker. |
| Guide progress | Event-driven state machine + re-plan on every navigation | One big client-side workflow engine | Re-planning from events is robust to users wandering off; it costs a server round-trip per navigation. |
| Reacting to DOM | MutationObserver + coalescing | Polling only; per-element listeners only | Observers are instant but noisy (so they're coalesced); polling is simple but always on. Adap AI uses each where it fits. |
| Server | Single event-driven process | Thread-per-request (classic Java) | Fewer resources for I/O-bound work; one blocking call stalls everyone (§6). |

**General trade-offs of event-driven systems:** loose coupling and extensibility, at the cost of **harder tracing** (who triggered this?), **ordering questions** (what if `step-done` arrives after `guide:hide`?) and **listener leaks**. Adap AI handles the ordering cases explicitly (next section).

### 7.7 Common mistakes & debugging

- **Stale events.** A late `guide:step-done` from an old balloon could advance the wrong step. Adap AI drops it: `if (!step || step.id !== stepId) return; // stale message from an older balloon` (`background.ts` `stepDone`). In content scripts, `showToken` invalidates searches that are still running.
- **Double-firing.** Both `change` and the polling fallback could report completion. A `finished` flag in `onShow` makes `done()` idempotent.
- **Listener leaks.** Adding listeners on every step without removing them. Always return a cleanup function.
- **Registering MV3 listeners inside async callbacks.** They aren't registered when Chrome wakes the worker, so the event is missed.
- **Infinite loops:** a MutationObserver callback that changes the DOM it observes. Coalesce, and filter attributes.
- **Debugging:** `monitorEvents(element)` in the DevTools console logs every event on an element; `getEventListeners(el)` lists handlers; log message `type`s at the service-worker hub; `chrome://extensions` → *Errors* shows listener exceptions.

### 7.8 Interview questions

1. **What is event-driven architecture? Pros and cons?** *Components react to events: decoupled and extensible; harder to trace, with ordering and duplicate-delivery issues.*
2. **Debounce vs throttle: give a use case for each.** *Debounce: search-as-you-type, navigation bursts. Throttle: scroll handlers, DOM-mutation checks.*
3. **Event capture vs bubbling? Why would you listen in the capture phase?** *To see the event before page handlers can `stopPropagation()`. Adap AI does this for completion detection and before-click rules.*
4. **How do you avoid processing stale or duplicate events?** *Correlation IDs/tokens, idempotent handlers, version checks.*
5. **Observer vs pub/sub?** *Observer: the subject knows its subscribers. Pub/sub: a broker decouples publishers from subscribers.*
6. **Project-specific:** *Why does `background.ts` register all listeners at the top level?* *An MV3 service worker can be stopped and restarted per event; only synchronously registered listeners receive the waking event.*
7. **Project-specific:** *Why does `doc-guides.ts` coalesce instead of debouncing?* *On a constantly changing page, a debounce might never fire; coalescing guarantees a check at least every 300 ms.*

---

## 8. Chapter summary

| Topic | One-sentence takeaway | Adap AI anchor |
|---|---|---|
| Engines & runtimes | Same V8, different host APIs; contexts never share memory, they pass copies. | 5 JS contexts; serialized shim; IIFE vs ESM bundles |
| Page loading | "Loaded" ≠ "element exists"; wait for the thing you need, with a timeout. | `settle()`, `addInitScript`, 8 s polling, `onHistoryStateUpdated` |
| HTTP/HTTPS | Request → status → headers → body; validate cheaply first, bound inputs, map errors in one place. | `server.ts` handler order, `HttpError`, `MAX_BODY` |
| DNS, ports, origins | Origin = scheme+host+port and is the browser's trust boundary. | Port 4311 widget, `packFor` by origin, loopback bind |
| State | Pick the state mechanism by lifetime and threat model. | Saved login state, hashed bearer keys, `chrome.storage.session` |
| Sync vs async | Async avoids waiting, not computing; parallelise independent awaits. | `for await` body, `Promise.all`, `return true`, `void …catch` |
| Event-driven | React to events; handle stale, duplicate and noisy events explicitly. | Typed messages, debounce vs coalesce, capture listeners, cleanups |

**Cross-references:** event loop internals → Ch. 2 · discriminated unions → Ch. 3 · extension architecture → Ch. 4 · rendering pipeline, Shadow DOM, iframes → Ch. 6 · CORS, auth, rate limiting → Ch. 7 · frame paths and selectors → Ch. 9.

---

## 9. Exercises

Solutions: [EXERCISE_SOLUTIONS.md → Chapter 1](EXERCISE_SOLUTIONS.md#chapter-1--computer-science--web-fundamentals).

### Concept checks

**1.1** The demo CRM serves its help widget from `http://localhost:4311` while the app runs on `http://localhost:4310`. Why does that matter for discovery, and what would change if the widget were served from `http://localhost:4310/widget/help`?

**1.2** The answer server sends `Access-Control-Allow-Origin: *`. Explain why that is acceptable today, and what would have to change if authentication moved from a bearer API key to a session cookie.

**1.3** `background.ts` stores the guide session in `chrome.storage.session` instead of a module-level `let session`. Describe the exact failure a module variable would cause, and why `chrome.storage.local` would be the wrong choice too.

### Practical coding

**1.4 — A tiny, safe JSON server.** Using only `node:http`, write a server with `POST /api/echo` that:
- answers CORS preflight `OPTIONS` with `204` and the right headers,
- requires `Authorization: Bearer <key>`, comparing the SHA-256 hash of the key to a stored hash (`401` otherwise),
- checks auth *before* reading the body,
- rejects bodies over 1 KB with `413` and invalid JSON with `400`,
- returns `404` for anything else and never leaks error details in a `500`.

**1.5 — Debounce, coalesce and a cancellable wait.** Implement:
- `debounce(fn, ms)` and `coalesce(fn, ms)`, with a short script that proves the difference under a continuous stream of calls every 50 ms for 1 second;
- `waitForElement(find, { timeoutMs, everyMs, signal })` that polls `find()` until it returns an element, the timeout elapses, or an `AbortSignal` fires, the way `content.ts` uses `showToken`.

### Debugging

**1.6** A teammate adds a new message to the service worker. The side panel always receives `undefined`, and the console shows *"The message port closed before a response was received."* Find both bugs:

```ts
chrome.runtime.onMessage.addListener(async (msg, sender, sendResponse) => {
  if (msg.type === "stats") {
    const s = await api<{ calls: number }>("/api/stats", {});
    sendResponse({ ok: true, stats: s });
  }
});
```

### System design / interview

**1.7** Adap AI's answer server currently runs on `127.0.0.1:4500` over plain HTTP. Design how it would be served to customers at `https://guide.example.com`: DNS, TLS, ports, how many instances, what happens to the in-memory `RateLimiter`, CORS policy, and how the extension finds the server. Name two risks and how you'd mitigate them.

### Codebase task

**1.8** `apps/server/test/server.test.ts` covers successful requests but none of the error paths in §3.5. Add tests that prove:
1. `OPTIONS /api/ask` returns `204` with `access-control-allow-headers` including `authorization`;
2. a POST to an unknown path returns `404`;
3. a malformed JSON body returns `400` with `"Invalid JSON."`;
4. a body larger than 64 KB returns `413`;
5. a schema violation (e.g. an empty `question`) returns `400` whose message names the field.

Run `pnpm test` to confirm they pass.

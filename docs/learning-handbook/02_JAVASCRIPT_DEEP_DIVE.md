# Chapter 2 — JavaScript Deep Dive

> **Goal:** understand how JavaScript actually runs in the browser and in Node: closures and scope, the event loop, promises, array methods, DOM manipulation, observers, and memory and storage. Each idea gets a standalone example and then the Adap AI code that uses it.
>
> **Prerequisites:** [Chapter 1](01_COMPUTER_SCIENCE_AND_WEB_FUNDAMENTALS.md) (engines, sync vs async, event-driven design). **Next:** [Chapter 3 — TypeScript](03_TYPESCRIPT.md) adds types on top of the JavaScript you learn here.
>
> **Code you'll read:** `apps/extension/src/content.ts`, `apps/extension/src/doc-guides.ts`, `apps/extension/src/background.ts`, `apps/extension/src/overlay.ts`, `apps/extension/src/sidepanel.ts`, `packages/dom-engine/src/doc-runtime/index.ts`, `packages/guide-core/src/intent.ts`, `packages/guide-core/src/plan.ts`, `apps/server/src/knowledge-source.ts`.
>
> **Examples are real.** Every standalone example in this chapter was run with Node 24 (`node file.mjs`), or with jsdom where the example needs a DOM. The printed outputs shown here are copied from those runs.

## Contents

1. [Closures and lexical scope](#1-closures-and-lexical-scope)
2. [The event loop: call stack, microtasks, macrotasks](#2-the-event-loop-call-stack-microtasks-macrotasks)
3. [Promises and async/await](#3-promises-and-asyncawait)
4. [Array methods](#4-array-methods)
5. [DOM manipulation](#5-dom-manipulation)
6. [Observers: MutationObserver, IntersectionObserver, ResizeObserver](#6-observers-mutationobserver-intersectionobserver-resizeobserver)
7. [Memory, garbage collection and browser storage](#7-memory-garbage-collection-and-browser-storage)
8. [Chapter summary](#8-chapter-summary)
9. [Exercises](#9-exercises)

### The running example

Throughout this chapter we follow one user action: the user clicks **Start guide** in the side panel. Each step of that journey uses one of this chapter's topics:

```
 Side panel: click "Start guide"                           §5 DOM events, §3 await
   │ await bg({type:"guide:start", …})                      §3 promises
   ▼
 Service worker: start() → saveSession() → show()          §7 storage (session)
   │ toTab(): chrome.tabs.sendMessage, up to 8 retries     §3 await in a loop
   ▼
 Content script: onShow(): poll every 300 ms, max 27 times  §1 closure (token), §2 macrotasks
   │ found → Balloon.show() → requestAnimationFrame tick    §2 rendering step, §5 DOM geometry
   ▼
 User presses Done → send(step-done) → background stepDone  §2 event loop, §7 cleanup
```

---

## 1. Closures and lexical scope

### 1.1 What is it?

**Lexical scope** means a variable's visible scope is decided by where the code is *written*, not where the function is *called*. A **closure** is a function that keeps access to the variables of the scope it was created in, even after that scope has returned.

Analogy: a function is a letter sealed with a photocopy of the notes that were on the desk when it was written. Wherever the letter travels, it can still read those notes.

### 1.2 Why does it exist?

Closures let a function carry state without a global variable. They give you:

- **Private state:** nothing outside can change `count` except through the functions you return.
- **Callbacks that remember context:** an event handler still knows which step, element or token it belongs to.
- **Factories:** one function produces configured functions (`debounce(fn, ms)` in Chapter 1 returns a function that remembers `t`).

### 1.3 How it works internally

Every function object holds a reference to the **environment** (scope) it was created in. A variable lives in an environment record; the engine keeps that record alive as long as any closure still references it. Engines allocate only the variables that closures capture into a heap "context" object, so unused locals are cheaper.

`let` and `const` in a `for` loop create a **new binding per iteration**. `var` has one binding for the whole function, which is the classic loop bug:

```js
const fns = [];
for (var i = 0; i < 3; i++) fns.push(() => i);   // one shared i
console.log(fns.map((f) => f()));                  // [3, 3, 3]
```

### 1.4 Practical example

```js
function makeCounter() {
  let count = 0;                        // private: nothing outside can touch it
  return { increment: () => ++count, read: () => count };
}
const c = makeCounter();
c.increment(); c.increment();
console.log(c.read());                  // 2

const fns = [];
for (var i = 0; i < 3; i++) fns.push(() => i);
console.log(fns.map((f) => f()));       // [ 3, 3, 3 ]   var: one binding

const fns2 = [];
for (let j = 0; j < 3; j++) fns2.push(() => j);
console.log(fns2.map((f) => f()));      // [ 0, 1, 2 ]   let: one binding per iteration
```

*Run with `node file.mjs`. Output shown is from that run.*

### 1.5 Adap AI implementation

**a) "Latest wins" with a closure-captured token** (`apps/extension/src/content.ts`). Chapter 1 mentioned this pattern; here is how it works. A module-level variable is shared by every call, while each call captures its own copy of the number:

```ts
// content.ts:15
let showToken = 0;

// content.ts:126–128
async function onShow(msg: Extract<ToContent, { type: "guide:show" }>): Promise<void> {
  clear();
  const token = ++showToken;            // this call's own number, captured by its closure
  …
// content.ts:136–141 (the poll loop)
  for (let i = 0; i < 27 && token === showToken; i++) {
    el = isRecord ? findRecordList(step) : findElement(step);
    if (el) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  if (token !== showToken) return;      // a newer step arrived while we were waiting
```

If a second `guide:show` arrives during the wait, `++showToken` makes the first call's `token` stale, so the first call exits without showing a balloon. Only the newest call survives.

**b) Closures over per-call data** in `watch()` (`content.ts:98–124`). The change and click handlers capture `el`, `done` and `initial`. `watch()` returns a cleanup function that removes exactly those listeners:

```ts
// content.ts:106–112 (abridged)
const initial = valueOf(el);                       // captured snapshot
const h = () => { const v = valueOf(el); if (v !== initial && v.trim() !== "") done("changed"); };
el.addEventListener("change", h);
offs.push(() => el.removeEventListener("change", h));
// content.ts:123
return () => offs.forEach((f) => f());
```

**c) Arrow functions keep `this`** (`apps/extension/src/overlay.ts`, `Balloon.show`). The animation loop is an arrow function, so `this` inside it is the `Balloon`, not `window` or `undefined`:

```ts
// overlay.ts, inside show()
cancelAnimationFrame(this.raf);
const tick = () => { this.position(); this.raf = requestAnimationFrame(tick); };
tick();
```

With a `function` expression, `this` would be decided by how `tick` is called, and `this.position()` would break.

**d) Module-level state as a private store** (`apps/extension/src/doc-guides.ts:11–17`). These variables are private to the module, and every function in the file closes over them:

```ts
let content: AppContent | null = null;
const balloons = new Map<string, Balloon>();
const ruleBlocked = new Map<string, Set<Element>>();
const ruleShown = new Set<string>();
const valueFired = new Set<string>();
const bypass = new Set<string>();
```

**e) A click handler that captures the data it needs** (`doc-guides.ts:96`). The button's `onClick` closes over `t`, `field` and `key`, which are per-iteration bindings from `for (const t of …)` and the surrounding code, so the handler works even though it runs much later.

### 1.6 Alternatives & trade-offs

| Option | Good for | Costs |
|---|---|---|
| Closure (this chapter) | Small private state next to the functions that use it | Captured objects stay alive as long as the closure does |
| Class with `#private` fields | Many methods sharing state, `instanceof` checks | More ceremony; `this` binding must be handled |
| Module-level singletons (`doc-guides.ts`) | One instance per page; simple | Hard to test in isolation; state survives across calls |
| Dependency injection (pass the state in) | Testability | More parameters |

`Balloon` (a class with `private` fields) and `doc-guides.ts` (module state with closures) are both in the codebase. The class suits "many independent instances"; module state suits "exactly one per page".

### 1.7 Common mistakes & debugging

- **`var` in loops** with callbacks (shown above). Use `let` or `const`.
- **Capturing a value when you wanted the live one.** `watch()` captures `initial` on purpose. If you capture a *derived* value (for example `const v = valueOf(el)` once) and then read `v` later, you read a stale snapshot.
- **Forgetting the cleanup.** A closure keeps its captured DOM nodes alive. If the listener isn't removed, the node can't be garbage-collected (§7).
- **Mixing `this` with `function`:** inside a `function` callback, `this` is not the object you think.
- **Debugging:** in DevTools, pause inside the closure and open the **Scope** pane. It lists the captured variables under *Closure* and their current values.

### 1.8 Interview questions

1. **What is a closure? Give an example from real code.** *A function plus the variables of its defining scope. `onShow`'s `token` closure in `content.ts`.*
2. **What does this print?** `var` loop with `setTimeout` → `3 3 3`; `let` → `0 1 2`. *Explain per-iteration bindings.*
3. **Why is `var` function-scoped and `let` block-scoped?** *Historical: `var` predates block scope; `let`/`const` were added in ES2015 to make block scoping the default.*
4. **How do you make a counter that cannot be modified from outside?** *Closure over a local variable, expose only functions.*
5. **Closures and memory: what is the cost?** *Captured variables stay reachable. Large objects captured by long-lived closures are leaks waiting to happen.*
6. **Project-specific:** *Why does `onShow` use `++showToken` instead of a boolean "busy" flag?* *A boolean can't tell which call is current. A counter lets each call compare its own number with the latest one.*

---

## 2. The event loop: call stack, microtasks, macrotasks

### 2.1 What is it?

JavaScript runs on **one thread**. The **event loop** is the mechanism that decides what runs next: it takes a task from a queue, runs it to completion, then picks the next one. Work is not interrupted halfway.

Two queues matter:

- **Macrotasks** (also called tasks): timer callbacks (`setTimeout`), `message` events, user input events, network responses, `MessageEvent`s from `chrome.runtime`.
- **Microtasks**: promise reactions (`.then`, the continuation after `await`), `queueMicrotask`, and **MutationObserver callbacks**.

The browser may **render** (style, layout, paint) between tasks. `requestAnimationFrame` callbacks run in that rendering step, right before a frame is drawn.

Chapter 1 §6 introduced sync vs async. This section looks at the queues.

### 2.2 Why does it exist?

A browser UI would freeze if one long task blocked clicks and paints. The event loop lets many "waiting" things (timers, network, user input) share one thread: each only queues a small callback when it is ready, and nothing waits while idle.

### 2.3 How it works internally

The cycle, simplified:

```
 ┌──────────────────────────────────────────────────────────┐
 │ 1. Take the oldest macrotask (timer, message, click…)     │
 │ 2. Run it to completion (the call stack empties)          │
 │ 3. Microtask checkpoint: run ALL queued microtasks,       │
 │    including ones queued by other microtasks              │
 │ 4. If it is time for a frame: run rAF callbacks,          │
 │    then style/layout/paint                                │
 │ 5. Go to 1                                                │
 └──────────────────────────────────────────────────────────┘
```

Consequences:

- A microtask always runs before the next timer, even `setTimeout(fn, 0)`.
- A microtask that queues another microtask keeps the loop from rendering. An infinite microtask chain freezes the page.
- A long synchronous loop blocks everything: timers wait, clicks queue up, and no paint happens.

Node follows the same model with its own queues (`process.nextTick` runs before promise microtasks). The examples below use Node; the ordering rules for promises and timers are the same in browsers.

### 2.4 Practical example

```js
console.log("1 sync");
setTimeout(() => console.log("5 timeout (macrotask)"), 0);
Promise.resolve().then(() => console.log("3 promise (microtask)"));
queueMicrotask(() => console.log("4 queueMicrotask"));
console.log("2 sync");
```

Output:

```
1 sync
2 sync
3 promise (microtask)
4 queueMicrotask
5 timeout (macrotask)
```

A synchronous loop blocks timers:

```js
const t0 = Date.now();
setTimeout(() => console.log("timer fired after >=300ms:", Date.now() - t0 >= 300), 50);
const end = Date.now() + 300; while (Date.now() < end) {}   // 300 ms of synchronous work
console.log("sync work done");
```

Output:

```
sync work done
timer fired after >=300ms: true
```

The timer was due at 50 ms, but it could only run after the synchronous loop finished.

### 2.5 Adap AI implementation

**a) Polling yields to the event loop** (`content.ts:136–141`). The `await new Promise((r) => setTimeout(r, 300))` gives control back to the loop, so clicks, paints and other messages can run between checks. Twenty-seven checks at 300 ms is roughly 8 s, which is the "poll for up to 8 s" in the code comment.

**b) Coalescing turns many microtasks into one macrotask** (`doc-guides.ts:131–132`):

```ts
let timer: ReturnType<typeof setTimeout> | null = null;
const schedule = () => { if (timer) return; timer = setTimeout(() => { timer = null; try { check(); } catch { /* never break the page */ } }, 300); };
```

A page can change hundreds of DOM nodes in one update. The MutationObserver callback for that update is a **microtask**, so `schedule` runs immediately after the change. Instead of running `check()` once per microtask, `schedule` starts one 300 ms timer. Everything that arrives within the window is covered by that single `check()`.

**c) Rendering-aligned animation** (`overlay.ts`, `Balloon.show` and `position`). `tick` runs in `requestAnimationFrame`, which the browser calls in the rendering step, once per frame. The balloon therefore moves with its target without a timer. Two details matter:

- `cancelAnimationFrame(this.raf)` runs before a new loop starts, so two loops never run at once.
- `requestAnimationFrame` is paused in hidden tabs. The balloon stops moving while the tab is in the background and resumes when it is visible again.

**d) Debounce for navigation bursts** (`background.ts:124–128`). A single navigation fires several events. `onNavigated` resets a 500 ms timer per tab, so `replan` runs once the page has settled (Chapter 1 §7 covers debounce).

**e) `return true` keeps a message channel open for async replies** (`background.ts`, `chrome.runtime.onMessage.addListener`). The listener starts an async IIFE with `void (async () => { … })();` and returns `true` synchronously. Chrome waits for `sendResponse` because the listener said it would respond later; the actual reply happens in a later macrotask-and-microtask chain.

**f) Fire-and-forget async** (`content.ts:162`): `if (msg.type === "guide:show") void onShow(msg);`. The `void` makes the discarded promise explicit. The function handles its own errors and uses `showToken` to cancel stale work.

### 2.6 Alternatives & trade-offs

| Option | Use when | Trade-off |
|---|---|---|
| `setTimeout` polling (this codebase) | Simple checks against the DOM | Wakes up on a schedule even if nothing changed |
| MutationObserver (used in `doc-guides.ts`) | React to DOM changes | Callback volume can be high; needs coalescing |
| `requestAnimationFrame` (used in `overlay.ts`) | Per-frame visual work | Paused in hidden tabs; runs every frame while active |
| `requestIdleCallback` | Low-priority work | Not used here: it may run late on a busy page |
| `scheduler.postTask` | Prioritised tasks | Not used here; newer API with limited browser coverage: FUTURE CONCEPT for this codebase |
| Web Worker | Heavy CPU work off the main thread | Not used: the extension's work is I/O and small DOM checks |

### 2.7 Common mistakes & debugging

- **Assuming `setTimeout(fn, 0)` runs "now".** It runs after the current task and all microtasks, and it has a minimum delay (Node and browsers clamp nested timers).
- **Blocking the page with a big loop.** Split work into chunks with `await new Promise(r => setTimeout(r, 0))` between chunks, or use a worker.
- **A MutationObserver that changes what it watches:** each change queues a new callback. Filter attributes (`attributeFilter`) and coalesce, as `doc-guides.ts` does.
- **Expecting `requestAnimationFrame` in background tabs.** It doesn't run there.
- **Debugging:** DevTools **Performance** panel shows *Long tasks* (over 50 ms). Click a task to see the call stack that caused it. Async stack traces ("async" frames) show which `await` a function resumed from.

### 2.8 Interview questions

1. **Explain the event loop in five sentences.** *One thread; take a task; run to completion; drain microtasks; render if due; repeat.*
2. **In what order do these run: `setTimeout(0)`, `Promise.then`, `queueMicrotask`, `requestAnimationFrame`?** *Microtasks (promise and queueMicrotask, in queue order) → the timer → rAF before the next paint.*
3. **Why can a promise chain freeze the page?** *Microtasks run before rendering. If each microtask queues another, rendering never happens.*
4. **Why is `MutationObserver` callback timing important?** *It runs as a microtask, so it fires before the next paint and before the next timer; heavy work in it blocks the page.*
5. **How do you run CPU-heavy code without blocking the UI?** *Chunk it with yields, or move it to a Web Worker.*
6. **Project-specific:** *Why does `doc-guides.ts` coalesce mutation callbacks with a timer instead of checking on every callback?* *A single change can cause dozens of callbacks in one update; one `check()` after a quiet 300 ms window is enough and cheaper.*

---

## 3. Promises and async/await

### 3.1 What is it?

A **promise** is an object that represents a value that will be available later. It is always in one of three states:

- **pending**: not finished yet;
- **fulfilled** with a value;
- **rejected** with an error.

A promise settles once and never changes again. `async function` always returns a promise. `await` pauses the function until a promise settles, then resumes it with the value (or throws the error at the `await` line).

Analogy: a promise is a numbered ticket at a bakery counter. You don't stand at the counter; you get a ticket, do other things, and get called when your order is ready.

### 3.2 Why does it exist?

Callbacks nested inside callbacks ("callback hell") make error handling and ordering hard. Promises chain results and let one `try/catch` handle errors from any step. `async/await` makes that chain read like sequential code. Promise combinators (`all`, `allSettled`, `race`) express "wait for these together".

### 3.3 How it works internally

- When a promise settles, every reaction registered with `.then` (or `await`) is queued as a **microtask**. Reactions run in registration order, after the current task.
- `await value` behaves like `Promise.resolve(value).then(resume)`. Non-promise values are wrapped. Thenables (objects with `then`) are adopted.
- An `async` function runs synchronously until its **first `await`**, then returns a promise to its caller.
- If a rejection has no handler by the time the microtask queue drains, the runtime reports an **unhandled rejection**. In Node it prints and may terminate the process; in browsers it is logged in the console.
- `Promise.all` rejects as soon as one input rejects. `Promise.allSettled` waits for all and reports each outcome.

The examples below were run with Node 24.

### 3.4 Practical example

```js
process.on("unhandledRejection", (e) => console.log("unhandled:", e.message));
const delay = (ms, v, fail = false) => new Promise((res, rej) => setTimeout(() => (fail ? rej(new Error(v)) : res(v)), ms));

async function sequential() { const a = await delay(100, "a"); const b = await delay(100, "b"); return [a, b]; }   // ~200 ms
async function parallel()   { const [a, b] = await Promise.all([delay(100, "a"), delay(100, "b")]); return [a, b]; } // ~100 ms
async function tolerant()   { return Promise.allSettled([delay(50, "ok"), delay(50, "boom", true)]); }

const t0 = Date.now(); console.log(await sequential(), Date.now() - t0 >= 200);
const t1 = Date.now(); console.log(await parallel(), Date.now() - t1 < 180);
console.log((await tolerant()).map((r) => r.status));

async function thrower() { throw new Error("async boom"); }
function syncThrower() { throw new Error("sync boom"); }
try { thrower(); } catch { console.log("caught (should not print)"); }   // not awaited: not caught here
await new Promise((r) => setTimeout(r, 10));
try { syncThrower(); } catch (e) { console.log("sync caught:", e.message); }
try { await thrower(); } catch (e) { console.log("awaited caught:", e.message); }
```

Output:

```
[ 'a', 'b' ] true
[ 'a', 'b' ] true
[ 'fulfilled', 'rejected' ]
unhandled: async boom
sync caught: sync boom
awaited caught: async boom
```

Read the output carefully: the `try/catch` around the un-awaited `thrower()` does not catch its error, because the function returned a rejected promise instead of throwing synchronously. Only `await` inside the `try` (or a `.catch`) handles it.

### 3.5 Adap AI implementation

**a) One typed fetch helper** (`apps/extension/src/background.ts:19–27`):

```ts
async function api<T>(path: string, body: unknown): Promise<T> {
  const { apiKey } = await chrome.storage.local.get("apiKey");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (apiKey) headers.authorization = `Bearer ${apiKey as string}`;
  const res = await fetch(`${await serverUrl()}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Server error ${res.status}`);
  return (await res.json()) as T;
}
```

Four `await`s in sequence: storage, the server URL (itself async), the network response, and the JSON body. The function reports errors by throwing, and the caller (the `onMessage` switch) decides how to answer the side panel.

**b) A retry loop built from await** (`background.ts:39–44`):

```ts
async function toTab(tabId: number, msg: ToContent): Promise<void> {
  for (let i = 0; i < 8; i++) {
    try { await chrome.tabs.sendMessage(tabId, msg); return; }
    catch { await new Promise((r) => setTimeout(r, 300)); }
  }
}
```

A content script may not be listening yet right after a navigation. The loop tries up to eight times, waiting 300 ms between attempts. `await` inside a `for` loop runs the attempts one after another, which is what a retry needs.

**c) Deliberately ignored promises** (`content.ts:17` and `background.ts:31`):

```ts
const send = (m: ToBackground) => void chrome.runtime.sendMessage(m).catch(() => {});
```

If the receiving context is gone (the side panel was closed), the send rejects. The app doesn't need that reply, so the rejection is caught and dropped. `void` makes the choice visible to readers and to lint rules. The trade-off: real errors are silently dropped too, so use this only for notifications you can afford to lose.

**d) Parallel work with `Promise.all`:**

- `apps/extension/build.ts:20`: the three esbuild bundles (`background`, `content`, `sidepanel`) are built in parallel.
- `apps/server/src/knowledge-source.ts:35`: `Promise.all((await this.store.knowledge.latestAll(tenantId)).map(async (k) => ({ … })))` loads and shapes each knowledge pack concurrently. Each `async` callback returns a promise, and `Promise.all` waits for all of them.

**e) A sequential chain that must stay sequential** (`sidepanel.ts:55`). `await bg<…>({ type: "guide:start", … })` must finish before the panel decides what to show. Each message is independent of the next only once the result arrives.

**f) Cancellation by token, not by `AbortController`.** The app does not use `AbortController` (zero matches in `apps/` and `packages/`). The stale-call check from §1.5 plays that role. An `AbortController` would be the standard alternative (Chapter 1 exercise 1.5 shows one).

### 3.6 Alternatives & trade-offs

| Option | Use when | Trade-off |
|---|---|---|
| Callbacks | Old APIs and events that fire many times | Hard error handling; this codebase uses them for DOM events |
| Promises + `then` | Simple one-shot chains | Verbose for long chains |
| `async/await` (this codebase) | Sequential logic with errors | Hides the concurrency; easy to serialize by accident |
| `Promise.all` | Independent work that must all succeed | First rejection wins; all work still runs |
| `Promise.allSettled` | Reporting partial success | You must inspect each result |
| Async iterators (`for await`) | Streams, such as a request body | Less common; used in `server.ts:80` to read the body in chunks |
| Observables (RxJS) | Event streams with operators | Not used; a large dependency for this app |

### 3.7 Common mistakes & debugging

- **Forgetting `await`.** `const ok = api(...)` stores a promise, which is truthy. `if (api(...))` is always true. TypeScript (Chapter 3) catches many of these with the `no-floating-promises` lint rule.
- **`await` inside `forEach`.** `forEach` ignores the promises its callback returns, so the loop finishes before the work does, and rejections become unhandled. The repository contains no `forEach(async` usage; the debugging exercise (§9, 2.6) shows the bug and the fix.
- **Expecting `try/catch` to catch un-awaited rejections** (the example in §3.4).
- **`return promise` inside `try` without `await`:** the `catch` won't run. Write `return await promise` when the function must catch the error.
- **Sequencing independent work.** Two `await`s in a row for unrelated calls take the sum of their times. Use `Promise.all`.
- **Debugging:** in DevTools, the *Sources* pane's async call stack shows where the `await` was. Unhandled rejections appear in the console with a stack trace, and `window.addEventListener("unhandledrejection", …)` can log them in one place.

### 3.8 Interview questions

1. **What are the three states of a promise, and can it change once settled?** *Pending, fulfilled, rejected. A settled promise never changes.*
2. **What does `await` do to the event loop?** *Suspends the function; the caller continues; the rest of the function resumes as a microtask when the promise settles.*
3. **`Promise.all` vs `Promise.allSettled`?** *`all` rejects on the first failure; `allSettled` waits for everything and reports each result.*
4. **Why doesn't `try/catch` catch this?** `try { thrower(); } catch {}` *(see §3.4): the function is async, so it returns a rejected promise instead of throwing.*
5. **How do you run a list of async jobs with at most N in flight?** *A worker pool: N workers each pull the next item. (Exercise 2.5.)*
6. **Project-specific:** *Why does `background.ts:toTab` use `await` in a `for` loop instead of `Promise.all`?* *Each retry must wait for the previous attempt, and the loop stops at the first success.*

---

## 4. Array methods

### 4.1 What is it?

Arrays have built-in methods that take a callback and transform the data:

- **Transform:** `map` (one output per item), `flatMap` (map, then flatten one level).
- **Select:** `filter` (keep matching items), `find` / `findIndex` (first match), `some` / `every` (boolean tests), `slice` (copy of a range).
- **Combine:** `reduce` (fold into one value).
- **Order:** `sort` (in place, with a comparator).
- **Dedupe:** `new Set(array)`, then spread it back to an array.

Most of these **return a new array** and leave the original unchanged. `sort` and `splice` change the array they are called on.

### 4.2 Why does it exist?

Declarative transforms say *what* you want ("the names of the required fields") rather than *how* (index counters and manual pushes). They are short, easy to read, and easy to test because most are pure functions of their input.

### 4.3 How it works internally

Each method loops over the array and calls your callback with `(item, index, array)`. The result is a new array (or a value, for `reduce`/`find`). Costs are linear in the array length, and chaining creates an intermediate array per step. For the sizes in this app (tens of items per page) that cost is negligible; in a tight loop over millions of items, a plain `for` loop is faster.

`sort` uses a stable algorithm (since ES2019, equal items keep their order). The default comparator compares **strings**, so numbers sort lexicographically unless you pass a comparator.

### 4.4 Practical example

```js
const checked = ["a", "b"];
const add = (list, id) => [...new Set([...list, id])];   // dedupe, returns a new array
const remove = (list, id) => list.filter((x) => x !== id);
console.log(add(checked, "b"), add(checked, "c"), remove(checked, "a"), checked);

const steps = [{ id: "s1", done: true }, { id: "s2" }, { id: "s3" }];
console.log(steps.findIndex((s) => !s.done), steps.slice(1).map((s) => s.id));

const cmd = [{ text: "x", score: 2 }, { text: "y", score: 5 }].sort((a, b) => b.score - a.score);
console.log(cmd[0].text);

console.log([1, 2, 3].flatMap((n) => (n % 2 ? [n, n * 10] : [])));
console.log([10, 9, 1].sort(), [3, 1, 2].sort());          // default sort is string-based

const orig = [3, 1, 2];
const sorted = [...orig].sort((a, b) => a - b);            // copy first: original untouched
console.log(orig, sorted);
const inPlace = [3, 1, 2]; inPlace.sort((a, b) => a - b);  // mutates
console.log(inPlace);
```

Output:

```
[ 'a', 'b' ] [ 'a', 'b', 'c' ] [ 'b' ] [ 'a', 'b' ]
1 [ 's2', 's3' ]
y
[ 1, 10, 3, 30 ]
[ 1, 10, 9 ] [ 1, 2, 3 ]
[ 3, 1, 2 ] [ 1, 2, 3 ]
[ 1, 2, 3 ]
```

### 4.5 Adap AI implementation

**a) Immutable updates of checklist state** (`apps/extension/src/sidepanel.ts:135`):

```ts
s.checked = cb.checked ? [...new Set([...s.checked, cb.dataset.item!])] : s.checked.filter((x) => x !== cb.dataset.item);
```

Adding an item uses a `Set` to avoid duplicates; removing uses `filter`. Both produce a new array, which is then saved to `chrome.storage.local`. Line 140 does the same for the pre-checklist.

**b) Ranking with `sort` and a comparator** (`packages/guide-core/src/intent.ts:28–43`). Every process gets a score, and `sort` puts the best first:

```ts
const scored: ProcessMatch[] = pack.processes.map((p) => {
  // … verbHit, termHits, aliasHits, titleHits …
  const score = (verbHit ? 3 : 0) + (mainHit ? 3 : 0) + Math.min(termHits, 2) + aliasHits * 3 + titleHits * 0.5;
  return { process: p, score, verbHit, termHit: termHits > 0 };
}).sort((a, b) => b.score - a.score);
```

The `map` returns new objects, so the `sort` only reorders the array it created. Note the comparator `b.score - a.score`, which sorts descending.

**c) Walking a plan with `findIndex` and `slice`** (`packages/guide-core/src/plan.ts:106–107`):

```ts
const here = cur ? remaining.findIndex((s) => s.pageTemplate === cur) : -1;
if (here > 0) { remaining = remaining.slice(here); notes.push("You're already partway through, so earlier steps are skipped."); }
```

If the user is already on the page of a later step, the planner drops the steps before it. `slice` returns a copy, so `remaining` is rebound to a shorter array.

**d) `reduce` as a minimum search** (`plan.ts:31`), inside Dijkstra's algorithm (Chapter 11 covers the route search):

```ts
const cur = [...todo].reduce((a, b) => (dist.get(a)! <= dist.get(b)! ? a : b));
```

Without an initial value, `reduce` starts with the first element. The array is non-empty here because the loop checks `todo.size` first.

**e) Dedupe and cap** (`apps/discovery/src/knowledge.ts:145`): `[...new Set([...counts names, ...heading])].slice(0, 4)` keeps up to four unique names.

**f) `copy before sort`** (`apps/discovery/src/state.ts:136`): `[...r.candidates].sort(...)` sorts a copy, so the stored candidates keep their original order for other readers.

**g) Type-predicate filter** (`doc-guides.ts:66`): `.filter((e): e is Element => !!e)` removes `null`s and tells TypeScript the result is `Element[]`. Chapter 3 explains the `is` syntax.

### 4.6 Alternatives & trade-offs

| Option | Use when | Trade-off |
|---|---|---|
| Array methods (this codebase) | Clear transforms | Intermediate arrays in long chains |
| `for…of` loop | Early exit, hot loops, `await` inside | More lines; mutation is easier to introduce |
| Mutating methods (`push`, `splice`, `sort`) | Owned temporary arrays | Surprises for anyone holding the same array |
| `structuredClone` / copy before sort | Shared data | Extra allocation |
| Utility libraries (lodash) | Many helpers | Not used here; the built-ins cover the needs |

### 4.7 Common mistakes & debugging

- **`sort` mutates.** `const sorted = arr.sort()` sorts `arr` too. Copy first.
- **Default `sort()` on numbers** gives `[1, 10, 9]`. Always pass a comparator for numbers.
- **`forEach` can't be stopped or return a value.** Use `some`/`find` to stop early, `map` to produce values.
- **`reduce` on an empty array with no initial value throws** (`TypeError: Reduce of empty array with no initial value`).
- **Comparator returning booleans** (`(a, b) => a > b`) is wrong: it must return a number. Return `a - b`, or use `localeCompare` for strings.
- **`map` for side effects**: it builds an array you throw away. Use `for…of` or `forEach`.
- **Debugging:** `console.table(array)` shows the array in a table. Log inside the callback with the index to see the order of calls.

### 4.8 Interview questions

1. **Which array methods mutate?** *`sort`, `reverse`, `splice`, `push`, `pop`, `shift`, `unshift`, `fill`, `copyWithin`.*
2. **What does `[10, 9, 1].sort()` return, and why?** *`[1, 10, 9]`: default comparison converts to strings.*
3. **`filter` vs `find` vs `some`?** *`filter` returns all matches; `find` returns the first match or `undefined`; `some` returns a boolean.*
4. **How do you remove duplicates from an array while keeping order?** *`[...new Set(arr)]`: a `Set` keeps insertion order.*
5. **When would you choose `for…of` over `map`?** *When you need `await` inside the loop, early exit, or side effects only.*
6. **Project-specific:** *Why does `intent.ts` create the scored objects with `map` before sorting them?* *`map` creates new objects, so sorting does not reorder any shared data. It keeps the scoring step pure.*

---

## 5. DOM manipulation

### 5.1 What is it?

The **DOM** (Document Object Model) is the tree of nodes that represents a page. JavaScript changes the page by changing this tree. The main APIs:

- **Find:** `querySelector`, `querySelectorAll`, `closest` (walks up the tree), `getElementById`.
- **Create and insert:** `document.createElement`, `append`, `insertAdjacentHTML`, `innerHTML`, `textContent`.
- **Attributes and classes:** `setAttribute`, `dataset` (`data-*` attributes), `classList`.
- **Listen:** `addEventListener(type, fn, options)`; `removeEventListener` needs the same `capture` flag.
- **Measure:** `getBoundingClientRect` (position and size), `checkVisibility` (is it rendered and visible), `scrollIntoView`.
- **Shadow DOM:** `attachShadow({ mode: "open" })` creates a separate subtree with its own styles; `shadowRoot` gives access to it.

Analogy: the DOM is a family tree. You can look people up, add new family members, change their details, and get notified when something happens to them. Each change can make the browser redo the layout.

### 5.2 Why does it exist?

It is the only way page scripts change what the user sees. Its design is a **tree with events**: each element can have listeners, and events travel through the tree (Chapter 1 §7 covers event-driven design).

### 5.3 How it works internally

- The browser parses HTML into the DOM tree, then computes **style** (which CSS rules apply), **layout** (sizes and positions), and **paint** (pixels). A DOM change marks parts of this pipeline as dirty; the browser updates them before the next frame.
- **Reading layout after writing it forces a synchronous layout** (sometimes called "layout thrashing"). For example, changing a style and then reading `offsetWidth` makes the browser compute the layout immediately.
- `innerHTML` **parses a string** and replaces the element's children. Existing child nodes are discarded, and listeners attached to them are gone with them.
- `textContent` (and `innerText`) insert plain text, so markup characters are shown literally.
- **Events** travel in three phases: *capture* (from the window down to the target), *target*, and *bubble* (back up). `event.composedPath()` returns the path including nodes inside shadow roots, which is how the code finds a click inside the Balloon's shadow DOM.

### 5.4 Practical example

This snippet was run with jsdom (the DOM library Vitest uses in this repo):

```js
import { JSDOM } from "jsdom";
const { window } = new JSDOM(`<ul id="list"></ul>`);
const { document } = window;

const items = [{ id: "1", name: "<img src=x onerror=alert(1)>" }, { id: "2", name: "Plain" }];
const list = document.querySelector("#list");
const selected = [];

for (const item of items) {
  const li = document.createElement("li");
  li.textContent = item.name;            // text, not HTML: the markup is shown, not executed
  li.dataset.id = item.id;
  list.append(li);
}
list.addEventListener("click", (e) => {  // one listener on the parent (event delegation)
  const li = e.target.closest("li[data-id]");
  if (li) selected.push(li.dataset.id);
});
list.querySelector("li[data-id='2']").click();

console.log("children:", list.children.length, "img tags:", list.querySelectorAll("img").length);
console.log("text:", list.children[0].textContent);
console.log("selected:", selected);
```

Output:

```
children: 2 img tags: 0
text: <img src=x onerror=alert(1)>
selected: [ '2' ]
```

The `img` tag was never created: `textContent` stored the characters as text. Clicking the second item bubbled to the list's single listener, and `closest` found the `li`.

### 5.5 Adap AI implementation

**a) Creating an element and a shadow root** (`apps/extension/src/overlay.ts:48–52`):

```ts
this.host = document.createElement("adap-guide");
this.host.id = id;
this.root = this.host.attachShadow({ mode: "open" });
this.root.innerHTML = `<style>${CSS}</style><div class="ring" hidden></div><div class="card" data-adap-card></div>`;
this.ring = this.root.querySelector(".ring")!;
this.card = this.root.querySelector(".card")!;
document.documentElement.append(this.host);
```

The page's own CSS cannot reach into a shadow root, and the balloon's `:host { all: initial; }` rule keeps it from inheriting the page's styles. The host element is a custom tag, `adap-guide`, appended to `<html>`.

**b) Escaping before `innerHTML`** (`overlay.ts:23–24`, `sidepanel.ts:7–8`):

```ts
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const md = (s: string) => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
```

`md` escapes first and only then converts `**bold**` into `<b>`. Reversing the order would let page text inject markup. The same helpers are defined in two files; a shared module would avoid the duplication (see the codebase task).

**c) Event handlers on rendered buttons** (`overlay.ts:70–76` and `sidepanel.ts:51–53, 143`):

```ts
this.card.querySelectorAll("button").forEach((b) => b.addEventListener("click", (e) => {
  e.stopPropagation();
  const act = (b as HTMLElement).dataset.act as "done" | "skip" | "stop";
  this.handlers[act]();
}));
```

`data-act` carries the action name into the handler. `stopPropagation` stops the click from reaching the page underneath the balloon.

The side panel attaches listeners to freshly rendered buttons after every `innerHTML` update. This is simple, and it is correct because `innerHTML` discards the old buttons along with their listeners. Event delegation (one listener on the container) would avoid re-attaching; the trade-off is shown in §5.6.

**d) Measuring a field for the balloon** (`overlay.ts`, `position()`):

```ts
const r = this.anchor?.isConnected ? this.anchor.getBoundingClientRect() : null;
```

`isConnected` is checked before measuring, because the anchor may have been removed from the page. `getBoundingClientRect` gives the position relative to the viewport, which is what `position: fixed` needs. The card's own size comes from `offsetWidth`/`offsetHeight` (with fallbacks of 300×120).

**e) Visibility check** (`content.ts:35–40`):

```ts
const visible = (el: Element) => {
  const h = el as HTMLElement;
  if (typeof h.checkVisibility === "function" && !h.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
};
```

`checkVisibility` is a newer API, so the code feature-checks it (`typeof … === "function"`) and falls back to a size check. This is the same `typeof` guard pattern you'd use for any optional browser API.

**f) Capture-phase listeners for completion** (`content.ts:101–104`):

```ts
const h = () => done("clicked");
el.addEventListener("click", h, { capture: true });
offs.push(() => el.removeEventListener("click", h, { capture: true }));
```

The capture flag is passed to both `add` and `remove`. Without the matching flag, the listener is not removed and the completion callback fires again.

**g) Scrolling the target into view** (`overlay.ts:76`): `anchor.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" })`.

**h) Before-click interception** (`doc-guides.ts:107–117`): `e.composedPath()` finds the target even inside a shadow root, `e.preventDefault()` cancels the click, and `e.stopImmediatePropagation()` stops other listeners on the same element from running.

**i) Dataset-driven styling of the balloon**: `this.host.dataset.anchored = String(!!anchor);` writes `data-anchored="true"` or `"false"`, which the CSS can select. Page scripts don't use the attribute.

### 5.6 Alternatives & trade-offs

| Option | Use when | Trade-off |
|---|---|---|
| `innerHTML` with escaping (this codebase) | Small, self-contained templates | Escaping is manual and easy to get wrong |
| `createElement` + `textContent` | Few nodes, untrusted text | Verbose for large templates |
| `<template>` cloning | Repeated structure | More code than strings |
| Event delegation (one listener on a parent) | Many or dynamic children | Must check `closest(...)` in the handler |
| Per-element listeners (this codebase) | Few, freshly rendered elements | Must be re-attached after each re-render |
| Virtual DOM (React, Ch. 4 FUTURE CONCEPT) | Large UIs with frequent updates | Framework and runtime cost |
| `DOMPurify` / Sanitizer API | Sanitising untrusted HTML | Not used: the app never inserts untrusted HTML |

### 5.7 Common mistakes & debugging

- **Injecting untrusted text with `innerHTML`.** This is cross-site scripting (XSS). Use `textContent`, or escape with a tested helper before interpolation.
- **Losing listeners after `innerHTML`.** Re-attach them after each render, or delegate to a stable parent.
- **Layout thrashing:** alternating writes and reads in a loop. Read all geometry first, then write.
- **`removeEventListener` with a different capture flag** silently does nothing (§5.5 f).
- **`querySelector` returns `null`** when nothing matches; calling a method on it throws. TypeScript's `!` (Chapter 3) hides this risk, so check first.
- **Measuring hidden elements:** `getBoundingClientRect` returns zeros for `display: none`. `checkVisibility` says why.
- **Debugging:** the Elements panel's *Break on → subtree modifications* stops when a node changes. `getEventListeners($0)` in the console lists listeners on the selected element. `monitorEvents($0, 'click')` logs events.

### 5.8 Interview questions

1. **Why is `innerHTML` with user data dangerous, and what do you use instead?** *XSS. Use `textContent`, or escape carefully.*
2. **What is event delegation and why use it?** *One listener on a parent, using `event.target.closest(...)`. Works for dynamic children and reduces listener count.*
3. **Explain capture vs bubble.** *Capture goes from the root down to the target; bubble goes back up. `capture: true` listens on the way down.*
4. **Why does reading `offsetHeight` after changing styles slow the page?** *It forces a synchronous layout, computing it before the browser would normally do so.*
5. **How do you prevent an element's styles from leaking into or out of a widget?** *Shadow DOM with a `:host` reset.*
6. **Project-specific:** *Why does `md()` escape before adding `<b>` tags?* *So the page text is escaped and only the markup the code adds is HTML.*

---

## 6. Observers: MutationObserver, IntersectionObserver, ResizeObserver

### 6.1 What is it?

An **observer** calls your function when something changes, instead of you checking repeatedly:

- **`MutationObserver`** reports changes to the DOM: nodes added or removed, attributes changed, text changed.
- **`IntersectionObserver`** reports when an element enters or leaves the viewport (or a scroll container).
- **`ResizeObserver`** reports when an element's size changes.

Analogy: a motion-sensor light versus walking into every room every minute to check.

### 6.2 Why does it exist?

Polling (`setInterval` checks) is either too slow (you notice changes late) or too expensive (you check when nothing changed). Observers are notified by the browser at the right moment, and they are cheap when nothing happens.

### 6.3 How it works internally

```js
const observer = new MutationObserver((records) => { /* records: MutationRecord[] */ });
observer.observe(target, { subtree: true, childList: true, attributes: true, attributeFilter: ["value"] });
// later:
observer.disconnect();
```

- The browser queues a **MutationRecord** for every matching change, as it happens.
- The callback is invoked as a **microtask** after the current task, with all the records since the last callback. One update that changes 50 nodes usually produces one callback with 50 records.
- `subtree: true` watches every descendant; `attributeFilter` limits attribute watching to named attributes.
- `observer.takeRecords()` returns pending records synchronously.
- `disconnect()` stops observing. Call it when the owner goes away.

`IntersectionObserver` and `ResizeObserver` are created the same way and call back after layout, with an `entries` array. Neither is used in Adap AI (see §6.5).

### 6.4 Practical example

This was run with jsdom (`MutationObserver` is available there). It shows that 50 changes produce one check, which is the coalescing pattern from the codebase:

```js
import { JSDOM } from "jsdom";
const dom = new JSDOM(`<div id="root"><input id="f"></div>`);
const { document, MutationObserver } = dom.window;

let calls = 0, timer = null, records = 0;
const schedule = (rs) => {
  records += rs.length;                        // every record is seen
  if (timer) return;                           // a check is already pending
  timer = setTimeout(() => { timer = null; calls++; }, 300);   // one check after a quiet 300 ms
};
new MutationObserver(schedule).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["value"] });

const root = document.getElementById("root");
for (let i = 0; i < 50; i++) root.append(document.createElement("span"));
setTimeout(() => console.log("records seen:", records, "| checks run:", calls), 400);
```

Output:

```
records seen: 50 | checks run: 1
```

### 6.5 Adap AI implementation

**a) The DOM watcher that drives field tips and rules** (`apps/extension/src/doc-guides.ts:140`):

```ts
new MutationObserver(schedule).observe(document, {
  subtree: true, childList: true, attributes: true,
  attributeFilter: ["value", "aria-selected", "aria-checked", "hidden", "class"],
});
```

Each filter entry is there for a reason:

- `value`: a field got a value (the required-field and reminder checks depend on it);
- `aria-selected`, `aria-checked`: tabs and checkboxes changed state;
- `hidden`, `class`: a panel was shown, or a component changed its look (a common way frameworks show and hide things).

Not included: `style` and `aria-disabled`. `setBlocked` (`packages/dom-engine/src/doc-runtime/index.ts:242–264`) writes `disabled`, `aria-disabled` and `style.opacity` when it blocks a button. Watching those would make the observer react to its own writes.

**b) Coalescing** (`doc-guides.ts:131–132`): the observer callback is `schedule`, which ignores the records and sets one timer. Chapter 1 §7 explained why coalescing (not debouncing) is used: on a page that changes constantly, a debounce might never fire.

**c) The discovery crawler uses a MutationObserver too** (`apps/discovery/src/browser.ts:98`): `new MutationObserver(() => { clearTimeout(t); t = setTimeout(done, 300); })` waits until the page has been quiet for 300 ms before reading it. This is a debounce, because the discovery crawler is waiting for the page to settle, not checking repeatedly.

**d) `IntersectionObserver`: not used.** A search of `apps/`, `packages/` and `fixtures/` finds no `IntersectionObserver`. The balloon uses `requestAnimationFrame` to reposition every frame, which also keeps it on screen while the page scrolls. FUTURE CONCEPT: an `IntersectionObserver` on the anchor could hide the balloon when its target scrolls out of view, without a per-frame check.

**e) `ResizeObserver`: not used.** No matches in the repository. The balloon measures its own card on each frame (`offsetWidth`, `offsetHeight`). FUTURE CONCEPT: a `ResizeObserver` would be the way to react to a card that changes size without a per-frame measure.

**f) Polling where no observer exists:** `content.ts:115–121` checks a text field's value every 400 ms (`setInterval`), because typing, lookups and custom comboboxes don't always fire `change`. The interval is cleared in the cleanup returned by `watch()`.

### 6.6 Alternatives & trade-offs

| Option | Use when | Trade-off |
|---|---|---|
| MutationObserver (this codebase) | Anything that changes the DOM, including frameworks' updates | Callback volume; can loop if it writes what it watches |
| `setInterval` polling (`content.ts:115`) | State with no event (a value that changes in place) | Latency up to the interval; wakes up when nothing changed |
| Event listeners (`input`, `change`) | User input | Doesn't see programmatic changes |
| `IntersectionObserver` | Lazy loading, "is it on screen", scroll-triggered UI | Not used here |
| `ResizeObserver` | Layout that depends on size | Not used here |

### 6.7 Common mistakes & debugging

- **Writing what you observe.** An observer on `attributes` that sets an attribute triggers itself. Filter, and guard with an idempotency check (`setBlocked` checks whether the element is already blocked).
- **Too broad a scope.** `observe(document, { subtree: true, … })` on a large app is expensive. Narrow the root and the filter.
- **Forgetting `disconnect()`.** The observer keeps running after its owner is gone.
- **Assuming synchronous delivery.** Callbacks run later, as a microtask. Use `takeRecords()` if you need the pending records now.
- **Heavy work in the callback** blocks the next paint. Schedule it instead (§2.5 b).
- **Debugging:** in the Elements panel, *Break on → subtree modifications* pauses when the DOM changes, showing the code that changed it. Log `records.map(r => r.type)` in the callback to see what fires.

### 6.8 Interview questions

1. **What is a MutationObserver and when is its callback called?** *It reports DOM changes as records; the callback runs as a microtask after the current task, batched.*
2. **Why filter `attributeFilter`?** *Performance, and to avoid reacting to changes you make yourself.*
3. **What is an IntersectionObserver for?** *Visibility of an element in the viewport: lazy loading, infinite scroll, analytics.*
4. **How do you stop an observer from causing an infinite loop?** *Don't write what it watches; or guard writes with an idempotency check; coalesce callbacks.*
5. **MutationObserver vs polling: trade-offs?** *Observers are event-driven and cheap when quiet, but the volume can be large. Polling has a fixed cost and latency.*
6. **Project-specific:** *Why is `style` missing from the `doc-guides.ts` filter?* *`setBlocked` changes `style.opacity`. Including `style` would make the observer trigger on its own work.*

---

## 7. Memory, garbage collection and browser storage

### 7.1 What is it?

**Memory** in JavaScript is managed automatically. The **garbage collector** frees objects that can no longer be reached from a **root** (the global object, the call stack, and things those reference). A **memory leak** in JavaScript means an object is still reachable even though the program no longer needs it: a listener that was never removed, a `Map` that is never cleared, a timer that keeps a closure alive.

**Browser storage** keeps data beyond the current variable's lifetime. The options differ by **who can read it**, **how long it lasts**, and **whether it's synchronous**:

| Storage | Who reads it | Lifetime | Sync? | Size |
|---|---|---|---|---|
| Variables / `Map` / `Set` | This JavaScript context only | Until the context is destroyed | — | Memory |
| `localStorage` | Page scripts on the same origin | Until cleared | Yes (blocks) | ~5 MB per origin (browser-dependent) |
| `sessionStorage` | Same origin, same tab | Until the tab closes | Yes | Similar |
| Cookies | Page and server (if `httpOnly`, not scripts) | Expiry date | Yes | ~4 KB per cookie |
| IndexedDB | Same origin | Until cleared | No (async) | Large (quota-based) |
| `chrome.storage.session` | Extension contexts (service worker, extension pages) | Until browser or extension restart | No | Limited (in memory) |
| `chrome.storage.local` | Extension contexts | Until removed or uninstall | No | Quota (unlimitedStorage lifts it) |

### 7.2 Why does it exist?

Memory must be reclaimed or tabs and service workers grow until they crash. Storage must survive page reloads, browser restarts and worker shutdowns: a service worker can be stopped at any time and its variables disappear (Chapter 1 §5 and §7).

### 7.3 How it works internally

- **Mark and sweep:** the collector marks everything reachable from the roots, then frees the rest. A closure keeps its captured variables reachable, so they survive.
- **Weak references:** `WeakMap` and `WeakSet` hold their keys weakly. If the key object is otherwise unreachable, its entry can be collected. `WeakRef` holds one object weakly.
- **Storage APIs** are either synchronous (`localStorage`, which blocks the main thread) or asynchronous (`chrome.storage`, IndexedDB), which return promises (§3).
- **`chrome.storage` values are JSON-serialized**: functions, DOM nodes and class instances don't survive. Store plain data.
- **`chrome.storage.session` access:** content scripts can't read it by default. The extension doesn't call `setAccessLevel`, so only the service worker and extension pages can read it. Content scripts get what they need through messages (`content:get`).

The example below shows that a `WeakRef` doesn't keep its target alive. It needs `node --expose-gc`:

```js
// node --expose-gc ex-weak.mjs
const wm = new WeakMap();
let key = {};
const ref = new WeakRef(key);
wm.set(key, "big cached value");
key = null;                                      // nothing strong refers to the object any more
setTimeout(() => {                               // wait for the current job to finish
  globalThis.gc();
  console.log("weakref alive after gc:", ref.deref() !== undefined);
}, 10);
```

Output:

```
weakref alive after gc: false
```

### 7.4 Practical example

A cache that doesn't leak, keyed by DOM element:

```js
// Good: entries disappear when the element is removed and garbage-collected.
const labelCache = new WeakMap();                 // Element → computed label
function labelFor(el, compute) {
  if (!labelCache.has(el)) labelCache.set(el, compute(el));
  return labelCache.get(el);
}

// Leaky: a Map keeps every element alive forever, even after it leaves the page.
const leakyCache = new Map();
function leakyLabelFor(el, compute) {
  if (!leakyCache.has(el)) leakyCache.set(el, compute(el));
  return leakyCache.get(el);
}
```

Both work while the element is on the page. Only the `WeakMap` version lets a removed element be collected. The `Map` version needs an explicit `delete` for every removed element.

### 7.5 Adap AI implementation

**a) A WeakSet records "already hooked" elements** (`apps/extension/src/doc-guides.ts:17, 82–84`):

```ts
const focusHooked = new WeakSet<Element>();
// …
if (field && !focusHooked.has(field)) {
  focusHooked.add(field);
  field.addEventListener("focusin", () => { /* … */ });
}
```

The set prevents attaching a second `focusin` listener to the same field on every check. Because it's a `WeakSet`, a field that leaves the page is no longer referenced by it, so it can be collected.

**b) WeakMaps in the shadow-DOM support** (`packages/dom-engine/src/shadow-shim.ts:12`): `const roots = new WeakMap<Element, ShadowRoot>();` records closed shadow roots keyed by their host. Keys are elements, so a removed host doesn't keep its root alive.

**c) Module-level Maps and Sets with cleanup**:

- `balloons` (`doc-guides.ts:12`): `hide(key)` calls `destroy()` and removes the entry, so each balloon is released when it closes.
- `ruleBlocked` (`doc-guides.ts:13`): replaced on each `check()`. Elements from the previous run are released when the next check compares `prev` with `now` and unblocks them (`doc-guides.ts:68`).
- `valueFired` (`doc-guides.ts:15`): entries are deleted when the trigger value stops matching (`doc-guides.ts:90`), so the set doesn't grow over time.
- `bypass` (`doc-guides.ts:16`): grows only with the number of before-click reminders the user skips, and resets when the page reloads.

**d) A balloon releases its closure and DOM** (`overlay.ts`, `destroy()`): `cancelAnimationFrame(this.raf)` stops the loop, which holds `this` through the `tick` closure, and `this.host.remove()` removes the DOM. Without the cancel, the loop would keep the balloon alive.

**e) Cleanup functions in `content.ts`**: `clear()` (`content.ts:19–24`) calls the cleanup returned by `watch()`, which removes the listeners and clears the interval (§5.5 f, §6.5 f), then destroys the balloon.

**f) Leaks the code does not fully prevent** (what a reviewer should raise):

- **`timers` in `background.ts:123`:** `const timers = new Map<number, …>()` gets an entry per tab on every navigation. `onNavigated` replaces the timer for a tab but never deletes the entry, and `tabs.onRemoved` (`background.ts:130`) removes the session but not the timer entry. The map grows by one small entry per tab ever navigated during the worker's lifetime. The codebase task (§9, 2.8) fixes it.
- **`contentCache` in `background.ts:134`:** keyed by origin, and an expired entry is only replaced when that origin is requested again. The map is bounded by the number of origins used in one service-worker lifetime, so this is a small, acceptable growth.

**g) Storage choices in the extension**:

- `chrome.storage.session`: the guide session per tab (`background.ts`, `saveSession`/`getSession`; keys are per tab). It is cleared on browser restart, which is correct for "where is the user in this guide right now". `tabs.onRemoved` removes the key when the tab closes.
- `chrome.storage.local`: the server URL and API key (`sidepanel.ts:164–168`, read in `background.ts:20`), and the checklist state keyed by `cl:${id}:${origin}${pathname}` (`sidepanel.ts:103–132`). Checklist progress should survive a browser restart, so local storage is correct.
- `apiKey` in plain text: the only code that reads it is the background worker, and it sends it only to the configured server. Page scripts can't read `chrome.storage`. Storing it in an OS keychain would be stronger; that is not implemented (FUTURE CONCEPT).
- `localStorage` and `sessionStorage`: not used by the extension. The discovery tool (not the extension) reads and restores `sessionStorage` to keep a login (`apps/discovery/src/pipeline.ts:53–60`, `apps/discovery/src/cli/login.ts:61`).
- IndexedDB and the Cache API: not used (FUTURE CONCEPT for large offline data).

### 7.6 Alternatives & trade-offs

| Option | Use when | Trade-off |
|---|---|---|
| In-memory `Map` | Short-lived, rebuildable data | Lost when the context stops; can leak if unbounded |
| `WeakMap` / `WeakSet` (used) | Metadata keyed by objects you don't own | Keys can't be enumerated; not serializable |
| `chrome.storage.session` (used) | Per-session extension state | Cleared on restart; not visible to content scripts by default |
| `chrome.storage.local` (used) | Settings and user progress | Async; JSON only; quota |
| `localStorage` | Simple per-origin page data | Synchronous (blocks); readable by any script on the origin |
| Cookies | Server-visible session identity | Sent on every request; need careful flags (`Secure`, `HttpOnly`, `SameSite`) |
| IndexedDB | Large or structured offline data | Complex API; not used |

### 7.7 Common mistakes & debugging

- **Unbounded `Map`s in long-lived workers** (§7.5 f): remove entries when the thing they describe ends.
- **Using `Map` for DOM metadata**: removed elements stay in memory. Use `WeakMap`/`WeakSet`.
- **Event listeners that are never removed**, and closures that capture large objects.
- **`setInterval` never cleared**: it runs forever. Keep the handle and clear it in cleanup (`content.ts:121`).
- **Secrets in `localStorage`:** any script on the origin, including injected ones, can read them. Keep secrets in the extension's private storage or on the server.
- **Storing non-JSON values** in `chrome.storage`: a `Map` becomes `{}`, a function is dropped.
- **Forgetting `await` on `chrome.storage.session.get`**: you get a promise, not the value.
- **Debugging memory:** the DevTools **Memory** panel's *Heap snapshot* lists retained objects; take two snapshots, perform an action, and compare. The *Performance monitor* shows the JS heap size over time. For storage, `chrome://extensions` → *Inspect views* → *Application* → *Storage* lists the data.

### 7.8 Interview questions

1. **What is a memory leak in JavaScript?** *Memory that is still reachable but no longer needed. Common causes: forgotten listeners, timers and global collections.*
2. **WeakMap vs Map: when do you use each?** *WeakMap when keys are objects whose lifetime you don't control and you don't need to iterate; Map otherwise.*
3. **localStorage vs sessionStorage vs cookies?** *Lifetime and who can read it: local persists per origin, session per tab, cookies are sent to the server.*
4. **Where would you store an access token in a browser app, and why?** *Trade-off: an `httpOnly` cookie is not readable by scripts (XSS-resistant), but is sent automatically (needs CSRF defenses). `localStorage` is readable by any script on the origin.*
5. **Why is `chrome.storage` asynchronous?** *It is cross-process and shared between contexts; the browser must not block on disk or IPC.*
6. **Project-specific:** *Which data goes in `chrome.storage.session` and why?* *The per-tab guide session: it must survive service-worker restarts within a browser session, but not a browser restart.*

---

## 8. Chapter summary

| Topic | One-sentence takeaway | Adap AI anchor |
|---|---|---|
| Closures & scope | A function keeps the variables it was created with; `let` gives per-iteration bindings. | `onShow` `token`, `watch()` cleanup, arrow `tick` |
| Event loop | One task at a time; microtasks drain before rendering and timers. | `schedule` 300 ms, polling `setTimeout`, rAF balloon, `return true` |
| Promises & async | `await` suspends without blocking; errors surface only where you await. | `api<T>`, `toTab` retry, `Promise.all` in build and server |
| Array methods | Prefer returning new arrays; copy before sorting; pass comparators. | Checklist `Set`/`filter`, `intent.ts` sort, `plan.ts` `findIndex` |
| DOM | `textContent` for data, escape before `innerHTML`, delegate or re-attach listeners. | `md`/`esc`, Shadow DOM balloon, capture listeners |
| Observers | MutationObserver is batched; filter attributes; never write what you watch. | `doc-guides.ts` observer and filter list; IntersectionObserver not used |
| Memory & storage | Track lifetimes: WeakMap for object metadata; `session` vs `local` by lifetime. | `focusHooked`, `balloons`, `timers` leak, `chrome.storage` choices |

**Cross-references:** the event loop's effect on message passing → Ch. 1 §7 · discriminated unions for message types → Ch. 3 · extension lifecycle, content-script worlds, side panel → Ch. 4 · rendering pipeline, stacking contexts, Shadow DOM → Ch. 6 · selector generation and frame paths → Ch. 9 · route search (Dijkstra) → Ch. 11.

---

## 9. Exercises

Solutions: [EXERCISE_SOLUTIONS.md → Chapter 2](EXERCISE_SOLUTIONS.md#chapter-2--javascript-deep-dive).

### Concept checks

**2.1** Predict the output, then explain it:

```js
for (var i = 0; i < 2; i++) setTimeout(() => console.log("var", i), 0);
for (let j = 0; j < 2; j++) setTimeout(() => console.log("let", j), 0);
console.log("end");
```

**2.2** Predict the order of the five lines, then explain why:

```js
setTimeout(() => console.log("A"), 0);
Promise.resolve().then(() => { console.log("B"); return Promise.resolve(); }).then(() => console.log("C"));
Promise.resolve().then(() => console.log("D"));
console.log("E");
```

**2.3** For each piece of state, choose a storage location from §7 and justify it in one sentence: (a) which step of the guide the user is on, for this tab; (b) checklist ticks that must survive a browser restart; (c) the tenant API key; (d) a marker saying "this input already has its focus listener".

### Practical coding

**2.4 — Latest wins.** Write `latestOnly(fn)`: it returns a wrapped async function. Each call starts `fn`, but only the most recent call resolves with its result; every older call resolves with `null`. Prove it with three overlapping calls whose delays decrease.

**2.5 — Bounded concurrency.** Write `mapLimit(items, limit, fn)`: it runs `fn` on every item with at most `limit` calls in flight, and resolves to the results in input order. Prove it with six items and `limit = 2`, recording the maximum number in flight.

### Debugging

**2.6** A teammate writes this sync routine for the side panel. The "all synced" line prints before the requests finish, and a failing request is not caught by the caller. Explain both bugs and fix them:

```ts
async function syncAll(steps: Step[]) {
  steps.forEach(async (s) => {
    await api("/api/step", s);
  });
  console.log("all synced", steps.length);
  return steps.length;
}
```

### System design / interview

**2.7** The guide balloon must stay attached to a form field in a single-page app that re-renders its DOM every few hundred milliseconds, sometimes replacing the field element itself. Design the mechanisms: how to find the field again after a re-render, when to observe the DOM and when to measure, how to avoid freezing the page, how to clean up on navigation, and what you would add to hide the balloon when the field scrolls out of view. Name one thing that would go wrong with a naive implementation.

### Codebase task

**2.8 — Fix the timer map.** `apps/extension/src/background.ts:123–128` keeps one entry per tab in the `timers` map and never deletes it. (a) Change `onNavigated` so the entry is deleted when its timer fires. (b) Delete the entry when the tab is removed (the existing `chrome.tabs.onRemoved` listener at `background.ts:130`). (c) Prove it: because `background.ts` depends on `chrome` globals, move the timer bookkeeping into a small exported helper in its own file (for example `apps/extension/src/nav-timers.ts`), write a Vitest unit test in `apps/extension/test/` that uses fake timers, and run `pnpm test`. Record the change in `docs/DEV_NOTES.md`. Do not commit unless you are asked to.

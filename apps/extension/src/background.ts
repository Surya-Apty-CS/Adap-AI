/**
 * Background service worker: owns the guide session per tab, talks to the answer server,
 * and re-plans after every navigation so guidance continues from wherever the user goes.
 * Session state lives in chrome.storage.session (MV3 service workers are stopped when idle).
 */
import type { Answer, AppContent, Workflow, WorkflowStep } from "@adap/shared";
import { toUrlTemplate } from "@adap/shared/url-template"; // not the index: that pulls in zod
import type { FromBackground, GuideSession, ToBackground, ToContent } from "./messages.js";

const DEFAULT_SERVER = "http://localhost:4500";
const key = (tabId: number) => `guide:${tabId}`;

async function serverUrl(): Promise<string> {
  const { serverUrl } = await chrome.storage.local.get("serverUrl");
  return (serverUrl as string | undefined) || DEFAULT_SERVER;
}

async function api<T>(path: string, body: unknown): Promise<T> {
  // The tenant API key identifies the customer to the answer server (not an AI or app credential).
  const { apiKey } = await chrome.storage.local.get("apiKey");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (apiKey) headers.authorization = `Bearer ${apiKey as string}`;
  const res = await fetch(`${await serverUrl()}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Server error ${res.status}`);
  return (await res.json()) as T;
}

const getSession = async (tabId: number) => ((await chrome.storage.session.get(key(tabId)))[key(tabId)] as GuideSession | undefined) ?? null;
async function saveSession(s: GuideSession): Promise<void> {
  await chrome.storage.session.set({ [key(s.tabId)]: s });
  void chrome.runtime.sendMessage({ type: "guide:update", session: s, tabId: s.tabId } satisfies FromBackground).catch(() => {});
}
async function clearSession(tabId: number): Promise<void> {
  await chrome.storage.session.remove(key(tabId));
  void chrome.runtime.sendMessage({ type: "guide:update", session: null, tabId } satisfies FromBackground).catch(() => {});
}

/** Content scripts may not be ready right after a navigation: retry a few times. */
async function toTab(tabId: number, msg: ToContent): Promise<void> {
  for (let i = 0; i < 8; i++) {
    try { await chrome.tabs.sendMessage(tabId, msg); return; } catch { await new Promise((r) => setTimeout(r, 300)); }
  }
}

const templateOfUrl = (url: string | undefined) => { try { return url ? toUrlTemplate(url).template : null; } catch { return null; } };
const current = (s: GuideSession): WorkflowStep | undefined => s.workflow.steps[s.index];

async function show(tabId: number): Promise<void> {
  const s = await getSession(tabId);
  if (!s || s.status !== "running") return;
  const step = current(s);
  if (s.workflow.complete || !step) {
    s.status = "complete";
    s.message = `Done: ${s.title}.`;
    await saveSession(s);
    await toTab(tabId, { type: "guide:hide" });
    if (s.showLabel) await toTab(tabId, { type: "docs:show", anchorLabel: s.showLabel }); // arrived: highlight the field
    return;
  }
  await saveSession(s);
  if (step.kind === "goto") { await toTab(tabId, { type: "guide:hide" }); return; } // the side panel shows "Take me there"
  await toTab(tabId, { type: "guide:show", step, index: s.index, total: s.workflow.steps.length, title: s.title });
}

async function start(tabId: number, processId: string, showLabel?: string): Promise<GuideSession> {
  const tab = await chrome.tabs.get(tabId);
  const workflow = await api<Workflow>("/api/plan", { processId, pageUrl: tab.url, completedStepIds: [] });
  const process = workflow.steps.filter((x) => x.source === "process");
  const last = process.at(-1);
  const s: GuideSession = {
    tabId, processId, title: workflow.title, workflow, index: 0, completed: [], status: "running", ...(showLabel ? { showLabel } : {}),
    lastTemplate: templateOfUrl(tab.url),
    ...(last ? { finalStep: { id: last.id, pageTemplate: last.pageTemplate, ...(last.completion.urlTemplate ? { urlTemplate: last.completion.urlTemplate } : {}) } } : {}),
  };
  await saveSession(s);
  await show(tabId);
  return s;
}

async function replan(tabId: number): Promise<void> {
  const s = await getSession(tabId);
  if (!s || s.status !== "running") return;
  const tab = await chrome.tabs.get(tabId);
  const now = templateOfUrl(tab.url);
  // The final step navigates (e.g. Save → record page): landing there from the step's page means done.
  if (s.finalStep?.urlTemplate && s.lastTemplate === s.finalStep.pageTemplate && now === s.finalStep.urlTemplate && s.completed.length) {
    if (!s.completed.includes(s.finalStep.id)) s.completed.push(s.finalStep.id);
  }
  s.lastTemplate = now;
  try {
    s.workflow = await api<Workflow>("/api/plan", { processId: s.processId, pageUrl: tab.url, completedStepIds: s.completed, appId: s.workflow.appId });
    s.index = 0;
    delete s.message;
  } catch (e) {
    s.message = `Couldn't re-plan: ${(e as Error).message}`;
  }
  await saveSession(s);
  await show(tabId);
}

async function stepDone(tabId: number, stepId: string): Promise<void> {
  const s = await getSession(tabId);
  if (!s || s.status !== "running") return;
  const step = current(s);
  if (!step || step.id !== stepId) return; // stale message from an older balloon
  if (!s.completed.includes(stepId)) s.completed.push(stepId);
  delete s.message;
  if (step.completion.kind === "url") {
    // Wait for the navigation to finish; the navigation listener re-plans. Fallback if nothing happens.
    await saveSession(s);
    setTimeout(() => void (async () => {
      const again = await getSession(tabId);
      if (again && again.status === "running" && current(again)?.id === stepId) { again.index++; await saveSession(again); await show(tabId); }
    })(), 4000);
    return;
  }
  s.index++;
  await saveSession(s);
  await show(tabId);
}

// ------------------------------------------------------------------ navigation → re-plan (debounced)
const timers = new Map<number, ReturnType<typeof setTimeout>>();
function onNavigated(details: { tabId: number; frameId: number }): void {
  if (details.frameId !== 0) return;
  clearTimeout(timers.get(details.tabId));
  timers.set(details.tabId, setTimeout(() => void replan(details.tabId), 500));
}
chrome.webNavigation.onCompleted.addListener(onNavigated);
chrome.webNavigation.onHistoryStateUpdated.addListener(onNavigated); // SPA routes (Salesforce Lightning)
chrome.tabs.onRemoved.addListener((tabId) => void chrome.storage.session.remove(key(tabId)));

// ------------------------------------------------------------------ document-sourced content (cached per origin)
const contentCache = new Map<string, { at: number; content: AppContent | null }>();
async function contentFor(pageUrl: string | undefined): Promise<AppContent | null> {
  if (!pageUrl?.startsWith("http")) return null;
  const origin = new URL(pageUrl).origin;
  const hit = contentCache.get(origin);
  if (hit && Date.now() - hit.at < 60_000) return hit.content;
  const content = await api<AppContent | null>("/api/content", { pageUrl }).catch(() => null);
  contentCache.set(origin, { at: Date.now(), content });
  return content;
}

// ------------------------------------------------------------------ direct navigation to a field
type Navigate = NonNullable<Answer["navigate"]>;
const pointKey = (tabId: number) => `point:${tabId}`;

function pointMessage(n: Navigate): Extract<ToContent, { type: "docs:point" }> {
  const path = n.path.length ? `**Path${n.fromTitle ? ` from ${n.fromTitle}` : ""}:** ${[...(n.fromTitle ? [n.fromTitle] : []), ...n.path].join(" → ")}` : "";
  if (!n.url) return { type: "docs:point", label: null, title: "Pick a record", lines: [n.note ?? "", path].filter(Boolean) };
  return {
    type: "docs:point", label: n.pageOnly ? null : n.label, title: `You're on ${n.targetTitle}`,
    lines: [n.message ?? (n.pageOnly ? "" : `Here is **${n.label}**.`), path, n.alsoOn.length ? `Also on: ${n.alsoOn.join(", ")}.` : ""].filter(Boolean),
    ...(n.tipId ? { tipId: n.tipId } : {}),
    ...(n.element ? { element: { selectors: n.element.selectors } } : {}),
  };
}

type PointMsg = Extract<ToContent, { type: "docs:point" }>;
/** A highlight waiting for its page to load: delivered only once the tab is at `expect` (origin + path), so a redirect hop doesn't use it up. */
interface PendingPoint { msg: PointMsg; expect: string; expires: number }
/**
 * After a record page needed a record ("open one from this list"): the question to ask again once the
 * user opens a record, so the field is highlighted without asking twice.
 */
interface FollowUp { question: string; label: string; listPath: string; expires: number }
const followKey = (tabId: number) => `follow:${tabId}`;
const POINT_TTL = 90_000, FOLLOW_TTL = 10 * 60_000;
const pathKey = (u?: string) => { try { const x = new URL(u ?? ""); return x.origin + (x.pathname.replace(/\/+$/, "") || "/"); } catch { return ""; } };

/** One message to one frame; the top frame is retried while its content script starts up. */
async function toFrame<T>(tabId: number, msg: ToContent, frameId: number): Promise<T | undefined> {
  for (let i = 0; i < (frameId === 0 ? 8 : 1); i++) {
    try { return (await chrome.tabs.sendMessage(tabId, msg, { frameId })) as T; } catch { if (frameId === 0) await new Promise((r) => setTimeout(r, 300)); }
  }
  return undefined;
}

/**
 * Highlight in whichever frame has the field. Every frame looks (quietly); only when none finds it
 * does the top frame show the "couldn't find it" note, so an iframe's highlight is never contradicted.
 */
async function deliverPoint(tabId: number, msg: PointMsg): Promise<void> {
  if (!msg.label) { await toFrame(tabId, msg, 0); return; } // nothing to find: the note is for the top frame
  const frames = (await chrome.webNavigation.getAllFrames({ tabId }).catch(() => null)) ?? [{ frameId: 0 }];
  const found = await Promise.all(frames.map((f) => toFrame<{ found?: boolean }>(tabId, { ...msg, phase: "find" }, f.frameId)));
  if (!found.some((r) => r?.found)) await toFrame(tabId, { ...msg, phase: "missing" }, 0);
}

/** Open the field's page in the same tab (or stay, if already there) and highlight it once loaded. */
async function goToField(tabId: number, n: Navigate, question?: string): Promise<void> {
  const target = n.url ?? n.fallbackUrl;
  const tab = await chrome.tabs.get(tabId);
  await chrome.storage.session.remove([pointKey(tabId), followKey(tabId)]); // a new request replaces any earlier one
  // Record page without a record: remember the question; when the user opens a record, ask again and go.
  if (!n.url && question && target) {
    await chrome.storage.session.set({ [followKey(tabId)]: { question, label: n.label, listPath: pathKey(target), expires: Date.now() + FOLLOW_TTL } satisfies FollowUp });
  }
  // Already there: same URL, or same path when the target needs no query (don't reload away the user's filters).
  const there = !!target && (tab.url?.split("#")[0] === target.split("#")[0] || (pathKey(tab.url) === pathKey(target) && !new URL(target).search));
  if (!target || there) {
    await deliverPoint(tabId, pointMessage(n));
    return;
  }
  await chrome.storage.session.set({ [pointKey(tabId)]: { msg: pointMessage(n), expect: pathKey(target), expires: Date.now() + POINT_TTL } satisfies PendingPoint });
  await chrome.tabs.update(tabId, { url: target });
}

/** Every top-frame navigation (full load or SPA route): deliver a waiting highlight, or follow up a record pick. */
async function onPointNavigation(tabId: number): Promise<void> {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab?.url) return;
  const pk = pointKey(tabId), fk = followKey(tabId);
  const got = await chrome.storage.session.get([pk, fk]);
  const pending = got[pk] as PendingPoint | undefined;
  if (pending) {
    if (Date.now() > pending.expires) await chrome.storage.session.remove(pk);
    else if (pathKey(tab.url) === pending.expect) { await chrome.storage.session.remove(pk); await deliverPoint(tabId, pending.msg); }
    return; // still on the way (redirect, login): wait for the next navigation
  }
  const follow = got[fk] as FollowUp | undefined;
  if (!follow) return;
  if (Date.now() > follow.expires) { await chrome.storage.session.remove(fk); return; }
  if (pathKey(tab.url) === follow.listPath) return; // still on the list
  const a = await api<Answer>("/api/ask", { question: follow.question, pageUrl: tab.url }).catch(() => null);
  const n = a?.navigate;
  if (n?.url && n.label === follow.label) { await chrome.storage.session.remove(fk); await goToField(tabId, n); }
}
const pointTimers = new Map<number, ReturnType<typeof setTimeout>>();
function onTopNavigation(d: { tabId: number; frameId: number }): void {
  if (d.frameId !== 0) return;
  clearTimeout(pointTimers.get(d.tabId)); // SPA routes fire several events: act once things settle
  pointTimers.set(d.tabId, setTimeout(() => void onPointNavigation(d.tabId).catch(() => {}), 400));
}
chrome.webNavigation.onCompleted.addListener(onTopNavigation);
chrome.webNavigation.onHistoryStateUpdated.addListener(onTopNavigation);
chrome.tabs.onRemoved.addListener((tabId) => void chrome.storage.session.remove([pointKey(tabId), followKey(tabId)]));

// ------------------------------------------------------------------ messages
chrome.runtime.onMessage.addListener((msg: ToBackground, sender, sendResponse) => {
  const tabId = ("tabId" in msg && msg.tabId) || sender.tab?.id;
  void (async () => {
    try {
      switch (msg.type) {
        case "ask": {
          const tab = await chrome.tabs.get(msg.tabId);
          return sendResponse({ ok: true, answer: await api<Answer>("/api/ask", { question: msg.question, pageUrl: tab.url }) });
        }
        case "guide:start": return sendResponse({ ok: true, session: await start(msg.tabId, msg.processId, msg.showLabel) });
        case "guide:state": return sendResponse({ ok: true, session: await getSession(msg.tabId) });
        case "guide:stop":
          if (tabId) { await toTab(tabId, { type: "guide:hide" }); await clearSession(tabId); }
          return sendResponse({ ok: true });
        case "guide:goto": {
          const s = await getSession(msg.tabId);
          const step = s && current(s);
          if (step?.kind === "goto" && step.url) await chrome.tabs.update(msg.tabId, { url: step.url });
          return sendResponse({ ok: true });
        }
        case "guide:skip":
        case "guide:step-done":
          if (tabId) await stepDone(tabId, msg.stepId);
          return sendResponse({ ok: true });
        case "content:get":
          return sendResponse(await contentFor(sender.tab?.url));
        case "content:for-tab":
          return sendResponse(await contentFor((await chrome.tabs.get(msg.tabId)).url));
        case "docs:show":
        case "docs:tip": {
          // Ask every frame; only the frame that finds the field answers.
          const found = await chrome.tabs.sendMessage(msg.tabId, msg.type === "docs:show" ? { type: "docs:show", anchorLabel: msg.anchorLabel } : { type: "docs:tip", tipId: msg.tipId }).catch(() => undefined);
          return sendResponse({ ok: true, found: !!(found as { found?: boolean } | undefined)?.found });
        }
        case "nav:go":
          await goToField(msg.tabId, msg.navigate, msg.question);
          return sendResponse({ ok: true });
        case "guide:replan":
          await replan(msg.tabId);
          return sendResponse({ ok: true });
        case "guide:relabel": {
          const s = tabId ? await getSession(tabId) : null;
          const st = s?.workflow.steps.find((x) => x.id === msg.stepId);
          if (s && st && st.instruction !== msg.instruction) { st.instruction = msg.instruction; await saveSession(s); }
          return sendResponse({ ok: true });
        }
        case "guide:not-found": {
          const s = tabId ? await getSession(tabId) : null;
          if (s && current(s)?.id === msg.stepId) {
            s.message = `I can't find "${current(s)!.instruction.replace(/\*\*/g, "")}" on this page. Do it yourself and press Done, skip it, or re-plan.`;
            await saveSession(s);
          }
          return sendResponse({ ok: true });
        }
      }
    } catch (e) {
      sendResponse({ ok: false, error: (e as Error).message });
    }
  })();
  return true; // async response
});

// Open the side panel when the toolbar icon is clicked.
void chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {});

// Test hook (used by the Playwright e2e test through the service worker).
(globalThis as unknown as { __adapTest: unknown }).__adapTest = {
  start,
  startToPage: (tabId: number, template: string, label: string) => start(tabId, `page:${template}`, label),
  session: getSession,
  ask: async (tabId: number, question: string) => api<Answer>("/api/ask", { question, pageUrl: (await chrome.tabs.get(tabId)).url }),
  goToField: (tabId: number, n: Navigate, question?: string) => goToField(tabId, n, question),
  showMe: async (tabId: number, anchorLabel: string) => !!((await chrome.tabs.sendMessage(tabId, { type: "docs:show", anchorLabel }).catch(() => undefined)) as { found?: boolean } | undefined)?.found,
};

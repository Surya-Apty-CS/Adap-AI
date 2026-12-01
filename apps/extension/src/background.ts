/**
 * Background service worker: owns the guide session per tab, talks to the answer server,
 * and re-plans after every navigation so guidance continues from wherever the user goes.
 * Session state lives in chrome.storage.session (MV3 service workers are stopped when idle).
 */
import type { Answer, AppContent, HealDecision, HealRequest, PageSnapshot, StepEvent, Workflow, WorkflowStep } from "@adap/shared";
import { hashRoute, toUrlTemplate } from "@adap/shared/url-template"; // not the index: that pulls in zod
import type { FromBackground, GuideSession, PageUi, ToBackground, ToContent } from "./messages.js";
import { NOT_ALLOWED, panelRequestAllowed, startSiteGate } from "./site-gate.js";
/** "a receipt" / "an opportunity". */
const an = (w: string) => `${/^[aeiou]/i.test(w) ? "an" : "a"} ${w}`;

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
  // Step scores: each step counts as shown once per guide (re-plans and re-renders show it again).
  if (step.source === "process" && !s.shownIds?.includes(step.id)) {
    s.shownIds = [...(s.shownIds ?? []), step.id].slice(-200);
    queueEvent(tabId, s, { stepId: step.id, kind: "shown" });
  }
  await saveSession(s);
  if (step.kind === "goto") { await toTab(tabId, { type: "guide:hide" }); return; } // the side panel shows "Take me there"
  // The plan knows which page the tab is on (with the app's URL rules): a step of another page isn't searched for here.
  const here = s.workflow.fromTemplate;
  const elsewhere = !!here && !!step.pageTemplate && step.pageTemplate !== "*" && step.pageTemplate !== here;
  await toTab(tabId, { type: "guide:show", step, index: s.index, total: s.workflow.steps.length, title: s.title, ...(elsewhere ? { elsewhere } : {}) });
}

// ------------------------------------------------------------------ learning: step events and self-healing
/** Step events wait here briefly and go to the server in batches (per tab: the page decides the app). */
const eventQueue = new Map<number, { pageUrl: string; appId?: string; events: StepEvent[] }>();
let flushTimer: ReturnType<typeof setTimeout> | undefined;
/** Reported once per step per guide (re-plans and re-renders show a step again). */
const ONCE = new Set<StepEvent["kind"]>(["found", "healed", "not-found"]);
/**
 * Queue a step event. Found / healed / not-found count once per step per guide, and not-found not at all once the
 * step was found. Mutates the session's record of what was reported: the caller saves the session.
 */
function queueEvent(tabId: number, s: GuideSession, e: Omit<StepEvent, "processId">): void {
  // Navigation steps aren't scored. A step no longer in the plan (a re-plan after it was done) still counts.
  if (s.workflow.steps.some((x) => x.id === e.stepId && x.source !== "process")) return;
  if (ONCE.has(e.kind)) {
    const done = s.reported ?? [];
    const was = (k: string) => done.includes(`${e.stepId}:${k}`);
    if (was(e.kind) || (e.kind === "not-found" && (was("found") || was("healed")))) return;
    s.reported = [...done, `${e.stepId}:${e.kind}`].slice(-400);
  }
  const q = eventQueue.get(tabId) ?? { pageUrl: "", ...(s.workflow.appId ? { appId: s.workflow.appId } : {}), events: [] };
  q.events.push({ ...e, processId: s.processId });
  eventQueue.set(tabId, q);
  clearTimeout(flushTimer);
  flushTimer = setTimeout(() => void flushEvents(), q.events.length >= 20 ? 0 : 1500);
}
async function flushEvents(): Promise<void> {
  const batches = [...eventQueue.entries()];
  eventQueue.clear();
  for (const [tabId, q] of batches) {
    const url = q.pageUrl || (await chrome.tabs.get(tabId).catch(() => null))?.url;
    if (!url) continue;
    for (let i = 0; i < q.events.length; i += 50) {
      await api("/api/steps/events", { pageUrl: url, ...(q.appId ? { appId: q.appId } : {}), events: q.events.slice(i, i + 50) }).catch(() => {}); // best effort
    }
  }
}

/** The page found no element for the current step: ask the server which of the page's look-alikes it is now. */
async function healAsk(tabId: number, pageUrl: string, msg: Extract<ToBackground, { type: "heal:ask" }>): Promise<HealDecision | null> {
  const s = await getSession(tabId);
  const step = s && current(s);
  if (!s || !step || step.id !== msg.stepId || step.source !== "process") return null;
  // Another frame already found the step's element (a step described only by its label, inside a frame): no heal.
  if (s.reported?.includes(`${step.id}:found`)) return null;
  // Asked before for the same elements (the step was shown again): the same answer, without asking the server again.
  const keys = msg.candidates.map((c) => c.key).sort().join("\n");
  const cached = s.healCache?.[step.id];
  if (cached && cached.keys === keys) return cached.decision;
  const plain = (t: string | undefined) => t?.replace(/\*\*/g, "").slice(0, 500);
  const prev = s.workflow.steps[s.index - 1], next = s.workflow.steps[s.index + 1];
  const req: HealRequest = {
    ...(s.workflow.appId ? { appId: s.workflow.appId } : {}), pageUrl, pageTitle: msg.pageTitle,
    processId: s.processId, processTitle: s.title, stepIndex: s.index, totalSteps: s.workflow.steps.length,
    ...(prev ? { previous: plain(prev.instruction)! } : {}), ...(next ? { next: plain(next.instruction)! } : {}),
    step: {
      id: step.id, instruction: plain(step.instruction)!, ...(step.detail ? { detail: plain(step.detail)! } : {}), ...(step.action ? { action: step.action } : {}),
      pageTemplate: step.pageTemplate, ...(step.element ? { role: step.element.role, name: step.element.name } : step.target?.role ? { role: step.target.role } : {}),
      ...(step.target ? { label: step.target.label } : {}), completion: step.completion.kind, selectors: (step.element?.selectors ?? []).slice(0, 20),
    },
    candidates: msg.candidates.slice(0, 15),
  };
  const decision = await api<HealDecision>("/api/heal", req).catch(() => null);
  if (decision) {
    const again = await getSession(tabId);
    if (again) { again.healCache = { ...Object.fromEntries(Object.entries(again.healCache ?? {}).slice(-30)), [step.id]: { keys, decision } }; await saveSession(again); }
  }
  return decision;
}

/** The process steps on the page the plan starts from (or on any page). */
const onPage = (wf: Workflow) => (st: WorkflowStep) => st.source === "process" && (st.pageTemplate === "*" || st.pageTemplate === wf.fromTemplate);
/** Process steps of `full` that `resumed` starts after: done (a re-plan doesn't bring them back). */
const passedOver = (full: Workflow, resumed: Workflow) => {
  const kept = new Set(resumed.steps.map((x) => x.id));
  return full.steps.filter((x) => x.source === "process" && !kept.has(x.id)).map((x) => x.id);
};
const finalStepOf = (wf: Workflow): Pick<GuideSession, "finalStep"> => {
  const last = wf.steps.filter((x) => x.source === "process").at(-1);
  return last ? { finalStep: { id: last.id, pageTemplate: last.pageTemplate, ...(last.completion.urlTemplate ? { urlTemplate: last.completion.urlTemplate } : {}) } } : {};
};

async function start(tabId: number, processId: string, showLabel?: string): Promise<GuideSession> {
  const tab = await chrome.tabs.get(tabId);
  let workflow = await api<Workflow>("/api/plan", { processId, pageUrl: tab.url, completedStepIds: [] });
  // The user may be partway through on this page (the form or menu is open, fields filled in): ask the page
  // what it shows and let the planner start there. The planner decides, so the panel and the balloons agree.
  const here = workflow.fromTemplate && workflow.steps[0] && onPage(workflow)(workflow.steps[0]) ? workflow.steps.filter(onPage(workflow)) : [];
  let passed: string[] = [];
  let choosing: PageUi | undefined;
  let choices: Workflow["resumeChoices"];
  if (here.length > 1) {
    const ui = await toFrame<PageUi | null>(tabId, { type: "page:ui-state", steps: here }, 0);
    if (ui && (ui.windows.length || ui.shown.length)) {
      const resumed = await api<Workflow>("/api/plan", { processId, pageUrl: tab.url, completedStepIds: [], appId: workflow.appId, ui }).catch(() => null);
      if (resumed?.resumeChoices?.length) { choosing = ui; choices = resumed.resumeChoices; }
      else if (resumed && resumed.steps.length < workflow.steps.length) { passed = passedOver(workflow, resumed); workflow = resumed; }
    }
  }
  const s: GuideSession = {
    // Steps passed over because what they open is already open count as done: a re-plan doesn't bring them back.
    tabId, processId, title: workflow.title, workflow, index: 0, completed: passed, status: "running", ...(showLabel ? { showLabel } : {}),
    lastTemplate: templateOfUrl(tab.url), ...finalStepOf(workflow),
  };
  if (choosing && choices) {
    // An open window may be where the user is, but its name matches loosely: ask on the page, start once they pick.
    s.choosing = choosing;
    s.message = "Choose where to start in the balloon on the page.";
    await saveSession(s);
    await toTab(tabId, { type: "guide:choose-start", title: workflow.title, choices });
    return s;
  }
  await saveSession(s);
  await begin(tabId, s);
  return s;
}

/** The user picked where to start (a step in an open window, or the beginning). */
async function startAt(tabId: number, stepId: string | null): Promise<void> {
  const s = await getSession(tabId);
  if (!s?.choosing || s.status !== "running") return;
  if (stepId) {
    const tab = await chrome.tabs.get(tabId);
    const resumed = await api<Workflow>("/api/plan", { processId: s.processId, pageUrl: tab.url, completedStepIds: [], appId: s.workflow.appId, ui: { ...s.choosing, startAt: stepId } }).catch(() => null);
    if (resumed && resumed.steps.length < s.workflow.steps.length) {
      s.completed = passedOver(s.workflow, resumed);
      s.workflow = resumed;
      s.index = 0;
      Object.assign(s, finalStepOf(resumed));
    }
  }
  delete s.choosing;
  delete s.message;
  await saveSession(s);
  await begin(tabId, s);
}

/** Close what hides the first step (keeping the user's form), then show it. */
async function begin(tabId: number, s: GuideSession): Promise<void> {
  const workflow = s.workflow;
  // A modal or pop-up left open would cover the balloon: close it first (not one the guide's steps are in, nor one
  // with unsaved input). The content script answers once it's done.
  const cleared = await toFrame<{ keptUnsaved?: number; left?: number } | null>(tabId, { type: "page:clear-popups", ...(workflow.steps[0] ? { step: workflow.steps[0] } : {}), steps: workflow.steps.filter(onPage(workflow)) }, 0);
  if (cleared?.keptUnsaved) { s.message = "A window with unsaved changes is open. Save or close it, then continue with the guide."; await saveSession(s); }
  await show(tabId);
}

async function replan(tabId: number): Promise<void> {
  const s = await getSession(tabId);
  if (!s || s.status !== "running") return;
  delete s.choosing; // the user moved on without picking where to start: the plan from here decides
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
chrome.webNavigation.onHistoryStateUpdated.addListener(onNavigated); // SPA routes (history API)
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

/**
 * "Take me to X": no "you're on … / here is … / path" balloon (owner's decision, 2026-12-01). A page just opens
 * (null: nothing to show). A field is pointed at, the balloon named after it, carrying only what helps act on it:
 * an instruction ("To create an invoice, click New."), its tip and its workflows.
 */
function pointMessage(n: Navigate): Extract<ToContent, { type: "docs:point" }> | null {
  if (n.pageOnly) return null;
  if (!n.url) return { type: "docs:point", label: null, title: n.record ? `Pick ${an(n.record.object)}` : "Pick a record", lines: [n.note ?? ""].filter(Boolean) };
  return {
    type: "docs:point", label: n.label, title: n.label,
    lines: n.message ? [n.message] : [],
    ...(n.tipId ? { tipId: n.tipId } : {}),
    ...(n.element ? { element: { selectors: n.element.selectors } } : {}),
    ...(n.related?.length ? { related: n.related } : {}),
    ...(n.reveal ? { reveal: revealOf(n)! } : {}),
  };
}

type PointMsg = Extract<ToContent, { type: "docs:point" }>;
type FindRecordMsg = Extract<ToContent, { type: "docs:find-record" }>;
type NavRequest = Extract<ToBackground, { type: "nav:go" | "nav:record" }>;
/** Something to do once the tab reaches `expect` (origin + path): highlight a field, or find a record in a list. A redirect hop doesn't use it up. */
interface PendingPoint { msg: PointMsg | FindRecordMsg; expect: string; expires: number }
/**
 * After the user was sent to a list to choose a record: what to do once they open one. Ask the question again
 * (the record now fills the field's page URL); if the record's page was never discovered, highlight the field
 * by its label on whatever record page opened.
 */
interface FollowUp { question: string; label: string; object: string; listPath: string; reveal?: PointMsg["reveal"]; expires: number }
const followKey = (tabId: number) => `follow:${tabId}`;
const POINT_TTL = 90_000, FOLLOW_TTL = 10 * 60_000;
/** Where a tab is, for "have we arrived?": origin + path (+ hash route in hash-routed apps). Query and anchors ignored. */
const pathKey = (u?: string) => {
  try { const x = new URL(u ?? ""); const h = hashRoute(x.hash); return x.origin + (x.pathname.replace(/\/+$/, "") || "/") + (h ? "#" + h.replace(/(.)\/$/, "$1") : ""); } catch { return ""; }
};
const revealOf = (n: Navigate): PointMsg["reveal"] =>
  n.reveal ? { label: n.reveal.label, role: n.reveal.role, ...(n.reveal.element ? { element: { selectors: n.reveal.element.selectors } } : {}) } : undefined;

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

async function deliver(tabId: number, msg: PointMsg | FindRecordMsg): Promise<void> {
  if (msg.type === "docs:point") await deliverPoint(tabId, msg);
  else await toFrame(tabId, msg, 0);
}

/**
 * Before taking the user away from the page: if they typed something there that isn't saved, ask first
 * (a balloon in the page). "Leave" comes back as nav:confirmed and the request is repeated without asking.
 */
async function leaveOk(tabId: number, request: NavRequest): Promise<boolean> {
  if (request.confirmed) return true;
  const r = await toFrame<{ dirty?: boolean; fields?: string[] }>(tabId, { type: "page:dirty?" }, 0);
  if (!r?.dirty) return true;
  await toFrame(tabId, { type: "nav:confirm-leave", fields: r.fields ?? [], request }, 0);
  return false;
}

/**
 * Open `url` in the same tab (asking first about unsaved input) and do `msg` there once loaded, or now when the
 * tab is already there; null: just open it.
 */
async function goAndDo(tabId: number, url: string, msg: PointMsg | FindRecordMsg | null, request: NavRequest): Promise<void> {
  const tab = await chrome.tabs.get(tabId);
  // Already there: same URL, or same path when the target needs no query (don't reload away the user's filters).
  const there = tab.url?.split("#")[0] === url.split("#")[0] || (pathKey(tab.url) === pathKey(url) && !new URL(url).search && !url.includes("#/"));
  if (there) { if (msg) await deliver(tabId, msg); return; }
  if (!(await leaveOk(tabId, request))) return;
  if (msg) await chrome.storage.session.set({ [pointKey(tabId)]: { msg, expect: pathKey(url), expires: Date.now() + POINT_TTL } satisfies PendingPoint });
  await chrome.tabs.update(tabId, { url });
}

/** Open the field's page in the same tab (or stay, if already there) and highlight it once loaded. */
async function goToField(tabId: number, n: Navigate, question?: string, confirmed = false): Promise<void> {
  if (n.record && !n.url && question) { await goToRecord(tabId, n, question, undefined, confirmed); return; }
  const target = n.url ?? n.fallbackUrl;
  await chrome.storage.session.remove([pointKey(tabId), followKey(tabId)]); // a new request replaces any earlier one
  const msg = pointMessage(n);
  if (!target) { if (msg) await deliverPoint(tabId, msg); return; }
  await goAndDo(tabId, target, msg, { type: "nav:go", tabId, navigate: n, ...(question ? { question } : {}), confirmed });
}

/**
 * A field on a record the user isn't on: open the record list, then either find the record they named
 * (in the list, else with the list's search box) and open it, or let them pick one. Once a record opens,
 * the follow-up highlights the field there.
 */
async function goToRecord(tabId: number, n: Navigate, question: string, name: string | undefined, confirmed = false): Promise<void> {
  const rec = n.record!;
  await chrome.storage.session.remove([pointKey(tabId), followKey(tabId)]);
  await chrome.storage.session.set({ [followKey(tabId)]: {
    question, label: n.label, object: rec.object, listPath: pathKey(rec.listUrl), expires: Date.now() + FOLLOW_TTL,
    ...(n.reveal ? { reveal: revealOf(n)! } : {}),
  } satisfies FollowUp });
  const msg: PointMsg | FindRecordMsg = name
    ? { type: "docs:find-record", name, object: rec.object, label: n.label }
    : { type: "docs:point", label: null, title: `Pick ${an(rec.object)}`, lines: [`Open the ${rec.object} you want from this list. I'll highlight **${n.label}** there.`] };
  await goAndDo(tabId, rec.listUrl, msg, { type: "nav:record", tabId, navigate: n, question, ...(name ? { name } : {}), confirmed });
}

/** Every top-frame navigation (full load or SPA route): deliver a waiting action, or follow up a record pick. */
async function onPointNavigation(tabId: number): Promise<void> {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab?.url) return;
  const pk = pointKey(tabId), fk = followKey(tabId);
  const got = await chrome.storage.session.get([pk, fk]);
  const pending = got[pk] as PendingPoint | undefined;
  if (pending) {
    if (Date.now() > pending.expires) await chrome.storage.session.remove(pk);
    else if (pathKey(tab.url) === pending.expect) { await chrome.storage.session.remove(pk); await deliver(tabId, pending.msg); }
    return; // still on the way (redirect, login): wait for the next navigation
  }
  const follow = got[fk] as FollowUp | undefined;
  if (!follow) return;
  if (Date.now() > follow.expires) { await chrome.storage.session.remove(fk); return; }
  if (pathKey(tab.url) === follow.listPath) return; // still on the list
  const a = await api<Answer>("/api/ask", { question: follow.question, pageUrl: tab.url }).catch(() => null);
  const n = a?.navigate;
  if (n?.url && n.label === follow.label) { await chrome.storage.session.remove(fk); await goToField(tabId, n, undefined, true); return; }
  // The record's page was never discovered (only its list and "New" form were): if this looks like a record
  // opened from that list (under the list's path, or an ID in the address), find the field by its label here.
  const looksLikeRecord = pathKey(tab.url).startsWith(follow.listPath + "/") || toUrlTemplate(tab.url).template.includes("{");
  if (!looksLikeRecord) return; // the user went elsewhere: keep waiting until it expires
  await chrome.storage.session.remove(fk);
  await deliverPoint(tabId, {
    type: "docs:point", label: follow.label, title: follow.label, lines: [],
    ...(follow.reveal ? { reveal: follow.reveal } : {}),
  });
}
const pointTimers = new Map<number, ReturnType<typeof setTimeout>>();
function onTopNavigation(d: { tabId: number; frameId: number }): void {
  if (d.frameId !== 0) return;
  clearTimeout(pointTimers.get(d.tabId)); // SPA routes fire several events: act once things settle
  pointTimers.set(d.tabId, setTimeout(() => void onPointNavigation(d.tabId).catch(() => {}), 400));
}
chrome.webNavigation.onCompleted.addListener(onTopNavigation);
chrome.webNavigation.onHistoryStateUpdated.addListener(onTopNavigation);
chrome.webNavigation.onReferenceFragmentUpdated.addListener(onTopNavigation); // hash-routed apps ("#/contacts/12")
chrome.tabs.onRemoved.addListener((tabId) => void chrome.storage.session.remove([pointKey(tabId), followKey(tabId)]));

// ------------------------------------------------------------------ messages
chrome.runtime.onMessage.addListener((msg: ToBackground, sender, sendResponse) => {
  const tabId = ("tabId" in msg && msg.tabId) || sender.tab?.id;
  void (async () => {
    try {
      // From the side panel about a tab outside the tenant's applications: refuse (the panel shouldn't be open there).
      if (!(await panelRequestAllowed(msg, sender, async (id) => (await chrome.tabs.get(id)).url)))
        return sendResponse({ ok: false, error: NOT_ALLOWED });
      switch (msg.type) {
        case "ask": {
          const tab = await chrome.tabs.get(msg.tabId);
          // What the page shows, for the AI agent (best effort: a page without the content script just sends none).
          const page = await Promise.race([toFrame<PageSnapshot | null>(msg.tabId, { type: "page:snapshot" }, 0), new Promise<null>((r) => setTimeout(() => r(null), 800))]);
          return sendResponse({ ok: true, answer: await api<Answer>("/api/ask", { question: msg.question, pageUrl: tab.url, ...(page ? { page } : {}), ...(msg.history?.length ? { history: msg.history } : {}) }) });
        }
        case "guide:start": return sendResponse({ ok: true, session: await start(msg.tabId, msg.processId, msg.showLabel) });
        case "guide:start-here":
          if (!tabId) return sendResponse({ ok: false, error: "No tab." });
          return sendResponse({ ok: true, session: await start(tabId, msg.processId) });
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
        case "guide:start-at":
          if (tabId) await startAt(tabId, msg.stepId);
          return sendResponse({ ok: true });
        case "guide:skip":
        case "guide:step-done":
          // A skip from the side panel (the page's balloon reports its own) counts for the step's scores.
          if (tabId && msg.type === "guide:skip" && !sender.tab) { const s = await getSession(tabId); if (s && current(s)?.id === msg.stepId) queueEvent(tabId, s, { stepId: msg.stepId, kind: "skipped" }); } // not a once-kind: nothing to save
          if (tabId) await stepDone(tabId, msg.stepId);
          return sendResponse({ ok: true });
        case "heal:ask":
          return sendResponse(tabId && sender.tab?.url ? await healAsk(tabId, sender.tab.url, msg) : null);
        case "heal:outcome": {
          const s = tabId ? await getSession(tabId) : null;
          if (s && sender.tab?.url) {
            await api("/api/heal/outcome", { ...msg.outcome, pageUrl: sender.tab.url, processId: s.processId, ...(s.workflow.appId ? { appId: s.workflow.appId } : {}) }).catch(() => {});
          }
          return sendResponse({ ok: true });
        }
        case "step:event": {
          const s = tabId ? await getSession(tabId) : null;
          if (s && tabId) {
            const before = s.reported?.length;
            queueEvent(tabId, s, msg.event);
            if (s.reported?.length !== before) {
              // Merge only what this handler changed into the latest session (a step may have completed meanwhile).
              const latest = await getSession(tabId);
              if (latest) { latest.reported = [...new Set([...(latest.reported ?? []), ...(s.reported ?? [])])].slice(-400); await saveSession(latest); }
            }
          }
          return sendResponse({ ok: true });
        }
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
          await goToField(msg.tabId, msg.navigate, msg.question, msg.confirmed);
          return sendResponse({ ok: true });
        case "nav:record":
          await goToRecord(msg.tabId, msg.navigate, msg.question, msg.name, msg.confirmed);
          return sendResponse({ ok: true });
        case "nav:confirmed": {
          // From the page's "unsaved changes" balloon: the user chose to leave.
          const r = { ...msg.request, tabId: tabId ?? msg.request.tabId, confirmed: true };
          if (r.type === "nav:go") await goToField(r.tabId, r.navigate, r.question, true);
          else await goToRecord(r.tabId, r.navigate, r.question, r.name, true);
          return sendResponse({ ok: true });
        }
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
            queueEvent(tabId!, s, { stepId: msg.stepId, kind: "not-found" });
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

// Open the side panel when the toolbar icon is clicked: only on the tenant's applications (elsewhere the button is off).
void chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {});
startSiteGate();

// Test hook (used by the Playwright e2e test through the service worker).
(globalThis as unknown as { __adapTest: unknown }).__adapTest = {
  start,
  startToPage: (tabId: number, template: string, label: string) => start(tabId, `page:${template}`, label),
  session: getSession,
  ask: async (tabId: number, question: string) => api<Answer>("/api/ask", { question, pageUrl: (await chrome.tabs.get(tabId)).url }),
  goToField: (tabId: number, n: Navigate, question?: string) => goToField(tabId, n, question),
  goToRecord: (tabId: number, n: Navigate, question: string, name?: string) => goToRecord(tabId, n, question, name),
  showMe: async (tabId: number, anchorLabel: string) => !!((await chrome.tabs.sendMessage(tabId, { type: "docs:show", anchorLabel }).catch(() => undefined)) as { found?: boolean } | undefined)?.found,
};

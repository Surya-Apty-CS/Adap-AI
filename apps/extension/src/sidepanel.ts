/** Side panel: the chat. Shows the three-part answer and, during a guide, live progress. */
import type { Answer, AppContent, AskTurn, Checklist, Navigate } from "@adap/shared";
import type { FromBackground, GuideSession, ToBackground } from "./messages.js";
import { autoGuide, Speaker, speakable, VoiceInput, voiceCommand, voiceSupported, type VoiceCommand } from "./voice.js";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const log = $("log"), guide = $("guide"), where = $("where"), checklistEl = $("checklist");
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const md = (s: string) => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
let tabId = -1;

const bg = <T>(m: ToBackground) => chrome.runtime.sendMessage(m) as Promise<T>;

async function refreshTab(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  tabId = tab.id;
  where.textContent = tab.title ? `On: ${tab.title}` : "Ask how to do something on this site.";
  const r = await bg<{ ok: boolean; session: GuideSession | null }>({ type: "guide:state", tabId });
  renderGuide(r?.session ?? null);
}

function bubble(cls: string, html: string): HTMLElement {
  const d = document.createElement("div");
  d.className = cls;
  d.innerHTML = html;
  log.append(d);
  log.scrollTop = log.scrollHeight;
  return d;
}

function renderAnswer(a: Answer): HTMLElement {
  const d = bubble("a", `
    <h4>About this</h4><p style="margin:0">${md(a.explanation.text)}</p>
    ${a.steps.length ? `<h4>${a.matched ? `Steps: ${esc(a.matched.title)}` : "Next"}</h4><ol>${a.steps.map((s) => `<li>${md(s)}</li>`).join("")}</ol>` : ""}
    <div class="chips">
      ${a.docItems.map((d) => d.kind === "checklist"
        ? `<button class="primary" data-checklist="${esc(d.id)}">Open checklist</button>`
        : d.kind === "tip" ? `<button class="primary" data-tip="${esc(d.id)}">Show me: ${esc(d.anchorLabel ?? d.title)}</button>`
        : d.anchorLabel ? `<button data-show="${esc(d.anchorLabel)}">Show me: ${esc(d.anchorLabel)}</button>` : "").join("")}
      ${a.canGuide && a.matched ? `<button class="primary" data-guide="${esc(a.matched.processId)}">Guide me</button>` : ""}
      ${a.alternatives.map((x) => `<button data-guide="${esc(x.processId)}">Guide me: ${esc(x.title)}</button>`).join("")}
    </div>
    <div class="muted" style="font-size:11px;margin-top:6px">${sourceNote(a)}</div>`);
  if (a.navigate) startNavigation(d, a.navigate, a.question);
  if (a.navigateChoices?.length) {
    // Several fields fit: one button each; the chosen one opens (or asks which record) like a direct answer.
    const chips = d.querySelector(".chips")!;
    chips.insertAdjacentHTML("afterbegin", a.navigateChoices.map((n, i) =>
      `<button data-choice="${i}">${esc(n.label)} <span class="muted">· ${esc(n.record ? n.record.object : n.targetTitle)}</span></button>`).join(""));
    chips.querySelectorAll<HTMLButtonElement>("[data-choice]").forEach((b) => b.addEventListener("click", () => {
      chips.querySelectorAll("[data-choice]").forEach((x) => x.remove());
      startNavigation(d, a.navigateChoices![Number(b.dataset.choice)]!, a.question);
    }));
  }
  d.querySelectorAll<HTMLButtonElement>("[data-checklist]").forEach((b) => b.addEventListener("click", () => void openChecklist(b.dataset.checklist!)));
  d.querySelectorAll<HTMLButtonElement>("[data-tip]").forEach((b) => b.addEventListener("click", () => void showMe({ type: "docs:tip", tabId, tipId: b.dataset.tip! }, b.textContent ?? "")));
  d.querySelectorAll<HTMLButtonElement>("[data-show]").forEach((b) => b.addEventListener("click", () => void showMe({ type: "docs:show", tabId, anchorLabel: b.dataset.show! }, b.dataset.show!)));
  guideButtons(d);
  return d;
}

/** "Guide me" buttons in an answer bubble (each wired once). */
function guideButtons(root: ParentNode): void {
  root.querySelectorAll<HTMLButtonElement>("[data-guide]:not([data-wired])").forEach((b) => {
    b.dataset.wired = "";
    b.addEventListener("click", () => void startGuide(b.dataset.guide!));
  });
}
async function startGuide(processId: string, tab = tabId): Promise<void> {
  const r = await bg<{ ok: boolean; error?: string; session?: GuideSession }>({ type: "guide:start", tabId: tab, processId });
  if (!r?.ok) bubble("a", `<span class="msg">${esc(r?.error ?? "Couldn't start the guide.")}</span>`);
  else renderGuide(r.session ?? null);
}

/**
 * Open the field's page and highlight it (no step-by-step guide). A field on a record the user isn't on:
 * two ways to say which record: type its name/number (looked up in the list), or pick it from the list.
 */
function startNavigation(d: HTMLElement, nav: Navigate, question: string): void {
  const chips = d.querySelector(".chips")!;
  const findRecord = (name?: string) => void bg({ type: "nav:record", tabId, navigate: nav, question, ...(name ? { name } : {}) });
  if (nav.record && !nav.url) {
    if (nav.record.name) { findRecord(nav.record.name); return; } // the question already said which one
    const box = document.createElement("div");
    box.className = "record";
    box.innerHTML = `
      <form data-record><input name="record" placeholder="${esc(nav.record.object)} name or number" aria-label="${esc(nav.record.object)} name or number" required autocomplete="off">
        <button class="primary" type="submit">Find it</button></form>
      <div class="or">or</div>
      <button type="button" data-pick>Pick it from ${esc(nav.record.listTitle)}</button>`;
    chips.before(box);
    box.querySelector<HTMLFormElement>("[data-record]")!.addEventListener("submit", (e) => {
      e.preventDefault();
      const name = (box.querySelector<HTMLInputElement>("input[name=record]")!.value || "").trim();
      if (name) findRecord(name);
    });
    box.querySelector<HTMLButtonElement>("[data-pick]")!.addEventListener("click", () => findRecord());
    return;
  }
  void bg({ type: "nav:go", tabId, navigate: nav, question });
  // A page opens with no balloon on it: its workflows are offered here instead.
  if (nav.pageOnly && nav.related?.length) {
    chips.insertAdjacentHTML("afterbegin", nav.related.map((r) => `<button data-guide="${esc(r.processId)}">Guide me: ${esc(r.title)}</button>`).join(""));
    guideButtons(chips);
  }
  if (nav.pageOnly) return; // nothing is highlighted on a page, so there is nothing to show again
  chips.insertAdjacentHTML("afterbegin", `<button data-nav-again>Show ${esc(nav.label)} again</button>`);
  chips.querySelector<HTMLButtonElement>("[data-nav-again]")?.addEventListener("click", () => void bg({ type: "nav:go", tabId, navigate: nav, question }));
}

function renderGuide(s: GuideSession | null): void {
  if (!s || s.status === "stopped") { guide.hidden = true; guide.innerHTML = ""; return; }
  guide.hidden = false;
  if (s.status === "complete") {
    guide.innerHTML = `<div class="ok">✓ ${esc(s.title)}: done</div><button id="close-guide" style="margin-top:6px">Close</button>`;
    $("close-guide").onclick = () => void bg({ type: "guide:stop", tabId }).then(() => renderGuide(null));
    return;
  }
  const steps = s.workflow.steps;
  const cur = steps[s.index];
  guide.innerHTML = `
    <b>${esc(s.title)}</b> <span class="muted">· step ${Math.min(s.index + 1, steps.length)} of ${steps.length}</span>
    ${s.workflow.notes.map((n) => `<div class="muted" style="font-size:12px">${esc(n)}</div>`).join("")}
    ${s.message ? `<div class="msg">${esc(s.message)}</div>` : ""}
    <ol>${steps.map((x, i) => `<li class="${i < s.index ? "done" : i === s.index ? "cur" : ""}">${md(x.instruction)}${x.required ? "" : ' <span class="muted">(optional)</span>'}</li>`).join("")}</ol>
    <div class="chips">
      ${cur?.kind === "goto" ? `<button class="primary" id="goto">Take me there</button>` : ""}
      ${cur && !cur.required ? `<button id="skip">Skip step</button>` : ""}
      ${s.message ? `<button id="replan">Re-plan from here</button>` : ""}
      <button id="stop">Stop guide</button>
    </div>`;
  $("stop").onclick = () => void bg({ type: "guide:stop", tabId }).then(() => renderGuide(null));
  document.getElementById("goto")?.addEventListener("click", () => void bg({ type: "guide:goto", tabId }));
  document.getElementById("skip")?.addEventListener("click", () => cur && void bg({ type: "guide:skip", tabId, stepId: cur.id }));
  document.getElementById("replan")?.addEventListener("click", () => void bg({ type: "guide:replan", tabId }));
}

async function showMe(m: ToBackground, label: string): Promise<void> {
  const r = await bg<{ ok: boolean; found?: boolean }>(m);
  if (!r?.found) bubble("a", `<span class="msg">${esc(label.replace(/^Show me: /, ""))} isn't on this page. Open the screen it belongs to, then press Show me again.</span>`);
}

// ------------------------------------------------------------------ checklists (document-sourced)
interface ChecklistState { checked: string[]; pre: string[] }
let openList: { checklist: Checklist; key: string; state: ChecklistState } | null = null;

async function openChecklist(id: string): Promise<void> {
  const content = await bg<AppContent | null>({ type: "content:for-tab", tabId });
  const checklist = content?.checklists.find((c) => c.id === id);
  if (!checklist) { bubble("a", `<span class="msg">That checklist isn't available for this page's application.</span>`); return; }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const u = new URL(tab?.url ?? "http://unknown/");
  const key = `cl:${id}:${u.origin}${u.pathname}`; // one checklist state per record page
  const stored = (await chrome.storage.local.get(key))[key] as ChecklistState | undefined;
  openList = { checklist, key, state: stored ?? { checked: [], pre: [] } };
  renderChecklist();
}

function renderChecklist(): void {
  if (!openList) { checklistEl.hidden = true; return; }
  const { checklist: c, state } = openList;
  const activeConditional = new Set(c.preChecks.filter((p) => state.pre.includes(p.id)).map((p) => p.sectionId));
  const sections = c.parts.flatMap((p) => p.sections.map((s) => ({ part: p.title, s }))).filter(({ s }) => !s.appliesWhen || activeConditional.has(s.id));
  const items = sections.flatMap(({ s }) => s.items);
  const done = items.filter((i) => state.checked.includes(i.id)).length;
  checklistEl.hidden = false;
  checklistEl.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center"><b>${esc(c.title)}</b><button class="linkbtn" id="cl-close">Close</button></div>
    <div class="muted" style="font-size:12px">${done} of ${items.length} done · saved for this record</div>
    ${c.stopConditions.length ? `<div class="stop"><b>Stop, return to the branch</b> if: ${c.stopConditions.map(esc).join(" · ")}</div>` : ""}
    ${c.preChecks.length ? `<div class="sec">Special handling? <small>(turns on extra sections)</small></div>${c.preChecks.map((p) => `<label class="item"><input type="checkbox" data-pre="${esc(p.id)}" ${state.pre.includes(p.id) ? "checked" : ""}> ${esc(p.label)} <span class="muted">→ Section ${esc(p.sectionId)}</span></label>`).join("")}` : ""}
    ${sections.map(({ s }) => `
      <div class="sec">${esc(s.id)}. ${esc(s.title)} ${s.screen ? `<small>· ${esc(s.screen)}</small>` : ""}</div>
      ${s.appliesWhen ? `<div class="onlyif">Applies when: ${esc(s.appliesWhen)}</div>` : ""}
      ${s.note ? `<div class="muted" style="font-size:12px">${esc(s.note)}</div>` : ""}
      ${s.items.map((i) => `<label class="item"><input type="checkbox" data-item="${esc(i.id)}" ${state.checked.includes(i.id) ? "checked" : ""}>
        <span>${esc(i.text)}${i.stop ? '<span class="badge">STOP</span>' : ""}
        ${i.onlyIf ? `<div class="onlyif">Only if ${esc(i.onlyIf)}</div>` : ""}
        ${i.note ? `<div class="note">${esc(i.note)}</div>` : ""}
        ${i.anchor ? `<button class="linkbtn" data-show="${esc(i.anchor.label)}">Show me</button>` : ""}</span></label>`).join("")}`).join("")}`;
  $("cl-close").onclick = () => { openList = null; renderChecklist(); };
  const save = () => void chrome.storage.local.set({ [openList!.key]: openList!.state });
  checklistEl.querySelectorAll<HTMLInputElement>("[data-item]").forEach((cb) => cb.addEventListener("change", () => {
    const s = openList!.state;
    s.checked = cb.checked ? [...new Set([...s.checked, cb.dataset.item!])] : s.checked.filter((x) => x !== cb.dataset.item);
    save(); renderChecklist();
  }));
  checklistEl.querySelectorAll<HTMLInputElement>("[data-pre]").forEach((cb) => cb.addEventListener("change", () => {
    const s = openList!.state;
    s.pre = cb.checked ? [...new Set([...s.pre, cb.dataset.pre!])] : s.pre.filter((x) => x !== cb.dataset.pre);
    save(); renderChecklist();
  }));
  checklistEl.querySelectorAll<HTMLButtonElement>("[data-show]").forEach((b) => b.addEventListener("click", (e) => { e.preventDefault(); void showMe({ type: "docs:show", tabId, anchorLabel: b.dataset.show! }, b.dataset.show!); }));
}

/** Who decided this answer, as the user should read it. */
function sourceNote(a: Answer): string {
  if (a.answeredBy !== "ai") return "From this app's guide library";
  return a.matched || a.navigate || a.navigateChoices?.length || a.docItems.length
    ? "AI assistant chose this · steps from the app's discovered behaviour"
    : "AI assistant · from what it knows about this app";
}

/** The last few questions and what their answers were about, sent with the next question (follow-ups). */
let history: AskTurn[] = [];
let historyTab = -1;
const gist = (a: Answer) => {
  const what = a.matched ? `guide: ${a.matched.title}` : a.navigate ? `opened ${a.navigate.label} on ${a.navigate.targetTitle}` : a.docItems[0] ? `${a.docItems[0].kind}: ${a.docItems[0].title}` : "";
  return [what, a.explanation.text.replace(/\*\*/g, "")].filter(Boolean).join(" — ").slice(0, 400);
};

/** The last answer's bubble: what voice commands ("guide me", "show me") act on. */
let lastAnswer: HTMLElement | null = null;

async function ask(question: string, spoken = false): Promise<void> {
  bubble("q", esc(question));
  await refreshTab();
  const askTab = tabId; // the tab the question is about (the user may switch tabs while the answer loads)
  // History only feeds the AI agent: with the switch off the ask is exactly the pre-agent one.
  if (historyTab !== tabId) { history = []; historyTab = tabId; } // a conversation belongs to one tab
  const r = await bg<{ ok: boolean; answer?: Answer; error?: string }>({ type: "ask", tabId, question, history });
  if (r?.ok && r.answer) {
    history = [...history, { question: question.slice(0, 500), answer: gist(r.answer) }].slice(-3);
    lastAnswer = renderAnswer(r.answer);
    // Asked by voice and it names a workflow: start it on the page now, without waiting for "Guide me".
    let process: string | null = null;
    if (spoken && autoGuide(r.answer)) {
      const cur = await bg<{ ok: boolean; session?: GuideSession | null }>({ type: "guide:state", tabId: askTab });
      const s = cur?.session;
      process = autoGuide(r.answer, { tabChanged: tabId !== askTab, running: s && s.status === "running" ? s.processId : null });
      if (process) void startGuide(process, askTab);
    }
    // Not while the user is already asking the next question: the microphone would hear the answer.
    if (spoken && !voice.listening) speakAnswer(r.answer, !!process);
  } else {
    const msg = r?.error ?? "No answer. Is the answer server running?";
    bubble("a", `<span class="msg">${esc(msg)}</span>`);
    if (spoken && !voice.listening) say(msg);
  }
}

$<HTMLFormElement>("ask").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>("q");
  const question = input.value.trim();
  if (!question) return;
  input.value = "";
  void ask(question);
});

// ------------------------------------------------------------------ voice mode
const mic = $<HTMLButtonElement>("mic"), voiceStatus = $("voice-status"), voiceText = $("voice-text"), quiet = $<HTMLButtonElement>("voice-quiet");
const speakToggle = $<HTMLInputElement>("speak-answers");
const voice = new VoiceInput(), speaker = new Speaker();
/**
 * Reading answers aloud is switched off for now (owner's decision, 2026-11-28): voice questions still work,
 * answers are shown only. The code stays; set this to true to bring speech back (the setting reappears).
 */
const SPEECH_OUTPUT = false;
let readAloud = SPEECH_OUTPUT;
const speakSetting = speakToggle.closest("label");
// display:none, not just hidden: the label's inline display:block would win over [hidden].
if (speakSetting) { speakSetting.hidden = !SPEECH_OUTPUT; if (!SPEECH_OUTPUT) speakSetting.style.display = "none"; }
if (SPEECH_OUTPUT) void chrome.storage.local.get("speakAnswers").then((v) => { readAloud = v.speakAnswers !== false; speakToggle.checked = readAloud; });
speakToggle.addEventListener("change", () => { if (!SPEECH_OUTPUT) return; readAloud = speakToggle.checked; void chrome.storage.local.set({ speakAnswers: readAloud }); if (!readAloud) stopSpeaking(); });

function status(html: string | null): void {
  voiceStatus.hidden = html === null && quiet.hidden;
  voiceText.innerHTML = html ?? "";
}
function say(text: string): void {
  if (!readAloud) return;
  quiet.hidden = false; voiceStatus.hidden = false;
  speaker.say(text, undefined, () => { quiet.hidden = true; if (!voice.listening && !voiceText.textContent) voiceStatus.hidden = true; });
}
function stopSpeaking(): void { speaker.cancel(); quiet.hidden = true; if (!voice.listening && !voiceText.textContent) voiceStatus.hidden = true; }
quiet.addEventListener("click", stopSpeaking);

function speakAnswer(a: Answer, started = false): void {
  const hints: string[] = [];
  if (a.navigate) hints.push(a.navigate.record && !a.navigate.url ? `Tell me which ${a.navigate.record.object}, or pick it from the list.` : `I'm opening ${a.navigate.label} for you.`);
  else if (a.navigateChoices?.length) hints.push(`Which one do you mean: ${a.navigateChoices.map((n) => n.label).join(", or ")}?`);
  if (a.canGuide && a.matched) hints.push(started ? "I'm starting it on the page." : "Say guide me, and I'll walk you through it.");
  say(`${speakable(a.explanation.text, a.steps, a.matched?.title)} ${hints.join(" ")}`.trim());
}

/** A spoken command on the last answer or the running guide; false when it doesn't apply (then it's a question). */
function runCommand(c: VoiceCommand): boolean {
  const click = (root: ParentNode | null, sel: string) => { const b = root?.querySelector<HTMLButtonElement>(sel); if (!b) return false; b.click(); return true; };
  switch (c) {
    case "stop": stopSpeaking(); return true;
    case "repeat": if (!readAloud || !speaker.lastText) return false; say(speaker.lastText); return true;
    case "guide": return click(lastAnswer, "[data-guide]");
    case "show": return click(lastAnswer, "[data-tip], [data-show], [data-nav-again]");
    case "go": return click(guide, "#goto") || click(lastAnswer, "[data-nav-again]");
    case "skip": return click(guide, "#skip");
    case "stop-guide": return click(guide, "#stop");
  }
}

function setListening(on: boolean): void {
  mic.setAttribute("aria-pressed", String(on)); // the label stays "Ask by voice": pressed says it's listening
  mic.title = on ? "Stop listening (Esc)" : "Ask by voice";
}

async function listen(): Promise<void> {
  if (voice.listening) { voice.stop(); return; }
  stopSpeaking();
  const input = $<HTMLInputElement>("q");
  const before = input.value;
  setListening(true);
  status(`<span class="live">● Listening…</span> speak your question`);
  await voice.start({
    interim: (t) => { input.value = t; },
    final: (t) => {
      input.value = "";
      const c = voiceCommand(t);
      if (c && runCommand(c)) { status(`Heard “${esc(t)}”`); setTimeout(() => { if (!voice.listening) status(null); }, 1500); return; }
      status(null);
      void ask(t, true);
    },
    ended: () => { setListening(false); if (!input.value && before) input.value = before; if (voiceText.querySelector(".live")) status(null); },
    error: (msg, needsPermission) => {
      if (needsPermission) {
        status(`${esc(msg)} A tab opens to ask once.`);
        void chrome.tabs.create({ url: chrome.runtime.getURL("mic.html") });
      } else status(esc(msg));
    },
  });
  // Where the words are processed, so nobody is surprised.
  if (voice.listening) status(`<span class="live">● Listening…</span> ${voice.mode === "device" ? "on this computer" : "using Chrome's online speech service"}`);
}

if (voiceSupported()) {
  mic.hidden = false;
  mic.addEventListener("click", () => void listen());
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (voice.listening) { voice.stop(); e.preventDefault(); } else if (speaker.speaking) { stopSpeaking(); e.preventDefault(); }
  });
}
chrome.runtime.onMessage.addListener((m: { type?: string }) => { if (m?.type === "voice:mic-allowed") status("Microphone allowed. Press the microphone and ask your question."); });

chrome.runtime.onMessage.addListener((m: FromBackground) => { if (m.type === "guide:update" && m.tabId === tabId) renderGuide(m.session); });
chrome.tabs.onActivated.addListener(() => void refreshTab());
chrome.tabs.onUpdated.addListener((id, info) => { if (id === tabId && info.title) where.textContent = `On: ${info.title}`; });

const server = $<HTMLInputElement>("server");
void chrome.storage.local.get("serverUrl").then((v) => (server.value = (v.serverUrl as string) ?? ""));
server.addEventListener("change", () => void chrome.storage.local.set({ serverUrl: server.value.trim() }));
const apikey = $<HTMLInputElement>("apikey");
void chrome.storage.local.get("apiKey").then((v) => (apikey.value = (v.apiKey as string) ?? ""));
apikey.addEventListener("change", () => void chrome.storage.local.set({ apiKey: apikey.value.trim() }));
void refreshTab();

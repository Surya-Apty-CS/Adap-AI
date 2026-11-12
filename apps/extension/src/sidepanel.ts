/** Side panel: the chat. Shows the three-part answer and, during a guide, live progress. */
import type { Answer, AppContent, Checklist, Navigate } from "@adap/shared";
import type { FromBackground, GuideSession, ToBackground } from "./messages.js";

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

function renderAnswer(a: Answer): void {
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
    <div class="muted" style="font-size:11px;margin-top:6px">${a.answeredBy === "ai" ? "Explained by AI · steps from observed app behaviour" : "From this app's guide library"}</div>`);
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
  d.querySelectorAll<HTMLButtonElement>("[data-guide]").forEach((b) => b.addEventListener("click", async () => {
    const r = await bg<{ ok: boolean; error?: string; session?: GuideSession }>({ type: "guide:start", tabId, processId: b.dataset.guide! });
    if (!r?.ok) bubble("a", `<span class="msg">${esc(r?.error ?? "Couldn't start the guide.")}</span>`);
    else renderGuide(r.session ?? null);
  }));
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

$<HTMLFormElement>("ask").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>("q");
  const question = input.value.trim();
  if (!question) return;
  input.value = "";
  bubble("q", esc(question));
  await refreshTab();
  const r = await bg<{ ok: boolean; answer?: Answer; error?: string }>({ type: "ask", tabId, question });
  if (r?.ok && r.answer) renderAnswer(r.answer);
  else bubble("a", `<span class="msg">${esc(r?.error ?? "No answer. Is the answer server running?")}</span>`);
});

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

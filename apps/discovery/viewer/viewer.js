// Developer view for a discovery run. Reads /data/*.json (latest run) and renders plain HTML.
const NAMES = ["application", "pages", "elements", "selectors", "interactions", "observations", "story", "validation"];
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const STATUS_CLASS = { verified: "ok", observed: "ok", unverified: "warn", contradicted: "bad", rejected: "bad" };
const ev = (e) => `<span class="chip ${STATUS_CLASS[e.status] ?? ""}">${esc(e.status)}</span><span class="chip">${esc(e.provenance)}</span><span class="chip">${esc(e.confidence)}</span>`;
const claim = (c) => `${esc(c.text)} ${ev(c.evidence)}`;

let D = {};
const by = (arr, k = "id") => Object.fromEntries(arr.map((x) => [x[k], x]));

async function load() {
  try {
    const parts = await Promise.all(NAMES.map((n) => fetch(`/data/${n}.json`).then((r) => { if (!r.ok) throw new Error(n); return r.json(); })));
    NAMES.forEach((n, i) => (D[n] = parts[i]));
  } catch {
    document.getElementById("sub").textContent = "No run found. Run `pnpm discover` first.";
    return;
  }
  D.pageById = by(D.pages); D.elById = by(D.elements); D.selById = by(D.selectors);
  D.obsByInt = Object.fromEntries(D.observations.filter((o) => o.kind === "interaction").map((o) => [o.interactionId, o]));
  document.getElementById("sub").textContent = `${D.application.name} · ${D.application.environment} · run ${D.application.runId}`;
  const tabs = { Overview: overview, Pages: pages, "Elements & selectors": elements, Interactions: interactions, "Story (baseline)": () => section(D.story.baseline, "baseline"), "AI suggestions": ai, "Unknowns & assumptions": unknowns, Validation: validation };
  const nav = document.getElementById("tabs");
  const show = (name) => {
    [...nav.children].forEach((b) => b.setAttribute("aria-selected", String(b.textContent === name)));
    document.getElementById("out").innerHTML = tabs[name]();
    try { localStorage.setItem("viewer-tab", name); } catch {}
    bind();
  };
  for (const name of Object.keys(tabs)) {
    const b = document.createElement("button"); b.setAttribute("role", "tab"); b.textContent = name; b.onclick = () => show(name); nav.append(b);
  }
  let start = "Overview"; try { start = localStorage.getItem("viewer-tab") || start; } catch {}
  show(tabs[start] ? start : "Overview");
}

const pageName = (id) => { const p = D.pageById[id]; return p ? `${esc(p.urlTemplate)}` : `<span class="bad">${esc(id)}</span>`; };
const elName = (id) => { const e = D.elById[id]; return e ? `${esc(e.role)} “${esc(e.accessibleName || "(unnamed)")}”` : `<span class="bad">${esc(id)}</span>`; };

function overview() {
  const s = D.selectors, i = D.interactions;
  const stat = (n, l) => `<div class="stat"><b>${n}</b>${l}</div>`;
  return `<div class="stats">
    ${stat(D.pages.length, "pages")}${stat(D.elements.length, "elements")}
    ${stat(`${s.filter((x) => x.validation.unique && x.validation.resolvesToTarget).length}/${s.length}`, "selectors unique + correct")}
    ${stat(s.filter((x) => x.validation.stableAcrossReload === false).length, "selectors broke on reload")}
    ${stat(i.filter((x) => x.decision === "executed").length, "interactions executed")}
    ${stat(i.filter((x) => x.decision !== "executed").length, "interactions refused/skipped")}
    ${stat(D.story.baseline.processes.length, "verified processes")}
    ${stat(D.story.aiSuggestions ? D.story.aiSuggestions.processes.length : "—", "AI-suggested processes")}
    ${stat(D.validation.ok ? '<span class="ok">OK</span>' : '<span class="bad">errors</span>', "validation")}
  </div>
  <div class="card"><h3>Baseline generator limitations</h3><ul>${D.story.baselineGenerator.limitations.map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>`;
}

function pages() {
  return D.pages.map((p) => {
    const els = p.elementIds.map((id) => D.elById[id]);
    const roles = {}; els.forEach((e) => (roles[e.role] = (roles[e.role] || 0) + 1));
    return `<div class="card"><h3>${esc(p.urlTemplate)} <span class="muted">— ${esc(p.title)}</span></h3>
      <div><span class="chip">${esc(p.discoveredVia)}</span><span class="chip">${els.length} elements</span>${Object.entries(roles).map(([r, n]) => `<span class="chip">${n} ${esc(r)}</span>`).join("")}</div>
      <div class="muted">Examples: ${p.exampleUrls.map(esc).join(", ")} · Template check: ${esc(p.templateCheck.note)}${p.templateCheck.similarity != null ? ` (similarity ${p.templateCheck.similarity})` : ""}</div>
      ${p.frames.length ? `<div class="muted">Frames: ${p.frames.map((f) => esc(f.map((h) => `${h.urlTemplate} “${h.iframeTitle ?? ""}”`).join(" › "))).join("; ")}</div>` : ""}
      <details><summary>Links (${p.outgoingLinks.length})</summary><table><tr><th>Via</th><th>To</th><th>Kind</th><th>Evidence</th></tr>
      ${p.outgoingLinks.map((l) => `<tr><td>${l.viaElementId ? elName(l.viaElementId) : ""}</td><td>${l.toPageId ? pageName(l.toPageId) : `<span class="muted">${esc(l.toUrlTemplate)} (not scanned)</span>`}</td><td>${esc(l.kind)}</td><td>${ev(l.evidence)}</td></tr>`).join("")}</table></details></div>`;
  }).join("");
}

function elements() {
  const opts = D.pages.map((p) => `<option value="${p.id}">${esc(p.urlTemplate)}</option>`).join("");
  return `<div class="card"><label>Page <select id="pageSel"><option value="">All pages</option>${opts}</select></label> <label><input type="checkbox" id="badOnly"> only elements with a failing selector</label></div><div id="elTable"></div>`;
}
function renderElements() {
  const pid = document.getElementById("pageSel").value;
  const badOnly = document.getElementById("badOnly").checked;
  const rows = D.elements.filter((e) => !pid || e.pageId === pid).filter((e) => !badOnly || e.selectorIds.some((s) => { const v = D.selById[s].validation; return !v.unique || !v.resolvesToTarget || v.stableAcrossReload === false; }));
  const vcell = (v) => `${v.unique ? '<span class="ok">unique</span>' : `<span class="bad">${v.matchCount} matches</span>`} ${v.resolvesToTarget ? '<span class="ok">✓ target</span>' : '<span class="bad">✗ target</span>'} ${v.stableAcrossReload === null ? '<span class="muted">reload n/a</span>' : v.stableAcrossReload ? '<span class="ok">reload ✓</span>' : '<span class="bad">reload ✗</span>'}`;
  document.getElementById("elTable").innerHTML = `<div class="card scroll"><table><tr><th>Element</th><th>Page</th><th>Context</th><th>State</th><th>Selector candidates (rank order)</th></tr>
  ${rows.map((e) => `<tr><td><b>${elName(e.id)}</b><br><code class="muted">${esc(e.id)}</code><br><span class="chip">name from ${esc(e.nameSource)}</span>${e.sensitive ? '<span class="chip warn">sensitive</span>' : ""}${e.unstableAttributes.length ? `<span class="chip warn">dynamic: ${esc(e.unstableAttributes.join(","))}</span>` : ""}</td>
    <td>${pageName(e.pageId)}${e.framePath.length ? `<br><span class="chip">frame ${esc(e.framePath.at(-1).origin)}</span>` : ""}</td>
    <td>${[e.context.form && `form “${esc(e.context.form)}”`, e.context.landmark && esc(e.context.landmark), e.context.shadowHosts.length && `shadow: ${esc(e.context.shadowHosts.join(" › "))}${e.context.inClosedShadowRoot ? " (closed)" : ""}`].filter(Boolean).join("<br>")}</td>
    <td>${e.state.visible ? "visible" : '<span class="muted">hidden</span>'}${e.state.enabled ? "" : ", disabled"}${e.state.required ? ", required" : ""}${e.state.hasValue === null ? "" : e.state.hasValue ? ", has value" : ", empty"}</td>
    <td>${e.selectorIds.map((s) => D.selById[s]).map((s) => `<div><span class="chip">${s.rank}. ${esc(s.strategy)}</span><code>${esc((s.shadowHostPath.length ? s.shadowHostPath.join(" ›› ") + " ›› " : "") + s.value)}</code><br>${vcell(s.validation)}</div>`).join("")}</td></tr>`).join("")}</table></div>`;
}

function interactions() {
  return `<div class="card scroll"><table><tr><th>Interaction</th><th>Target</th><th>Risk / decision</th><th>Before → after</th><th>Result</th></tr>
  ${D.interactions.map((i) => {
    const o = D.obsByInt[i.id] || {};
    const cls = { "expectation-met": "ok", "no-expectation": "", "expectation-failed": "bad", error: "bad", "not-executed": "muted" }[o.outcome] ?? "";
    return `<tr><td><code>${esc(i.id)}</code><br><span class="chip">${esc(i.source)}</span></td>
    <td>${esc(i.action)} ${i.targetElementId ? elName(i.targetElementId) : esc(JSON.stringify(i.targetQuery))}${i.inputSample ? `<br><span class="muted">sample: “${esc(i.inputSample)}”</span>` : ""}</td>
    <td><span class="chip">${esc(i.risk)}</span><br>${esc(i.decision)}<br><span class="muted">${esc(i.decisionReason)}</span></td>
    <td>${o.before ? esc(o.before.urlTemplate) : ""}${o.after ? ` → ${esc(o.after.urlTemplate)}` : ""}${o.newlyVisibleElementIds?.length ? `<br><span class="ok">+ ${o.newlyVisibleElementIds.map(elName).join(", ")}</span>` : ""}${o.newlyHiddenElementIds?.length ? `<br><span class="muted">− ${o.newlyHiddenElementIds.map(elName).join(", ")}</span>` : ""}</td>
    <td class="${cls}"><b>${esc(o.outcome)}</b><br><span class="muted">${esc(o.outcomeDetail)}</span>${o.validationMessages?.length ? `<ul>${o.validationMessages.map((m) => `<li class="warn">${esc(m)}</li>`).join("")}</ul>` : ""}</td></tr>`;
  }).join("")}</table></div>`;
}

function processCard(p) {
  return `<div class="card"><h3>${esc(p.name)} ${ev(p.evidence)}</h3>
  <div class="muted">Starts on ${pageName(p.startPageId)} · Goal: ${esc(p.goal)}</div>
  <b>Prerequisites</b><ul>${p.prerequisites.map((c) => `<li>${claim(c)}</li>`).join("")}</ul>
  <b>Steps</b><table><tr><th>#</th><th>Step</th><th>Element</th><th>Ordering</th><th>Support</th></tr>
  ${p.steps.map((s) => `<tr><td>${s.order}</td><td>${esc(s.description)}${s.expectedResult ? `<br><span class="muted">${esc(s.expectedResult)}</span>` : ""}</td><td>${elName(s.elementId)}</td><td>${esc(s.ordering)}${s.group ? ` (${esc(s.group)})` : ""}</td><td class="${s.support === "observed" ? "ok" : "warn"}">${esc(s.support)}</td></tr>`).join("")}</table>
  <b>Expected outcome</b><div>${claim(p.expectedOutcome)}</div>
  ${p.alternativePaths.length ? `<b>Alternative paths</b><ul>${p.alternativePaths.map((c) => `<li>${claim(c)}</li>`).join("")}</ul>` : ""}
  ${p.validationFailures.length ? `<b>Validation failures observed</b><ul>${p.validationFailures.map((c) => `<li>${claim(c)}</li>`).join("")}</ul>` : ""}</div>`;
}

function section(s, label) {
  if (!s) return `<div class="card muted">No ${label} section in this run.</div>`;
  return `<h2>Processes</h2>${s.processes.map(processCard).join("") || '<div class="card muted">None.</div>'}
  <h2>Pages</h2>${s.pages.map((p) => `<div class="card"><h3>${pageName(p.pageId)}</h3><div>${claim(p.purpose)}</div>
    <details><summary>Capabilities (${p.capabilities.length})</summary><ul>${p.capabilities.map((c) => `<li>${claim(c)}</li>`).join("")}</ul></details>
    <details><summary>Important elements (${p.importantElements.length})</summary><ul>${p.importantElements.map((e) => `<li>${elName(e.elementId)}: ${claim(e.purpose)}</li>`).join("")}</ul></details>
    <details><summary>Unknowns (${p.unknowns.length})</summary><ul>${p.unknowns.map((c) => `<li>${claim(c)}</li>`).join("")}</ul></details></div>`).join("")}`;
}

function ai() {
  if (!D.story.aiSuggestions) return `<div class="card muted">No AI suggestions in this run. Set ANTHROPIC_API_KEY and run <code>pnpm discover</code> to get them. Everything shown elsewhere comes from the deterministic baseline.</div>`;
  return `<div class="card warn">Unverified suggestions from ${esc(D.story.aiGenerator.provider)} (${esc(D.story.aiGenerator.model)}). Steps marked “unsupported” have no matching observed interaction.</div>${section(D.story.aiSuggestions, "AI")}`;
}

function unknowns() {
  const b = D.story.baseline;
  const list = (t, cs) => `<div class="card"><h3>${t}</h3><ul>${cs.map((c) => `<li>${claim(c)}</li>`).join("") || "<li class='muted'>none</li>"}</ul></div>`;
  return list("Application-level unknowns", b.unknowns) + list("Assumptions", b.assumptions) +
    list("Page-level unknowns", b.pages.flatMap((p) => p.unknowns.map((u) => ({ ...u, text: `${D.pageById[p.pageId]?.urlTemplate}: ${u.text}` })))) +
    (D.story.aiSuggestions ? list("AI unknowns", D.story.aiSuggestions.unknowns) + list("AI assumptions", D.story.aiSuggestions.assumptions) : "");
}

function validation() {
  const v = D.validation;
  return `<div class="card"><h3>${v.ok ? '<span class="ok">Story is valid</span>' : '<span class="bad">Story has errors</span>'}</h3><div class="muted">Checked ${esc(v.checkedAt)}</div></div>
  <div class="card"><h3>Issues (${v.issues.length})</h3><table><tr><th>Severity</th><th>Section</th><th>Path</th><th>Message</th></tr>${v.issues.map((i) => `<tr><td class="${i.severity === "error" ? "bad" : "warn"}">${esc(i.severity)}</td><td>${esc(i.section)}</td><td><code>${esc(i.path)}</code></td><td>${esc(i.message)}</td></tr>`).join("") || "<tr><td colspan=4 class=muted>none</td></tr>"}</table></div>
  <div class="card"><h3>Rejected items (${v.rejectedItems.length})</h3>${v.rejectedItems.map((r) => `<details><summary>${esc(r.section)} ${esc(r.kind)} <code>${esc(r.id)}</code>: ${esc(r.reasons.join("; "))}</summary><pre><code>${esc(JSON.stringify(r.data, null, 2))}</code></pre></details>`).join("") || "<span class=muted>none</span>"}</div>`;
}

function bind() {
  const sel = document.getElementById("pageSel");
  if (sel) { sel.onchange = renderElements; document.getElementById("badOnly").onchange = renderElements; renderElements(); }
}
load();

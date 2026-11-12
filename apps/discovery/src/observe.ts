/**
 * Interaction observation. Two sources of interactions:
 *  1. Safe probes: tabs, disclosures, toggles and in-page links that the risk classifier
 *     marks "safe". Run automatically, never anything that could change data.
 *  2. Approved scenarios from the config: may fill forms and click Save, but ONLY if
 *     approved AND the environment is demo/sandbox.
 * Every attempt (including refusals) becomes a UserInteraction + InteractionObservation.
 */
import type { Page as PwPage } from "playwright";
import type { Expectation, InteractionObservation, Risk, UIElement, UserInteraction } from "@adap/shared";
import { targetFor, scanAllFrames, scanOptionsOf, settle, type FrameScan } from "./browser.js";
import type { Scenario } from "./config.js";
import { priorityTerms, resolveLinkTargets } from "./discover.js";
import { fieldLabel } from "./knowledge.js";
import { classifyRisk, isEditOpener, isFormOpener, isMenuFormOpener } from "./risk.js";
import { observed, type RunState, SessionExpiredError, SessionRecoveredError } from "./state.js";
import { sanitizedUrl, toUrlTemplate } from "./url-template.js";
import { appDateFormat, resolveValue } from "./values.js";

type Log = (s: string) => void;

interface Snapshot { pageId: string; url: string; urlTemplate: string; title: string; ids: string[]; visible: Set<string>; scans: FrameScan[] }

export async function snapshot(state: RunState, page: PwPage, obsIdForNewElements: string): Promise<Snapshot> {
  await settle(page, state.config.busySelectors);
  // Single-page apps often redirect to their login page from script after load: never scan or click a login page.
  if (state.isLoginUrl(page.url())) {
    if (state.recoverSession && await state.recoverSession(page)) throw new SessionRecoveredError();
    state.sessionExpired = true; throw new SessionExpiredError(page.url());
  }
  const { page: pg } = state.pageFor(page.url(), "observed-navigation");
  const scans = await scanAllFrames(page, scanOptionsOf(state.config));
  const { ids, visible } = state.register(pg.id, scans, observed([obsIdForNewElements], "first seen during an interaction"));
  return { pageId: pg.id, url: sanitizedUrl(page.url()), urlTemplate: pg.urlTemplate, title: await page.title(), ids, visible, scans };
}

const uiState = (s: Snapshot) => ({ pageId: s.pageId, url: s.url, urlTemplate: s.urlTemplate, title: s.title, visibleElementCount: s.visible.size });

export function policy(env: string, risk: Risk, source: UserInteraction["source"], approved: boolean, owned?: { required: boolean; opened: boolean; prefix: string }): { run: boolean; decision: UserInteraction["decision"]; reason: string } {
  const controlled = env === "demo" || env === "sandbox";
  if (risk === "safe") return { run: true, decision: "executed", reason: "Classified safe (navigation or UI-only toggle)." };
  if (source === "safe-probe") return { run: false, decision: "skipped-not-approved", reason: `Risk '${risk}': automatic probes only run safe actions.` };
  if (!approved) return { run: false, decision: "skipped-not-approved", reason: `Risk '${risk}': scenario is not approved.` };
  if (!controlled) return { run: false, decision: "skipped-environment", reason: `Risk '${risk}': only allowed in demo/sandbox environments.` };
  if (risk === "destructive" || risk === "external") {
    if (env === "demo") return { run: true, decision: "executed", reason: `Risk '${risk}': approved and running against resettable demo data.` };
    // Sandbox: only on records this scenario itself opened by our test-data name prefix.
    if (risk === "destructive" && owned?.required && owned.opened)
      return { run: true, decision: "executed", reason: `Destructive action on a record named "${owned.prefix}…" that this scenario opened (owned test data).` };
    return { run: false, decision: "skipped-environment", reason: owned?.required
      ? `Risk '${risk}': no "${owned.prefix}…" record was opened earlier in this scenario, so this could affect someone else's data.`
      : `Risk '${risk}': in a sandbox only for scenarios marked ownedRecordsOnly that act on "${owned?.prefix ?? "Adap Test"}…" records.` };
  }
  return { run: true, decision: "executed", reason: `Risk '${risk}': approved scenario in ${env} environment.` };
}

export function findByQuery(state: RunState, pageId: string, ids: string[], q: { role: string; name: string; match?: "exact" | "prefix"; nth?: number }): UIElement | undefined {
  const want = q.name.trim().toLowerCase();
  const hit = (n: string) => (q.match === "prefix" ? n.toLowerCase().startsWith(want) : n.toLowerCase() === want);
  const onPage = ids.map((id) => state.elements.get(id)!).filter((e) => e.pageId === pageId && e.role === q.role);
  // The accessible name first; else the field's visible label (dropdowns named "Select One" labelled "Contact Type").
  const byName = onPage.filter((e) => hit(e.accessibleName.trim()));
  const cands = byName.length ? byName : onPage.filter((e) => hit(fieldLabel(e)));
  if (q.nth) return cands.filter((e) => e.state.visible)[q.nth - 1];
  return cands.find((e) => e.state.visible) ?? cands[0];
}

const acceptedTemplates = (e: Expectation) => [...(e.urlTemplate ? [e.urlTemplate] : []), ...(e.urlTemplateAnyOf ?? [])];

async function verify(page: PwPage, exp: Expectation | undefined, after: Snapshot, alerts: string[], state: RunState): Promise<{ outcome: InteractionObservation["outcome"]; detail: string }> {
  if (!exp) return { outcome: "no-expectation", detail: "No expectation declared; result recorded but not verified." };
  const fails: string[] = [];
  const passes: string[] = [];
  const accepted = acceptedTemplates(exp);
  if (accepted.length) {
    const ok = accepted.includes(after.urlTemplate);
    (ok ? passes : fails).push(`URL template ${after.urlTemplate} ${ok ? "∈" : "∉"} {${accepted.join(", ")}}`);
  }
  if (exp.textVisible) {
    const ok = await page.getByText(exp.textVisible).first().isVisible().catch(() => false);
    (ok ? passes : fails).push(`text "${exp.textVisible}" ${ok ? "visible" : "not visible"}`);
  }
  if (exp.elementVisible) {
    const el = findByQuery(state, after.pageId, after.ids, exp.elementVisible);
    const ok = !!el && after.visible.has(el.id);
    (ok ? passes : fails).push(`${exp.elementVisible.role} "${exp.elementVisible.name}" ${ok ? "visible" : "not visible"}`);
  }
  if (exp.validationMessageIncludes) {
    const ok = alerts.some((a) => a.includes(exp.validationMessageIncludes!));
    (ok ? passes : fails).push(`validation message containing "${exp.validationMessageIncludes}" ${ok ? "shown" : "not shown"}`);
  }
  return fails.length ? { outcome: "expectation-failed", detail: `Failed: ${fails.join("; ")}. Passed: ${passes.join("; ") || "none"}.` }
    : { outcome: "expectation-met", detail: passes.join("; ") };
}

/** Perform one interaction on the current page and record everything about it. */
export async function act(
  state: RunState, page: PwPage, log: Log,
  spec: { source: UserInteraction["source"]; scenarioId?: string; approved: boolean; action: UserInteraction["action"]; value?: string; expect?: Expectation; query?: { role: string; name: string; match?: "exact" | "prefix"; nth?: number }; elementId?: string; owned?: { required: boolean; opened: boolean; prefix: string };
    /** Probe only: open a dropdown to read its options (nothing typed or selected), then press Escape. */
    peek?: boolean },
  index: number,
): Promise<InteractionObservation> {
  // One observation ID per interaction; elements first seen in either snapshot cite it.
  const obsId = state.newObservationId();
  const record = (o: Omit<InteractionObservation, "id" | "kind" | "at">) => {
    const full: InteractionObservation = { id: obsId, kind: "interaction", at: new Date().toISOString(), ...o };
    state.observations.push(full);
    return full;
  };
  let before = await snapshot(state, page, obsId);
  let el = spec.elementId ? state.elements.get(spec.elementId) : spec.query ? findByQuery(state, before.pageId, before.ids, spec.query) : undefined;
  if (!el && spec.query && spec.source === "approved-scenario") {
    // SPAs can show stale cached lists (Salesforce "Recent" missed a record created moments earlier): reload once.
    await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    before = await snapshot(state, page, obsId);
    el = findByQuery(state, before.pageId, before.ids, spec.query);
  }
  const risk: Risk = el ? classifyRisk(el) : "mutating";
  const peekOk = !!el && spec.peek === true && spec.source === "safe-probe" && risk === "input" && isPeekable(el);
  const decision = peekOk ? { run: true, decision: "executed" as const, reason: "Opened to read its options; nothing typed or selected (Escape closes it)." }
    : el ? policy(state.config.environment, risk, spec.source, spec.approved, spec.owned)
    : { run: false, decision: "skipped-target-not-found" as const, reason: `No element with role '${spec.query?.role}' and name '${spec.query?.name}' on ${before.urlTemplate}.` };
  const interaction: UserInteraction = {
    id: `int_${spec.scenarioId ?? "probe"}-${index}`.toLowerCase().replace(/[^a-z0-9_-]/g, "-"),
    ...(spec.scenarioId ? { scenarioId: spec.scenarioId } : {}),
    source: spec.source, pageId: before.pageId, targetElementId: el?.id ?? null,
    ...(spec.query ? { targetQuery: { ...spec.query, match: spec.query.match ?? "exact" } } : {}),
    action: spec.action,
    ...(spec.value != null ? { inputSample: el?.sensitive ? "[redacted]" : spec.value } : {}),
    risk, decision: decision.decision, decisionReason: decision.reason,
    ...(spec.expect ? { expectation: spec.expect } : {}),
  };
  state.interactions.push(interaction);

  const notRun = (outcomeDetail: string) => record({
    interactionId: interaction.id, before: uiState(before), after: null, urlChanged: false, navigatedToPageId: null,
    newlyVisibleElementIds: [], newlyHiddenElementIds: [], validationMessages: [], outcome: "not-executed", outcomeDetail,
  });
  if (!decision.run || !el) {
    log(`    ⏸  ${spec.action} ${el ? `"${el.accessibleName}"` : JSON.stringify(spec.query)}: ${decision.reason}`);
    return notRun(decision.reason);
  }
  if (el.context.inClosedShadowRoot) {
    interaction.decision = "skipped-target-not-found";
    interaction.decisionReason = "Element is inside a closed shadow root: Playwright locators cannot reach it (the extension will, via chrome.dom).";
    log(`    ⏸  ${spec.action} "${el.accessibleName}": closed shadow root`);
    return notRun(interaction.decisionReason);
  }
  // Menu items in floating menus (PrimeNG and similar): generated ids change every time the menu opens, and the
  // menu closes on scroll, which Playwright's click does. Click the one visible item with this exact label in the page.
  const clickedInPage = spec.action === "click" && MENU_ROLES.includes(el.role) && !!el.accessibleName.trim() && el.framePath.length === 0
    && (await clickMenuItemInPage(page, el.role, el.accessibleName.trim(), state.config.ui.menuItemClickSelectors));
  const loc = clickedInPage ? null : await targetFor(page, el, [...state.selectors.values()]);
  if (!clickedInPage && !loc) {
    interaction.decision = "skipped-target-not-found";
    interaction.decisionReason = "No unique, validated selector for this element.";
    return notRun(interaction.decisionReason);
  }

  const urlBefore = page.url();
  const timeout = state.config.actionTimeoutMs;
  const value = spec.value ?? "";
  try {
    const t = loc?.target as NonNullable<typeof loc>["target"]; // set for every action except a menu item clicked in the page
    if (spec.action === "click") {
      if (clickedInPage) { /* already clicked in the page */ }
      // Floating menus/option lists can close when Playwright scrolls an item into view: click it in the page.
      else if (MENU_ROLES.includes(el.role)) await t.click({ timeout: Math.min(timeout, 4000) }).catch(() => t.domClick());
      else await t.click({ timeout });
    }
    else if (spec.action === "fill") await t.fill(value, { timeout });
    else if (spec.action === "select") await t.selectOption({ label: value }, { timeout });
    else if (spec.action === "check") await t.check({ timeout });
    else if (spec.action === "choose") {
      // Custom combobox: open it, then pick the option by its visible text.
      await t.click({ timeout });
      await pickOption(page, value, timeout);
    } else if (spec.action === "lookup") {
      // Search field. Salesforce lookups only search on focus + real keystrokes (fill() alone shows
      // no suggestions; verified against a real org 2026-10-27), so click, clear, then type.
      await t.click({ timeout });
      await t.fill("", { timeout });
      await t.typeSlowly(value, 40);
      await pickOption(page, value, timeout);
    }
    const want = spec.expect ? acceptedTemplates(spec.expect) : [];
    if (want.length) {
      await page.waitForURL((u) => want.includes(toUrlTemplate(u.href, state.config).template), { timeout }).catch(() => {});
    }
  } catch (e) {
    const detail = `Action failed: ${(e as Error).message.split("\n")[0]}`;
    log(`    ✗  ${spec.action} "${el.accessibleName}": ${detail}`);
    return record({
      interactionId: interaction.id, before: uiState(before), after: null, urlChanged: false, navigatedToPageId: null,
      newlyVisibleElementIds: [], newlyHiddenElementIds: [], validationMessages: [], outcome: "error", outcomeDetail: detail,
    });
  }

  const after = await snapshot(state, page, obsId);
  if (peekOk) {
    // Many component libraries draw the option list in a floating layer that isn't linked to the dropdown:
    // whatever options appeared on screen belong to the dropdown that was just opened.
    const shown = [...after.visible].filter((id) => !before.visible.has(id)).map((id) => state.elements.get(id)!).filter((e) => e && e.role === "option");
    const labels = [...new Set(shown.map((e) => e.accessibleName.trim()).filter(Boolean))].slice(0, 40);
    if (labels.length && labels.length >= (el!.options?.length ?? 0)) el!.options = labels;
    await page.keyboard.press("Escape").catch(() => {});
  }
  const urlChanged = page.url() !== urlBefore;
  const samePage = after.pageId === before.pageId;
  const alerts = [...new Set(after.scans.flatMap((s) => s.scan.alerts))];
  const status = [...new Set(after.scans.flatMap((s) => s.scan.statusMessages))];
  const { outcome, detail } = await verify(page, spec.expect, after, alerts, state);
  const obs: InteractionObservation = {
    id: obsId, kind: "interaction", at: new Date().toISOString(), interactionId: interaction.id,
    before: uiState(before), after: uiState(after), urlChanged, navigatedToPageId: samePage ? null : after.pageId,
    // Element diff only makes sense on the same page; after navigation everything is "new".
    newlyVisibleElementIds: samePage ? [...after.visible].filter((id) => !before.visible.has(id)) : [],
    newlyHiddenElementIds: samePage ? [...before.visible].filter((id) => !after.visible.has(id)) : [],
    validationMessages: alerts,
    outcome,
    outcomeDetail: detail + (status.length ? ` Status messages: ${status.map((s) => `"${s}"`).join(", ")}.` : ""),
  };
  state.observations.push(obs);
  state.onPageUpdated?.(before.pageId);
  if (!samePage) {
    const from = state.pages.get(before.pageId)!;
    if (!from.outgoingLinks.some((l) => l.kind === "observed-navigation" && l.viaElementId === el.id && l.toPageId === after.pageId)) {
      from.outgoingLinks.push({ fromPageId: from.id, toPageId: after.pageId, toUrlTemplate: after.urlTemplate, viaElementId: el.id, kind: "observed-navigation",
        evidence: { provenance: "browser-observed", status: "verified", confidence: "high", observationIds: [obsId], note: "navigation executed and observed" } });
    }
  }
  const mark = outcome === "expectation-failed" ? "✗" : "✓";
  log(`    ${mark}  ${spec.action} "${el.accessibleName}" → ${after.urlTemplate}${alerts.length ? ` [alerts: ${alerts.length}]` : ""} (${outcome})`);
  return obs;
}

/**
 * Pick a visible role=option by text. Preference: exact text, then "starts with", then "contains".
 * Helper rows such as 'Search "x"', 'Show more results', 'Add New Account' also contain the typed
 * text, so they are never chosen (the first Salesforce attempt would have clicked "Show more results").
 */
const HELPER_OPTION = /^(search|show more|show all|add new|new\s)/i;
async function pickOption(page: PwPage, value: string, timeout: number): Promise<void> {
  const want = value.trim().toLowerCase();
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const opts = page.getByRole("option");
    const texts = (await opts.allInnerTexts().catch(() => [] as string[])).map((t) => t.replace(/\s+/g, " ").trim());
    const lower = texts.map((t) => t.toLowerCase());
    const ok = (i: number) => !HELPER_OPTION.test(texts[i]!);
    let i = lower.findIndex((t, k) => t === want && ok(k));
    if (i < 0) i = lower.findIndex((t, k) => t.startsWith(want + " ") && ok(k));
    if (i < 0) i = lower.findIndex((t, k) => t.includes(want) && ok(k));
    if (i >= 0) { await opts.nth(i).click({ timeout }); return; }
    await page.waitForTimeout(250);
  }
  throw new Error(`No option matching "${value}" appeared within ${timeout} ms.`);
}

/** Custom dropdowns whose options can be read by opening them (native <select> options are read without clicking). */
export const isPeekable = (e: UIElement) => ["combobox", "listbox"].includes(e.role) && e.tag !== "select" && !e.sensitive && e.state.enabled;
/** Controls that only reveal UI: filter / sort / column panels, menus, tabs, disclosures. */
const REVEAL_NAME = /^(filters?|add filter|sort|display|group|columns?|options|more|view|show|advanced|customi[sz]e|actions?|bulk actions)\b/i;
const isReveal = (e: UIElement) => classifyRisk(e) === "safe" && e.role !== "link" &&
  ("aria-haspopup" in e.aria || "aria-expanded" in e.aria || e.role === "tab" || REVEAL_NAME.test(e.accessibleName.trim()));

type ProbeKind = "opener" | "reveal" | "peek" | "link" | "other";
const KIND_ORDER: ProbeKind[] = ["opener", "reveal", "peek", "link", "other"];

/**
 * Safe probes across the scanned pages, app-wide order: "New …" form openers first (they reveal use cases),
 * then UI reveals (filter / sort / menu panels, tabs), then dropdown peeks (read the options), then links to
 * pages not scanned yet. Pages the documents talk about go first within each kind. What a reveal or a form
 * opener shows is explored further (`revealDepth` levels): the parent clicks are replayed, then the child
 * is probed, e.g. Filter → Add Filter → the field dropdown's options. Nothing is ever typed, selected,
 * applied or saved. Elements a previous run (--resume) already probed are skipped.
 */
export async function runSafeProbes(state: RunState, page: PwPage, log: Log): Promise<void> {
  await openRecords(state, page, log);
  if (state.sessionExpired) return;
  // Pages a click led to (a "New …" form, an "Edit" form) are probed too, but only to read their dropdowns.
  const isFormPage = (p: { discoveredVia: string }) => p.discoveredVia === "observed-navigation";
  const probeable = (p: { urlTemplate: string }) => !state.isLoginUrl(new URL(p.urlTemplate, state.config.baseUrl).href) && !/^\/error\b/.test(p.urlTemplate);
  const pages = [...state.pages.values()].filter(probeable);
  const appOrigin = new URL(state.config.baseUrl).origin;
  const known = new Set(pages.flatMap((p) => [p.urlTemplate, ...p.aliases]));
  const templateOf = (href?: string) => { try { const u = new URL(href ?? ""); return u.origin === appOrigin ? toUrlTemplate(u.href, state.config).template : null; } catch { return null; } };
  const terms = priorityTerms(state.config);
  const pagePriority = (p: (typeof pages)[number]) => terms.filter((t) => `${p.urlTemplate.replace(/[\/_-]+/g, " ")} ${p.title} ${p.headings.join(" ")}`.toLowerCase().includes(t)).length;
  // --resume: clicks an earlier run could not place ("No unique, validated selector": menu items, which a reload
  // closes) are tried again instead of counting as done. Their old records are replaced by the new attempt.
  const stale = new Set(state.interactions.filter((i) => i.source === "safe-probe" && i.targetElementId && i.decision === "skipped-target-not-found").map((i) => i.id));
  if (stale.size) {
    for (let k = state.interactions.length - 1; k >= 0; k--) if (stale.has(state.interactions[k]!.id)) state.interactions.splice(k, 1);
    for (let k = state.observations.length - 1; k >= 0; k--) { const o = state.observations[k]!; if (o.kind === "interaction" && stale.has(o.interactionId)) state.observations.splice(k, 1); }
    log(`  retrying ${stale.size} click(s) an earlier run could not place`);
  }
  const tried = new Set(state.interactions.filter((i) => i.source === "safe-probe" && i.targetElementId).map((i) => i.targetElementId!));
  let n = Math.max(0, ...state.interactions.map((i) => Number(/^int_probe-(\d+)$/.exec(i.id)?.[1] ?? 0)));
  // Per app (UI profile): a widget's own parts that duplicate another control, never probed.
  const skipNames = new Set(state.config.ui.skipControlNames.map((n) => n.trim().toLowerCase()));
  const kindOf = (e: UIElement): ProbeKind | null => {
    // A dropdown's own arrow button duplicates the dropdown (peeked instead) and often times out.
    // Unlabeled buttons are skipped unless they say they open a menu (an icon-only "+" or "⋮").
    if (skipNames.has(e.accessibleName.trim().toLowerCase()) || (!e.accessibleName.trim() && e.role === "button" && !("aria-haspopup" in e.aria) && !("aria-expanded" in e.aria))) return null;
    if (e.framePath.length || !e.state.enabled || e.context.landmark?.startsWith("navigation")) return null;
    if (isPeekable(e) && e.state.visible) return "peek";
    if (classifyRisk(e) !== "safe") return null;
    if (isFormOpener(e.accessibleName) || isMenuFormOpener(e.role, e.accessibleName) || isEditOpener(e.role, e.accessibleName)) return "opener";
    if (isReveal(e)) return "reveal";
    if (e.role === "link") { const t = templateOf(e.href); return t && !known.has(t) ? "link" : null; }
    return "other";
  };

  // Refusals are recorded without opening anything: the element and its risk are already known.
  for (const pg of pages) {
    for (const id of pg.elementIds) {
      const el = state.elements.get(id)!;
      if (tried.has(id) || !["mutating", "destructive", "external"].includes(classifyRisk(el))) continue;
      recordRefusal(state, pg, el, ++n);
      tried.add(id);
    }
  }

  type Cand = { pg: (typeof pages)[number]; el: UIElement; kind: ProbeKind; prio: number; path: string[] };
  // Separate budgets: forms (every "New …"/"Add …"/"Edit" deserves opening), UI reveals, everything else.
  const budget = new Map<string, { main: number; reveal: number; forms: number }>();
  const spend = (pageId: string, kind: ProbeKind) => {
    const b = budget.get(pageId)!;
    const key = kind === "opener" ? "forms" : kind === "reveal" || kind === "peek" ? "reveal" : "main";
    if (b[key] <= 0) return false;
    b[key]--;
    return true;
  };
  const queue: Cand[] = [];
  const enqueuePages = (list: typeof pages) => {
    for (const pg of list) {
      const done = state.interactions.filter((i) => i.source === "safe-probe" && i.pageId === pg.id && i.decision === "executed").length;
      budget.set(pg.id, { main: Math.max(0, state.config.maxSafeProbesPerPage - done), reveal: state.config.maxRevealProbesPerPage, forms: state.config.maxFormOpenersPerPage });
      const prio = pagePriority(pg);
      for (const id of pg.elementIds) {
        const el = state.elements.get(id)!;
        const kind = !tried.has(id) && el.state.visible ? kindOf(el) : null;
        if (kind && (!isFormPage(pg) || kind === "peek")) queue.push({ pg, el, kind, prio, path: [] });
      }
    }
  };
  enqueuePages(pages);
  // What a click revealed on the same page that is worth exploring next: further reveals, dropdown peeks, form openers.
  // A "New" button can open a form (keep only its dropdowns) or a menu of forms (New → New Payment): keep those menu items too.
  const childrenOf = (parentKind: ProbeKind, revealed: string[]) => revealed.map((id) => state.elements.get(id)!).filter((e) => e && !tried.has(e.id))
    .map((e) => ({ e, kind: parentKind === "opener" ? (isPeekable(e) ? "peek" as const : e.role === "menuitem" && isMenuFormOpener(e.role, e.accessibleName) ? "opener" as const : null) : kindOf(e) }))
    .filter((x): x is { e: UIElement; kind: ProbeKind } => !!x.kind && (x.kind === "reveal" || x.kind === "peek" || x.kind === "opener"));
  // --resume: menus and panels an earlier run opened but did not finish (its children were never tried).
  const obsOf = new Map(state.observations.filter((o): o is InteractionObservation => o.kind === "interaction").map((o) => [o.interactionId, o]));
  const pageIds = new Set(pages.map((p) => p.id));
  let unfinished = 0;
  for (const i of [...state.interactions]) {
    const parent = i.targetElementId ? state.elements.get(i.targetElementId) : undefined;
    const o = obsOf.get(i.id);
    if (i.source !== "safe-probe" || i.decision !== "executed" || !parent?.state.visible || !o || o.navigatedToPageId || o.outcome === "error" || !pageIds.has(i.pageId)) continue;
    const pk = kindOf(parent);
    if (!pk || pk === "peek" || state.config.revealDepth < 1) continue;
    const pg = state.pages.get(i.pageId)!;
    for (const { e, kind } of childrenOf(pk, o.newlyVisibleElementIds)) {
      if (queue.some((q) => q.el.id === e.id)) continue;
      queue.push({ pg, el: e, kind, prio: pagePriority(pg), path: [parent.id] });
      unfinished++;
    }
  }
  if (unfinished) log(`  ${unfinished} control(s) inside menus/panels an earlier run opened but did not finish`);
  queue.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || b.prio - a.prio);
  log(`  ${queue.length} probe candidate(s): ${KIND_ORDER.map((k) => `${queue.filter((c) => c.kind === k).length} ${k}`).join(", ")}`);

  // Menu items that open forms ("New Appointment" in the app-wide New menu) are the same form on every page:
  // open each label once across the app.
  const formMenuLabel = (e: UIElement) => (e.role === "menuitem" && isMenuFormOpener(e.role, e.accessibleName) ? e.accessibleName.trim().toLowerCase() : null);
  const openedMenuForms = new Set(state.interactions.filter((i) => i.decision === "executed" && i.targetElementId)
    .map((i) => state.elements.get(i.targetElementId!)).map((e) => (e ? formMenuLabel(e) : null)).filter((x): x is string => !!x));
  const drain = async (): Promise<boolean> => {
    while (queue.length) {
      const c = queue.shift()!;
      const menuLabel = formMenuLabel(c.el);
      if (tried.has(c.el.id) || (menuLabel && openedMenuForms.has(menuLabel)) || !spend(c.pg.id, c.kind)) continue;
      if (menuLabel) openedMenuForms.add(menuLabel);
      tried.add(c.el.id);
      const url = new URL(c.pg.exampleUrls[0]!.replace(/=\*/g, "="), state.config.baseUrl).href;
      try {
        await page.goto(url, { waitUntil: "domcontentloaded" });
        if (c.path.length && !(await replay(state, page, c.path))) { log(`  skip "${c.el.accessibleName}": couldn't reopen what revealed it`); continue; }
      // A menu that closed again before its item could be clicked: open it once more.
      if (c.path.length && MENU_ROLES.includes(c.el.role) && c.el.accessibleName.trim()
        && !(await page.getByRole(c.el.role as Parameters<PwPage["getByRole"]>[0], { name: c.el.accessibleName.trim(), exact: true }).filter({ visible: true }).count().catch(() => 0))) {
        await replay(state, page, c.path.slice(-1));
      }
        const via = c.path.map((id) => `"${state.elements.get(id)?.accessibleName}"`).join(" → ");
        log(`  probe ${c.pg.urlTemplate} → ${via ? `${via} → ` : ""}${c.kind} "${c.el.accessibleName}"`);
        const o = await act(state, page, log, { source: "safe-probe", approved: false, action: "click", elementId: c.el.id, peek: c.kind === "peek" }, ++n);
        // Drill down: explore what this click revealed on the same page (panels, menus, form dropdowns).
        const revealed = o.outcome !== "error" && o.outcome !== "not-executed" && !o.navigatedToPageId ? o.newlyVisibleElementIds : [];
        if (revealed.length && c.path.length < state.config.revealDepth && c.kind !== "peek") {
          const children = childrenOf(c.kind, revealed);
          queue.unshift(...children.map(({ e, kind }) => ({ pg: c.pg, el: e, kind, prio: c.prio, path: [...c.path, c.el.id] })));
        }
      } catch (e) {
        if (e instanceof SessionExpiredError || state.sessionExpired) {
          log(`    ✗ session expired during probes: stopping and keeping what was collected. Log in again and run with --resume to continue.`);
          return false;
        }
        log(`    ✗  probe on "${c.el.accessibleName}" failed, continuing: ${(e as Error).message.split("\n")[0]}`);
      }
    }
    return true;
  };
  const pagesBefore = new Set(state.pages.keys());
  if (await drain()) {
    // Pages first reached by these clicks (forms a "New …" item opened, record pages): read their dropdowns too.
    const reached = [...state.pages.values()].filter((p) => !pagesBefore.has(p.id) && probeable(p));
    if (reached.length) { log(`  ${reached.length} page(s) reached by these clicks: reading their dropdowns`); enqueuePages(reached); await drain(); }
  }
  resolveLinkTargets(state);
}

/**
 * Lists whose rows open a record by click (not by link) hide their record pages from the crawl. For every
 * list page, click the first data row once and keep the page it opens (or the panel it shows) so record
 * pages get explored too (Edit, tabs, "Add …" menus). The row's content is never recorded: the interaction
 * is "first row of the list". Lists whose rows are links (already crawled) are skipped.
 */
/**
 * In the page: the first visible data row of a grid/table; mark what to click (its link, else its first text cell).
 * A string, not a function: tsx/esbuild wraps named inner functions in a `__name` helper that does not exist in
 * the browser, so a function here fails with "__name is not defined" under `pnpm discover` (not under Vitest).
 */
const MENU_ROLES = ["menuitem", "option", "menuitemcheckbox", "menuitemradio"];
/** In the page (a string, see FIND_FIRST_ROW_JS): click the single visible item with this role and exact label, without scrolling. */
const CLICK_MENU_ITEM_JS = `(role, name, inner) => {
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const label = (el) => (el.getAttribute("aria-label") || el.textContent || "").replace(/\\s+/g, " ").trim();
  const items = Array.from(document.querySelectorAll('[role="' + role + '"]')).filter((el) => vis(el) && label(el) === name);
  if (items.length !== 1) return items.length;
  const it = items[0];
  // The part that handles the click: the app's own (UI profile) first, then a link or button, else the item.
  for (const sel of inner.concat(["a", "button"])) { let t = null; try { t = it.querySelector(sel); } catch (e) {} if (t) { t.click(); return 1; } }
  it.click();
  return 1;
}`;
/** inner: CSS selectors of the part of a menu item that handles the click (UI profile menuItemClickSelectors). */
export async function clickMenuItemInPage(page: PwPage, role: string, name: string, inner: string[] = []): Promise<boolean> {
  const call = `(${CLICK_MENU_ITEM_JS})(${JSON.stringify(role)}, ${JSON.stringify(name)}, ${JSON.stringify(inner)})`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const n = await page.evaluate<number>(call).catch(() => -1);
    if (n === 1) return true;
    if (n > 1) return false; // ambiguous: leave it to the validated selectors
    await page.waitForTimeout(700); // the menu may still be opening
  }
  return false;
}

const ROW_SPOTS_FN = `(want, statusWords) => {
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const txt = (el) => (el.textContent || "").trim();
  document.querySelectorAll("[data-adap-row]").forEach((x) => x.removeAttribute("data-adap-row"));
  const all = Array.from(document.querySelectorAll('[role="row"], table tbody tr')).filter((r) =>
    vis(r) && !r.closest("thead") && !r.querySelector('th, [role="columnheader"]') && txt(r).length > 0
    && r.closest('[role="grid"], [role="treegrid"], [role="table"], table'));
  // Totals / summary rows ("$25,663,769  87%") sit above the records: they have no per-row checkbox when the
  // record rows do, or hold only numbers. Skip them.
  const box = (r) => !!r.querySelector('input[type=checkbox], [role=checkbox]');
  const numbersOnly = (r) => !/[A-Za-z]{2}/.test(txt(r));
  const rows = (all.some(box) ? all.filter(box) : all).filter((r) => !numbersOnly(r));
  // want: text the row must contain (a record this tool created), else the first data row.
  const row = want ? rows.find((r) => txt(r).toLowerCase().includes(want.toLowerCase())) : rows[0];
  if (!row) return { how: want ? "no-matching-row" : "no-list", rows: rows.length, spots: 0 };
  // Where a person would click to open the record, best first: a real link; text that looks clickable
  // (pointer cursor, not a checkbox/button/menu); then the text cells in column order. Up to 4 spots.
  const spots = [];
  const add = (el) => { if (el && vis(el) && txt(el) && !spots.includes(el) && !spots.some((s) => s.contains(el) || el.contains(s)) && spots.length < 4) spots.push(el); };
  add(row.querySelector("a[href]:not([href^='javascript']):not([href='#']):not([href^='mailto']):not([href^='tel']):not([href^='mailto']):not([href^='tel'])"));
  for (const el of Array.from(row.querySelectorAll("a, span, div, [role=link]"))) {
    if (el.closest("button, [role=button], [role=checkbox], input, [role=menu], a[href^='mailto'], a[href^='tel']")) continue;
    if (getComputedStyle(el).cursor === "pointer" && el.children.length <= 2) add(el);
  }
  // Text cells: name-like first (letters, not a status badge such as "N/A", "Open", "Won"), then the rest in column order.
  const cells = Array.from(row.querySelectorAll('[role="gridcell"], [role="cell"], td')).filter((c) => !c.querySelector("input, button, [role=checkbox], a[href^='mailto'], a[href^='tel']"));
  const statuses = new Set(["n/a", "none", "yes", "no", "open", "closed", "won", "lost", "success", "failed", "pending", "active", "inactive"].concat(statusWords || []).map((w) => w.toLowerCase()));
  const badge = (c) => statuses.has(txt(c).toLowerCase()) || /^\\d+ ?\\w*$/.test(txt(c)) || !/[A-Za-z]{3}/.test(txt(c));
  for (const c of cells.filter((c) => !badge(c))) add(c);
  for (const c of cells) add(c);
  if (!spots.length) spots.push(row);
  spots.forEach((el, i) => el.setAttribute("data-adap-row", String(i)));
  return { how: row.querySelector("a[href]:not([href^='javascript']):not([href='#']):not([href^='mailto']):not([href^='tel']):not([href^='mailto']):not([href^='tel'])") ? "row-link" : "cell", rows: rows.length, spots: spots.length };
}`;
/** The in-page script that marks the first record row's click spots; statusWords from the UI profile. */
export const findFirstRowJs = (statusWords: string[] = []) => `(${ROW_SPOTS_FN})(null, ${JSON.stringify(statusWords)})`;
export const FIND_FIRST_ROW_JS = findFirstRowJs();

async function openRecords(state: RunState, page: PwPage, log: Log): Promise<void> {
  // Opening a record is following a link: a scoped crawl at depth 0 stays on its own pages.
  if (state.config.crawl === "scoped" && state.config.relatedDepth < 1) return;
  const lists = [...state.pages.values()].filter((p) => !p.urlTemplate.includes("{") && p.discoveredVia !== "record-open" && p.discoveredVia !== "observed-navigation"
    && !state.isLoginUrl(new URL(p.urlTemplate, state.config.baseUrl).href)
    // Failed attempts, and clicks that opened nothing, are retried; a list whose record was opened is done.
    && !state.interactions.some((i) => i.pageId === p.id && i.targetQuery?.role === "row" && i.decision === "executed"
      && state.observations.some((o) => o.kind === "interaction" && o.interactionId === i.id && !!o.navigatedToPageId)));
  let n = Math.max(0, ...state.interactions.map((i) => Number(/^int_row-(\d+)$/.exec(i.id)?.[1] ?? 0)));
  for (const pg of lists) {
    try {
      await page.goto(new URL(pg.exampleUrls[0]!.replace(/=\*/g, "="), state.config.baseUrl).href, { waitUntil: "domcontentloaded" });
      await settle(page, state.config.busySelectors);
      if (state.isLoginUrl(page.url())) {
        if (state.recoverSession && await state.recoverSession(page)) continue; // this list is retried on the next resume
        state.sessionExpired = true; log("    ✗ session expired while opening records: stopping."); return;
      }
      // In the page: the first visible data row of a grid/table; mark what to click (its link, else its first text cell).
      const found = await page.evaluate<{ how: string; rows: number; spots: number }>(findFirstRowJs(state.config.ui.rowStatusWords))
        .catch((e: Error) => ({ how: `error: ${e.message.split("\n")[0]}`, rows: 0, spots: 0 }));
      const record = (decision: UserInteraction["decision"], reason: string) => {
        state.interactions.push({ id: `int_row-${++n}`, source: "safe-probe", pageId: pg.id, targetElementId: null, targetQuery: { role: "row", name: "first row of the list", match: "exact" },
          action: "click", risk: "safe", decision, decisionReason: reason });
        return `int_row-${n}`;
      };
      if (found.how !== "row-link" && found.how !== "cell" && found.how !== "row") { record("skipped-target-not-found", `No record list found (${found.how}).`); continue; }
      const obsId = state.newObservationId();
      const urlBefore = page.url();
      const before = await snapshot(state, page, obsId);
      // Try each likely spot until one opens the record; the list is reloaded between tries if a click changed it.
      let how = "";
      for (let k = 0; k < Math.max(1, found.spots); k++) {
        const target = page.locator(`[data-adap-row="${k}"]`).first();
        if (!(await target.isVisible().catch(() => false))) break;
        await target.click({ timeout: state.config.actionTimeoutMs }).catch(() => {});
        await settle(page, state.config.busySelectors);
        how += `${how ? "; " : ""}clicked spot ${k + 1} of ${found.spots}`;
        if (page.url().split("#")[0] !== urlBefore.split("#")[0] || state.isLoginUrl(page.url())) break;
      }
      // Some grids open a record on double-click only.
      const first = page.locator('[data-adap-row="0"]').first();
      if (page.url().split("#")[0] === urlBefore.split("#")[0] && !state.isLoginUrl(page.url()) && await first.isVisible().catch(() => false)) {
        await first.dblclick({ timeout: state.config.actionTimeoutMs }).catch(() => {});
        await settle(page, state.config.busySelectors);
        how += ", then double-clicked the first";
      }
      if (state.isLoginUrl(page.url())) {
        if (state.recoverSession && await state.recoverSession(page)) continue;
        state.sessionExpired = true; return;
      }
      const urlChanged = page.url().split("#")[0] !== urlBefore.split("#")[0];
      const { page: tpg, isNew } = urlChanged ? state.pageFor(page.url(), "observed-navigation") : { page: pg, isNew: false };
      if (urlChanged && isNew) tpg.discoveredVia = "record-open";
      const after = await snapshot(state, page, obsId);
      const id = record("executed", `Opened the first record of the list (navigation only): ${how}; ${found.rows} row(s) visible.`);
      state.observations.push({
        id: obsId, kind: "interaction", at: new Date().toISOString(), interactionId: id,
        before: { pageId: pg.id, url: sanitizedUrl(urlBefore), urlTemplate: pg.urlTemplate, title: pg.title, visibleElementCount: before.visible.size },
        after: { pageId: after.pageId, url: sanitizedUrl(page.url()), urlTemplate: after.urlTemplate, title: after.title, visibleElementCount: after.visible.size },
        urlChanged, navigatedToPageId: after.pageId !== pg.id ? after.pageId : null,
        newlyVisibleElementIds: after.pageId === pg.id ? [...after.visible].filter((x) => !before.visible.has(x)) : [],
        newlyHiddenElementIds: [], validationMessages: [], outcome: "no-expectation", outcomeDetail: urlChanged ? "opened a record page" : "same page",
      });
      if (after.pageId !== pg.id && !pg.outgoingLinks.some((l) => l.toPageId === after.pageId && !l.viaElementId)) {
        pg.outgoingLinks.push({ fromPageId: pg.id, toPageId: after.pageId, toUrlTemplate: after.urlTemplate, kind: "observed-navigation",
          evidence: { provenance: "browser-observed", status: "verified", confidence: "high", observationIds: [obsId], note: "first row of the list clicked" } });
      }
      log(`  record ${pg.urlTemplate} → ${urlChanged ? after.urlTemplate : "(same page: panel)"}`);
      state.onPageUpdated?.(pg.id);
      if (after.pageId !== pg.id) state.onPageUpdated?.(after.pageId);
    } catch (e) {
      if (e instanceof SessionExpiredError || state.sessionExpired) { log("    ✗ session expired while opening records: stopping."); return; }
      const msg = (e as Error).message.split("\n")[0]!;
      state.interactions.push({ id: `int_row-${++n}`, source: "safe-probe", pageId: pg.id, targetElementId: null, targetQuery: { role: "row", name: "first row of the list", match: "exact" },
        action: "click", risk: "safe", decision: "skipped-target-not-found", decisionReason: `Opening a record failed: ${msg}` });
      log(`    ✗  opening a record on ${pg.urlTemplate} failed, continuing: ${msg}`);
    }
  }
}

/** Re-open the panels/menus that revealed an element (clicks only, not recorded as interactions). */
async function replay(state: RunState, page: PwPage, path: string[]): Promise<boolean> {
  await settle(page, state.config.busySelectors);
  for (const id of path) {
    const el = state.elements.get(id);
    const t = el ? await targetFor(page, el, [...state.selectors.values()]) : null;
    if (!t) return false;
    await t.target.click({ timeout: state.config.actionTimeoutMs }).catch(() => {});
    await settle(page, state.config.busySelectors);
  }
  return true;
}

/** A risky element the probes deliberately did not click, so the story can list what was NOT tried. */
function recordRefusal(state: RunState, pg: { id: string; urlTemplate: string; title: string; exampleUrls: string[] }, el: UIElement, index: number): void {
  const risk = classifyRisk(el);
  const decision = policy(state.config.environment, risk, "safe-probe", false);
  const interaction: UserInteraction = {
    id: `int_probe-${index}`, source: "safe-probe", pageId: pg.id, targetElementId: el.id, action: "click",
    risk, decision: decision.decision, decisionReason: decision.reason,
  };
  state.interactions.push(interaction);
  state.observations.push({
    id: state.newObservationId(), kind: "interaction", at: new Date().toISOString(), interactionId: interaction.id,
    before: { pageId: pg.id, url: pg.exampleUrls[0]!, urlTemplate: pg.urlTemplate, title: pg.title, visibleElementCount: 0 },
    after: null, urlChanged: false, navigatedToPageId: null, newlyVisibleElementIds: [], newlyHiddenElementIds: [], validationMessages: [],
    outcome: "not-executed", outcomeDetail: decision.reason,
  });
}

/** Approved (and unapproved) scenarios from the config. */
/**
 * Scenario step "open-record": open the list row whose text contains `name`, a record this tool created
 * (the name must start with the testDataPrefix, so nobody else's record is opened by a scenario on purpose).
 * Clicks the same spots as openRecords (link, clickable text, cells) until the page changes.
 */
export async function openOwnedRecord(state: RunState, page: PwPage, log: Log, sc: Scenario, index: number, name: string): Promise<boolean> {
  const id = `int_${sc.id}-${index}`.toLowerCase().replace(/[^a-z0-9_-]/g, "-");
  const interaction: UserInteraction = { id, scenarioId: sc.id, source: "approved-scenario", pageId: "", targetElementId: null,
    targetQuery: { role: "row", name, match: "prefix" }, action: "click", risk: "safe", decision: "executed", decisionReason: "" };
  const prefix = state.config.testDataPrefix;
  const obsId = state.newObservationId();
  const before = await snapshot(state, page, obsId);
  interaction.pageId = before.pageId;
  state.interactions.push(interaction);
  const fail = (reason: string) => {
    interaction.decision = "skipped-target-not-found"; interaction.decisionReason = reason;
    log(`    ✗  open "${name}": ${reason}`);
    return false;
  };
  if (!sc.approved) return fail("Scenario is not approved.");
  if (!name.toLowerCase().startsWith(prefix.toLowerCase())) return fail(`Only records named "${prefix}…" (created by this tool) are opened by scenarios.`);
  // The list may still be loading or filtering after a search: look for the row for a few seconds.
  let found = { how: "no-list", rows: 0, spots: 0 };
  for (let k = 0; k < 8 && found.spots === 0; k++) {
    found = await page.evaluate<{ how: string; rows: number; spots: number }>(`(${ROW_SPOTS_FN})(${JSON.stringify(name)}, ${JSON.stringify(state.config.ui.rowStatusWords)})`).catch(() => found);
    if (!found.spots) await page.waitForTimeout(750);
  }
  if (!found.spots) return fail(`No row containing "${name}" (${found.how}, ${found.rows} row(s) on screen).`);
  const urlBefore = page.url();
  let how = "";
  for (let k = 0; k < found.spots; k++) {
    const t = page.locator(`[data-adap-row="${k}"]`).first();
    if (!(await t.isVisible().catch(() => false))) break;
    await t.click({ timeout: state.config.actionTimeoutMs }).catch(() => {});
    await settle(page, state.config.busySelectors);
    how += `${how ? "; " : ""}clicked spot ${k + 1}`;
    if (page.url().split("#")[0] !== urlBefore.split("#")[0]) break;
  }
  if (page.url().split("#")[0] === urlBefore.split("#")[0]) {
    await page.locator('[data-adap-row="0"]').first().dblclick({ timeout: state.config.actionTimeoutMs }).catch(() => {});
    await settle(page, state.config.busySelectors);
    how += ", then double-clicked";
  }
  const after = await snapshot(state, page, obsId);
  const opened = after.pageId !== before.pageId;
  interaction.decisionReason = `Opened the row containing "${name}": ${how}.`;
  state.observations.push({
    id: obsId, kind: "interaction", at: new Date().toISOString(), interactionId: id,
    before: uiState(before), after: uiState(after), urlChanged: page.url() !== urlBefore, navigatedToPageId: opened ? after.pageId : null,
    newlyVisibleElementIds: opened ? [] : [...after.visible].filter((x) => !before.visible.has(x)), newlyHiddenElementIds: [], validationMessages: [],
    outcome: opened ? "expectation-met" : "expectation-failed", outcomeDetail: opened ? `opened ${after.urlTemplate}` : "the row click opened nothing",
  });
  log(`    ${opened ? "✓" : "✗"}  open "${name}" → ${opened ? after.urlTemplate : "nothing opened"}`);
  return opened;
}

export async function runScenarios(state: RunState, page: PwPage, scenarios: Scenario[], log: Log): Promise<void> {
  // Letters + digits on purpose: a digits-only tag looks like a phone number and gets masked by clean().
  const runTag = Date.now().toString(36); // e.g. "mh8x2k1q"
  for (const sc of scenarios) {
    log(`  scenario "${sc.title}"${sc.approved ? "" : " (NOT approved)"}`);
    try {
    if (sc.resetBefore && sc.approved && state.config.resetEndpoint && state.config.environment === "demo") {
      await page.request.post(new URL(state.config.resetEndpoint, state.config.baseUrl).href);
    }
    await page.goto(new URL(sc.startPath, state.config.baseUrl).href, { waitUntil: "domcontentloaded" });
    await settle(page, state.config.busySelectors);
    const dateFormat = await appDateFormat(page);
    const prefix = state.config.testDataPrefix;
    let openedOwned = false; // did this scenario open a record named "<prefix>…"?
    for (const [i, step] of sc.steps.entries()) {
      if (step.action === "open-record") {
        const name = resolveValue(step.target.name, { runTag, dateFormat });
        const opened = await openOwnedRecord(state, page, log, sc, i + 1, name);
        if (opened) { openedOwned = true; continue; }
        if (i < sc.steps.length - 1) log(`    stopping scenario after step ${i + 1} (record not opened)`);
        break;
      }
      // Optional steps (a confirmation button that may not appear) are skipped when absent, without the
      // reload act() does for missing targets: a reload would close the dialog the next optional step needs.
      if (step.optional && !(await page.getByRole(step.target.role as Parameters<PwPage["getByRole"]>[0], { name: step.target.name, exact: step.target.match !== "prefix" })
        .filter({ visible: true }).count().catch(() => 0))) {
        log(`    · optional ${step.action} "${step.target.name}": not on screen, skipped`);
        continue;
      }
      state.acceptNextDialog = sc.approved && step.acceptDialog;
      const value = step.value != null ? resolveValue(step.value, { runTag, dateFormat }) : undefined;
      const obs = await act(state, page, log, {
        source: "approved-scenario", scenarioId: sc.id, approved: sc.approved, action: step.action as Exclude<typeof step.action, "open-record">, query: step.target,
        owned: { required: sc.ownedRecordsOnly, opened: openedOwned, prefix },
        ...(value != null ? { value } : {}), ...(step.expect ? { expect: step.expect } : {}),
      }, i + 1);
      if (step.action === "click" && step.target.name.toLowerCase().startsWith(prefix.toLowerCase()) && (obs.outcome === "expectation-met" || obs.outcome === "no-expectation")) openedOwned = true;
      state.acceptNextDialog = false;
      if (obs.outcome === "not-executed" || obs.outcome === "error" || obs.outcome === "expectation-failed") {
        if (i < sc.steps.length - 1) log(`    stopping scenario after step ${i + 1} (${obs.outcome})`);
        break;
      }
    }
    } catch (e) {
      if (e instanceof SessionExpiredError || state.sessionExpired) { log(`    ✗ session expired: stopping scenarios. Log in again to continue.`); break; }
      log(`    ✗  scenario crashed, continuing with the next one: ${(e as Error).message.split("\n")[0]}`);
    }
  }
  resolveLinkTargets(state);
}

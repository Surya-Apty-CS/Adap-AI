/**
 * Knowledge-pack builder: discovery run + baseline story + human catalog → KnowledgePack.
 * Only observed, verified processes become guides (AI suggestions stay out until verified).
 */
import {
  type ApplicationStory, type DiscoveryRun, type ElementRef, type GuideStepTemplate, type InteractionObservation, KnowledgePack,
  type NavEdge, type ProcessGuide, type UIElement, toUrlTemplate,
} from "@adap/shared";
import type { DiscoveryConfig } from "./config.js";
import { isPlaceholderName, labelFromKeys } from "@adap/dom-engine";
import { classifyRisk, isFormOpener, isMenuFormOpener } from "./risk.js";

/**
 * What to call a control in guides: its accessible name; for empty or placeholder names ("Select One")
 * the caption shown next to it ("Start Date"), else its id/name key humanised. "" when nothing is usable.
 */
export function fieldLabel(e: Pick<UIElement, "accessibleName" | "stableAttributes" | "context"> & { visualLabel?: string | undefined; labelSource?: string | undefined }): string {
  // A reviewer's label wins, also over a name that is really the field's current value ("Net 30").
  if (e.labelSource === "review" && e.visualLabel?.trim()) return e.visualLabel.trim();
  const name = e.accessibleName.trim().replace(/\s*\*$/, "");
  if (!isPlaceholderName(name)) return name;
  if (e.visualLabel?.trim()) return e.visualLabel.trim();
  const attrs = e.stableAttributes as Record<string, string | undefined>;
  return labelFromKeys([attrs.name, attrs.id, ...(e.context.ancestors ?? []).flatMap((a) => [a.attrs?.name, a.attrs?.id])]) ?? "";
}

/** A date picker (native, or a calendar widget such as PrimeNG p-calendar / a "datepicker" wrapper). */
function isDatePicker(e: Pick<UIElement, "inputType" | "stableAttributes" | "context">): boolean {
  if (e.inputType && /^(date|datetime-local|month|week|time)$/.test(e.inputType)) return true;
  const keys = [e.stableAttributes.id, e.stableAttributes.name, ...(e.context.ancestors ?? []).flatMap((a) => [a.tag, a.attrs?.id, a.attrs?.name])];
  return keys.some((k) => !!k && /calendar|date-?picker|datepicker|datetime/i.test(k));
}

const VERB_TEXT: Record<string, (name: string, role: string) => string> = {
  click: (n, r) => (r === "link" ? `Click the **${n}** link` : `Click **${n}**`),
  fill: (n) => `Enter **${n}**`,
  select: (n) => `Choose a value for **${n}**`,
  choose: (n) => `Choose a value for **${n}**`,
  lookup: (n) => `Search for and select **${n}**`,
  check: (n) => `Tick **${n}**`,
  navigate: (n) => `Go to **${n}**`,
  date: (n) => `Pick a date for **${n}**`,
};

/**
 * The balloon text for a step on element e. Unnamed controls say what they are ("Pick a date",
 * "Choose a value") without a fake name; the extension fills in the live label when it finds one.
 */
function stepText(action: string, e: UIElement): string {
  const label = fieldLabel(e);
  const input = ["fill", "select", "choose", "lookup"].includes(action);
  const verb = input && isDatePicker(e) ? "date" : action;
  // No label at all: "this field" is a placeholder the extension swaps for the live label (relabelInstruction).
  return (VERB_TEXT[verb] ?? VERB_TEXT.click!)(label || (input || action === "check" ? "this field" : "this"), e.role) + ".";
}

/** How the extension can find the field by its label when stored selectors stop matching. */
function targetOf(e: UIElement): GuideStepTemplate["target"] | undefined {
  const label = fieldLabel(e);
  if (!label) return undefined;
  const area = e.context.dialog ?? e.context.form ?? e.context.heading;
  return { label, role: e.role, match: "exact", ...(area ? { area } : {}) };
}

/**
 * Attach verified elements to label anchors where discovery saw a matching field (same accessible name,
 * and role if the anchor names one). Anchors without a match stay label-only: the runtime then finds
 * them by accessible name on the live page.
 */
type AnchorFinder = (label: string, role: string | undefined, match: string) => { ref?: ElementRef; pages: string[] };
function resolveAnchors<T>(value: T, find: AnchorFinder): T {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      const o = { ...(v as Record<string, unknown>) };
      for (const k of Object.keys(o)) o[k] = walk(o[k]);
      if (typeof o.label === "string" && "match" in o) {
        const { ref, pages } = find(o.label, o.role as string | undefined, String(o.match));
        if (pages.length) o.pageTemplates = pages;
        if (ref && !o.element) o.element = ref;
      }
      return o;
    }
    return v;
  };
  return walk(value) as T;
}

/** Content-only pack: document-sourced guidance before (or without) any discovery run. */
export function buildContentPack(config: DiscoveryConfig): KnowledgePack {
  const c = config.content;
  return KnowledgePack.parse({
    appId: config.appId, appName: config.appName, origin: new URL(config.baseUrl).origin,
    generatedAt: new Date().toISOString(), runId: "content-only",
    homeTemplate: toUrlTemplate(new URL(config.knownRoutes[0] ?? "/", config.baseUrl).href, config).template,
    pages: [], nav: [], processes: [],
    glossary: [...config.catalog.glossary.map((g) => ({ ...g, source: config.catalog.textSource })), ...c.glossary.map((g) => ({ ...g, source: "catalog" as const }))],
    notes: ["Content-only pack: no discovery run yet; anchors are resolved by label on the live page."],
    sources: c.sources, checklists: c.checklists, tips: c.tips, rules: c.rules,
  });
}

const ERROR_PAGE = /(^|\/)(error|errors|404|500|not-?found|access-?denied|unauthori[sz]ed)(\/|$)/i;
/** Another page of the same record (overview → details of one property): not "pick a record". */
const sameRecord = (from: string, to: string) => from.includes("{") && to.includes("{") && from.split("/").slice(0, 3).join("/") === to.split("/").slice(0, 3).join("/");

export function buildKnowledge(run: DiscoveryRun, story: ApplicationStory, config: DiscoveryConfig): KnowledgePack {
  const cat = config.catalog;
  const origin = new URL(config.baseUrl).origin;
  const el = new Map(run.elements.map((e) => [e.id, e]));
  const pageById = new Map(run.pages.map((p) => [p.id, p]));
  const tplOf = (pageId: string | null | undefined) => (pageId ? pageById.get(pageId)?.urlTemplate : undefined);
  const obsByInt = new Map(run.observations.filter((o): o is InteractionObservation => o.kind === "interaction").map((o) => [o.interactionId, o]));
  const selsByEl = new Map<string, typeof run.selectors>();
  for (const s of run.selectors) (selsByEl.get(s.elementId) ?? selsByEl.set(s.elementId, []).get(s.elementId)!).push(s);
  const inNav = (e: UIElement) => !!e.context.landmark?.startsWith("navigation");
  /** A link that sits in a table row / grid cell / list item: one record among many. */
  const inRecordList = (e: UIElement) =>
    e.context.ancestors.some((a) => ["td", "th", "tr", "li"].includes(a.tag) || ["row", "gridcell", "cell", "rowheader", "listitem"].includes(a.role ?? "")) ||
    // Component-based tables (Salesforce lightning-datatable / list views): the cell is deeper than 4 ancestors.
    e.context.shadowHosts.some((h) => /datatable|data-table|grid|list-view|listview|related-list/i.test(h));

  const refOf = (e: UIElement): ElementRef => ({
    elementId: e.id, role: e.role, name: e.accessibleName, framePath: e.framePath,
    selectors: (selsByEl.get(e.id) ?? [])
      .filter((s) => s.validation.unique && s.validation.resolvesToTarget && s.validation.stableAcrossReload !== false)
      .sort((a, b) => a.rank - b.rank)
      .map((s) => ({ strategy: s.strategy, value: s.value, shadowHostPath: s.shadowHostPath })),
  });

  // ------------------------------------------------ pages
  // Error pages ("/error", "/404") are where a click went wrong, not places to guide anyone to.
  const appPages = run.pages.filter((p) => p.urlTemplate.startsWith("/") && !ERROR_PAGE.test(p.urlTemplate));
  const pages: KnowledgePack["pages"] = appPages.map((p) => ({
    template: p.urlTemplate,
    title: p.title,
    purpose: cat.pagePurposes[p.urlTemplate] ?? `The "${p.title}" page.`,
    ...(p.urlTemplate.includes("{") ? {} : { directPath: p.urlTemplate }),
    names: [] as string[], openers: [],
  }));

  // ------------------------------------------------ navigation graph
  const nav: NavEdge[] = [];
  for (const p of appPages) {
    // Records opened by clicking a list row (no link element): the user picks a record from the list.
    for (const l of p.outgoingLinks.filter((x) => !x.viaElementId && x.toPageId && x.toPageId !== p.id)) {
      const to = tplOf(l.toPageId);
      if (to && !sameRecord(p.urlTemplate, to) && !nav.some((e) => e.from === p.urlTemplate && e.to === to)) nav.push({ from: p.urlTemplate, to, kind: "choice", label: "a record from the list", inNavigation: false, observed: true });
    }
    const byTarget = new Map<string, typeof p.outgoingLinks>();
    for (const l of p.outgoingLinks) {
      const to = tplOf(l.toPageId);
      if (!to || l.toPageId === p.id || !l.viaElementId || ERROR_PAGE.test(to)) continue;
      (byTarget.get(to) ?? byTarget.set(to, []).get(to)!).push(l);
    }
    for (const [to, links] of byTarget) {
      // Navigation may only use safe elements: a route must never pass through Save / Create / Delete
      // (an observed scenario's Save navigates to the new record, but it is not a way to get there).
      const viaEls = [...new Set(links.map((l) => l.viaElementId!))].map((id) => el.get(id)!).filter((e) => e && classifyRisk(e) === "safe");
      const nonNav = viaEls.filter((e) => !inNav(e));
      if (to.includes("{") && nonNav.some(inRecordList)) {
        // Many links to one record template (rows of a list): the user picks one.
        nav.push({ from: p.urlTemplate, to, kind: "choice", label: "a record from the list", inNavigation: false, observed: links.some((l) => l.kind === "observed-navigation") });
        continue;
      }
      const score = (e: UIElement) => (links.some((l) => l.viaElementId === e.id && l.kind === "observed-navigation") ? 2 : 0) + (inNav(e) ? 1 : 0);
      const best = viaEls.filter((e) => refOf(e).selectors.length).sort((a, b) => score(b) - score(a))[0];
      if (!best) continue;
      nav.push({
        from: p.urlTemplate, to, kind: "link", element: refOf(best), label: best.accessibleName, inNavigation: inNav(best),
        observed: links.some((l) => l.viaElementId === best.id && l.kind === "observed-navigation"),
      });
    }
  }

  // Page names (what users call a page) from the links that lead to it, most used first; then its heading.
  // Record pages ({id}) are named by their title: links to them carry record names ("Acme renewal") or actions.
  const GENERIC_NAV = /^(home|back|next|previous|more|menu|view|open|details|link|click here|cancel|close|save|edit|done|new|add|\d+\+?)$/i;
  // Words on many pages name none of them: a help widget's heading, an empty-list message, the app's own name.
  const shared = (xs: string[]) => { const n = new Map<string, number>(); for (const x of xs) n.set(x.toLowerCase(), (n.get(x.toLowerCase()) ?? 0) + 1); return (x: string) => (n.get(x.toLowerCase()) ?? 0) >= 3; };
  const headingShared = shared(appPages.flatMap((p) => [...new Set(p.headings.map((h) => h.trim()))]));
  // The part of the tab title that says which page this is ("Acme | Dashboard" → "Dashboard").
  const titleTail = (t: string) => t.split(/\s+[|–—]\s+/).map((x) => x.trim()).filter(Boolean).at(-1) ?? "";
  const tailShared = shared(appPages.map((p) => titleTail(p.title)));
  for (const pg of pages) {
    const counts = new Map<string, number>();
    for (const e of nav) if (e.to === pg.template && e.kind === "link" && e.label.trim() && e.label.length <= 40 && !GENERIC_NAV.test(e.label.trim())) counts.set(e.label.trim(), (counts.get(e.label.trim()) ?? 0) + 1);
    const src = appPages.find((p) => p.urlTemplate === pg.template)!;
    const heading = src.headings.map((h) => h.trim()).find((h) => h && h.length <= 40 && !headingShared(h));
    const tail = titleTail(src.title);
    const fromTitle = tail && tail !== src.title.trim() && !tailShared(tail) ? [tail] : [];
    pg.names = pg.template.includes("{") ? [] : [...new Set([...[...counts].sort((a, b) => b[1] - a[1]).map(([n]) => n), ...fromTitle, ...(heading ? [heading] : [])])].slice(0, 4);
    // No purpose from the catalog: say at least what the page is, in its own name rather than the raw tab title.
    if (!cat.pagePurposes[pg.template]) pg.purpose = `The "${pg.names[0] ?? fromTitle[0] ?? src.title}" page.`;
    pg.openers = src.elementIds.map((id) => el.get(id)!).filter((e) => e && e.role === "button" && e.framePath.length === 0 && e.state.visible && isFormOpener(e.accessibleName) && refOf(e).selectors.length)
      .slice(0, 3).map((e) => ({ label: e.accessibleName.trim(), element: refOf(e) }));
  }

  // A page's other names never take another page's main name ("Log Event" is the list; its form is "Add Event").
  const mains = new Map(pages.filter((p) => p.names[0]).map((p) => [p.names[0]!.toLowerCase(), p.template]));
  for (const pg of pages) pg.names = pg.names.filter((n, i) => i === 0 || (mains.get(n.toLowerCase()) ?? pg.template) === pg.template);

  // ------------------------------------------------ processes
  const scenarioPurpose = new Map(config.scenarios.map((s) => [s.id, s.purpose]));
  const processes: ProcessGuide[] = [];
  const skipped: string[] = [];
  for (const proc of story.baseline.processes) {
    const sid = proc.id.replace(/^proc_/, "");
    const c = cat.processes[sid];
    // A catalog entry is the admin's approval to show this process to users (POC decision: admin review).
    if (!c) { skipped.push(`${sid}: verified, but no catalog entry (not approved for users)`); continue; }
    const ints = run.interactions.filter((i) => i.scenarioId === sid);
    const steps: GuideStepTemplate[] = [];
    for (const [n, st] of proc.steps.entries()) {
      const e = el.get(st.elementId)!;
      const it = ints.find((i) => i.targetElementId === st.elementId && i.action === st.action);
      const o = it ? obsByInt.get(it.id) : undefined;
      const pageTemplate = tplOf(it?.pageId) ?? tplOf(proc.startPageId)!;
      const navTo = tplOf(o?.navigatedToPageId);
      const linkTarget = e.href ? toUrlTemplate(e.href, config).template : undefined;
      const isRecordPick = st.action === "click" && e.role === "link" && !inNav(e) && inRecordList(e) && !!navTo?.includes("{") && !!linkTarget?.includes("{");
      const base = {
        id: `${sid}-${n + 1}`, action: st.action, pageTemplate, ordering: st.ordering, ...(st.group ? { group: st.group } : {}),
        status: st.evidence.status,
      };
      if (isRecordPick) {
        steps.push({ ...base, kind: "choose-record", instruction: c?.chooseRecordText ?? "Open the record you want from the list.",
          required: true, skipIfFilled: false, completion: { kind: "url", urlTemplate: navTo! }, recordLinkTemplate: linkTarget! });
        continue;
      }
      const isInput = ["fill", "select", "choose", "lookup", "check"].includes(st.action);
      const hint = c?.stepHints[e.accessibleName] ?? c?.stepHints[fieldLabel(e)];
      steps.push({
        ...base, kind: "action", element: refOf(e),
        instruction: stepText(st.action, e),
        ...(isInput && isPlaceholderName(e.accessibleName) && targetOf(e) ? { target: targetOf(e)! } : {}),
        ...(hint ? { detail: hint } : {}),
        required: isInput ? e.state.required : true,
        // Only for fields that were empty when discovered: on edit forms values are pre-filled by design.
        skipIfFilled: isInput && st.action !== "check" && e.state.hasValue === false,
        completion: navTo ? { kind: "url", urlTemplate: navTo } : { kind: isInput ? "value" : "click" },
      });
    }
    const start = tplOf(proc.startPageId)!;
    // Validation messages seen by validation-check scenarios on any page this process passes through.
    const stepPages = new Set(steps.map((x) => x.pageTemplate));
    const tips = run.interactions
      .filter((i) => i.scenarioId && scenarioPurpose.get(i.scenarioId) === "validation-check" && stepPages.has(tplOf(i.pageId) ?? ""))
      .flatMap((i) => {
        const o = obsByInt.get(i.id);
        if (o?.validationMessages.length) return o.validationMessages;
        // Not exposed as an alert (e.g. Salesforce inline field errors): use the text the check verified.
        const t = i.expectation?.validationMessageIncludes ?? i.expectation?.textVisible;
        return o?.outcome === "expectation-met" && t ? [t] : [];
      });
    const requiredNames = steps.filter((s) => s.kind === "action" && s.required && s.action !== "click").map((s) => fieldLabel(el.get(s.element!.elementId) ?? { accessibleName: s.element!.name, stableAttributes: {}, context: { ancestors: [], shadowHosts: [], inClosedShadowRoot: false } })).filter(Boolean);
    const lastNav = steps.at(-1)?.completion.urlTemplate;
    processes.push({
      id: sid,
      title: c?.title ?? proc.name,
      summary: c?.summary ?? proc.name,
      description: c?.description ?? `${proc.name}.`,
      aliases: c?.aliases ?? [],
      verbs: c?.verbs ?? [proc.name.split(/\s+/)[0]!.toLowerCase()],
      terms: c?.terms ?? [],
      startPageTemplate: start,
      prerequisites: requiredNames.length ? [`Have these ready: ${requiredNames.join(", ")}.`] : [],
      steps,
      outcome: c?.outcome ?? (lastNav ? `When it works, you land on: ${pages.find((p) => p.template === lastNav)?.purpose ?? lastNav}` : "The change is saved."),
      validationTips: [...new Set(tips)].map((m) => `If you see "${m}", fill in the highlighted field and try again.`),
      source: "observed-scenario",
      textSource: c ? cat.textSource : "generated",
    });
  }

  // ------------------------------------------------ use cases discovered from the app itself
  if (config.proposeUseCases) {
    const covered = new Set(processes.flatMap((p) => p.steps.map((s) => s.pageTemplate)));
    for (const i of run.interactions) {
      const opener = i.targetElementId ? el.get(i.targetElementId) : undefined;
      const o = obsByInt.get(i.id);
      if (!opener || i.source !== "safe-probe" || i.decision !== "executed" || !(isFormOpener(opener.accessibleName) || isMenuFormOpener(opener.role, opener.accessibleName)) || !o?.after) continue;
      // The form: a page we navigated to, or what became visible on the same page (dialog).
      const formEls = (o.navigatedToPageId
        ? (pageById.get(o.navigatedToPageId)?.elementIds ?? []).map((id) => el.get(id)!).filter((e) => e && (e.context.form || e.context.dialog))
        : o.newlyVisibleElementIds.map((id) => el.get(id)!)).filter(Boolean);
      const inputs = formEls.filter((e) => ["textbox", "searchbox", "combobox", "spinbutton", "checkbox", "listbox"].includes(e.role) && !e.sensitive && refOf(e).selectors.length);
      const save = formEls.find((e) => e.role === "button" && /^(save|create|submit|save & close|done)$/i.test(e.accessibleName.trim()));
      const formPage = tplOf(o.navigatedToPageId) ?? tplOf(i.pageId)!;
      if (!inputs.length || !save || (o.navigatedToPageId && covered.has(formPage))) continue;
      const startPage = tplOf(i.pageId)!;
      // A bare "New" button: name the object after the form it opened, else the page it's on.
      const formName = (save.context.dialog ?? save.context.form ?? "").replace(/^(new|create)\s+/i, "").trim();
      const pageName = (pageById.get(o.navigatedToPageId ?? "")?.headings[0] ?? pageById.get(i.pageId)?.headings[0] ?? "").replace(/^(new|create)\s+/i, "").trim();
      const urlName = (tplOf(o.navigatedToPageId) ?? startPage).split("/").filter((x) => x && !x.includes("{") && !/^(new|create|edit|app|search)$/i.test(x)).at(-1)?.replace(/[-_]+/g, " ") ?? "";
      const singular = (s: string) => s.replace(/ies$/i, "y").replace(/(?<!s)s$/i, "");
      const title = (s: string) => s.replace(/\b\w/g, (m) => m.toUpperCase());
      const object = opener.accessibleName.replace(/^(new|add|create)\s*/i, "").trim() || title(singular(formName || pageName || urlName || "record"));
      const slug = object.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "record";
      const id = `discovered-create-${slug}`;
      if (processes.some((p) => p.id === id || p.title.toLowerCase() === `create ${object.toLowerCase()}` || p.title.toLowerCase() === `create an ${object.toLowerCase()}` || p.title.toLowerCase() === `create a ${object.toLowerCase()}`)) continue;
      const fields = inputs.some((e) => e.state.required) ? inputs.filter((e) => e.state.required) : inputs.slice(0, 8);
      const group = save.context.dialog ?? save.context.form;
      const step = (e: UIElement, n: number): GuideStepTemplate => {
        const action = e.role === "checkbox" ? "check" : e.tag === "select" ? "select" : e.role === "combobox" ? "choose" : "fill";
        return {
          id: `${id}-${n}`, kind: "action", action, element: refOf(e), pageTemplate: formPage, ordering: "any-order", ...(group ? { group } : {}),
          instruction: stepText(action, e), required: e.state.required,
          ...(targetOf(e) && isPlaceholderName(e.accessibleName) ? { target: targetOf(e)! } : {}),
          skipIfFilled: e.state.hasValue === false, completion: { kind: "value" }, status: "unverified",
        };
      };
      processes.push({
        id, title: `Create ${object}`,
        summary: `Create a new ${object}.`,
        description: `Discovered automatically from the "${opener.accessibleName}" form on ${pageById.get(i.pageId)?.title ?? startPage}. Not yet verified by a test run.`,
        aliases: [`new ${object}`, `create ${object}`, `add ${object}`, `add a ${object}`, `create a ${object}`],
        verbs: ["create", "new", "add", "make"], terms: [],
        startPageTemplate: startPage,
        prerequisites: fields.some((f) => f.state.required) ? [`Have these ready: ${fields.filter((f) => f.state.required).map(fieldLabel).filter(Boolean).join(", ")}.`] : [],
        steps: [
          { id: `${id}-0`, kind: "action", action: "click", element: refOf(opener), pageTemplate: startPage, ordering: "sequence",
            instruction: `Click **${opener.accessibleName}**.`, required: true, skipIfFilled: false,
            completion: o.navigatedToPageId ? { kind: "url", urlTemplate: formPage } : { kind: "click" }, status: "observed" },
          ...fields.map((f, n) => step(f, n + 1)),
          { id: `${id}-save`, kind: "action", action: "click", element: refOf(save), pageTemplate: formPage, ordering: "sequence",
            instruction: `Click **${save.accessibleName}**.`, required: true, skipIfFilled: false, completion: { kind: "click" }, status: "unverified" },
        ],
        outcome: "The new record is saved.",
        validationTips: [],
        source: "discovered",
        textSource: "generated",
      });
    }
  }

  // Document-sourced content: anchors mapped onto discovered pages; a verified element is attached only
  // when the label is unambiguous (found on exactly one page), so a generic "Save" never borrows another page's selector.
  const coverage: KnowledgePack["coverage"] = [];
  const find: AnchorFinder = (label, role, match) => {
    const want = label.trim().toLowerCase();
    const hit = (n: string) => (match === "prefix" ? n.toLowerCase().startsWith(want) : match === "contains" ? n.toLowerCase().includes(want) : n.toLowerCase() === want);
    const found = run.elements.filter((x) => (hit(x.accessibleName) || hit(fieldLabel(x))) && (!role || x.role === role));
    const pagesFound = [...new Set(found.map((x) => tplOf(x.pageId)).filter((t): t is string => !!t && t.startsWith("/")))];
    const one = pagesFound.length === 1 ? found.find((x) => refOf(x).selectors.length) : undefined;
    return { ...(one ? { ref: refOf(one) } : {}), pages: pagesFound.slice(0, 5) };
  };
  const content = resolveAnchors(config.content, find);
  const seen = new Set<string>();
  const addCoverage = (a: { label: string; pageTemplates?: string[] | undefined } | undefined, context: string) => {
    if (!a || seen.has(a.label.toLowerCase())) return;
    seen.add(a.label.toLowerCase());
    coverage.push({ label: a.label, context, found: !!a.pageTemplates?.length, pageTemplates: a.pageTemplates ?? [] });
  };
  for (const t of content.tips ?? []) { addCoverage(t.anchor, t.title); t.appliesWhen?.forEach((c) => addCoverage(c.field, t.title)); t.reminders?.forEach((r) => addCoverage(r.kind === "before-click" ? r.target : r.field, t.title)); }
  for (const r of content.rules ?? []) { addCoverage(r.anchor, r.title); r.when.forEach((c) => addCoverage(c.field, r.title)); r.block?.forEach((b) => addCoverage(b, r.title)); }
  for (const c of content.checklists ?? []) for (const p of c.parts) for (const s of p.sections) for (const i of s.items) addCoverage(i.anchor, `${c.title} › ${s.title}`);
  // ------------------------------------------------ field index: every named control, with the pages it was visible on
  const GENERIC = /^(save|cancel|close|ok|new|edit|delete|remove|search|next|back|previous|home|done|submit|create|add|yes|no|more|menu|help|refresh|reset|clear|apply|filter|show menu|toggle.*|show more.*)$/i;
  const fieldRoles = new Set(["textbox", "searchbox", "combobox", "listbox", "checkbox", "radio", "spinbutton", "switch", "slider", "button", "tab"]);
  // Fields hidden on arrival that a click on the same page revealed (a tab, an accordion/section toggle):
  // element id → the control to click first. Form openers ("New …") don't count: they open a create form.
  const revealer = new Map<string, { page: string; label: string; role: string; element?: ElementRef }>();
  for (const i of run.interactions) {
    const o = obsByInt.get(i.id);
    const opener = i.targetElementId ? el.get(i.targetElementId) : undefined;
    if (!o || !opener || i.decision !== "executed" || o.navigatedToPageId || !o.newlyVisibleElementIds?.length) continue;
    // A tab, or a section/accordion toggle. Not a dropdown or menu button: what those reveal is a popup list
    // (options, menu items), not a place where fields live.
    const popupOpener = opener.role === "combobox" || opener.role === "menuitem" || /^(listbox|menu|true|dialog|grid|tree)$/.test(opener.aria["aria-haspopup"] ?? "");
    const disclosure = opener.role === "tab" || "aria-expanded" in opener.aria || "aria-controls" in opener.aria;
    if (!disclosure || popupOpener || isFormOpener(opener.accessibleName) || isMenuFormOpener(opener.role, opener.accessibleName)) continue;
    const page = tplOf(i.pageId);
    const label = fieldLabel(opener);
    if (!page || !label) continue;
    const ref = refOf(opener);
    for (const id of o.newlyVisibleElementIds) if (!revealer.has(id)) revealer.set(id, { page, label, role: opener.role, ...(ref.selectors.length ? { element: ref } : {}) });
  }
  // Not fields a user asks for: text-editor toolbar buttons ("Bold (Ctrl+B)"), and record values shown as controls
  // ("Invoice #1042", "Ticket #58 - Repair": a number with # or a long ID; a date such as "November 08 - 14").
  const NOT_A_FIELD = /\((ctrl|alt|shift|cmd|⌘)[+\w ]*\)|#\s?[A-Z-]*\d{2,}|\d{5,}|\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?)\.? \d{1,2}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/i;
  // Entries of a list (recent items, search results): three or more buttons/links on one page named by their own
  // text, with the same surroundings and names that look like records. They are records, not fields.
  const listItem = new Set<string>();
  {
    const groups = new Map<string, string[]>();
    for (const e of run.elements) {
      if (e.nameSource !== "content" || !["button", "link"].includes(e.role)) continue; // tabs are places, not records
      const k = `${e.pageId}|${e.role}|${e.tag}|${e.context.ancestors.slice(0, 4).map((a) => `${a.tag}.${a.role ?? ""}`).join(">")}`;
      (groups.get(k) ?? groups.set(k, []).get(k)!).push(e.id);
    }
    for (const ids of groups.values()) {
      const names = [...new Set(ids.map((id) => el.get(id)!.accessibleName.trim()))];
      if (names.length < 3) continue;
      // A toolbar ("Print", "Email", "Complete") repeats too: records carry numbers (at least half of them do) or are long.
      const lengths = names.map((n) => n.length).sort((a, b) => a - b);
      if (names.filter((n) => /\d/.test(n)).length * 2 >= names.length || lengths[Math.floor(lengths.length / 2)]! >= 18) ids.forEach((id) => listItem.add(id));
    }
  }
  const fieldMap = new Map<string, { label: string; role: string; pages: Set<string>; element?: ElementRef; revealedBy: Map<string, { page: string; label: string; role: string; element?: ElementRef }> }>();
  for (const e of run.elements) {
    const name = fieldLabel(e);
    if (isPlaceholderName(name)) continue; // "Select One" names nothing a user would ask for
    const t = tplOf(e.pageId);
    if (!t?.startsWith("/") || !fieldRoles.has(e.role) || !name || name.length > 60 || GENERIC.test(name) || inNav(e)) continue;
    if (NOT_A_FIELD.test(name) || !/\p{L}{2}/u.test(name) || listItem.has(e.id)) continue;
    const key = `${e.role}|${name.toLowerCase()}`;
    // Visible on arrival, or revealed by a tab/section click on the same page. A field inside a closed
    // dialog (no known revealer) can't be highlighted on arrival, so it isn't indexed.
    const rev = e.state.visible ? undefined : revealer.get(e.id);
    if (!e.state.visible && (!rev || rev.page !== t)) continue;
    const f = fieldMap.get(key) ?? fieldMap.set(key, { label: name, role: e.role, pages: new Set(), revealedBy: new Map() }).get(key)!;
    // Label differs from the accessible name: the runtime can't find it by name, so give it the selectors.
    if (name !== e.accessibleName.trim() && !f.element && refOf(e).selectors.length) f.element = refOf(e);
    f.pages.add(t);
    if (rev && !f.revealedBy.has(t)) f.revealedBy.set(t, rev);
  }
  const fields = [...fieldMap.values()].filter((f) => f.pages.size).map((f) => {
    const pageTemplates = [...f.pages].slice(0, 6);
    // Visible on arrival on a page: no reveal needed there.
    const revealedBy = [...f.revealedBy.values()].filter((r) => pageTemplates.includes(r.page));
    return { label: f.label, role: f.role, pageTemplates, ...(f.element ? { element: f.element } : {}), ...(revealedBy.length ? { revealedBy } : {}) };
  });

  return KnowledgePack.parse({
    fields,
    coverage,
    sources: content.sources, checklists: content.checklists, tips: content.tips, rules: content.rules,
    notes: skipped,
    appId: config.appId,
    appName: config.appName,
    origin,
    generatedAt: new Date().toISOString(),
    runId: run.runId,
    ...(config.templateRules.length || config.pageQueryKeys.length ? { urlRules: { templateRules: config.templateRules, pageQueryKeys: config.pageQueryKeys } } : {}),
    homeTemplate: toUrlTemplate(new URL(config.knownRoutes[0] ?? "/", config.baseUrl).href, config).template,
    pages,
    nav,
    processes,
    glossary: [...cat.glossary.map((g) => ({ ...g, source: cat.textSource })), ...(config.content.glossary ?? []).map((g) => ({ ...g, aliases: g.aliases ?? [], source: "catalog" as const }))],
  });
}

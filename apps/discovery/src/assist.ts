/**
 * Assist bridge: a reviewer (Claude in a session, or a person) works alongside discovery.
 *
 *   live/gaps.jsonl      written during the run: every field the tool could not name, with label hints and
 *                        its labelled neighbours, so the reviewer can assign labels while the run continues
 *                        (pnpm stories label …, stored in the database, applied when the run ends).
 *   live/handoff.md      written when the tool's own pass ends: what it skipped or failed (clicks that failed,
 *                        lists with no record opened, risky form openers it refused, scenario steps that stopped).
 *   live/commands.jsonl  the reviewer appends one JSON command per line; the browser stays open.
 *   live/results.jsonl   one result per command: what the click showed, the page it led to, new unlabeled fields.
 *   live/status.json     where the bridge is (running / bridge / done) and the current page.
 *   live/shots/          screenshots the reviewer asked for (a field's surroundings, or the screen). Deleted at "done".
 *
 * Every action goes through act(): recorded as an interaction (source "assisted"), page scanned before and
 * after, same safety policy as approved scenarios in a sandbox. Hard rules that the bridge never bypasses:
 * destructive actions only on records named with the test-data prefix that the reviewer opened, never
 * "external" actions (send, pay), and only safe clicks on read-only pages (--assist-read-only <regex>).
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page as PwPage } from "playwright";
import type { InteractionObservation, UIElement } from "@adap/shared";
import type { Scenario } from "./config.js";
import { targetFor } from "./browser.js";
import { fieldLabel } from "./knowledge.js";
import { act, openOwnedRecord, snapshot } from "./observe.js";
import { classifyRisk, isFormOpener, isMenuFormOpener } from "./risk.js";
import type { RunState } from "./state.js";

type Log = (s: string) => void;
const FIELD_ROLES = new Set(["textbox", "searchbox", "combobox", "listbox", "spinbutton", "checkbox", "radio", "switch", "slider"]);

export interface Command {
  n: number;
  cmd: "scan" | "goto" | "click" | "fill" | "choose" | "lookup" | "select" | "check" | "click-text" | "press" | "open-record" | "inspect" | "shot" | "handoff" | "done";
  path?: string;
  elementId?: string;
  target?: { role: string; name: string; match?: "exact" | "prefix"; nth?: number };
  text?: string;
  value?: string;
  key?: string;
  name?: string;
  /** Accept a browser confirm() this click opens (only on a record the reviewer opened by the test-data prefix). */
  acceptDialog?: boolean;
}

const isField = (e: UIElement) => FIELD_ROLES.has(e.role);
/** "missing": no label at all; "auto": named only from a caption beside or above it (worth a glance). */
function gapKind(e: UIElement): "missing" | "auto" | null {
  if (!isField(e) || !e.state.visible || e.labelSource === "review") return null;
  if (!fieldLabel(e)) return "missing";
  if (e.labelHints?.length && e.visualLabel && e.labelHints.some((h) => h.text === e.visualLabel && (h.how === "left" || h.how === "above"))) return "auto";
  return null;
}

export class AssistBridge {
  readonly dir: string;
  private readonly shots: string;
  private owned = false;
  private cmdOffset = 0;
  private reported = new Set<string>();
  private idx = 0;
  /** Interaction ids of this bridge session: unique across runs (a resumed run keeps earlier ones). */
  private readonly tag = `assist-${Date.now().toString(36)}`;

  constructor(private state: RunState, dir: string, private log: Log, private readOnly: RegExp | null, private idleMinutes = 60) {
    this.dir = dir;
    this.shots = join(dir, "shots");
    mkdirSync(this.shots, { recursive: true, mode: 0o700 });
    for (const f of ["gaps.jsonl", "results.jsonl", "commands.jsonl"]) writeFileSync(join(dir, f), "", { mode: 0o600 });
    this.status("running");
    state.onNewElements = (pageId, ids) => this.reportGaps(pageId, ids);
  }

  private status(stage: string, extra: Record<string, unknown> = {}) {
    writeFileSync(join(this.dir, "status.json"), JSON.stringify({ stage, at: new Date().toISOString(), ...extra }, null, 2), { mode: 0o600 });
  }

  /** Neighbours in reading order give the reviewer context ("after Start Date, before Notes"). */
  private reportGaps(pageId: string, ids: string[]) {
    const pg = this.state.pages.get(pageId);
    if (!pg) return;
    const order = pg.elementIds.map((id) => this.state.elements.get(id)!).filter((e) => e && isField(e) && e.state.visible);
    for (const id of ids) {
      const e = this.state.elements.get(id);
      const kind = e ? gapKind(e) : null;
      if (!e || !kind || this.reported.has(id)) continue;
      this.reported.add(id);
      const i = order.findIndex((x) => x.id === id);
      const labelled = (dir: -1 | 1) => { for (let k = i + dir; k >= 0 && k < order.length; k += dir) { const l = fieldLabel(order[k]!); if (l) return l; } return null; };
      appendFileSync(join(this.dir, "gaps.jsonl"), JSON.stringify({
        at: new Date().toISOString(), kind, elementId: id, page: pg.urlTemplate, role: e.role, tag: e.tag, shownAs: e.accessibleName.trim() || null,
        autoLabel: kind === "auto" ? e.visualLabel : null, required: e.state.required, options: e.options?.slice(0, 8) ?? null,
        area: e.context.dialog ?? e.context.form ?? e.context.heading ?? null, hints: e.labelHints ?? [], after: i >= 0 ? labelled(-1) : null, before: i >= 0 ? labelled(1) : null,
      }) + "\n");
    }
  }

  /** What the tool skipped or failed, for the reviewer to do by hand. */
  writeHandoff() {
    const s = this.state;
    const el = (id?: string | null) => (id ? s.elements.get(id) : undefined);
    const tpl = (pageId: string) => s.pages.get(pageId)?.urlTemplate ?? pageId;
    const obs = new Map(s.observations.filter((o): o is InteractionObservation => o.kind === "interaction").map((o) => [o.interactionId, o]));
    const out: string[] = ["# Hand-off: what the tool skipped or could not do", ""];
    const failed = s.interactions.filter((i) => i.targetElementId && (obs.get(i.id)?.outcome === "error" || i.decision === "skipped-target-not-found"));
    out.push(`## Clicks that failed or found no target (${failed.length})`, ...failed.map((i) => `- ${tpl(i.pageId)} · ${el(i.targetElementId)?.role} "${el(i.targetElementId)?.accessibleName.trim()}" \`${i.targetElementId}\` · ${i.decision === "executed" ? obs.get(i.id)?.outcomeDetail.slice(0, 100) : i.decisionReason}`), "");
    const lists = [...s.pages.values()].filter((p) => s.interactions.some((i) => i.pageId === p.id && i.targetQuery?.role === "row")
      && !s.interactions.some((i) => i.pageId === p.id && i.targetQuery?.role === "row" && obs.get(i.id)?.navigatedToPageId));
    out.push(`## Lists where no record was opened (${lists.length})`, ...lists.map((p) => `- ${p.urlTemplate}`), "");
    const refused = new Map<string, string>();
    for (const i of s.interactions) {
      const e = el(i.targetElementId);
      if (!e || i.decision !== "skipped-not-approved" || i.source !== "safe-probe") continue;
      const n = e.accessibleName.trim();
      if (/^(new|add|create|edit|open|start|log)\b/i.test(n) || isFormOpener(n) || isMenuFormOpener(e.role, n)) refused.set(`${tpl(i.pageId)} · ${e.role} "${n}"`, `\`${e.id}\` [${classifyRisk(e)}]`);
    }
    out.push(`## Form openers the tool refused as risky (${refused.size})`, ...[...refused].map(([k, v]) => `- ${k} ${v}`), "");
    const sc = s.interactions.filter((i) => i.source === "approved-scenario" && (i.decision !== "executed" || obs.get(i.id)?.outcome === "error" || obs.get(i.id)?.outcome === "expectation-failed"));
    out.push(`## Scenario steps that stopped (${sc.length})`, ...sc.map((i) => `- ${i.scenarioId} · ${i.targetQuery ? `${i.targetQuery.role} "${i.targetQuery.name}"` : el(i.targetElementId)?.accessibleName} · ${i.decision === "executed" ? obs.get(i.id)?.outcomeDetail.slice(0, 120) : i.decisionReason}`), "");
    const gaps = new Map<string, number>();
    for (const e of s.elements.values()) if (gapKind(e) === "missing") gaps.set(tpl(e.pageId), (gaps.get(tpl(e.pageId)) ?? 0) + 1);
    out.push(`## Fields with no label, by page`, ...[...gaps].sort((a, b) => b[1] - a[1]).map(([p, n]) => `- ${p}: ${n}`), "");
    writeFileSync(join(this.dir, "handoff.md"), out.join("\n"), { mode: 0o600 });
  }

  /** Executes commands until "done" or idle for idleMinutes. */
  async serve(page: PwPage): Promise<void> {
    // Gaps for every field already known (a resumed run's elements were registered before the bridge existed).
    for (const pg of this.state.pages.values()) this.reportGaps(pg.id, pg.elementIds);
    this.writeHandoff();
    this.status("bridge", { url: page.url() });
    this.log(`  assist bridge ready: ${join(this.dir, "commands.jsonl")} (hand-off: ${join(this.dir, "handoff.md")})`);
    let idleSince = Date.now();
    for (;;) {
      const cmds = this.readCommands();
      if (!cmds.length) {
        if (Date.now() - idleSince > this.idleMinutes * 60_000) { this.log("  assist bridge idle: closing"); break; }
        await page.waitForTimeout(400);
        continue;
      }
      idleSince = Date.now();
      let stop = false;
      for (const c of cmds) {
        if (c.cmd === "done") { stop = true; this.result(c, { ok: true }); break; }
        try { this.result(c, await this.run(page, c)); }
        catch (e) { this.result(c, { ok: false, error: (e as Error).message.split("\n")[0] }); }
        if (this.state.sessionExpired) { this.result(c, { ok: false, error: "session expired: log in again" }); stop = true; break; }
      }
      this.status("bridge", { url: page.url() });
      if (stop) break;
    }
    this.status("done");
    rmSync(this.shots, { recursive: true, force: true }); // screenshots may show record data: not kept
  }

  private readCommands(): Command[] {
    const f = join(this.dir, "commands.jsonl");
    if (!existsSync(f)) return [];
    const all = readFileSync(f, "utf8");
    const fresh = all.slice(this.cmdOffset);
    const end = fresh.lastIndexOf("\n");
    if (end < 0) return [];
    this.cmdOffset += end + 1;
    return fresh.slice(0, end).split("\n").filter((l) => l.trim()).flatMap((l) => { try { return [JSON.parse(l) as Command]; } catch { return []; } });
  }

  private result(c: Command, r: Record<string, unknown>) {
    appendFileSync(join(this.dir, "results.jsonl"), JSON.stringify({ n: c.n, cmd: c.cmd, at: new Date().toISOString(), ...r }) + "\n");
  }

  private readOnlyHere(page: PwPage): boolean {
    try { return !!this.readOnly && this.readOnly.test(new URL(page.url()).pathname); } catch { return false; }
  }

  /** Summary of the current page and of what an action changed: what the reviewer needs to decide the next step. */
  private summary(o: InteractionObservation | null, pageId: string) {
    const s = this.state;
    const show = (id: string) => { const e = s.elements.get(id); return e ? { id, role: e.role, label: fieldLabel(e) || null, shownAs: e.accessibleName.trim().slice(0, 40), ...(e.options?.length ? { options: e.options.slice(0, 15) } : {}), ...(gapKind(e) ? { gap: gapKind(e) } : {}) } : null; };
    const pg = s.pages.get(o?.navigatedToPageId ?? pageId);
    const visibleNow = pg ? pg.elementIds.map((id) => s.elements.get(id)!).filter((e) => e?.state.visible) : [];
    return {
      ...(o ? { outcome: o.outcome, detail: o.outcomeDetail.slice(0, 200), navigatedTo: o.navigatedToPageId ? s.pages.get(o.navigatedToPageId)?.urlTemplate : null, validation: o.validationMessages,
        shown: o.newlyVisibleElementIds.slice(0, 60).map(show).filter(Boolean) } : {}),
      page: pg?.urlTemplate, title: pg?.title, controls: visibleNow.length,
      unlabeledHere: visibleNow.filter((e) => gapKind(e) === "missing").map((e) => e.id),
    };
  }

  private async run(page: PwPage, c: Command): Promise<Record<string, unknown>> {
    const s = this.state;
    const owned = { required: true, opened: this.owned, prefix: s.config.testDataPrefix };
    switch (c.cmd) {
      case "goto": {
        await page.goto(new URL(c.path ?? "/", s.config.baseUrl).href, { waitUntil: "domcontentloaded" });
        const snap = await snapshot(s, page, s.newObservationId());
        this.owned = false;
        s.onPageUpdated?.(snap.pageId);
        return { ok: true, ...this.summary(null, snap.pageId) };
      }
      case "scan": {
        const snap = await snapshot(s, page, s.newObservationId());
        s.onPageUpdated?.(snap.pageId);
        return { ok: true, ...this.summary(null, snap.pageId) };
      }
      case "click": case "fill": case "choose": case "lookup": case "select": case "check": {
        if (!c.elementId && !c.target) throw new Error("needs elementId or target {role, name}");
        s.acceptNextDialog = this.owned && !!c.acceptDialog;
        const o = await act(s, page, this.log, {
          source: "assisted", scenarioId: this.tag, approved: !this.readOnlyHere(page), action: c.cmd, owned,
          ...(c.elementId ? { elementId: c.elementId } : {}), ...(c.target ? { query: c.target } : {}), ...(c.value != null ? { value: c.value } : {}),
        }, ++this.idx).finally(() => { s.acceptNextDialog = false; });
        const i = s.interactions.find((x) => x.id === o.interactionId);
        s.onPageUpdated?.(o.after?.pageId ?? o.before.pageId ?? "");
        return { ok: o.outcome !== "error" && o.outcome !== "not-executed", decision: i?.decision, reason: i?.decisionReason, ...this.summary(o, o.before.pageId ?? "") };
      }
      case "click-text": {
        // Visible text that discovery did not register as a control (a grid cell, a tile). One exact visible match only.
        const text = (c.text ?? "").trim();
        // Clicking visible text (a record's name in a list) is navigation, so it is classified as a link: risky words still count.
        const pseudo = { role: "link", accessibleName: text, tag: "span", aria: {}, stableAttributes: {}, context: {}, state: { visible: true, enabled: true } } as unknown as UIElement;
        const risk = classifyRisk(pseudo);
        if (risk === "external" || (risk === "destructive" && !this.owned) || (risk !== "safe" && this.readOnlyHere(page))) throw new Error(`refused: "${text}" is ${risk}`);
        const loc = page.getByText(text, { exact: true }).filter({ visible: true });
        const n = await loc.count();
        if (n !== 1) throw new Error(`${n} visible matches for "${text}"`);
        const before = await snapshot(s, page, s.newObservationId());
        await loc.click({ timeout: s.config.actionTimeoutMs }).catch(() => loc.evaluate((x) => (x as HTMLElement).click()));
        await page.waitForTimeout(800);
        const after = await snapshot(s, page, s.newObservationId());
        s.onPageUpdated?.(after.pageId);
        return { ok: true, navigatedTo: after.pageId !== before.pageId ? after.urlTemplate : null, shown: [...after.visible].filter((x) => !before.visible.has(x)).slice(0, 60).map((id) => { const e = s.elements.get(id)!; return { id, role: e.role, label: fieldLabel(e) || null }; }), ...this.summary(null, after.pageId) };
      }
      case "press": {
        await page.keyboard.press(c.key ?? "Escape");
        await page.waitForTimeout(400);
        return { ok: true };
      }
      case "open-record": {
        const sc = { id: this.tag, title: "assist", startPath: "/", purpose: "process", approved: true, resetBefore: false, ownedRecordsOnly: true, steps: [] } as unknown as Scenario;
        const ok = await openOwnedRecord(s, page, this.log, sc, ++this.idx, c.name ?? "");
        if (ok) this.owned = true;
        const snap = await snapshot(s, page, s.newObservationId());
        s.onPageUpdated?.(snap.pageId);
        return { ok, ...this.summary(null, snap.pageId) };
      }
      case "inspect": {
        // A field's surroundings, to see why it has no label: its wrappers and nearby captions (short UI text only), plus a crop.
        const e = c.elementId ? s.elements.get(c.elementId) : undefined;
        if (!e) throw new Error("needs a known elementId");
        const t = await targetFor(page, e, [...s.selectors.values()]);
        if (!t) throw new Error("element not on this page now");
        await t.target.node.scrollIntoViewIfNeeded().catch(() => {});
        const box = await t.target.node.boundingBox().catch(() => null);
        let shot: string | null = null;
        if (box) {
          shot = join(this.shots, `${e.id}.png`);
          await page.screenshot({ path: shot, clip: { x: Math.max(0, box.x - 380), y: Math.max(0, box.y - 80), width: box.width + 600, height: box.height + 140 } }).catch(() => { shot = null; });
        }
        return { ok: true, elementId: e.id, page: s.pages.get(e.pageId)?.urlTemplate, hints: e.labelHints ?? [], shot, structure: (await t.target.node.evaluate(`(${STRUCTURE_JS})`).catch(() => [])) as string[] };
      }
      case "shot": {
        const f = join(this.shots, `screen-${c.n}.png`);
        await page.screenshot({ path: f });
        return { ok: true, shot: f };
      }
      case "handoff": {
        this.writeHandoff();
        return { ok: true, file: join(this.dir, "handoff.md") };
      }
      default:
        throw new Error(`unknown command "${(c as Command).cmd}"`);
    }
  }
}

/** In the page (a string, see FIND_FIRST_ROW_JS in observe.ts): wrappers up to 8 levels with their short caption-like texts. */
const STRUCTURE_JS = `(el) => {
  const cap = (t) => { t = (t || "").replace(/\\s+/g, " ").trim(); return t && t.length <= 60 && t.split(" ").length <= 8 ? t : (t ? "(" + t.length + " chars)" : ""); };
  const own = (n) => { let s = ""; n.childNodes.forEach((c) => { if (c.nodeType === 3) s += c.textContent; }); return cap(s); };
  const desc = (n) => n.localName + (n.getAttribute("role") ? "[role=" + n.getAttribute("role") + "]" : "") + (n.classList.length ? "." + Array.from(n.classList).slice(0, 2).join(".") : "");
  const out = [];
  let c = el;
  for (let d = 0; d < 8 && c && c.parentElement; d++) {
    const p = c.parentElement;
    const sibs = Array.from(p.children).map((s) => (s === c ? "▶" + desc(s) : desc(s) + (own(s) ? ' "' + own(s) + '"' : ((s.textContent || "").trim() && !s.querySelector("input,select,textarea") ? ' "' + cap(s.textContent) + '"' : "")))).slice(0, 8);
    out.push(desc(p) + " > " + sibs.join(" | "));
    c = p;
  }
  return out;
}`;

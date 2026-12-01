/**
 * What guidance learns from use (tables in 005_learning.sql): healed step elements, the record of every heal
 * and its outcome, and per-step/per-element behaviour counters. Two implementations with the same rules:
 * Postgres (database mode) and in memory (file mode, development and tests).
 *
 * Learning rules (shared by both):
 *  - A confirmed heal becomes the step's fix (its selectors are served first). The same element confirmed
 *    again counts a hit; a different element confirmed replaces it (the old one wasn't found this time).
 *  - A verdict counts only for the element the server picked, once.
 *  - Fixes and wrong picks carry the step's signature (stepSig): a step whose id now names another step
 *    (re-discovery shifted the ids) doesn't inherit them.
 *  - A rejected heal counts a miss against the fix when it was the fix, and its element is remembered as
 *    wrong for the step: the healer won't pick it again unless it is later confirmed more often.
 *  - A fix that stops being found counts a miss. Misses outnumbering hits retire it.
 */
import { randomUUID } from "node:crypto";
import type { StepEvent, StepStats, StoredSelector } from "@adap/shared";
import type { Db } from "./db.js";

export interface StepHeal {
  appId: string; stepId: string; stepSig: string; processId: string; key: string; role: string; name: string;
  selectors: StoredSelector[]; decidedBy: string; confidence: number; hits: number; misses: number; status: "active" | "retired";
}
export interface HealRecord {
  appId: string; processId: string; stepId: string; stepSig: string; pageTemplate: string; decidedBy: string;
  pickKey: string; confidence: number; candidates: number; details: Record<string, unknown>;
}
export interface HealOutcomeInput {
  healId: string; appId: string; processId: string; stepId: string; outcome: "confirmed" | "rejected";
  key: string; role: string; name: string; selectors: StoredSelector[];
}
/** Counters of one step (key "") or one element at a step. */
export interface ScoreRow {
  processId: string; stepId: string; key: string; role: string; name: string;
  shown: number; found: number; notFound: number; healed: number; completed: number; skipped: number; manualDone: number; otherWay: number; totalMs: number;
}

export interface LearningRepo {
  /** Active fixes of an app's steps (served with plans). */
  heals(tenantId: string, appId: string): Promise<StepHeal[]>;
  heal(tenantId: string, appId: string, stepId: string): Promise<StepHeal | null>;
  /** Elements picked wrongly for a step (with this signature): key → times rejected beyond times confirmed. */
  wrongKeys(tenantId: string, appId: string, stepId: string, stepSig: string): Promise<Map<string, number>>;
  /** Record a healing attempt; returns its id. */
  recordHeal(tenantId: string, r: HealRecord): Promise<string>;
  /** The user's verdict on a heal. False when the heal id is unknown, already decided, or for another element than the pick. */
  outcome(tenantId: string, o: HealOutcomeInput): Promise<boolean>;
  /** The step's fix wasn't found on the page any more. */
  stale(tenantId: string, appId: string, stepId: string): Promise<void>;
  addEvents(tenantId: string, appId: string, events: StepEvent[]): Promise<void>;
  scores(tenantId: string, appId: string, processId: string): Promise<ScoreRow[]>;
}

const COUNTER: Record<StepEvent["kind"], keyof ScoreRow & string> = {
  shown: "shown", found: "found", "not-found": "notFound", healed: "healed", completed: "completed",
  skipped: "skipped", "manual-done": "manualDone", "other-way": "otherWay",
};
/** Events that count against the step itself; found/healed/completed also count for the element. */
const ELEMENT_EVENTS = new Set<StepEvent["kind"]>(["found", "healed", "completed", "other-way"]);

/**
 * Step statistics from counters: importance is the Beta(1,1) posterior mean of "done rather than skipped";
 * alternates are elements people used instead of the guided one, weighted by how often.
 */
export function statsFromRows(rows: ScoreRow[]): Map<string, StepStats> {
  const out = new Map<string, StepStats>();
  const byStep = new Map<string, ScoreRow[]>();
  for (const r of rows) (byStep.get(r.stepId) ?? byStep.set(r.stepId, []).get(r.stepId)!).push(r);
  for (const [stepId, list] of byStep) {
    const s = list.find((r) => r.key === "");
    if (!s || s.shown === 0) continue;
    const done = s.completed + s.manualDone;
    const alternates = list.filter((r) => r.key && r.otherWay > 0)
      .map((r) => ({ key: r.key, role: r.role, name: r.name, weight: Math.round((r.otherWay / (done + 1)) * 100) / 100 }))
      .filter((a) => a.weight >= 0.2).sort((a, b) => b.weight - a.weight).slice(0, 3);
    const rate = (n: number) => Math.round(Math.min(1, n / s.shown) * 100) / 100;
    out.set(stepId, {
      shown: s.shown,
      importance: Math.round(((done + 1) / (done + s.skipped + 2)) * 100) / 100,
      completionRate: rate(done), skipRate: rate(s.skipped), notFoundRate: rate(s.notFound),
      ...(done ? { seconds: Math.round(s.totalMs / done / 100) / 10 } : {}),
      alternates,
    });
  }
  return out;
}

const emptyRow = (processId: string, stepId: string, key: string, role = "", name = ""): ScoreRow =>
  ({ processId, stepId, key, role, name, shown: 0, found: 0, notFound: 0, healed: 0, completed: 0, skipped: 0, manualDone: 0, otherWay: 0, totalMs: 0 });

/** The rows an event adds to: the step's, and the element's for element events. */
function increments(e: StepEvent): { key: string; role: string; name: string; field: keyof ScoreRow & string; ms: number }[] {
  const field = COUNTER[e.kind];
  const ms = e.kind === "completed" || e.kind === "manual-done" ? e.ms ?? 0 : 0;
  const out = [{ key: "", role: "", name: "", field, ms }];
  if (e.key && ELEMENT_EVENTS.has(e.kind)) out.push({ key: e.key, role: e.role ?? "", name: e.name ?? "", field, ms: 0 });
  return out;
}

// ------------------------------------------------------------------ Postgres
const SNAKE: Record<string, string> = { notFound: "not_found", manualDone: "manual_done", otherWay: "other_way" };
const col = (f: string) => SNAKE[f] ?? f;

export class PgLearning implements LearningRepo {
  constructor(private db: Db) {}

  async heals(tenantId: string, appId: string): Promise<StepHeal[]> {
    return (await this.db.query<Record<string, unknown>>(
      "SELECT * FROM step_heals WHERE tenant_id = $1 AND app_id = $2 AND status = 'active'", [tenantId, appId])).rows.map(toHeal);
  }
  async heal(tenantId: string, appId: string, stepId: string): Promise<StepHeal | null> {
    const r = (await this.db.query<Record<string, unknown>>(
      "SELECT * FROM step_heals WHERE tenant_id = $1 AND app_id = $2 AND step_id = $3", [tenantId, appId, stepId])).rows[0];
    return r ? toHeal(r) : null;
  }
  async wrongKeys(tenantId: string, appId: string, stepId: string, stepSig: string): Promise<Map<string, number>> {
    const rows = (await this.db.query<{ pick_key: string; bad: string; good: string }>(
      `SELECT pick_key, count(*) FILTER (WHERE outcome = 'rejected') AS bad, count(*) FILTER (WHERE outcome = 'confirmed') AS good
       FROM heal_events WHERE tenant_id = $1 AND app_id = $2 AND step_id = $3 AND step_sig = $4 AND pick_key <> '' GROUP BY pick_key`, [tenantId, appId, stepId, stepSig])).rows;
    return new Map(rows.map((r) => [r.pick_key, Number(r.bad) - Number(r.good)] as const).filter(([, n]) => n > 0));
  }
  async recordHeal(tenantId: string, r: HealRecord): Promise<string> {
    const id = `heal_${randomUUID()}`;
    await this.db.query(
      `INSERT INTO heal_events (id, tenant_id, app_id, process_id, step_id, step_sig, page_template, decided_by, pick_key, confidence, candidates, details)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [id, tenantId, r.appId, r.processId, r.stepId, r.stepSig, r.pageTemplate, r.decidedBy, r.pickKey, r.confidence, r.candidates, JSON.stringify(r.details)]);
    return id;
  }
  async outcome(tenantId: string, o: HealOutcomeInput): Promise<boolean> {
    return this.db.tx(async (t) => {
      // Only the element the server picked (a heal without a pick has no verdict to give).
      const ev = (await t.query<{ decided_by: string; confidence: number; pick_key: string; step_sig: string }>(
        `UPDATE heal_events SET outcome = $3, decided_at = now()
         WHERE tenant_id = $1 AND id = $2 AND outcome = 'proposed' AND app_id = $4 AND step_id = $5 AND pick_key = $6 AND pick_key <> ''
         RETURNING decided_by, confidence, pick_key, step_sig`,
        [tenantId, o.healId, o.outcome, o.appId, o.stepId, o.key])).rows[0];
      if (!ev) return false;
      const cur = (await t.query<Record<string, unknown>>(
        "SELECT * FROM step_heals WHERE tenant_id = $1 AND app_id = $2 AND step_id = $3 FOR UPDATE", [tenantId, o.appId, o.stepId])).rows[0];
      const heal = cur ? toHeal(cur) : null;
      const sameFix = !!heal && heal.key === o.key && heal.stepSig === ev.step_sig;
      if (o.outcome === "confirmed") {
        if (sameFix) {
          await t.query(
            `UPDATE step_heals SET hits = hits + 1, status = 'active', selectors = CASE WHEN $4::jsonb = '[]'::jsonb THEN selectors ELSE $4::jsonb END, updated_at = now()
             WHERE tenant_id = $1 AND app_id = $2 AND step_id = $3`, [tenantId, o.appId, o.stepId, JSON.stringify(o.selectors)]);
        } else {
          await t.query(
            `INSERT INTO step_heals (tenant_id, app_id, step_id, process_id, element_key, role, name, selectors, decided_by, confidence, hits, misses, status, step_sig)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1, 0, 'active', $11)
             ON CONFLICT (tenant_id, app_id, step_id) DO UPDATE SET process_id = EXCLUDED.process_id, step_sig = EXCLUDED.step_sig, element_key = EXCLUDED.element_key, role = EXCLUDED.role,
               name = EXCLUDED.name, selectors = EXCLUDED.selectors, decided_by = EXCLUDED.decided_by, confidence = EXCLUDED.confidence, hits = 1, misses = 0,
               status = 'active', updated_at = now()`,
            [tenantId, o.appId, o.stepId, o.processId, o.key, o.role, o.name, JSON.stringify(o.selectors), ev.decided_by, ev.confidence, ev.step_sig]);
        }
      } else if (sameFix) {
        await t.query(
          `UPDATE step_heals SET misses = misses + 1, status = CASE WHEN misses + 1 > hits THEN 'retired' ELSE status END, updated_at = now()
           WHERE tenant_id = $1 AND app_id = $2 AND step_id = $3`, [tenantId, o.appId, o.stepId]);
      }
      return true;
    });
  }
  async stale(tenantId: string, appId: string, stepId: string): Promise<void> {
    await this.db.query(
      `UPDATE step_heals SET misses = misses + 1, status = CASE WHEN misses + 1 > hits THEN 'retired' ELSE status END, updated_at = now()
       WHERE tenant_id = $1 AND app_id = $2 AND step_id = $3 AND status = 'active'`, [tenantId, appId, stepId]);
  }
  async addEvents(tenantId: string, appId: string, events: StepEvent[]): Promise<void> {
    await this.db.tx(async (t) => {
      for (const e of events) for (const i of increments(e)) {
        const c = col(i.field);
        await t.query(
          `INSERT INTO step_element_scores (tenant_id, app_id, process_id, step_id, element_key, role, name, ${c}, total_ms)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 1, $8)
           ON CONFLICT (tenant_id, app_id, process_id, step_id, element_key) DO UPDATE SET ${c} = step_element_scores.${c} + 1,
             total_ms = step_element_scores.total_ms + EXCLUDED.total_ms,
             role = CASE WHEN EXCLUDED.role <> '' THEN EXCLUDED.role ELSE step_element_scores.role END,
             name = CASE WHEN EXCLUDED.name <> '' THEN EXCLUDED.name ELSE step_element_scores.name END, updated_at = now()`,
          [tenantId, appId, e.processId, e.stepId, i.key, i.role, i.name, i.ms]);
      }
    });
  }
  async scores(tenantId: string, appId: string, processId: string): Promise<ScoreRow[]> {
    return (await this.db.query<Record<string, unknown>>(
      "SELECT * FROM step_element_scores WHERE tenant_id = $1 AND app_id = $2 AND process_id = $3", [tenantId, appId, processId])).rows.map((r) => ({
      processId: String(r.process_id), stepId: String(r.step_id), key: String(r.element_key), role: String(r.role), name: String(r.name),
      shown: Number(r.shown), found: Number(r.found), notFound: Number(r.not_found), healed: Number(r.healed), completed: Number(r.completed),
      skipped: Number(r.skipped), manualDone: Number(r.manual_done), otherWay: Number(r.other_way), totalMs: Number(r.total_ms),
    }));
  }
}

function toHeal(r: Record<string, unknown>): StepHeal {
  const sel = typeof r.selectors === "string" ? JSON.parse(r.selectors) : r.selectors;
  return {
    appId: String(r.app_id), stepId: String(r.step_id), stepSig: String(r.step_sig ?? ""), processId: String(r.process_id), key: String(r.element_key), role: String(r.role), name: String(r.name),
    selectors: (sel ?? []) as StoredSelector[], decidedBy: String(r.decided_by), confidence: Number(r.confidence), hits: Number(r.hits), misses: Number(r.misses),
    status: r.status === "retired" ? "retired" : "active",
  };
}

// ------------------------------------------------------------------ in memory (file mode)
interface MemEvent extends HealRecord { id: string; tenantId: string; outcome: "proposed" | "confirmed" | "rejected" }

export class MemoryLearning implements LearningRepo {
  private healsByStep = new Map<string, StepHeal>();
  private events: MemEvent[] = [];
  private rows = new Map<string, ScoreRow>();
  private k = (...p: string[]) => p.join("\u0000");

  async heals(tenantId: string, appId: string): Promise<StepHeal[]> {
    return [...this.healsByStep.entries()].filter(([k, h]) => k.startsWith(this.k(tenantId, appId, "")) && h.status === "active").map(([, h]) => ({ ...h }));
  }
  async heal(tenantId: string, appId: string, stepId: string): Promise<StepHeal | null> {
    const h = this.healsByStep.get(this.k(tenantId, appId, stepId));
    return h ? { ...h } : null;
  }
  async wrongKeys(tenantId: string, appId: string, stepId: string, stepSig: string): Promise<Map<string, number>> {
    const m = new Map<string, number>();
    for (const e of this.events) {
      if (e.tenantId !== tenantId || e.appId !== appId || e.stepId !== stepId || e.stepSig !== stepSig || !e.pickKey || e.outcome === "proposed") continue;
      m.set(e.pickKey, (m.get(e.pickKey) ?? 0) + (e.outcome === "rejected" ? 1 : -1));
    }
    for (const [k, n] of m) if (n <= 0) m.delete(k);
    return m;
  }
  async recordHeal(tenantId: string, r: HealRecord): Promise<string> {
    const id = `heal_${randomUUID()}`;
    this.events.push({ ...r, id, tenantId, outcome: "proposed" });
    if (this.events.length > 5000) this.events.splice(0, 1000);
    return id;
  }
  async outcome(tenantId: string, o: HealOutcomeInput): Promise<boolean> {
    const ev = this.events.find((e) => e.id === o.healId && e.tenantId === tenantId && e.outcome === "proposed" && e.appId === o.appId && e.stepId === o.stepId && !!e.pickKey && e.pickKey === o.key);
    if (!ev) return false;
    ev.outcome = o.outcome;
    const k = this.k(tenantId, o.appId, o.stepId);
    const heal = this.healsByStep.get(k);
    const sameFix = !!heal && heal.key === o.key && heal.stepSig === ev.stepSig;
    if (o.outcome === "confirmed") {
      if (sameFix) { heal!.hits++; heal!.status = "active"; if (o.selectors.length) heal!.selectors = o.selectors; }
      else this.healsByStep.set(k, { appId: o.appId, stepId: o.stepId, stepSig: ev.stepSig, processId: o.processId, key: o.key, role: o.role, name: o.name, selectors: o.selectors, decidedBy: ev.decidedBy, confidence: ev.confidence, hits: 1, misses: 0, status: "active" });
    } else if (sameFix) {
      const h = heal!;
      h.misses++;
      if (h.misses > h.hits) h.status = "retired";
    }
    return true;
  }
  async stale(tenantId: string, appId: string, stepId: string): Promise<void> {
    const h = this.healsByStep.get(this.k(tenantId, appId, stepId));
    if (!h || h.status !== "active") return;
    h.misses++;
    if (h.misses > h.hits) h.status = "retired";
  }
  async addEvents(tenantId: string, appId: string, events: StepEvent[]): Promise<void> {
    for (const e of events) for (const i of increments(e)) {
      const k = this.k(tenantId, appId, e.processId, e.stepId, i.key);
      const r = this.rows.get(k) ?? emptyRow(e.processId, e.stepId, i.key, i.role, i.name);
      (r[i.field] as number)++;
      r.totalMs += i.ms;
      if (i.role) r.role = i.role;
      if (i.name) r.name = i.name;
      this.rows.set(k, r);
    }
  }
  async scores(tenantId: string, appId: string, processId: string): Promise<ScoreRow[]> {
    const p = this.k(tenantId, appId, processId, "");
    return [...this.rows.entries()].filter(([k]) => k.startsWith(p)).map(([, r]) => ({ ...r }));
  }
}

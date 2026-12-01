/**
 * Repositories. Workflow logic depends on these interfaces only, never on SQL.
 * Every method takes the tenant ID: there is no query without a tenant filter.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { ApplicationStory, DiscoveryConfig, DiscoveryRun, KnowledgePack, ProcessStory, StoryPage, StorySet, ValidationReport } from "@adap/shared";
import type { Db } from "./db.js";
import { PgLearning } from "./learning.js";

export interface Tenant { id: string; name: string }
export interface ApplicationRow { id: string; name: string; origin: string; environment: string }
export interface KnowledgeVersion { appId: string; version: number; runId: string; pack: KnowledgePack; createdAt: string }
export interface StoredRun { run: DiscoveryRun; story: ApplicationStory; report: ValidationReport; knowledge: KnowledgePack | null; createdAt: string }
export interface WorkflowRow { id: string; title: string; currentVersion: number }
export interface ExecutionRow {
  id: string; tenantId: string; appId: string; workflowId: string; workflowVersion: number; knowledgeVersion: number;
  mode: "guided" | "autocomplete"; status: "running" | "paused" | "stopped" | "complete" | "failed";
  progress: Record<string, unknown>; userRef: string; createdAt: string; updatedAt: string;
}
export interface AuditEvent { actor: string; action: string; target?: string; details?: Record<string, unknown> }
export interface AiCall { operation: string; provider: string; model: string; inputTokens: number; outputTokens: number; costUsd: number; latencyMs: number; ok: boolean; error?: string }

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
/** Stable JSON (sorted keys) so equal definitions hash equally. */
const stable = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(stable).join(",")}]`
  : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`
  : JSON.stringify(v);

export class Store {
  constructor(private db: Db) { this.learning = new PgLearning(db); }

  /** Healed step elements, heal outcomes and step behaviour counters (self-healing and step learning). */
  readonly learning: PgLearning;

  // ------------------------------------------------------------ tenants & API keys
  tenants = {
    create: async (id: string, name: string): Promise<Tenant> => {
      if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(id)) throw new Error("Tenant id: 2-41 chars, lowercase letters, digits, dashes.");
      await this.db.query("INSERT INTO tenants (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING", [id, name]);
      return { id, name };
    },
    get: async (id: string): Promise<Tenant | null> =>
      (await this.db.query<Tenant>("SELECT id, name FROM tenants WHERE id = $1", [id])).rows[0] ?? null,
    /** Returns the plaintext key ONCE. Only its hash is stored. */
    createApiKey: async (tenantId: string, label = ""): Promise<{ id: string; key: string }> => {
      const key = `adap_${randomBytes(24).toString("base64url")}`;
      const id = `key_${randomBytes(6).toString("hex")}`;
      await this.db.query("INSERT INTO api_keys (id, tenant_id, key_hash, label) VALUES ($1, $2, $3, $4)", [id, tenantId, sha256(key), label]);
      return { id, key };
    },
    revokeApiKey: async (tenantId: string, keyId: string): Promise<void> => {
      await this.db.query("UPDATE api_keys SET revoked_at = now() WHERE tenant_id = $1 AND id = $2", [tenantId, keyId]);
    },
    byApiKey: async (key: string): Promise<Tenant | null> =>
      (await this.db.query<Tenant>(
        "SELECT t.id, t.name FROM api_keys k JOIN tenants t ON t.id = k.tenant_id WHERE k.key_hash = $1 AND k.revoked_at IS NULL",
        [sha256(key)],
      )).rows[0] ?? null,
  };

  // ------------------------------------------------------------ applications
  applications = {
    upsert: async (tenantId: string, a: ApplicationRow): Promise<void> => {
      await this.db.query(
        `INSERT INTO applications (tenant_id, id, name, origin, environment) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, id) DO UPDATE SET name = EXCLUDED.name, origin = EXCLUDED.origin, environment = EXCLUDED.environment`,
        [tenantId, a.id, a.name, a.origin, a.environment],
      );
    },
    list: async (tenantId: string): Promise<ApplicationRow[]> =>
      (await this.db.query<ApplicationRow>("SELECT id, name, origin, environment FROM applications WHERE tenant_id = $1 ORDER BY id", [tenantId])).rows,
    /**
     * Remove an application and everything learned about it for one tenant: knowledge versions,
     * workflows and their versions (FK cascade) and its executions. Audit and AI-cost history are kept
     * (audit records are never rewritten); the deletion itself is audited. Returns what was removed.
     */
    delete: async (tenantId: string, appId: string, actor: string): Promise<{ knowledgeVersions: number; workflows: number; executions: number } | null> =>
      this.db.tx(async (t) => {
        const exists = (await t.query("SELECT 1 FROM applications WHERE tenant_id = $1 AND id = $2", [tenantId, appId])).rows.length > 0;
        if (!exists) return null;
        const count = async (table: string) => Number((await t.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE tenant_id = $1 AND app_id = $2`, [tenantId, appId])).rows[0]!.n);
        const removed = { knowledgeVersions: await count("knowledge_versions"), workflows: await count("workflows"), executions: await count("executions") };
        await t.query("DELETE FROM executions WHERE tenant_id = $1 AND app_id = $2", [tenantId, appId]);
        await t.query("DELETE FROM app_configs WHERE tenant_id = $1 AND app_id = $2", [tenantId, appId]);
        await t.query("DELETE FROM app_stories WHERE tenant_id = $1 AND app_id = $2", [tenantId, appId]);
        await t.query("DELETE FROM element_labels WHERE tenant_id = $1 AND app_id = $2", [tenantId, appId]);
        await t.query("DELETE FROM discovery_runs WHERE tenant_id = $1 AND app_id = $2", [tenantId, appId]);
        await t.query("DELETE FROM applications WHERE tenant_id = $1 AND id = $2", [tenantId, appId]);
        await t.query("INSERT INTO audit_log (tenant_id, actor, action, target, details) VALUES ($1, $2, 'application.delete', $3, $4)",
          [tenantId, actor, appId, JSON.stringify(removed)]);
        return removed;
      }),
  };

  // ------------------------------------------------------------ application configs (where the app runs, scope, content)
  appConfigs = {
    /** The app's discovery config, validated. Null when the tenant has none for that app. */
    get: async (tenantId: string, appId: string): Promise<DiscoveryConfig | null> => {
      const row = (await this.db.query<{ config: unknown }>("SELECT config FROM app_configs WHERE tenant_id = $1 AND app_id = $2", [tenantId, appId])).rows[0];
      return row ? DiscoveryConfig.parse(typeof row.config === "string" ? JSON.parse(row.config) : row.config) : null;
    },
    /** Validate and store (replace) an app's config; registers the application and audits the change. */
    set: async (tenantId: string, raw: unknown, actor: string): Promise<DiscoveryConfig> => {
      const cfg = DiscoveryConfig.parse(raw);
      await this.db.tx(async (t) => {
        await t.query(
          `INSERT INTO applications (tenant_id, id, name, origin, environment) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (tenant_id, id) DO UPDATE SET name = EXCLUDED.name, origin = EXCLUDED.origin, environment = EXCLUDED.environment`,
          [tenantId, cfg.appId, cfg.appName, new URL(cfg.baseUrl).origin, cfg.environment],
        );
        await t.query(
          `INSERT INTO app_configs (tenant_id, app_id, config, updated_by) VALUES ($1, $2, $3, $4)
           ON CONFLICT (tenant_id, app_id) DO UPDATE SET config = EXCLUDED.config, updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [tenantId, cfg.appId, JSON.stringify(cfg), actor],
        );
        await t.query("INSERT INTO audit_log (tenant_id, actor, action, target, details) VALUES ($1, $2, 'app-config.set', $3, $4)",
          [tenantId, actor, cfg.appId, JSON.stringify({ scenarios: cfg.scenarios.length, checklists: cfg.content.checklists.length, tips: cfg.content.tips.length, rules: cfg.content.rules.length })]);
      });
      return cfg;
    },
    list: async (tenantId: string): Promise<{ appId: string; appName: string; baseUrl: string; updatedAt: string }[]> =>
      (await this.db.query<{ app_id: string; name: string; url: string; updated_at: unknown }>(
        "SELECT app_id, config->>'appName' AS name, config->>'baseUrl' AS url, updated_at FROM app_configs WHERE tenant_id = $1 ORDER BY app_id", [tenantId],
      )).rows.map((r) => ({ appId: r.app_id, appName: r.name, baseUrl: r.url, updatedAt: String(r.updated_at) })),
  };

  // ------------------------------------------------------------ stories (pages and processes in on-screen words)
  stories = {
    /**
     * Store (upsert) a story set. A changed story gets version + 1 and goes back to draft unless
     * `approve` is set; unchanged stories keep their version and status. Audited.
     */
    put: async (tenantId: string, raw: unknown, source: "claude-session" | "claude-api" | "human", actor: string, approve = false): Promise<{ created: number; changed: number; unchanged: number }> => {
      const set = StorySet.parse(raw);
      const items = [...set.pages.map((p) => ({ kind: "page", id: p.template, body: p })), ...set.processes.map((p) => ({ kind: "process", id: p.id, body: p }))];
      const r = { created: 0, changed: 0, unchanged: 0 };
      await this.db.tx(async (t) => {
        for (const it of items) {
          const cur = (await t.query<{ body: unknown; version: number }>(
            "SELECT body, version FROM app_stories WHERE tenant_id = $1 AND app_id = $2 AND kind = $3 AND id = $4", [tenantId, set.appId, it.kind, it.id])).rows[0];
          const json = stable(it.body);
          const curBody = cur ? (typeof cur.body === "string" ? JSON.parse(cur.body) : cur.body) : null;
          if (cur && stable(curBody) === json && !approve) { r.unchanged++; continue; }
          await t.query(
            `INSERT INTO app_stories (tenant_id, app_id, kind, id, version, status, source, body, updated_by) VALUES ($1, $2, $3, $4, 1, $5, $6, $7, $8)
             ON CONFLICT (tenant_id, app_id, kind, id) DO UPDATE SET
               version = app_stories.version + (CASE WHEN app_stories.body = EXCLUDED.body THEN 0 ELSE 1 END),
               status = EXCLUDED.status, source = EXCLUDED.source, body = EXCLUDED.body, updated_by = EXCLUDED.updated_by, updated_at = now()`,
            [tenantId, set.appId, it.kind, it.id, approve ? "approved" : "draft", source, JSON.stringify(it.body), actor],
          );
          if (cur) r.changed++; else r.created++;
        }
        await t.query("INSERT INTO audit_log (tenant_id, actor, action, target, details) VALUES ($1, $2, 'stories.put', $3, $4)",
          [tenantId, actor, set.appId, JSON.stringify({ ...r, source, approve })]);
      });
      return r;
    },
    /** Approve stories (all drafts of the app, or the given ids). Audited. */
    approve: async (tenantId: string, appId: string, actor: string, ids?: string[]): Promise<number> => {
      const res = await this.db.query<{ id: string }>(
        `UPDATE app_stories SET status = 'approved', updated_by = $3, updated_at = now()
         WHERE tenant_id = $1 AND app_id = $2 AND status = 'draft' ${ids?.length ? "AND id = ANY($4)" : ""} RETURNING id`,
        ids?.length ? [tenantId, appId, actor, ids] : [tenantId, appId, actor]);
      await this.db.query("INSERT INTO audit_log (tenant_id, actor, action, target, details) VALUES ($1, $2, 'stories.approve', $3, $4)",
        [tenantId, actor, appId, JSON.stringify({ approved: res.rows.map((r) => r.id) })]);
      return res.rows.length;
    },
    /** Stories of an app; `approvedOnly` for what users are served. */
    get: async (tenantId: string, appId: string, approvedOnly = false): Promise<StorySet & { status: Record<string, string> }> => {
      const rows = (await this.db.query<{ kind: string; id: string; status: string; body: unknown }>(
        `SELECT kind, id, status, body FROM app_stories WHERE tenant_id = $1 AND app_id = $2 ${approvedOnly ? "AND status = 'approved'" : ""} ORDER BY kind, id`,
        [tenantId, appId])).rows;
      const body = (b: unknown) => (typeof b === "string" ? JSON.parse(b) : b);
      return {
        appId,
        pages: rows.filter((r) => r.kind === "page").map((r) => StoryPage.parse(body(r.body))),
        processes: rows.filter((r) => r.kind === "process").map((r) => ProcessStory.parse(body(r.body))),
        status: Object.fromEntries(rows.map((r) => [`${r.kind}:${r.id}`, r.status])),
      };
    },
  };

  // ------------------------------------------------------------ element labels (assigned by review)
  elementLabels = {
    /** Upsert labels for unlabeled elements. Captions only (≤ 60 chars). Audited. */
    put: async (tenantId: string, appId: string, items: { elementId: string; label: string; pageTemplate?: string; note?: string }[], source: "claude-session" | "human", actor: string): Promise<number> => {
      const clean = items.map((i) => ({ ...i, label: i.label.trim() })).filter((i) => /^el_[a-z0-9_]+$/.test(i.elementId) && i.label && i.label.length <= 60);
      if (clean.length !== items.length) throw new Error("Each label needs an element ID (el_…) and a caption of at most 60 characters.");
      await this.db.tx(async (t) => {
        for (const i of clean) {
          await t.query(
            `INSERT INTO element_labels (tenant_id, app_id, element_id, page_template, label, note, source, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (tenant_id, app_id, element_id) DO UPDATE SET label = EXCLUDED.label, page_template = EXCLUDED.page_template, note = EXCLUDED.note,
               source = EXCLUDED.source, updated_by = EXCLUDED.updated_by, updated_at = now()`,
            [tenantId, appId, i.elementId, i.pageTemplate ?? "", i.label, i.note ?? "", source, actor]);
        }
        await t.query("INSERT INTO audit_log (tenant_id, actor, action, target, details) VALUES ($1, $2, 'element-labels.put', $3, $4)",
          [tenantId, actor, appId, JSON.stringify({ count: clean.length })]);
      });
      return clean.length;
    },
    list: async (tenantId: string, appId: string): Promise<{ elementId: string; pageTemplate: string; label: string; note: string; source: string }[]> =>
      (await this.db.query<{ element_id: string; page_template: string; label: string; note: string; source: string }>(
        "SELECT element_id, page_template, label, note, source FROM element_labels WHERE tenant_id = $1 AND app_id = $2 ORDER BY page_template, element_id", [tenantId, appId])).rows
        .map((r) => ({ elementId: r.element_id, pageTemplate: r.page_template, label: r.label, note: r.note, source: r.source })),
  };

  // ------------------------------------------------------------ discovery runs (crawl evidence, story, report)
  discoveryRuns = {
    /** Store a run (re-saving the same run ID replaces its content, keeping its place in time). Validated before writing. */
    save: async (tenantId: string, raw: { run: unknown; story: unknown; report: unknown; knowledge?: unknown }, createdBy = ""): Promise<void> => {
      const run = DiscoveryRun.parse(raw.run);
      const story = ApplicationStory.parse(raw.story);
      const report = ValidationReport.parse(raw.report);
      const knowledge = raw.knowledge ? KnowledgePack.parse(raw.knowledge) : null;
      await this.db.query(
        `INSERT INTO discovery_runs (tenant_id, app_id, run_id, run, story, report, knowledge, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (tenant_id, app_id, run_id) DO UPDATE SET run = EXCLUDED.run, story = EXCLUDED.story, report = EXCLUDED.report,
           knowledge = EXCLUDED.knowledge`, // keeps created_at: re-saving (resume, re-import) doesn't reorder runs
        [tenantId, run.application.id, run.runId, JSON.stringify(run), JSON.stringify(story), JSON.stringify(report), knowledge ? JSON.stringify(knowledge) : null, createdBy]);
    },
    /** The newest run of an app, or null. */
    latest: async (tenantId: string, appId: string): Promise<StoredRun | null> => {
      const r = (await this.db.query<Record<string, unknown>>(
        "SELECT run, story, report, knowledge, created_at FROM discovery_runs WHERE tenant_id = $1 AND app_id = $2 ORDER BY created_at DESC LIMIT 1",
        [tenantId, appId])).rows[0];
      if (!r) return null;
      const j = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v);
      return {
        run: DiscoveryRun.parse(j(r.run)), story: ApplicationStory.parse(j(r.story)), report: ValidationReport.parse(j(r.report)),
        knowledge: r.knowledge ? KnowledgePack.parse(j(r.knowledge)) : null, createdAt: String(r.created_at),
      };
    },
    /** Replace the knowledge pack stored with a run (after a rebuild). */
    setKnowledge: async (tenantId: string, appId: string, runId: string, pack: KnowledgePack): Promise<void> => {
      await this.db.query("UPDATE discovery_runs SET knowledge = $4 WHERE tenant_id = $1 AND app_id = $2 AND run_id = $3",
        [tenantId, appId, runId, JSON.stringify(KnowledgePack.parse(pack))]);
    },
    list: async (tenantId: string, appId: string): Promise<{ runId: string; createdAt: string }[]> =>
      (await this.db.query<{ run_id: string; created_at: string }>(
        "SELECT run_id, created_at FROM discovery_runs WHERE tenant_id = $1 AND app_id = $2 ORDER BY created_at DESC", [tenantId, appId])).rows
        .map((r) => ({ runId: r.run_id, createdAt: String(r.created_at) })),
  };

  // ------------------------------------------------------------ knowledge (immutable versions) + workflow versions
  knowledge = {
    /**
     * Save a pack as the app's next version. Workflows whose definition changed get a new version;
     * unchanged ones keep theirs. Runs in one transaction.
     */
    saveVersion: async (tenantId: string, raw: KnowledgePack, environment: string, createdBy = ""): Promise<{ version: number; workflowVersions: Record<string, number> }> => {
      const pack = KnowledgePack.parse(raw);
      return this.db.tx(async (t) => {
        await t.query(
          `INSERT INTO applications (tenant_id, id, name, origin, environment) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (tenant_id, id) DO UPDATE SET name = EXCLUDED.name, origin = EXCLUDED.origin`,
          [tenantId, pack.appId, pack.appName, pack.origin, environment],
        );
        const next = Number((await t.query<{ v: number | null }>(
          "SELECT max(version) AS v FROM knowledge_versions WHERE tenant_id = $1 AND app_id = $2", [tenantId, pack.appId])).rows[0]?.v ?? 0) + 1;
        await t.query(
          "INSERT INTO knowledge_versions (tenant_id, app_id, version, run_id, pack, created_by) VALUES ($1, $2, $3, $4, $5, $6)",
          [tenantId, pack.appId, next, pack.runId, JSON.stringify(pack), createdBy],
        );
        const workflowVersions: Record<string, number> = {};
        for (const p of pack.processes) {
          // Hash only what defines the workflow (not timestamps or evidence wording).
          const hash = sha256(stable({ steps: p.steps.map((s) => ({ ...s, status: undefined })), start: p.startPageTemplate, title: p.title }));
          const cur = (await t.query<{ v: number; h: string }>(
            `SELECT w.current_version AS v, wv.definition_hash AS h FROM workflows w
             JOIN workflow_versions wv ON wv.tenant_id = w.tenant_id AND wv.app_id = w.app_id AND wv.workflow_id = w.id AND wv.version = w.current_version
             WHERE w.tenant_id = $1 AND w.app_id = $2 AND w.id = $3`, [tenantId, pack.appId, p.id])).rows[0];
          if (cur && cur.h === hash) { workflowVersions[p.id] = cur.v; continue; }
          const v = (cur?.v ?? 0) + 1;
          await t.query(
            `INSERT INTO workflows (tenant_id, app_id, id, title, current_version) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (tenant_id, app_id, id) DO UPDATE SET title = EXCLUDED.title, current_version = EXCLUDED.current_version`,
            [tenantId, pack.appId, p.id, p.title, v],
          );
          await t.query(
            "INSERT INTO workflow_versions (tenant_id, app_id, workflow_id, version, knowledge_version, definition_hash, definition) VALUES ($1, $2, $3, $4, $5, $6, $7)",
            [tenantId, pack.appId, p.id, v, next, hash, JSON.stringify(p)],
          );
          workflowVersions[p.id] = v;
        }
        return { version: next, workflowVersions };
      });
    },
    latest: async (tenantId: string, appId: string): Promise<KnowledgeVersion | null> => this.oneVersion(
      "SELECT app_id, version, run_id, pack, created_at FROM knowledge_versions WHERE tenant_id = $1 AND app_id = $2 ORDER BY version DESC LIMIT 1", [tenantId, appId]),
    get: async (tenantId: string, appId: string, version: number): Promise<KnowledgeVersion | null> => this.oneVersion(
      "SELECT app_id, version, run_id, pack, created_at FROM knowledge_versions WHERE tenant_id = $1 AND app_id = $2 AND version = $3", [tenantId, appId, version]),
    /** Latest version of every app of the tenant. */
    latestAll: async (tenantId: string): Promise<KnowledgeVersion[]> => {
      const rows = (await this.db.query<Record<string, unknown>>(
        `SELECT DISTINCT ON (app_id) app_id, version, run_id, pack, created_at FROM knowledge_versions
         WHERE tenant_id = $1 ORDER BY app_id, version DESC`, [tenantId])).rows;
      return rows.map(toVersion);
    },
  };

  workflows = {
    list: async (tenantId: string, appId: string): Promise<WorkflowRow[]> =>
      (await this.db.query<WorkflowRow>(
        `SELECT id, title, current_version AS "currentVersion" FROM workflows WHERE tenant_id = $1 AND app_id = $2 ORDER BY id`, [tenantId, appId])).rows,
  };

  // ------------------------------------------------------------ executions
  executions = {
    create: async (e: Omit<ExecutionRow, "id" | "createdAt" | "updatedAt">): Promise<ExecutionRow> => {
      const id = `exe_${randomUUID()}`;
      await this.db.query(
        `INSERT INTO executions (id, tenant_id, app_id, workflow_id, workflow_version, knowledge_version, mode, status, progress, user_ref)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [id, e.tenantId, e.appId, e.workflowId, e.workflowVersion, e.knowledgeVersion, e.mode, e.status, JSON.stringify(e.progress), e.userRef],
      );
      return (await this.executions.get(e.tenantId, id))!;
    },
    get: async (tenantId: string, id: string): Promise<ExecutionRow | null> => {
      const r = (await this.db.query<Record<string, unknown>>("SELECT * FROM executions WHERE tenant_id = $1 AND id = $2", [tenantId, id])).rows[0];
      return r ? toExecution(r) : null;
    },
    update: async (tenantId: string, id: string, patch: { status?: ExecutionRow["status"]; progress?: Record<string, unknown> }): Promise<void> => {
      await this.db.query(
        `UPDATE executions SET status = COALESCE($3, status), progress = COALESCE($4::jsonb, progress), updated_at = now()
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, id, patch.status ?? null, patch.progress ? JSON.stringify(patch.progress) : null],
      );
    },
  };

  // ------------------------------------------------------------ audit & AI cost
  audit = {
    append: async (tenantId: string, e: AuditEvent): Promise<void> => {
      await this.db.query("INSERT INTO audit_log (tenant_id, actor, action, target, details) VALUES ($1, $2, $3, $4, $5)",
        [tenantId, e.actor, e.action, e.target ?? "", JSON.stringify(e.details ?? {})]);
    },
    list: async (tenantId: string, limit = 100): Promise<(AuditEvent & { at: string })[]> =>
      (await this.db.query<AuditEvent & { at: string }>(
        "SELECT actor, action, target, details, at FROM audit_log WHERE tenant_id = $1 ORDER BY id DESC LIMIT $2", [tenantId, limit])).rows,
  };

  aiCalls = {
    append: async (tenantId: string, c: AiCall): Promise<void> => {
      await this.db.query(
        `INSERT INTO ai_calls (tenant_id, operation, provider, model, input_tokens, output_tokens, cost_usd, latency_ms, ok, error)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [tenantId, c.operation, c.provider, c.model, c.inputTokens, c.outputTokens, c.costUsd, c.latencyMs, c.ok, c.error ?? null],
      );
    },
    summary: async (tenantId: string): Promise<{ calls: number; costUsd: number }> => {
      const r = (await this.db.query<{ calls: string; cost: string | null }>(
        "SELECT count(*) AS calls, sum(cost_usd) AS cost FROM ai_calls WHERE tenant_id = $1", [tenantId])).rows[0]!;
      return { calls: Number(r.calls), costUsd: Number(r.cost ?? 0) };
    },
  };

  private async oneVersion(sql: string, params: unknown[]): Promise<KnowledgeVersion | null> {
    const r = (await this.db.query<Record<string, unknown>>(sql, params)).rows[0];
    return r ? toVersion(r) : null;
  }
}

const toVersion = (r: Record<string, unknown>): KnowledgeVersion => ({
  appId: String(r.app_id), version: Number(r.version), runId: String(r.run_id),
  pack: KnowledgePack.parse(typeof r.pack === "string" ? JSON.parse(r.pack) : r.pack), createdAt: String(r.created_at),
});
const toExecution = (r: Record<string, unknown>): ExecutionRow => ({
  id: String(r.id), tenantId: String(r.tenant_id), appId: String(r.app_id), workflowId: String(r.workflow_id),
  workflowVersion: Number(r.workflow_version), knowledgeVersion: Number(r.knowledge_version),
  mode: r.mode as ExecutionRow["mode"], status: r.status as ExecutionRow["status"],
  progress: (typeof r.progress === "string" ? JSON.parse(r.progress) : r.progress) as Record<string, unknown>,
  userRef: String(r.user_ref), createdAt: String(r.created_at), updatedAt: String(r.updated_at),
});

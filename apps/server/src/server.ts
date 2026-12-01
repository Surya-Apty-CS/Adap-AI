/**
 * Answer server for the extension.
 *   GET  /                 human-readable status (no tenant data in database mode)
 *   GET  /api/health       { ok, mode, ai }
 *   POST /api/ask   { question, pageUrl }                           → Answer (three-part)        [auth]
 *   POST /api/plan  { processId, pageUrl, completedStepIds, appId?, ui? } → Workflow (+appId, version) [auth]
 *   POST /api/heal          HealRequest  → HealDecision: which live element a missing step element is now   [auth]
 *   POST /api/heal/outcome  HealOutcome  → { ok }: the user's verdict on a heal (learned from)               [auth]
 *   POST /api/steps/events  StepEventsBody → { ok }: what people did at guided steps (step scores)           [auth]
 *
 * Modes:
 *   file mode      (no DATABASE_URL): knowledge from output/<app>/latest/knowledge.json, no auth (dev only)
 *   database mode  (DATABASE_URL set): versioned knowledge per tenant, API-key auth, audit + AI cost logging
 * Secrets (ANTHROPIC_API_KEY, DATABASE_URL) stay here; the extension never sees them.
 */
import http from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { answerForNavigation, answerQuestion, fieldCandidates, navigationToField, planToPage, planWorkflow, plannerSettled, relatedProcesses, templateOf, writtenSteps } from "@adap/guide-core";
import { connect, MemoryLearning, migrate, statsFromRows, Store, type Db, type LearningRepo } from "@adap/persistence";
import { AskTurn, HealOutcome, HealRequest, PageSnapshot, StepEventsBody, stepSig, type Answer, type AppContent, type HealDecision } from "@adap/shared";
import { askAgent } from "./agent-answer.js";
import { AnthropicProvider } from "./ai/anthropic.js";
import { withUsageLogging, type AiProvider } from "./ai/provider.js";
import { costUsd, loadConfig } from "./config.js";
import { DbKnowledgeSource, FileKnowledgeSource, packFor, type KnowledgeSource } from "./knowledge-source.js";
import { applyLearning, decideHeal } from "./learning/healer.js";
import { ApiKeyAuth, LocalDevAuth, RateLimiter, type AuthProvider, type Principal } from "./security/auth.js";
/** "a receipt" / "an opportunity". */
const an = (w: string) => `${/^[aeiou]/i.test(w) ? "an" : "a"} ${w}`;

export interface AnswerServer { url: string; close(): Promise<void> }

const MAX_BODY = 64 * 1024;
const AskBody = z.object({
  question: z.string().trim().min(1).max(500),
  pageUrl: z.string().max(2048).optional(),
  /** What the user's page shows (labels only), for the AI agent. A malformed snapshot is dropped, not an error. */
  page: PageSnapshot.optional().catch(undefined),
  /** The last few turns of the conversation in the side panel, for follow-up questions. */
  history: z.array(AskTurn).max(5).optional().catch(undefined),
});
const PlanBody = z.object({
  processId: z.string().max(300),
  pageUrl: z.string().max(2048).optional(),
  completedStepIds: z.array(z.string().max(200)).max(500).default([]),
  appId: z.string().max(100).optional(),
  /**
   * What the page shows (open window titles, steps inside an open window or menu): resume inside the page.
   * startAt: the step the user picked when asked where to start.
   */
  ui: z.object({
    windows: z.array(z.string().max(200)).max(20), shown: z.array(z.string().max(200)).max(100), startAt: z.string().max(200).optional(),
  }).optional(),
});

class HttpError extends Error { constructor(readonly status: number, msg: string) { super(msg); } }

export async function startAnswerServer(opts: {
  port?: number; outDir?: string; ai?: AiProvider | null; databaseUrl?: string; store?: Store;
} = {}): Promise<AnswerServer> {
  const cfg = loadConfig();
  const databaseUrl = opts.databaseUrl ?? (opts.outDir ? "" : cfg.databaseUrl);

  // ---------------------------------------------------------------- wiring
  let db: Db | null = null;
  let store: Store | null = opts.store ?? null;
  if (!store && databaseUrl) {
    db = await connect(databaseUrl);
    await migrate(db); // forward-only and idempotent
    store = new Store(db);
  }
  const source: KnowledgeSource = store ? new DbKnowledgeSource(store) : new FileKnowledgeSource(resolve(opts.outDir ?? cfg.outputDir));
  const auth: AuthProvider = store ? new ApiKeyAuth(store) : new LocalDevAuth();
  const limiter = new RateLimiter(cfg.rateLimitPerMinute);
  // What guidance learns from use: in the database, or in memory in file mode (development).
  const learning: LearningRepo = store?.learning ?? new MemoryLearning();
  const ai: AiProvider | null = opts.ai !== undefined ? opts.ai : cfg.anthropicApiKey ? new AnthropicProvider(cfg.anthropicApiKey, cfg.models, cfg.agentEffort) : null;
  /** Per-request wrapper so usage/cost is logged against the right tenant. */
  const aiFor = (tenantId: string): AiProvider | null => ai && withUsageLogging(ai, async (op, u, ms, ok, error) => {
    const c = costUsd(u.model, u.inputTokens, u.outputTokens);
    if (store) await store.aiCalls.append(tenantId, { operation: op, provider: ai.name, model: u.model, inputTokens: u.inputTokens, outputTokens: u.outputTokens, costUsd: c, latencyMs: ms, ok, ...(error ? { error } : {}) });
    else console.log(`[ai] ${op} ${u.model} in=${u.inputTokens} out=${u.outputTokens} $${c.toFixed(6)} ${ms}ms ${ok ? "ok" : `error: ${error}`}`);
  });
  const audit = async (p: Principal, action: string, target: string, details: Record<string, unknown>) => {
    if (store) await store.audit.append(p.tenantId, { actor: p.actor, action, target, details }).catch(() => {});
  };

  // ---------------------------------------------------------------- helpers
  const send = (res: http.ServerResponse, status: number, body: unknown, type = "application/json") => {
    res.writeHead(status, {
      "content-type": type,
      // The extension calls from a chrome-extension:// origin. Auth is by API key, not cookies.
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "content-type, authorization",
      "access-control-allow-methods": "GET, POST, OPTIONS",
    });
    res.end(type === "application/json" ? JSON.stringify(body) : String(body));
  };
  const readJson = async (req: http.IncomingMessage): Promise<unknown> => {
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > MAX_BODY) throw new HttpError(413, "Request too large.");
    }
    try { return JSON.parse(raw || "{}"); } catch { throw new HttpError(400, "Invalid JSON."); }
  };
  const parse = <T>(schema: z.ZodType<T>, v: unknown): T => {
    const r = schema.safeParse(v);
    if (!r.success) throw new HttpError(400, `Invalid request: ${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
    return r.data;
  };

  // ---------------------------------------------------------------- routes
  const server = http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") return send(res, 204, {});
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (req.method === "GET" && url.pathname === "/") return send(res, 200, await statusPage(), "text/html; charset=utf-8");
      if (req.method === "GET" && url.pathname === "/api/health") {
        return send(res, 200, {
          ok: true, mode: source.kind, ai: ai ? ai.name : null,
          // App list only in file mode: in database mode it is tenant data and needs auth.
          ...(source.kind === "files" ? { apps: (await source.all("local")).map(({ pack: p }) => ({ appId: p.appId, origin: p.origin, processes: p.processes.map((x) => x.title) })) } : {}),
        });
      }
      if (req.method !== "POST" || !["/api/ask", "/api/plan", "/api/content", "/api/heal", "/api/heal/outcome", "/api/steps/events"].includes(url.pathname)) throw new HttpError(404, "Not found.");

      const principal = await auth.authenticate(req);
      if (!principal) throw new HttpError(401, "Missing or invalid API key. Set it in the extension's Settings.");
      // Learning reports (heals, verdicts, step events) have their own budget: many guided users never starve answers and plans.
      const learningRoute = url.pathname === "/api/heal" || url.pathname === "/api/heal/outcome" || url.pathname === "/api/steps/events";
      if (!limiter.allow(learningRoute ? `${principal.tenantId}:learning` : principal.tenantId)) throw new HttpError(429, "Too many requests. Try again in a minute.");
      const body = await readJson(req);

      if (url.pathname === "/api/ask") {
        const { question, pageUrl, page: snapshot, history } = parse(AskBody, body);
        const hit = await packFor(source, principal.tenantId, pageUrl);
        if (!hit) {
          const a: Answer = { question, appId: null, matched: null, explanation: { text: "This page isn't part of an application I have guides for yet.", source: "none" }, steps: [], canGuide: false, alternatives: [], answeredBy: "deterministic", docItems: [] };
          await audit(principal, "ask", "", { matched: null, reason: "no-application-for-page" });
          return send(res, 200, a);
        }
        const { pack } = hit;
        let answer = answerQuestion(pack, question, pageUrl);
        const tenantAi = aiFor(principal.tenantId);
        const page = pack.pages.find((p) => p.template === templateOf(pack, pageUrl));
        // "Take me to …" the matcher couldn't settle (several close fields, or nothing): the AI picks from the
        // app's own fields (a closed list), and the navigation is then built exactly as for a deterministic match.
        const tryField = async (): Promise<boolean> => {
          if (!tenantAi?.findField) return false;
          try {
            const choices = answer.navigateChoices ?? [];
            const pool = choices.length ? choices.map((n) => ({ label: n.label, where: n.record ? an(n.record.object) : n.targetTitle })) : fieldCandidates(pack, 300, question);
            const { result } = await tenantAi.findField({ question, ...(page ? { currentPage: page.title } : {}), candidates: pool.map((c, i) => ({ id: String(i + 1), ...c })) });
            const i = result?.id ? Number(result.id) - 1 : -1;
            const nav = i >= 0 ? (choices[i] ?? navigationToField(pack, pool[i]!.label, question, pageUrl)) : null;
            if (!nav) return false;
            if (result?.recordName && nav.record && !nav.record.name) nav.record.name = result.recordName;
            answer = { ...answerForNavigation(pack, question, pageUrl, nav), answeredBy: "ai" };
            return true;
          } catch (e) {
            console.warn(`AI field lookup failed, using deterministic answer: ${(e as Error).message}`);
            return false;
          }
        };
        // The matcher couldn't settle it (nothing found, several close candidates, a weak guess): the AI agent reads
        // the whole question with its context, looks things up through functions, and decides. Its decision is
        // checked against the knowledge and turned into steps/navigation by the planner; on any failure the
        // matcher's answer stands.
        const agent = tenantAi?.agent;
        if (tenantAi && agent && !plannerSettled(answer)) {
          try {
            const r = await askAgent({ ...tenantAi, agent }, { pack, question, pageUrl, page: snapshot, history, draft: answer });
            if (r.answer) answer = r.answer;
          } catch (e) {
            console.warn(`AI agent failed, using deterministic answer: ${(e as Error).message}`);
          }
        }
        const nothingFound = () => !answer.navigate && !answer.matched && !answer.docItems.length;
        // Field first: the matcher offered choices, or a "where is / open / take me to / show me" question found nothing.
        const wherePhrased = /\b(where|open|take me|show me|go to|find|locate|highlight)\b/i.test(question);
        // A guide matched only weakly ("deal" → "Create an opportunity") doesn't stop a "where is" question finding the field.
        const weakProcess = !!answer.matched && answer.matched.confidence !== "high";
        const fieldFirst = !!answer.navigateChoices?.length || (wherePhrased && !answer.navigate && !answer.docItems.length && (!answer.matched || weakProcess));
        // With an agent, the older single-call paths don't run: a settled matcher answer stands as is (fast, and the
        // label "from the guide library" stays true), and everything else went to the agent above.
        const settled = !!agent || (fieldFirst ? await tryField() : false);
        // Process intent: AI only refines process answers; document-sourced answers (checklists, tips, rules) and
        // navigation answers stay as written.
        if (tenantAi && !settled && !answer.navigate && !answer.navigateChoices?.length && !(answer.docItems.length && !answer.matched)) {
          try {
            const { result: pick } = await tenantAi.intent({ pack, question, ...(page ? { pageTitle: page.title } : {}) });
            if (pick) {
              const proc = pick.processId ? pack.processes.find((p) => p.id === pick.processId) : undefined;
              const steps = proc ? writtenSteps(pack, proc.id, pageUrl) : answer.steps;
              if (proc && page) steps.unshift(`You're on **${page.title}**.`);
              answer = {
                ...answer,
                matched: proc ? { processId: proc.id, title: proc.title, confidence: pick.confidence } : answer.matched,
                explanation: { text: pick.explanation, source: "ai" },
                steps: proc ? [...steps, ...proc.validationTips.slice(0, 2)] : answer.steps,
                canGuide: !!proc || answer.canGuide,
                answeredBy: "ai",
              };
            }
          } catch (e) {
            console.warn(`AI answer failed, using deterministic answer: ${(e as Error).message}`);
          }
          // Not a process after all: maybe a field ("the deal's phase").
          if (!fieldFirst && nothingFound()) await tryField();
        }
        // Sensitive-data minimisation: audit what was matched, not the question text.
        // Taken to a field or page: also offer the workflows done with it, in the same balloon.
        for (const n of [answer.navigate, ...(answer.navigateChoices ?? [])]) if (n && !n.related) { const r = relatedProcesses(pack, n); if (r.length) n.related = r; }
        await audit(principal, "ask", pack.appId, { matched: answer.matched?.processId ?? answer.docItems[0]?.id ?? null, answeredBy: answer.answeredBy });
        return send(res, 200, answer);
      }

      if (url.pathname === "/api/content") {
        // Tips, rules and checklists for the app the page belongs to (applied by the extension on every page).
        const { pageUrl } = parse(z.object({ pageUrl: z.string().max(2048) }), body);
        const hit = await packFor(source, principal.tenantId, pageUrl);
        if (!hit) return send(res, 200, null);
        const c: AppContent = { appId: hit.pack.appId, origin: hit.pack.origin, tips: hit.pack.tips, rules: hit.pack.rules, checklists: hit.pack.checklists, ui: { popupSelectors: hit.pack.ui?.popupSelectors ?? [] } };
        return send(res, 200, c);
      }

      if (url.pathname === "/api/heal") {
        const sent = parse(HealRequest, body);
        const hit = await packFor(source, principal.tenantId, sent.pageUrl, sent.appId);
        if (!hit) throw new HttpError(404, "No knowledge for this page's application.");
        const appId = hit.pack.appId;
        // Only a step of the app's own processes, described as stored (never as the client says it is).
        const stored = hit.pack.processes.find((p) => p.id === sent.processId)?.steps.find((x) => x.id === sent.step.id);
        if (!stored) throw new HttpError(400, `Unknown step "${sent.step.id}" of process "${sent.processId}".`);
        const sig = stepSig(stored);
        const r: typeof sent = { ...sent, step: {
          id: stored.id, instruction: stored.instruction.replace(/\*\*/g, "").slice(0, 500), ...(stored.detail ? { detail: stored.detail.slice(0, 500) } : {}), action: stored.action,
          pageTemplate: stored.pageTemplate, ...(stored.element ? { role: stored.element.role, name: stored.element.name } : stored.target?.role ? { role: stored.target.role } : {}),
          ...(stored.target ? { label: stored.target.label } : {}), completion: sent.step.completion, selectors: (stored.element?.selectors ?? []).slice(0, 20),
        } };
        const pageTemplate = templateOf(hit.pack, r.pageUrl) ?? "";
        const [fix, wrong, rows] = await Promise.all([
          learning.heal(principal.tenantId, appId, r.step.id), learning.wrongKeys(principal.tenantId, appId, r.step.id, sig), learning.scores(principal.tenantId, appId, r.processId),
        ]);
        // A fix learned for whatever step had this id before re-discovery isn't this step's.
        const heal = fix && fix.stepSig === sig ? fix : null;
        const d = await decideHeal(r, { heal, wrong, stats: statsFromRows(rows).get(r.step.id), pageTemplate }, aiFor(principal.tenantId));
        if (d.staleFix) await learning.stale(principal.tenantId, appId, r.step.id);
        const healId = await learning.recordHeal(principal.tenantId, {
          appId, processId: r.processId, stepId: r.step.id, stepSig: sig, pageTemplate, decidedBy: d.decidedBy, pickKey: d.pickKey, confidence: d.confidence, candidates: r.candidates.length,
          details: { reason: d.reason, scores: d.scores, excluded: d.excluded, aiUsed: d.aiUsed, candidates: r.candidates.map((c) => ({ id: c.id, key: c.key, match: c.match, score: c.score, visible: c.visible })) },
        });
        await audit(principal, "heal", `${appId}/${r.step.id}`, { decidedBy: d.decidedBy, candidates: r.candidates.length, picked: d.pick !== null });
        const out: HealDecision = { pick: d.pick, confidence: d.confidence, decidedBy: d.decidedBy, reason: d.reason, healId, scores: d.scores };
        return send(res, 200, out);
      }

      if (url.pathname === "/api/heal/outcome") {
        const o = parse(HealOutcome, body);
        const hit = await packFor(source, principal.tenantId, o.pageUrl, o.appId);
        if (!hit) throw new HttpError(404, "No knowledge for this page's application.");
        const ok = await learning.outcome(principal.tenantId, { ...o, appId: hit.pack.appId });
        await audit(principal, "heal-outcome", `${hit.pack.appId}/${o.stepId}`, { outcome: o.outcome, accepted: ok });
        return send(res, 200, { ok });
      }

      if (url.pathname === "/api/steps/events") {
        const b = parse(StepEventsBody, body);
        const hit = await packFor(source, principal.tenantId, b.pageUrl, b.appId);
        if (!hit) return send(res, 200, { ok: false });
        await learning.addEvents(principal.tenantId, hit.pack.appId, b.events);
        return send(res, 200, { ok: true });
      }

      // /api/plan
      const { processId, pageUrl, completedStepIds, appId, ui } = parse(PlanBody, body);
      const hit = await packFor(source, principal.tenantId, pageUrl, appId);
      if (!hit) throw new HttpError(404, "No knowledge for this page's application.");
      const toPage = processId.startsWith("page:") ? processId.slice(5) : null;
      if (toPage ? !hit.pack.pages.some((p) => p.template === toPage) : !hit.pack.processes.some((p) => p.id === processId))
        throw new HttpError(400, toPage ? `Unknown page "${toPage}".` : `Unknown process "${processId}".`);
      const planned = toPage ? planToPage(hit.pack, toPage, pageUrl) : planWorkflow(hit.pack, processId, pageUrl, completedStepIds, ui);
      // What was learned: confirmed fixes of steps whose elements moved, and what people do at each step.
      const [heals, rows] = await Promise.all([learning.heals(principal.tenantId, hit.pack.appId), learning.scores(principal.tenantId, hit.pack.appId, processId)]);
      const wf = applyLearning(planned, heals, statsFromRows(rows));
      await audit(principal, "plan", `${hit.pack.appId}/${processId}`, { steps: wf.steps.length, completed: completedStepIds.length, knowledgeVersion: hit.version });
      return send(res, 200, { ...wf, appId: hit.pack.appId, knowledgeVersion: hit.version });
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e);
      return send(res, status, { error: status === 500 ? "Internal error." : (e as Error).message });
    }
  });

  async function statusPage(): Promise<string> {
    const e = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
    const files = source instanceof FileKnowledgeSource ? await source.all() : null;
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Adap answer server</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:760px;margin:32px auto;padding:0 16px;color:#1d2433}code{background:#eef1f6;padding:1px 5px;border-radius:4px}li{margin:4px 0}.ok{color:#1f7a45}.warn{color:#9a6200}</style></head><body>
<h1>Adap answer server</h1>
<p class="ok">Running. The browser extension talks to this server; there is nothing to do on this page.</p>
<p>Storage: <b>${source.kind === "database" ? `database (${e(db?.kind ?? "connected")})` : "files (development mode, no authentication)"}</b></p>
<p>AI: ${ai ? `<b>on</b> (Claude, intent model ${e(cfg.models.intent)})` : `<b>off</b>: answers come from the knowledge pack. Set <code>ANTHROPIC_API_KEY</code> in <code>.env</code> to turn it on.`}</p>
${files ? `<h2>Apps with guides</h2>${files.length ? `<ul>${files.map(({ pack: p }) => `<li><b>${e(p.appName)}</b>: <code>${e(p.origin)}</code><br>${p.processes.map((x) => e(x.title)).join(" · ")}</li>`).join("")}</ul>`
  : `<p class="warn">No knowledge packs found in <code>${e((source as FileKnowledgeSource).dir)}</code>. Run <code>pnpm discover</code> first.</p>`}`
  : `<p>Apps and guides are per tenant and need an API key: see <code>pnpm db status</code>.</p>`}
<h2>API</h2><ul><li><code>GET /api/health</code></li><li><code>POST /api/ask {question, pageUrl}</code></li><li><code>POST /api/plan {processId, pageUrl, completedStepIds}</code></li></ul>
</body></html>`;
  }

  const port = opts.port ?? cfg.port;
  await new Promise<void>((r, j) => server.once("error", j).listen(port, "127.0.0.1", () => r()));
  return {
    url: `http://localhost:${port}`,
    close: async () => { await new Promise<void>((r) => server.close(() => r())); await db?.close(); },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const cfg = loadConfig();
  startAnswerServer().then((s) => console.log(
    `Answer server on ${s.url} · storage: ${cfg.databaseUrl ? "database" : "files (dev, no auth)"} · AI: ${cfg.anthropicApiKey ? "Claude" : "off (deterministic answers)"}`,
  ));
}

/**
 * Evaluate how questions are answered: the deterministic matcher alone, and the full path (matcher, then the AI
 * agent when the matcher can't settle it), against expected outcomes. Calls the real AI provider (costs money).
 *
 *   pnpm agent:eval --cases <file.json> [--pack <knowledge.json>] [--model <id>] [--effort low|medium|high]
 *                   [--all] [--only <id,id>] [--out <results.json>]
 *
 * Cases file: { "appId": "app_x", "pack"?: "path/to/knowledge.json", "cases": [
 *   { "id": "q1", "question": "…", "page": "/path", "history"?: [{ "question", "answer" }],
 *     "expect": ["guide:<processId>" | "field:<label>" | "page:<template>" | "doc:<id>" | "none" | "clarify", …] } ] }
 * A case passes when the answer's outcome is any of `expect`. --all runs the agent on every case (not only the
 * ones the matcher leaves open). Tenant case files belong in the git-ignored tenant-data/ folder.
 *
 * The live page is simulated from discovery (the fields, buttons and links seen on that page), since no browser
 * is open here.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { answerQuestion, plannerSettled } from "@adap/guide-core";
import { AskTurn, KnowledgePack, type Answer, type PageSnapshot } from "@adap/shared";
import { askAgent } from "../agent-answer.js";
import { AnthropicProvider } from "../ai/anthropic.js";
import { costUsd, loadConfig } from "../config.js";

const Cases = z.object({
  appId: z.string(),
  pack: z.string().optional(),
  cases: z.array(z.object({
    id: z.string(), question: z.string(), page: z.string(), history: z.array(AskTurn).optional(),
    expect: z.array(z.string()).min(1), note: z.string().optional(),
  })),
});

const { values: args } = parseArgs({ options: {
  cases: { type: "string" }, pack: { type: "string" }, tenant: { type: "string" }, model: { type: "string" }, effort: { type: "string" },
  all: { type: "boolean", default: false }, only: { type: "string" }, out: { type: "string" },
} });
if (!args.cases) { console.error("Usage: pnpm agent:eval --cases <file.json> [--tenant id | --pack file] [--model id] [--effort low|medium|high] [--all] [--out file]"); process.exit(2); }

const spec = Cases.parse(JSON.parse(readFileSync(resolve(args.cases), "utf8")));
// The pack: --tenant → the app's latest knowledge version in the database; else a pack file (--pack, the spec, or the demo's output/).
const tenant = args.tenant ?? process.env.ADAP_TENANT;
async function loadPack(): Promise<KnowledgePack> {
  if (tenant && !args.pack) {
    if (!process.env.DATABASE_URL) throw new Error("--tenant needs DATABASE_URL: knowledge is stored in the database.");
    const { connect, Store } = await import("@adap/persistence");
    const db = await connect(process.env.DATABASE_URL);
    try {
      const k = await new Store(db).knowledge.latest(tenant, spec.appId);
      if (!k) throw new Error(`Tenant "${tenant}" has no knowledge for ${spec.appId}.`);
      return k.pack;
    } finally { await db.close(); }
  }
  return KnowledgePack.parse(JSON.parse(readFileSync(resolve(args.pack ?? spec.pack ?? `output/${spec.appId}/latest/knowledge.json`), "utf8")));
}
const pack = await loadPack();
const cfg = loadConfig();
if (!cfg.anthropicApiKey) { console.error("ANTHROPIC_API_KEY is not set (.env)."); process.exit(2); }
const model = args.model ?? cfg.models.agent;
const effort = (["low", "medium", "high"] as const).find((e) => e === args.effort) ?? cfg.agentEffort;
const ai = new AnthropicProvider(cfg.anthropicApiKey, { intent: cfg.models.intent, agent: model }, effort);

/** The page as the extension would read it, rebuilt from what discovery saw there. */
function simulatedPage(template: string): PageSnapshot {
  const page = pack.pages.find((p) => p.template === template);
  const controls = new Map<string, PageSnapshot["controls"][number]>();
  for (const o of page?.openers ?? []) controls.set(`button|${o.label}`, { role: "button", label: o.label });
  for (const f of pack.fields) if (f.pageTemplates.includes(template)) controls.set(`${f.role}|${f.label}`, { role: f.role, label: f.label.slice(0, 120) });
  for (const e of pack.nav) if (e.from === template && e.kind === "link") controls.set(`link|${e.label}`, { role: "link", label: e.label.slice(0, 120) });
  return { title: page?.title ?? "", headings: page?.names.slice(0, 2) ?? [], windows: [], context: [], controls: [...controls.values()].slice(0, 200) };
}

/** What an answer amounts to, in the cases file's terms. */
function outcomes(a: Answer): string[] {
  if (a.matched) return [`guide:${a.matched.processId}`];
  if (a.navigateChoices?.length) return ["clarify"];
  if (a.navigate) return a.navigate.pageOnly ? [`page:${a.navigate.targetTemplate}`] : [`field:${a.navigate.label}`, `page:${a.navigate.targetTemplate}`];
  if (a.docItems[0]) return [`doc:${a.docItems[0].id}`];
  if (a.answeredBy === "ai" && a.alternatives.length >= 2) return ["clarify"];
  return ["none"];
}

interface Row { id: string; question: string; expect: string[]; matcher: string[]; matcherOk: boolean; path: "matcher" | "agent" | "agent-failed"; final: string[]; finalOk: boolean;
  tools: string[]; turns: number; ms: number; costUsd: number; message: string; error?: string }
const rows: Row[] = [];
const only = args.only ? new Set(args.only.split(",")) : null;
let totalCost = 0;

for (const c of spec.cases) {
  if (only && !only.has(c.id)) continue;
  const pageUrl = new URL(c.page, pack.origin).href;
  const draft = answerQuestion(pack, c.question, pageUrl);
  const m = outcomes(draft);
  const row: Row = { id: c.id, question: c.question, expect: c.expect, matcher: m, matcherOk: m.some((o) => c.expect.includes(o)),
    path: "matcher", final: m, finalOk: false, tools: [], turns: 0, ms: 0, costUsd: 0, message: draft.explanation.text.slice(0, 160) };
  if (args.all || !plannerSettled(draft)) {
    const t0 = Date.now();
    const usage = { in: 0, out: 0 };
    const counting = { ...ai, name: ai.name, intent: ai.intent.bind(ai), agent: async (i: Parameters<typeof ai.agent>[0]) => {
      const r = await ai.agent(i); usage.in += r.usage.inputTokens; usage.out += r.usage.outputTokens; return r; } };
    try {
      const { answer, run } = await askAgent(counting, { pack, question: c.question, pageUrl, page: simulatedPage(new URL(pageUrl).pathname), history: c.history, draft });
      row.path = answer ? "agent" : "agent-failed";
      row.tools = run?.trace.map((s) => `${s.tool}${s.ok ? "" : "!"}`) ?? [];
      row.turns = run?.turns ?? 0;
      if (answer) { row.final = outcomes(answer); row.message = answer.explanation.text.slice(0, 200); }
    } catch (e) { row.path = "agent-failed"; row.error = (e as Error).message; }
    row.ms = Date.now() - t0;
    row.costUsd = costUsd(model, usage.in, usage.out);
    totalCost += row.costUsd;
  }
  row.finalOk = row.final.some((o) => c.expect.includes(o));
  rows.push(row);
  console.log(`${row.finalOk ? "PASS" : "FAIL"} ${c.id.padEnd(6)} [${row.path}${row.turns ? ` ${row.turns}t ${row.ms}ms` : ""}] matcher ${row.matcherOk ? "ok" : "--"} → ${row.final.join(" , ")}   (expect ${c.expect.join(" | ")})${row.error ? ` ERROR ${row.error}` : ""}`);
}

const n = rows.length;
const pct = (k: number) => `${k}/${n} (${Math.round((k / Math.max(1, n)) * 100)}%)`;
const agentRows = rows.filter((r) => r.path !== "matcher");
console.log(`\n${spec.appId} · model ${model} · effort ${effort} · ${n} cases`);
console.log(`matcher alone : ${pct(rows.filter((r) => r.matcherOk).length)}`);
console.log(`with agent    : ${pct(rows.filter((r) => r.finalOk).length)}`);
console.log(`agent ran on  : ${agentRows.length} · fixed ${agentRows.filter((r) => r.finalOk && !r.matcherOk).length} · broke ${agentRows.filter((r) => !r.finalOk && r.matcherOk).length} · no answer ${rows.filter((r) => r.path === "agent-failed").length}`);
if (agentRows.length) console.log(`agent latency : avg ${Math.round(agentRows.reduce((s, r) => s + r.ms, 0) / agentRows.length)}ms, max ${Math.max(...agentRows.map((r) => r.ms))}ms · cost $${totalCost.toFixed(4)} total`);
if (args.out) writeFileSync(resolve(args.out), JSON.stringify({ appId: spec.appId, model, effort, at: new Date().toISOString(), rows }, null, 2));

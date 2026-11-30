/**
 * Server configuration from environment variables (loaded from .env by the npm scripts).
 * Secrets (ANTHROPIC_API_KEY, DATABASE_URL) live only here, on the server. Never in the extension.
 */
export interface ServerConfig {
  port: number;
  /** postgres://… or pglite:<dir>. Empty = file mode (dev): knowledge from output/, no auth. */
  databaseUrl: string;
  outputDir: string;
  anthropicApiKey: string;
  /** Model per AI operation (cheapest that works; see docs/PLAN-M3.md D3). */
  models: { intent: string; recovery: string; extraction: string; agent: string };
  /**
   * The AI agent for questions the matcher can't settle (ADR 0006). Off by default: with it off, /api/ask runs exactly
   * the pre-agent path (matcher, then the single-call findField/intent refinements). Turn it on with ADAP_AI_AGENT=on;
   * the extension must be built with the same setting so it sends the page snapshot and history the agent reads.
   */
  agentEnabled: boolean;
  /** Thinking effort for the agent loop (low | medium | high). */
  agentEffort: "low" | "medium" | "high";
  rateLimitPerMinute: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  return {
    port: Number(env.ADAP_SERVER_PORT ?? 4500),
    databaseUrl: env.DATABASE_URL ?? "",
    outputDir: env.ADAP_OUTPUT_DIR ?? "output",
    anthropicApiKey: env.ANTHROPIC_API_KEY ?? "",
    models: {
      intent: env.ADAP_MODEL_INTENT ?? env.ADAP_ASK_MODEL ?? "claude-haiku-5-5",
      recovery: env.ADAP_MODEL_RECOVERY ?? "claude-opus-5-5",
      extraction: env.ADAP_MODEL_EXTRACTION ?? "claude-haiku-5-5",
      agent: env.ADAP_MODEL_AGENT ?? "claude-haiku-5-5",
    },
    agentEnabled: /^(on|true|1|yes)$/i.test(env.ADAP_AI_AGENT ?? ""),
    agentEffort: (["low", "medium", "high"] as const).find((e) => e === env.ADAP_AGENT_EFFORT) ?? "low",
    rateLimitPerMinute: Number(env.ADAP_RATE_LIMIT_PER_MIN ?? 120),
  };
}

/** USD per million tokens (input, output). Anthropic list prices, Oct 2026; update when prices change. */
export const MODEL_PRICES: Record<string, [number, number]> = {
  "claude-haiku-5-5": [0.1, 0.5],
  "claude-sonnet-5-5": [2, 10],
  "claude-opus-5-5": [4, 20],
  "claude-fable-5-1": [10, 50],
};
export const costUsd = (model: string, inTok: number, outTok: number) => {
  const p = MODEL_PRICES[model];
  return p ? (inTok * p[0] + outTok * p[1]) / 1_000_000 : 0;
};

/**
 * Feature switches fixed at build time (pnpm ext:build reads them from the environment / .env).
 *
 * AI_AGENT (ADAP_AI_AGENT=on): the AI agent for questions the matcher can't settle (ADR 0006). When on, each
 * question carries a snapshot of the page (labels only) and the last few turns, and the side panel labels agent
 * answers as such. Off by default, so the extension behaves exactly as it did before the agent: no snapshot is
 * taken (no added latency), nothing extra is sent, and the answer labels are unchanged. Build the extension with
 * the same setting as the answer server.
 */
declare const __ADAP_AI_AGENT__: boolean | undefined;
// `typeof` keeps this safe where the bundler didn't replace the name (tests that import the source directly).
export const AI_AGENT: boolean = typeof __ADAP_AI_AGENT__ !== "undefined" && __ADAP_AI_AGENT__ === true;

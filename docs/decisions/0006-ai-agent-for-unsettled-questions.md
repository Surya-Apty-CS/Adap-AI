# ADR 0006: An AI agent with lookup functions answers the questions the matcher can't settle
- **Status:** accepted
- **Date:** 2026-11-29

## Context
The side panel answered every question with the deterministic matcher first, then sometimes asked Claude one narrow
question: "which process id?" (`intent`) or "which field?" (`findField`). Which call ran was decided by English
keyword regexes. The AI never saw the live page, earlier turns, or the matcher's candidates; it could not correct a
wrong field or page jump (those answers skipped it); and its low-confidence picks still replaced high-confidence
matcher answers. The product owner asked for the AI to work as an agent: read the whole question with its context,
call functions for whatever it needs (knowledge, the page's elements, routes between pages), then guide the user.

## Decision
- **When:** the matcher runs first. If it settled the question (`plannerSettled`: a high-confidence process,
  document content, or one field/page whose name explains most of the question's words, and not a conceptual
  question answered with a jump), its answer stands and no AI runs. Otherwise the agent runs.
- **Context up front (the brief):** the full question, the current page from the knowledge pack, a snapshot of the
  live page (tab title, headings, open windows, where on the page), the last three turns, the matcher's tentative
  result, the process catalog, the record-free pages, document titles and glossary terms.
- **Functions:** `search_knowledge`, `get_process`, `get_page`, `find_route`, `read_current_page`, `get_document`;
  the loop ends with `give_answer` (guide, go_to_field, go_to_page, explain, clarify, not_supported).
- **Grounding:** `give_answer` is checked against the pack (ids, labels, templates, record pages); an invalid answer
  goes back to the agent as a tool error so it can correct itself. Steps, navigation, highlighting and record
  lookups are built by the same planner code as deterministic answers. The agent never writes steps or selectors.
- **Live page:** the extension's top frame sends labels and roles only, never values, and nothing from fields that
  look sensitive. Page text is treated as data in the prompt.
- **Loop:** a manual Messages API tool loop in the server's Claude adapter: at most 6 model turns, a nudge to answer
  on the last one, prompt caching on the growing prefix, a 20 s overall deadline (8 s per call, a retry only when it
  fits). Any failure keeps the matcher's answer.
- **Rollout:** behind `ADAP_AI_AGENT`, off by default, for both the server and the extension build. With it off, the pre-agent path runs unchanged: no page snapshot, no history, and the same answer labels.
- **Model:** configurable (`ADAP_MODEL_AGENT`, `ADAP_AGENT_EFFORT`), chosen by measurement with `pnpm agent:eval`.

## Alternatives
- *Keep the single calls, add context:* still can't look anything up or read the page, and the regex routing stays.
- *AI first for every question:* slower and costlier for the many questions the matcher answers well, and its answer
  label would no longer tell users whether a person-verified guide or the AI chose it.
- *Hosted agent runtime (managed agents with a sandbox):* the tools need the tenant's knowledge from our database and
  the browser's page snapshot within one request, and the widget needs an answer in a few seconds; hosting the loop
  next to the data is simpler and faster. Revisit if the agent ever needs long-running work.
- *Round trips to the browser for each live-page read:* a snapshot sent with the question covers what the agent
  reads today with no extra latency; per-call round trips can be added if it needs more (scrolling, other frames).

## Consequences
The old `intent`/`findField` path runs when the switch is off or the provider has no `agent`. A second mid-flight request type is not
needed. Questions on other pages than the current one rely on discovery's stored fields, not the live page.
Evaluation case files for tenant applications live in the git-ignored `tenant-data/` folder.

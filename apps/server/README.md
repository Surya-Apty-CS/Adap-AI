# Answer server

`pnpm server` → http://localhost:4500. Loads every `output/<app>/latest/knowledge.json` (reloads on change).

- `POST /api/ask {question, pageUrl}` → three-part Answer (explanation, steps from the current page, canGuide)
- `POST /api/plan {processId, pageUrl, completedStepIds, appId?}` → Workflow, re-planned from `pageUrl`
- `GET /api/health`

Deterministic by default. With `ANTHROPIC_API_KEY` set, Claude Haiku 5.5 (`ADAP_ASK_MODEL` overrides) picks the process and writes the explanation. Steps always come from the planner (observed behaviour), never from the model. The key stays on the server; the extension never sees it.

# ADR 0008: Guided steps heal themselves when the page changes, and learn from what people do
- **Status:** accepted
- **Date:** 2026-12-01

## Context
A guided step finds its element with the selectors discovery stored. When an application's release changes the
page (new markup, a link turned into a button, renamed ids), the selectors find nothing. The balloon then said
"I can't find it" and nothing was learned: the next person hit the same wall. Stories had a label fallback
(`LabelIndex.locate`), but discovered steps didn't, and a tie between look-alikes was settled silently by
reading order. ADR 0003 planned fingerprints, an ambiguity margin, an AI fallback and learned weights; none of it
existed. The product owner asked for a healer that:
- searches the page by the element's stored label or text;
- asks the AI when several elements match, sending every candidate's metadata, the process goal, the current step's
  context and the broken step's data;
- writes fixes to the database on every error and learns from its mistakes;
- uses the AI for any unclear decision;
- scores every guided step from user behaviour, in a separate table, to learn which steps matter and which other
  ways people use;
- works for any application configured in the future (extension level, nothing application-specific).

## Decision
**Healing, in the page.** The search is generic and uses roles, labels and layout only, never values.
- It starts when a step's selectors have found nothing for about 2 seconds, in the background: the search for the
  original element goes on meanwhile, and the original turning up wins. If a dialog or dropdown opens while the
  heal is decided and the pick isn't inside it, the pick is dropped (it was a look-alike behind what the step is
  about) and the heal runs once more on the page as it is then. Only process steps heal, in one frame.
- It looks for the step's labels, most trusted first: the stored element name, the story label, the instruction's
  bold words, and the elements people used for the step before. Placeholder names are dropped.
- Every interactive element's accessible name, caption, placeholder, title and key is matched against them as
  exact, near (a plural, count or ellipsis), prefix, contains, or shared words.
- Each hit is scored on label quality, role fit, visibility, screen area and nearby text.
- At most 12 candidates are described: role, name, caption, the containers around them, nearby text, position,
  visibility, identity attributes (test ids, id, name, type, role, aria-label, placeholder, title; no other
  data attributes, which often carry record values) and score. The extension's own UI is never a candidate.
- Numbered labels are different fields ("Line 1" is not "Line 10"). A cheap text check skips elements that carry
  none of the labels' words before their names are computed (fields are always checked: their captions are outside).

**Healing, deciding (server).** The first rule that applies decides:
1. **learned:** the step's confirmed fix is among the candidates.
2. **deterministic:** one visible exact or near match, scoring at least 78 and at least 18 ahead of any other
   visible candidate.
3. **ai:** anything unclear (several close candidates, only loose matches). `healElement` gets the goal (process
   title, step n of m, the neighbouring steps), the broken step (instruction, role, name, label, completion kind,
   old selectors), the page, every candidate, the elements picked wrongly before and the elements people used
   instead. It returns a pick, a confidence and a 0–1 score for every candidate.
   - It uses `ADAP_MODEL_RECOVERY` with structured output, an 8-second timeout and no retry. The page waits at
     most 7 seconds for a decision; the search for the original element goes on meanwhile.
   - The pick is used only at confidence 0.55 or above, and only when its id is in the list.
4. **none:** the balloon stays unanchored and the user is asked to do the step, as before.

Candidates picked wrongly for the step before are removed before any of these, until they have been confirmed more
often than rejected. Keys (role and name) aren't unique on a page: a learned key decides only when exactly one
candidate has it (several: the ranking and the AI tell them apart), and a wrong key removes a candidate only when
no other shares it (the AI is told about it instead).

The server describes the step from the knowledge pack, never from the request: a step id that isn't one of the
process's steps is refused. Learning routes have their own rate budget, so many guided users never starve answers.

**Learning from outcomes.** Every attempt is written to `heal_events` with the details and scores. The page reports
a verdict:
- **confirmed** when the step was completed with the healed element (detected, or Done after using it). The page
  then builds fresh selectors for the element and checks that each one finds exactly that element.
- **rejected** when the user pressed Done without touching it, or skipped a required step. A skipped optional
  step gives no verdict: people skip those for reasons that say nothing about the element.

A verdict counts once, and only for the element the server picked.

`step_heals` keeps one fix per step:
- a confirmed element becomes the fix, or adds a hit if it already is;
- a rejection of the fix adds a miss;
- a fix that is no longer found adds a miss;
- misses outnumbering hits retire the fix.

Plans put an active fix's selectors first, ahead of the stored ones, and mark the step `healed`. Step ids are
positional and shift when discovery inserts a step, so fixes and wrong picks carry the step's signature (a hash of
its instruction and element name or label) and apply only to a step with the same signature.

**Step scores.** `step_element_scores` is kept apart from the knowledge.
- Each step shown in a guide reports (found, healed and not found once per step per guide, however often the step
  is shown again; heal decisions are cached for the same candidates, so a re-shown step doesn't ask again):
  - shown;
  - found or healed (with the element);
  - completed (with the time taken), or Done pressed;
  - skipped or not found;
  - other way: the control the user used instead before pressing Done. Buttons, links, menu items, tabs and fields
    only (a field by its caption), never anything in a row, grid, list box or tree: those names are record data.
- Counts are kept per step and per element. They become `stats` on every planned step:
  - importance, the Beta(1,1) posterior of done versus skipped;
  - completion, skip and not-found rates;
  - the average time;
  - up to 3 other ways (elements people used instead), weighted.
- The healer searches the other ways' labels and ranks them up, and the AI sees them.
- Events are batched by the background and sent to `/api/steps/events`.

**Where it lives.**
- dom-engine: `healer.ts` (search, `liveSelectors`).
- Extension: `heal.ts` (`healStep`, `StepTracker`), wired into the content script and the background.
- Server: `learning/healer.ts` (`decideHeal`, `applyLearning`), the routes `/api/heal`, `/api/heal/outcome` and
  `/api/steps/events`, and the AI port operation `healElement`.
- Persistence: `learning.ts`, with the same rules in Postgres and in memory (file mode).
- Migration `005_learning.sql`.

## Alternatives
- *AI for every not-found step:* slower and costlier, and most breaks have one clear match. The AI is kept for
  unclear choices.
- *Rewriting the knowledge pack (a new version per fix):* versions are immutable and built by discovery. A fix
  overlay merged at serve time, like stories and app configs, keeps the pack as discovered and lets a wrong fix
  retire on its own.
- *A full fingerprint similarity model first (ADR 0003):* the label search with role, area and visibility covers
  the breaks seen so far. Its scores and the outcome record are the data a learned model would need later.
- *Learning without user verdicts (trusting every pick):* one wrong highlight would then be served to everyone.
  Fixes become active only once a user completes the step with them.

## Consequences
- The first person after a release gets the step re-found (often without the AI). After they complete it, everyone
  gets it from the fix's selectors directly.
- A wrong pick costs one person one skip or Done. It is not picked again for that step.
- What is stored: labels, roles, selectors and counters of the application's UI. There are no field values, and
  sensitive fields are never reported as other ways.
- Step scores need traffic before they say much: rates start at 0 and importance at 0.5. Nothing is hidden or
  skipped automatically on them yet. They inform the healer, the AI and future authoring.

# Learning service

What guidance learns from use (ADR 0008):
- `healer.ts`: self-healing decisions for steps whose element is gone (learned fix, then a clear match, then the AI
  for unclear choices), and `applyLearning`, which serves confirmed fixes and step statistics with every plan.
- Storage: `@adap/persistence` `learning.ts` (tables `step_heals`, `heal_events`, `step_element_scores`).

Planned: learned locator weights, process health and alternative-path mining from the step scores.

# DOM engine (pure library, no AI)

Deep traversal (shadow roots, slots, same-origin frames), interactive-element detection, accessible-name computation, fingerprint build, scored matching, unstable-attribute heuristics, PageState identity (URL templating, landmarks, SimHash). Unit-tested in isolation.

M1 implementation: `src/` (browser-safe analyzer, `index.ts`) and `src/node.ts` (Node-only bundling path). Tests in `test/` run under jsdom.

# ADR 0003 — Element identity: multi-signal fingerprint + scored matching
- **Status:** proposed
- **Date:** 2026-10-19

## Context
Apps like Salesforce regenerate IDs and classes on every load. A single CSS/XPath selector breaks.

## Options
1. Single "best" selector (generated CSS/XPath).
2. Ordered list of locators, first-match wins.
3. Fingerprint of many signals (locators, accessible name, label, ancestry, neighbors, geometry, frame/shadow path) + weighted similarity scoring with ambiguity margin + AI fallback.

## Decision
Option 3, using option 2 as its fast path. Locator weights are learned per app from runtime success. Unstable attributes are learned by loading each state twice during exploration.

## Consequences
Matching is more code and slightly slower than a single query, but self-heals across UI changes. The ambiguity margin prevents silently highlighting the wrong one of two similar buttons.

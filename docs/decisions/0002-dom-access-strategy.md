# ADR 0002 — DOM access: content script in every frame; CDP optional
- **Status:** proposed
- **Date:** 2026-10-19

## Context
Need to see elements inside cross-origin iframes, nested iframes, and open + closed shadow roots, and act on them.

## Options
1. Content script injected into all frames (`all_frames`, `match_about_blank`, `match_origin_as_fallback`), closed roots via `chrome.dom.openOrClosedShadowRoot`, frames stitched in background.
2. Chrome DevTools Protocol via `chrome.debugger` (DOMSnapshot, Accessibility tree, trusted input).
3. Server-side headless Playwright.

## Decision
Option 1 as primary for both Explore and Guide. Option 2 as an opt-in "deep explore" mode in an admin build. Option 3 deferred.

## Consequences
We must compute accessible names ourselves (e.g. `dom-accessibility-api`) and handle `isTrusted=false` events. Same code path for learning and guiding reduces mismatch bugs.

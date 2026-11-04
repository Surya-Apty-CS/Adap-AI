# How Element Selection Works (Studio Element Picker)

> Source spec provided by the product owner on 2026-10-28. Implemented in `packages/dom-engine/src/picker/`.
> Implementation notes, deviations and measurements: `docs/reports/selector-generation-comparison.md`.

Purpose: a reference for AI agents and engineers describing **how a selector is produced for an element that the Studio
user picks on a page**. It defines the rules, decisions and output formats. It does not describe how a stored selector is
later used to find the element again.

---

## 1. Core idea

A selector is generated so that, **at the moment of picking, it matches exactly one element: the picked one.**

Everything is driven by one test, applied repeatedly:

> Run the candidate selector against the live page. Does it return exactly the picked element and nothing else?

- Building a selector = adding just enough description (tag, attributes, classes, position) until the test passes.
- Simplifying a selector = removing or loosening parts as long as the test still passes.

The result is a short selector that is unique now and, where possible, tolerant of small page changes.

---

## 2. Inputs

| Input | Meaning |
| --- | --- |
| Target element | The element the user clicked (after the adjustments in section 4). |
| Search root | The document of the frame the element is in. Uniqueness is judged inside it. |
| Format | `css` (the stored selector), `xpath`, or `jquery`. Studio generates all three for every pick. |
| Attribute priority list | An ordered list of attribute names configured per application (for example `["aria-label","title","href","id"]`). When the application does not provide one, the default order is `id`, `class`, `href`, `src`. A configured empty list is used as-is, which means attributes are then tried in their natural order on the element. |

Studio does not enable partial (substring) attribute matching, so attribute values and class names are always matched
exactly.

---

## 3. Terms

- **Pattern**: a small description of one element in the chain, made of an optional tag, a list of attributes, a list of
  classes, and an optional position (`nth-child` / `nth-of-type`).
- **Path**: an ordered list of patterns from the outermost ancestor to the picked element. The last pattern always
  describes the picked element.
- **Relationship**: how a pattern relates to the one before it: *child* (direct, written `>`) or *descendant* (anywhere
  below, written as a space).
- **Global uniqueness**: the pattern, searched across the whole search root, matches only the element it was built from.
- **Local uniqueness**: the pattern, searched only inside the element's parent (all descendants of the parent, not just
  direct children), matches only the element it was built from.

---

## 4. Choosing the target element

The element used for generation is the real element under the pointer, adjusted as follows:

1. The deepest element of the click's event path is used, so a click inside a shadow root selects the inner element, not
   the shadow host.
2. In "input only" mode the target becomes the nearest enclosing input-type element: a non-button `input`, `textarea`,
   `select`, or an editable `contenteditable` element. If there is none, nothing is picked.
3. A `<slot>` has no box of its own, so the target moves to its parent element (or to the shadow host if the slot sits
   directly under a shadow root). This repeats for chained slots.
4. Only genuine user clicks are accepted; programmatic clicks fired by the host application are ignored.
5. Selection can also move to a related element (parent, first child, next or previous sibling). The parent never goes
   above the page body, and moving into a child or out of a parent crosses shadow boundaries through the shadow host. A
   brand-new selector is generated for the new element using the same rules below.

---

## 5. Building the candidate selector

Start at the target and move upward through its ancestors, one element at a time, adding at most one pattern per element.
Patterns are added to the **front** of the path, so the final order is outermost to innermost.

### 5.1 Per-element decision order

For each element, in this order:

| Order | Test | If it succeeds |
| --- | --- | --- |
| 1 | **Attributes, globally unique** | Add the pattern and **stop climbing**. |
| 2 | **Tag only, globally unique** | Add the pattern and **stop climbing**. |
| 3 | **Attributes, locally unique** (inside the parent) | Add the pattern and **continue to the parent**. |
| 4 | **Tag only, locally unique** (inside the parent) | Add the pattern and **continue to the parent**. |
| 5 | **Position among siblings** | Add the pattern and **continue to the parent**. |

The first success for an element wins; the remaining tests are skipped for that element.

Climbing also ends when the search root is reached, or when a document or shadow-root boundary is reached.

Stopping on a globally unique ancestor is what keeps selectors short: that ancestor becomes the anchor and nothing above
it is needed.

### 5.2 Attribute pattern

1. The pattern always starts with the element's tag.
2. Attributes are considered one at a time in this order: names from the priority list that are present on the element
   (in priority order), then the element's remaining attributes in their natural order. `class` is treated as an
   attribute and is only "prioritized" if it is in the priority list.
3. Each attribute is added as `name = value`. A value that contains a line break, or is 500 characters or longer, is
   added as presence only (`[name]`).
4. The `class` attribute is split on whitespace into individual class names.
5. After **each** addition the pattern is tested for uniqueness (global or local, depending on the row in 5.1). As soon as
   it is unique, adding stops; lower-priority attributes are never added.
6. If the pattern is still not unique after all attributes are added, the whole attribute pattern is **discarded** (it is
   not kept partially) and the next test in 5.1 is tried.
7. An element with no attributes skips this test.

Result looks like `tag[attr="value"].class-a.class-b`.

### 5.3 Tag pattern

Just the lower-case tag name, e.g. `div`. Accepted only if it is unique for the scope in question.

### 5.4 Position pattern

Always available when the parent is an element. It is written without a tag:

- Relationship: *child*.
- Position: `nth-child(n)`, where `n` is the element's 1-based index among its parent's element children.

It renders as `> :nth-child(n)`. If the parent is a document or a shadow root, no position pattern can be made and the
element adds nothing to the path.

### 5.5 Text patterns (XPath and jQuery only)

For non-CSS formats an extra test is tried before position: use the element's text. Text is split into lines, trimmed, and
lines are added one at a time as a text condition until the element is unique within its parent. If it never becomes
unique, or the text is empty, the test fails and position is used.

For XPath, the picked element (only) also gets an extra test before text: describe it by a unique **descendant** path
(a predicate such as "has a descendant that is ..."), built by generating a selector for each descendant relative to the
element and using the first one that makes the element unique. Descendant paths containing `nth-child` are skipped.

---

## 6. Simplifying the candidate selector

The raw path is correct but often long and brittle. It is simplified in two stages. Every change is accepted only if the
simplified selector, searched across the whole search root, still returns exactly the picked element. Each trial is also
time-limited: if a search takes longer than one second, that simplification is abandoned.

When a trial fails, that simplification stops; the algorithm does not try alternative variations of it.

### 6.1 Remove redundant ancestors

1. If the last pattern is a position (child) pattern, simplify it first (using section 6.2) in the context of the full
   path.
2. Work backwards from the second-to-last pattern to the first. For each pattern, test the selector **without** it
   (everything before it plus everything already kept after it). If that selector is still unique, the pattern is
   redundant and is dropped. Otherwise it is kept and simplified individually (6.2).
3. Finally, simplify the first and last patterns again against the final path.

Ancestors are therefore dropped from the inside out: the target's parent first, then its grandparent, and so on. A
strong outer anchor (such as an element with a unique `id`) is what makes inner ancestors redundant.

### 6.2 Simplify an individual pattern

Applied to each kept pattern, in this order:

1. **Text conditions** (XPath/jQuery): remove trailing text conditions while the selector stays unique. Only applies when
   something follows the pattern in the path.
2. **Attributes**
   - *Strip values:* from the last attribute to the first, change `[name="value"]` to `[name]` while still unique.
   - *Remove attributes:* from the end, delete attributes while still unique.
   - Each pass stops at its first failure. Because lower-priority attributes were added last, they are removed first. The
     tag is never removed.
3. **Child to descendant:** if the pattern is a direct child (`>`), try a plain descendant relationship. This tolerates
   wrapper elements being inserted later.
4. **Descendant predicates** (XPath): remove trailing descendant conditions while still unique, only when something
   follows.
5. **Position type:** replace `nth-child(n)` with `nth-of-type(n)`. Because the position pattern has no tag,
   `:nth-of-type(n)` means "the n-th element of its own tag among its siblings", which survives other tags being added
   between siblings.
6. **Classes** (only when a pattern has more than one class):
   - Sort class names from shortest to longest, then repeatedly drop the **longest** remaining class while the selector
     stays unique, never going below one class.
   - If more than two classes still remain, try replacing the entire pattern with just a tag: find the first element
     matched by the remaining classes that contains the target, take its tag name, and if that tag alone (in the same
     position in the path) uniquely selects the target, use it instead of the classes.

### 6.3 Consequences

- Attribute values are removed even for strong attributes: `button[id="save"]` becomes `button[id]` when only one button
  has an `id`.
- Short class names are preferred, regardless of how meaningful they are.
- A selector can be very short only because similar elements are absent at pick time.
- The finished selector is not re-tested as a whole; each step only verifies its own trial.

---

## 7. Writing the selector

The same path is written in the requested format.

### 7.1 CSS

Each pattern is written as: optional `> ` + tag + attributes + classes + position. Patterns are joined with a single space.
The first pattern never has a leading `>`.

| Part | Written as |
| --- | --- |
| Direct child relationship | `> ` before the pattern |
| Attribute with no value | `[name]` |
| Attribute with a value | `[name="value"]` |
| Class | `.name`, or `[class~="name"]` when the name is not a valid CSS identifier (starts with a digit, `--`, or `-` followed by a digit) |
| Position | `:nth-child(n)` or `:nth-of-type(n)` |

Special characters in attribute values and class names are backslash-escaped. The escaped set is
`' " ` \ / : ? & ! # $ % ^ ( ) [ ] { | } * + ; , . < = > @ ~`, so `href="/b"` is written `[href="\/b"]`.

### 7.2 XPath

Each pattern is written as: `/` (child) or `//` (descendant) + tag (or `*` when there is none) + conditions. The whole path
starts with `.` and patterns are joined with a space.

| Part | Written as |
| --- | --- |
| Attribute | `[@name]` or `[@name="value"]` |
| Class | `[contains(concat(" ",normalize-space(@class)," ")," name ")]`, one per class |
| `nth-child(n)` | `[(count(preceding-sibling::*)+1) = n]` |
| `nth-of-type(n)` | `[n]` |
| Text | `[contains(text(),"...")]` (uses the text of the element's first child node) |
| Descendant path | `[ <descendant path> ]` |

### 7.3 jQuery

Written like CSS, except text conditions are written as `:contains("text")`.

jQuery selectors use a different, much simpler build (see section 8.2) and are not built by climbing ancestors.

---

## 8. Format-specific behavior

### 8.1 CSS

Uses everything in sections 5 to 7. Text and descendant rules do not apply. This is the selector Studio stores and uses
to identify the element.

### 8.2 jQuery

No ancestor climbing and no position patterns. Only the picked element is described:

1. Take the element's full text content, split into lines, trim, drop empty lines.
2. Add lines one at a time as `:contains("line")` conditions after the tag, testing uniqueness **within the element's
   parent only**. Exactly one match: done. No match: give up. More than one match: add the next line.
3. Result: `tag:contains("line 1"):contains("line 2")`.
4. If there is no text, or it never becomes unique, the selector is an **empty string**.

Because uniqueness is checked within the parent only, a jQuery selector is not guaranteed to be unique across the whole
page.

### 8.3 XPath

Same climb and decisions as CSS, with the XPath search engine, plus the text and descendant rules in 5.5 and XPath
writing in 7.2. If the climb reaches a shadow-root boundary, the result is an **empty selector**, because XPath cannot
cross shadow boundaries.

---

## 9. Shadow DOM and iframes

### 9.1 Shadow DOM

- The climb stops at the shadow-root boundary, so the element's selector is **relative to its nearest shadow root**; the
  host is not part of it.
- The shadow hosts above the element are recorded separately, **outermost first**. Each host gets its own CSS selector,
  generated by the same rules in the context where that host lives (the document for the outermost host, otherwise the
  shadow root of the previous host).
- Uniqueness trials run against the page document, which cannot see inside shadow roots. For an element inside a shadow
  root this means global tests never succeed and **no simplification is accepted**. The selector stays as the full
  climb up to the shadow root, built from local-uniqueness attributes, tags and positions.

Example: a button inside `section.card > div.row` in a shadow root stays `section.card div.row button.stop`.

### 9.2 iframes

- A pick inside an iframe is generated inside that iframe's own document, with that document as the search root.
- The iframe chain is recorded as a list of selectors of the `<iframe>` elements, **outermost first**. Each is generated by
  the same rules in the document that contains that iframe.

---

## 10. What is produced for one pick

| Value | How it is made |
| --- | --- |
| Picked / CSS selector | CSS selector from sections 5 to 7. This is the identifying selector. |
| XPath | XPath selector (8.3). |
| jQuery selector | Text-only selector (8.2). |
| Custom script | A fixed template that returns the first match of the CSS selector. It is not generated separately. |
| Shadow host selectors | One CSS selector per shadow host, outermost first (9.1). |
| Iframe path | Selectors of the containing iframes, outermost first (9.2). |

The element is stored as: type "element picker", format CSS, the CSS selector, the shadow host selectors and the iframe
path. No container list and no structural fallback path are stored, so the CSS selector alone identifies the element
within its shadow root and iframe.

---

## 11. Worked examples

Produced by running the algorithm on small snippets with the default priority order (`id`, `class`, `href`, `src`) unless
noted. Uniqueness was judged against the snippet only, so on real pages the selectors are usually longer.

| # | Page snippet (picked element in **bold**) | Result | Reasoning |
| --- | --- | --- | --- |
| 1 | `<li><a href="/a">Home</a></li><li><a href="/b">Reports</a></li>`: **second `a`** | `a[href="\/b"]` | `a[href="/b"]` is globally unique, so the climb stops. The value cannot be stripped because `a[href]` matches two links. `/` is escaped. |
| 2 | `<button id="save" class="btn primary">` and `<button class="btn">`: **#save** | `button[id]` | `id` is tried first and is unique, so class is never added. The value is stripped because only one button has an `id`. |
| 3 | `<button class="btn primary big">` and `<button class="btn">`: **the first** | `button.btn.big` | Classes sort as `btn`, `big`, `primary`. `primary` is dropped (still unique); `big` cannot be (`button.btn` matches both). |
| 4 | two `<a class="a b c d" href="/x/N">`: **href="/x/2"** | `a[href="\/x\/2"].a` | Class comes before href in priority, but `a.a.b.c.d` is not unique, so `href` is added. Classes shrink to one. |
| 5 | two inputs with `title` and `name`, priority `title, name`: **name="pass"** | `input[title="Password"]` | `title` is tried first and is unique, so `name` is never added. |
| 6 | `#main` and `#side` each holding a `table.grid > tbody > tr > td` grid: **#main, 2nd row, 2nd cell** | Built: `div[id="main"] table.grid tbody > :nth-child(2) > :nth-child(2)`. Simplified: `div[id="main"] :nth-of-type(2) :nth-of-type(2)` | `td` and `tr` only have position. `tbody` and `table.grid` are unique inside their parents. `div#main` is globally unique, so the climb stops. Simplification drops `table.grid` and `tbody`, relaxes `>`, and switches to `nth-of-type`. |
| 7 | `<section class="toolbar">` with three buttons, plus `<section class="other">`: **third toolbar button** | Built: `section.toolbar > :nth-child(3)`. Simplified: `:nth-of-type(3)` | Collapses only because nothing else in this tiny snippet is a third-of-its-type. On a real page the `section.toolbar` anchor would stay. |
| 8 | A button inside a shadow root | `section.card div.row button.stop`, unchanged by simplification | See 9.1. |

---

## 12. Rules of thumb for changing the behavior

1. Uniqueness at pick time is the only acceptance test; there is no final whole-selector check.
2. Global success ends the climb; local success only adds a pattern.
3. Position patterns have no tag and start as direct-child relationships.
4. Attributes accumulate in priority order and stop at the first unique combination, so changing the priority list changes
   which attribute anchors the selector.
5. Values and long class lists are deliberately loosened for stability.
6. Shadow roots get no simplification; XPath returns empty inside them; jQuery is text-only and parent-scoped.
7. A trial that takes more than one second ends that simplification.
8. A direct child of a document or shadow root has no position pattern.
9. The custom script is a template around the CSS selector and does not escape quotes inside it.
10. Partial matching is not enabled in Studio.

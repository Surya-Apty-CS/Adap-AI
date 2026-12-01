/**
 * The highlight ring split into its four edges, each one left out where the target's own popup lies on it.
 *
 * A dropdown, lookup, search or date field opens its list or calendar right against the field, often over
 * the ring's bottom edge (or beside it, or above it near the bottom of the screen). The ring is drawn above
 * the page, so a whole ring would cut a line through the popup's first row. Instead each edge is kept only
 * where no popup touches it: a list opening below leaves the top edge and the upper parts of the sides.
 *
 * Pure geometry (viewport coordinates), so it is the same for any application.
 */
export interface Box { top: number; left: number; bottom: number; right: number }
export type Side = "top" | "right" | "bottom" | "left";
/** One edge's line: from `from` to `to` along its length (x for top/bottom, y for left/right). */
export interface Edge { from: number; to: number }
export type Edges = Record<Side, Edge | null>;

/** The ring's line width and its glow outside the line (as drawn by the balloon's CSS). */
export const RING_LINE = 3;
export const RING_GLOW = 4;
/** An edge shorter than this after the cut says nothing: it is left out. */
const MIN_EDGE = 12;

/**
 * The parts of `frame` (the ring's outer box) to draw, given the open popups' boxes. A popup counts against
 * an edge when it lies on the edge's line or its glow; the edge is cut there with room for the glow, and the
 * longest part left is kept. `cut` lists the edges a popup touched.
 */
export function ringEdges(frame: Box, popups: Box[]): { edges: Edges; cut: Side[] } {
  const pad = RING_LINE + RING_GLOW;
  const sides: { side: Side; band: [number, number]; along: [number, number]; vertical: boolean }[] = [
    { side: "top", band: [frame.top - RING_GLOW, frame.top + pad], along: [frame.left, frame.right], vertical: false },
    { side: "bottom", band: [frame.bottom - pad, frame.bottom + RING_GLOW], along: [frame.left, frame.right], vertical: false },
    { side: "left", band: [frame.left - RING_GLOW, frame.left + pad], along: [frame.top, frame.bottom], vertical: true },
    { side: "right", band: [frame.right - pad, frame.right + RING_GLOW], along: [frame.top, frame.bottom], vertical: true },
  ];
  const edges = {} as Edges;
  const longest = {} as Edges;
  const cut: Side[] = [];
  for (const s of sides) {
    let parts: [number, number][] = [s.along];
    for (const p of popups) {
      const [across0, across1] = s.vertical ? [p.left, p.right] : [p.top, p.bottom];
      if (across1 <= s.band[0] || across0 >= s.band[1]) continue; // nowhere near this edge's line
      const [lo, hi] = s.vertical ? [p.top - RING_GLOW - 1, p.bottom + RING_GLOW + 1] : [p.left - RING_GLOW - 1, p.right + RING_GLOW + 1];
      const next: [number, number][] = [];
      for (const [a, b] of parts) {
        if (hi <= a || lo >= b) { next.push([a, b]); continue; }
        if (!cut.includes(s.side)) cut.push(s.side);
        if (lo > a) next.push([a, lo]);
        if (hi < b) next.push([hi, b]);
      }
      parts = next;
    }
    const best = parts.reduce<[number, number] | null>((m, x) => (!m || x[1] - x[0] > m[1] - m[0] ? x : m), null);
    longest[s.side] = best && best[1] > best[0] ? { from: best[0], to: best[1] } : null;
    edges[s.side] = best && best[1] - best[0] >= MIN_EDGE ? { from: best[0], to: best[1] } : null;
  }
  // Every edge cut down to a sliver (a large popup around a small field): keep the longest part, so the field
  // is still marked.
  if (!Object.values(edges).some(Boolean)) {
    const keep = (Object.keys(longest) as Side[]).filter((k) => longest[k]).sort((a, b) => (longest[b]!.to - longest[b]!.from) - (longest[a]!.to - longest[a]!.from))[0];
    if (keep) edges[keep] = longest[keep];
  }
  return { edges, cut };
}

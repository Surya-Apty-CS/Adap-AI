/** The highlight ring's edges are left out where the target's own popup lies on them. */
import { describe, expect, it } from "vitest";
import { ringEdges } from "../src/ring.js";

// The ring's outer box around a field at (100,100)–(300,132).
const frame = { top: 96, left: 96, bottom: 136, right: 304 };

describe("ringEdges", () => {
  it("is whole while no popup lies on it", () => {
    const { edges, cut } = ringEdges(frame, [{ top: 400, left: 96, bottom: 600, right: 304 }]);
    expect(cut).toEqual([]);
    expect(edges).toEqual({ top: { from: 96, to: 304 }, bottom: { from: 96, to: 304 }, left: { from: 96, to: 136 }, right: { from: 96, to: 136 } });
  });

  it("a list dropping below over the bottom edge: no bottom edge, the sides stop above the list", () => {
    const { edges, cut } = ringEdges(frame, [{ top: 134, left: 100, bottom: 300, right: 300 }]);
    expect(cut.sort()).toEqual(["bottom", "left", "right"]);
    expect(edges.bottom).toBeNull();
    expect(edges.top).toEqual({ from: 96, to: 304 });
    expect(edges.left).toEqual({ from: 96, to: 129 }); // cut with room for the glow
    expect(edges.right).toEqual({ from: 96, to: 129 });
  });

  it("a calendar opening to the right: only the right edge goes, top and bottom end before it", () => {
    const { edges, cut } = ringEdges(frame, [{ top: 90, left: 302, bottom: 380, right: 560 }]);
    expect(edges.right).toBeNull();
    expect(edges.left).toEqual({ from: 96, to: 136 });
    expect(edges.top).toEqual({ from: 96, to: 297 });
    expect(cut).not.toContain("left");
  });

  it("a narrow panel under part of the bottom edge keeps the longer part; a sliver is left out", () => {
    const { edges } = ringEdges(frame, [{ top: 135, left: 200, bottom: 260, right: 300 }]);
    expect(edges.bottom).toEqual({ from: 96, to: 195 });
    expect(edges.left).toEqual({ from: 96, to: 136 }); // the panel isn't on the left edge
    const sliver = ringEdges(frame, [{ top: 135, left: 102, bottom: 260, right: 310 }]);
    expect(sliver.edges.bottom).toBeNull(); // 96–97 is too short to say anything
  });

  it("a list opening above (near the bottom of the screen) takes the top edge", () => {
    const { edges } = ringEdges(frame, [{ top: -60, left: 96, bottom: 98, right: 304 }]);
    expect(edges.top).toBeNull();
    expect(edges.bottom).toEqual({ from: 96, to: 304 });
    expect(edges.left!.from).toBeGreaterThan(98);
  });

  it("a popup right against the ring cuts it; one 8 px away doesn't", () => {
    expect(ringEdges(frame, [{ top: 136, left: 96, bottom: 300, right: 304 }]).cut).toContain("bottom");
    expect(ringEdges(frame, [{ top: 144, left: 96, bottom: 300, right: 304 }]).cut).toEqual([]);
  });

  it("two popups each cut where they lie", () => {
    const { edges } = ringEdges(frame, [{ top: 134, left: 100, bottom: 300, right: 300 }, { top: 90, left: 302, bottom: 120, right: 500 }]);
    expect(edges.bottom).toBeNull();
    expect(edges.right).toBeNull();
    expect(edges.top).toEqual({ from: 96, to: 297 });
  });

  it("every edge cut to a sliver: the longest part is still drawn, so the field stays marked", () => {
    // A list below and a panel over the top right leave 9 px of the top edge and 7 px of the left one.
    const { edges, cut } = ringEdges(frame, [{ top: 108, left: 50, bottom: 400, right: 400 }, { top: 50, left: 110, bottom: 100, right: 400 }]);
    expect(cut.sort()).toEqual(["bottom", "left", "right", "top"]);
    expect(edges).toEqual({ top: { from: 96, to: 105 }, right: null, bottom: null, left: null });
    expect(ringEdges(frame, [{ top: 0, left: 0, bottom: 500, right: 500 }]).edges).toEqual({ top: null, right: null, bottom: null, left: null }); // nothing left at all
  });
});

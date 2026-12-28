import { describe, expect, it } from "vitest";
import { layoutRanges, usesOuterLane } from "./line-ranges";

const r = (id: string, from: number, to: number) => ({ id, from, to });

describe("layoutRanges", () => {
  it("keeps ranges that don't overlap in their own clusters, in lane 1", () => {
    const clusters = layoutRanges([r("b", 6, 8), r("a", 2, 4)]);
    expect(clusters).toEqual([
      { kind: "lanes", from: 2, to: 4, ranges: [{ range: r("a", 2, 4), lane: 1 }] },
      { kind: "lanes", from: 6, to: 8, ranges: [{ range: r("b", 6, 8), lane: 1 }] },
    ]);
    expect(usesOuterLane(clusters)).toBe(false);
  });

  it("puts the shorter of two overlapping ranges beside the numbers and the longer outside", () => {
    const [cluster] = layoutRanges([r("long", 2, 5), r("short", 3, 4)]);
    expect(cluster).toEqual({ kind: "lanes", from: 2, to: 5, ranges: [{ range: r("long", 2, 5), lane: 2 }, { range: r("short", 3, 4), lane: 1 }] });
    expect(usesOuterLane([cluster!])).toBe(true);
  });

  it("shares lane 1 between short ranges that a long one spans", () => {
    const [cluster] = layoutRanges([r("long", 2, 6), r("a", 3, 4), r("b", 5, 6)]);
    expect(cluster?.kind === "lanes" && cluster.ranges.map((p) => [p.range.id, p.lane])).toEqual([
      ["long", 2],
      ["a", 1],
      ["b", 1],
    ]);
  });

  it("merges the whole cluster when a line would need a third lane, first line first", () => {
    const [cluster] = layoutRanges([r("c", 4, 6), r("a", 2, 5), r("b", 3, 4)]);
    expect(cluster).toEqual({ kind: "merged", from: 2, to: 6, ranges: [r("a", 2, 5), r("b", 3, 4), r("c", 4, 6)] });
    expect(usesOuterLane([cluster!])).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import { indexAt, layoutOf, probeShare, rangeOf, scrollForProbe } from "./virtual-segments";

describe("virtual segments", () => {
  const offsets = layoutOf({ count: 4, heightOf: (i) => [100, 200, 50, 150][i] ?? 0 });

  it("lays segments out end to end", () => {
    expect(offsets).toEqual([0, 100, 300, 350, 500]);
  });

  it("finds the segment at a point, clamped to the column", () => {
    expect(indexAt({ offsets, y: -10 })).toBe(0);
    expect(indexAt({ offsets, y: 100 })).toBe(1);
    expect(indexAt({ offsets, y: 320 })).toBe(2);
    expect(indexAt({ offsets, y: 9999 })).toBe(3);
  });

  it("renders the segments a stretch touches", () => {
    expect(rangeOf({ offsets, top: 150, bottom: 340 })).toEqual({ first: 1, last: 2 });
  });

  it("reads at the middle, easing to the top and bottom at the column's ends", () => {
    expect(probeShare({ scrollTop: 0, maxScroll: 2000, height: 800 })).toBe(0);
    expect(probeShare({ scrollTop: 200, maxScroll: 2000, height: 800 })).toBe(0.25);
    expect(probeShare({ scrollTop: 1000, maxScroll: 2000, height: 800 })).toBe(0.5);
    expect(probeShare({ scrollTop: 2000, maxScroll: 2000, height: 800 })).toBe(1);
  });

  it("finds the scroll that puts the reading point on a spot", () => {
    const s = scrollForProbe({ y: 1500, maxScroll: 2000, height: 800 });
    expect(s + 800 * probeShare({ scrollTop: s, maxScroll: 2000, height: 800 })).toBeCloseTo(1500, 3);
    expect(scrollForProbe({ y: 0, maxScroll: 2000, height: 800 })).toBe(0);
  });
});

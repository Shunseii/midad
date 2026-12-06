import { describe, expect, it } from "vitest";
import { clockTime, duration } from "./format";

describe("video times", () => {
  it("gives a video's length in minutes and hours", () => {
    expect(duration(38 * 60_000)).toBe("38 min");
    expect(duration(72 * 60_000)).toBe("1 h 12 min");
    expect(duration(10_000)).toBe("1 min");
  });

  it("shows a time as the player does", () => {
    expect(clockTime(245_900)).toBe("4:05");
    expect(clockTime(3_729_000)).toBe("1:02:09");
  });
});

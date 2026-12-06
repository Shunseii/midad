import { describe, expect, it } from "vitest";
import { parsePage } from "./page";
import { mediaTimeAt, nextSample, segmentAt, segmentSource, spokenLine, steadyTime, wordAt, wordStart } from "./video";

const TEXT = "  الحمد لله   رب العالمين\nوالصلاة ";
const TIMES = [1000, 1200, 1300, 1500, 1600, 1800, 1900, 2300, 2400, 2900];

describe("segmentSource", () => {
  it("keeps the corpus's words one for one, on one line", () => {
    const page = parsePage(segmentSource({ text: TEXT, chapter: null }));
    expect(page.matn).toHaveLength(1);
    expect(page.matn[0]?.text).toBe("الحمد لله رب العالمين والصلاة");
    expect(spokenLine({ page, timing: { startMs: 1000, endMs: 3000, wordTimes: TIMES, uncertain: [] } })).toBe(1);
  });

  it("puts a chapter's title above its first segment as a heading", () => {
    const page = parsePage(segmentSource({ text: TEXT, chapter: "## باب\nالطهارة" }));
    expect(page.matn.map((b) => [b.kind, b.text])).toEqual([
      ["heading", "باب الطهارة"],
      ["paragraph", "الحمد لله رب العالمين والصلاة"],
    ]);
    expect(spokenLine({ page, timing: { startMs: 1000, endMs: 3000, wordTimes: TIMES, uncertain: [] } })).toBe(2);
  });

  it("gives up on word timing when the words no longer match", () => {
    const page = parsePage("الحمد لله");
    expect(spokenLine({ page, timing: { startMs: 0, endMs: 1, wordTimes: TIMES, uncertain: [] } })).toBeNull();
  });
});

describe("wordAt", () => {
  it("finds the word being spoken, holding through the gaps", () => {
    expect(wordAt({ wordTimes: TIMES, ms: 999 })).toBeNull();
    expect(wordAt({ wordTimes: TIMES, ms: 1000 })).toBe(0);
    expect(wordAt({ wordTimes: TIMES, ms: 1250 })).toBe(0);
    expect(wordAt({ wordTimes: TIMES, ms: 1300 })).toBe(1);
    expect(wordAt({ wordTimes: TIMES, ms: 99_000 })).toBe(4);
  });
});

describe("segmentAt", () => {
  const segments = [
    { position: 1, startMs: 0, endMs: 30_000 },
    { position: 2, startMs: 31_000, endMs: 60_000 },
  ];
  it("finds the segment started last", () => {
    expect(segmentAt({ segments, ms: 10 })?.position).toBe(1);
    expect(segmentAt({ segments, ms: 30_500 })?.position).toBe(1);
    expect(segmentAt({ segments, ms: 31_000 })?.position).toBe(2);
  });
});

describe("the media clock", () => {
  const sample = { time: 10, playing: true, rate: 1, at: 1000 };

  it("moves on between reports at the playback rate", () => {
    expect(mediaTimeAt({ sample, now: 1500 })).toBe(10_500);
    expect(mediaTimeAt({ sample: { ...sample, rate: 2 }, now: 1500 })).toBe(11_000);
    expect(mediaTimeAt({ sample: { ...sample, playing: false }, now: 5000 })).toBe(10_000);
  });

  it("restarts at each report and tells a seek from drift", () => {
    expect(nextSample({ previous: sample, report: { ...sample, time: 10.21, at: 1200 } })).toEqual({ sample: { ...sample, time: 10.21, at: 1200 }, seeked: false });
    expect(nextSample({ previous: sample, report: { ...sample, time: 60, at: 1200 } }).seeked).toBe(true);
    expect(nextSample({ previous: sample, report: { ...sample, time: 60, rate: 1.5, at: 1200 } }).seeked).toBe(false);
  });

  it("never flickers the highlight back a little, but follows a seek or a real step back", () => {
    expect(steadyTime({ shown: 10_200, ms: 10_100, seeked: false })).toBe(10_200);
    expect(steadyTime({ shown: 10_200, ms: 10_100, seeked: true })).toBe(10_100);
    expect(steadyTime({ shown: 10_200, ms: 9_000, seeked: false })).toBe(9_000);
    expect(steadyTime({ shown: null, ms: 9_000, seeked: false })).toBe(9_000);
  });
});

describe("wordStart", () => {
  it("gives a spoken word's start, and nothing for the chapter heading", () => {
    const page = parsePage(segmentSource({ text: TEXT, chapter: "باب" }));
    const timing = { startMs: 1000, endMs: 3000, wordTimes: TIMES, uncertain: [] };
    expect(wordStart({ page, timing, line: 2, word: 3 })).toBe(1600);
    expect(wordStart({ page, timing, line: 1, word: 1 })).toBeNull();
  });
});

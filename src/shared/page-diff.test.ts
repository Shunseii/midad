import { describe, expect, it } from "vitest";
import { annotationsAfter, changedWords } from "./page-diff";
import { parsePage } from "./page";

const page = (...lines: string[]) => parsePage(lines.join("\n"));
const sorted = (set: Set<string>) => [...set].sort();

describe("changedWords", () => {
  it("marks a changed word removed on the old page and added on the new", () => {
    const changed = changedWords({ before: page("قال المصنف رحمه الله", "الكلام هو اللفظ المركب"), after: page("قال المصنف رحمه الله", "الكلام هو اللفظ المركَّب") });
    expect(sorted(changed.removed)).toEqual(["matn:2:4"]);
    expect(sorted(changed.added)).toEqual(["matn:2:4"]);
  });

  it("follows unchanged words across merged lines, marking nothing for them", () => {
    const changed = changedWords({ before: page("الكلام هو اللفظ", "بالوضع وأقسامه ثلاثة"), after: page("الكلام هو اللفظ بالوضع واقسامه ثلاثة") });
    expect(sorted(changed.removed)).toEqual(["matn:2:2"]);
    expect(sorted(changed.added)).toEqual(["matn:1:5"]);
  });

  it("marks a line removed whole, word by word", () => {
    const changed = changedWords({ before: page("قال المصنف", "سطر زائد", "الكلام هو"), after: page("قال المصنف", "الكلام هو") });
    expect(sorted(changed.removed)).toEqual(["matn:2:1", "matn:2:2"]);
    expect(changed.added.size).toBe(0);
  });

  it("marks footnote words in the ḥāshiya", () => {
    const changed = changedWords({ before: page("متن", "---", "### الحاشية", "(١) المراد بالوضع"), after: page("متن", "---", "### الحاشية", "(١) قوله المراد بالوضع") });
    expect(sorted(changed.added)).toEqual(["hashiya:1:1"]);
    expect(changed.removed.size).toBe(0);
  });

  it("marks nothing when the words are the same", () => {
    const changed = changedWords({ before: page("الكلام هو اللفظ"), after: page("الكلام هو اللفظ") });
    expect([changed.removed.size, changed.added.size]).toEqual([0, 0]);
  });
});

describe("annotationsAfter", () => {
  const side = (...lines: string[]) => ({ source: lines.join("\n"), page: page(...lines) });
  const base = { bookId: "b", position: 1, author: "me" as const, createdAt: 0 };
  const span = (line: number, from: number, to = from) => ({ part: "matn" as const, start: { line, word: from }, end: { line, word: to } });

  it("moves each annotation with its words, flagging the ones whose words changed", () => {
    const moved = annotationsAfter({
      before: side("قال المصنف", "الكلام هو اللفظ المركب", "بالوضع وأقسامه ثلاثة"),
      after: side("الكلام هو اللفظ المركَّب بالوضع", "وأقسامه ثلاثة"),
      annotations: {
        highlights: [{ ...base, id: "h1", span: span(2, 3, 4), quote: "اللفظ المركب", stale: false, color: "yellow" }],
        notes: [{ ...base, id: "n1", kind: "words", span: span(3, 2, 3), quote: "وأقسامه ثلاثة", stale: false, body: "x", updatedAt: 0 }],
        pageNote: null,
        harakat: [{ ...base, id: "k1", part: "matn", line: 3, word: 1, letter: 2, marks: "َ", base: "ا", stale: false }],
      },
    });
    expect(moved.highlights[0]).toMatchObject({ span: span(1, 3, 4), stale: true });
    expect(moved.notes[0]).toMatchObject({ span: span(2, 1, 2), stale: false });
    expect(moved.harakat[0]).toMatchObject({ line: 1, word: 5, stale: false });
  });

  it("leaves an annotation it can't follow where it was, flagged", () => {
    const moved = annotationsAfter({
      before: side("قال المصنف رحمه الله"),
      after: side("قال المصنف"),
      annotations: { highlights: [{ ...base, id: "h1", span: span(1, 3, 4), quote: "رحمه الله", stale: false, color: "pink" }], notes: [], pageNote: null, harakat: [] },
    });
    expect(moved.highlights[0]).toMatchObject({ span: span(1, 3, 4), stale: true });
  });
});

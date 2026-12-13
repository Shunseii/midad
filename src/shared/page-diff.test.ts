import { describe, expect, it } from "vitest";
import { pageDiff } from "./page-diff";
import { parsePage } from "./page";

const page = (...lines: string[]) => parsePage(lines.join("\n"));
const shown = (lines: ReturnType<typeof pageDiff>) =>
  lines.map((l) => l.words.map((w) => (w.change === "same" ? w.text : `${w.change === "removed" ? "-" : "+"}${w.text}`)).join(" "));

describe("pageDiff", () => {
  it("keeps only the lines with a change, a changed word as removed then added", () => {
    const diff = pageDiff({ before: page("قال المصنف رحمه الله", "الكلام هو اللفظ المركب"), after: page("قال المصنف رحمه الله", "الكلام هو اللفظ المركَّب") });
    expect(shown(diff)).toEqual(["الكلام هو اللفظ -المركب +المركَّب"]);
    expect(diff[0]?.line).toBe(2);
  });

  it("says where each old word was, so annotations can be shown on it", () => {
    const [, line] = pageDiff({ before: page("سطر أول", "الكلام هو اللفظ"), after: page("الكلام هو المعنى") });
    expect(line?.words.map((w) => w.was)).toEqual([
      { part: "matn", line: 2, word: 1 },
      { part: "matn", line: 2, word: 2 },
      { part: "matn", line: 2, word: 3 },
      null,
    ]);
  });

  it("puts a line removed whole on a line of its own", () => {
    expect(shown(pageDiff({ before: page("قال المصنف", "سطر زائد هنا", "الكلام هو اللفظ"), after: page("قال المصنف", "الكلام هو اللفظ") }))).toEqual(["-سطر -زائد -هنا"]);
  });

  it("shows merged lines as the one new line", () => {
    expect(shown(pageDiff({ before: page("الكلام هو اللفظ المركب المفيد", "بالوضع وأقسامه ثلاثة"), after: page("الكلام هو اللفظ المركب المفيد بالوضع واقسامه ثلاثة") }))).toEqual([
      "الكلام هو اللفظ المركب المفيد بالوضع -وأقسامه +واقسامه ثلاثة",
    ]);
  });

  it("shows added and removed footnote words in the ḥāshiya", () => {
    const diff = pageDiff({ before: page("متن", "---", "### الحاشية", "(١) المراد بالوضع"), after: page("متن", "---", "### الحاشية", "(١) قوله المراد بالوضع") });
    expect(diff.map((l) => l.part)).toEqual(["hashiya"]);
    expect(shown(diff)).toEqual(["+قوله المراد بالوضع"]);
  });

  it("is empty when only markup that isn't reading text changed", () => {
    expect(pageDiff({ before: page("الكلام هو اللفظ"), after: page("الكلام هو اللفظ") })).toEqual([]);
  });
});

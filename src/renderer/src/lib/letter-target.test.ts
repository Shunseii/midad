import { describe, expect, it } from "vitest";
import type { LetterRef } from "../../../shared/annotations";
import { parsePage } from "../../../shared/page";
import { moveTarget } from "./letter-target";

const page = (...lines: string[]) => parsePage(lines.join("\n"));
const at = (line: number, word: number, letter: number, part: LetterRef["part"] = "matn"): LetterRef => ({ part, line, word, letter });

describe("moveTarget", () => {
  it("moves through a line's words letter by letter", () => {
    const p = page("قال هو");
    expect(moveTarget({ page: p, target: at(1, 1, 3), delta: 1 })).toEqual(at(1, 2, 1));
    expect(moveTarget({ page: p, target: at(1, 2, 1), delta: -1 })).toEqual(at(1, 1, 3));
  });

  it("wraps forward from a line's last letter to the next line's first", () => {
    const p = page("قال هو", "الكلام اللفظ");
    expect(moveTarget({ page: p, target: at(1, 2, 2), delta: 1 })).toEqual(at(2, 1, 1));
  });

  it("wraps back from a line's first letter to the previous line's last", () => {
    const p = page("قال هو", "الكلام اللفظ");
    expect(moveTarget({ page: p, target: at(2, 1, 1), delta: -1 })).toEqual(at(1, 2, 2));
  });

  it("stays put at the page's first and last letters", () => {
    const p = page("قال هو", "الكلام اللفظ");
    expect(moveTarget({ page: p, target: at(1, 1, 1), delta: -1 })).toEqual(at(1, 1, 1));
    expect(moveTarget({ page: p, target: at(2, 2, 5), delta: 1 })).toEqual(at(2, 2, 5));
  });

  it("skips letters that can't take harakat, across lines", () => {
    const p = page("قال هو.", "(١) ٢٣", "«الكلام»");
    expect(moveTarget({ page: p, target: at(1, 2, 2), delta: 1 })).toEqual(at(3, 1, 2));
    expect(moveTarget({ page: p, target: at(3, 1, 2), delta: -1 })).toEqual(at(1, 2, 2));
  });

  it("stays put when no letter that takes harakat follows", () => {
    const p = page("قال هو", "١٢٣ (٤)");
    expect(moveTarget({ page: p, target: at(1, 2, 2), delta: 1 })).toEqual(at(1, 2, 2));
  });

  it("stays within its part", () => {
    const p = page("متن أول", "متن ثان", "---", "### الحاشية", "(١) حاشية أولى", "(٢) حاشية ثانية");
    expect(moveTarget({ page: p, target: at(2, 2, 3), delta: 1 })).toEqual(at(2, 2, 3));
    expect(moveTarget({ page: p, target: at(1, 2, 5, "hashiya"), delta: 1 })).toEqual(at(2, 1, 1, "hashiya"));
    expect(moveTarget({ page: p, target: at(1, 1, 1, "hashiya"), delta: -1 })).toEqual(at(1, 1, 1, "hashiya"));
  });
});

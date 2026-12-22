import { type LetterRef, lineText, wordsOf } from "../../../shared/annotations";
import { isArabicLetter, lettersOf } from "../../../shared/harakat";
import type { Page } from "../../../shared/page";

const baseAt = ({ page, ref }: { page: Page; ref: LetterRef }): string | undefined => {
  const word = wordsOf(lineText({ page, part: ref.part, line: ref.line }) ?? "")[ref.word - 1];
  return word ? lettersOf(word)[ref.letter - 1]?.base : undefined;
};

/** Whether a letter can take harakat: Arabic letters can, brackets and digits can't. */
export const takesHarakat = ({ page, ref }: { page: Page; ref: LetterRef }) => isArabicLetter(baseAt({ page, ref }) ?? "");

const letterCounts = ({ page, part, line }: { page: Page; part: LetterRef["part"]; line: number }): number[] | null => {
  const text = lineText({ page, part, line });
  return text === null ? null : wordsOf(text).map((w) => lettersOf(w).length);
};

/** The letters after `from` one at a time, in the direction of `delta`, through the rest of its part. */
function* lettersFrom({ page, from, delta }: { page: Page; from: LetterRef; delta: 1 | -1 }): Generator<LetterRef> {
  let { word, letter } = from;
  for (let line = from.line, counts = letterCounts({ page, part: from.part, line }); counts; line += delta, counts = letterCounts({ page, part: from.part, line })) {
    if (line !== from.line) word = delta > 0 ? 0 : counts.length + 1;
    for (; ; ) {
      const size = counts[word - 1] ?? 0;
      letter += delta;
      if (letter >= 1 && letter <= size) {
        yield { part: from.part, line, word, letter };
        continue;
      }
      word += delta;
      if (word < 1 || word > counts.length) break;
      letter = delta > 0 ? 0 : (counts[word - 1] ?? 0) + 1;
    }
  }
}

/**
 * Moves the typing target one letter in reading order (`delta` 1 is forward), crossing words and lines
 * of its part and skipping letters that can't take harakat. Stays put at the part's ends.
 */
export const moveTarget = ({ page, target, delta }: { page: Page; target: LetterRef; delta: 1 | -1 }): LetterRef => {
  for (const next of lettersFrom({ page, from: target, delta })) if (takesHarakat({ page, ref: next })) return next;
  return target;
};

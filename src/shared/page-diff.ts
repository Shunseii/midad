import { lineText, type PageAnnotations, quoteSpan, type Span, wordsOf } from "./annotations";
import { lettersOf } from "./harakat";
import type { Page } from "./page";
import { matchWords, pageWords, realignPage, type WordAt } from "./realign";

export const wordKey = ({ part, line, word }: WordAt): string => `${part}:${line}:${word}`;

/**
 * Which words a page's new text removed and added, by `wordKey`: old words with no equal word
 * in the new text, and new words with no equal word in the old. A word that changed only
 * slightly counts as one removed and one added, beside each other.
 */
export const changedWords = ({ before, after }: { before: Page; after: Page }): { removed: Set<string>; added: Set<string> } => {
  const a = pageWords(before);
  const b = pageWords(after);
  const keptOld = new Set<number>();
  const keptNew = new Set<number>();
  for (const [i, j] of matchWords({ a, b })) {
    if (a[i]?.text !== b[j]?.text) continue;
    keptOld.add(i);
    keptNew.add(j);
  }
  return {
    removed: new Set(a.filter((_, i) => !keptOld.has(i)).map((w) => wordKey(w.at))),
    added: new Set(b.filter((_, j) => !keptNew.has(j)).map((w) => wordKey(w.at))),
  };
};

const quoteOn = ({ page, span }: { page: Page; span: Span }): string | null => {
  try {
    return quoteSpan({ page, span });
  } catch {
    return null;
  }
};

const letterOn = ({ page, at, letter }: { page: Page; at: WordAt; letter: number }): string | null => {
  const word = wordsOf(lineText({ page, part: at.part, line: at.line }) ?? "")[at.word - 1];
  return (word && lettersOf(word)[letter - 1]?.base) ?? null;
};

/**
 * Where the reader's annotations would land if the page took the new text, as a sync moves them:
 * each follows its words, and is flagged (stale) when its words or letter are no longer the same.
 */
export const annotationsAfter = ({
  before,
  after,
  annotations,
}: {
  before: { source: string; page: Page };
  after: { source: string; page: Page };
  annotations: PageAnnotations;
}): PageAnnotations => {
  const realign = realignPage({ before, after });
  const follow = <T extends { span: Span; quote: string }>(a: T): T & { stale: boolean } => {
    const span = realign.span(a.span) ?? a.span;
    return { ...a, span, stale: quoteOn({ page: after.page, span }) !== a.quote };
  };
  return {
    ...annotations,
    highlights: annotations.highlights.map(follow),
    notes: annotations.notes.map(follow),
    harakat: annotations.harakat.map((h) => {
      const at = realign.word(h) ?? { part: h.part, line: h.line, word: h.word };
      return { ...h, ...at, stale: letterOn({ page: after.page, at, letter: h.letter }) !== h.base };
    }),
  };
};

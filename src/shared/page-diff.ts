import type { Part } from "./annotations";
import type { Page } from "./page";
import { matchWords, pageWords, type WordAt } from "./realign";

export type WordChange = "same" | "removed" | "added";

export interface DiffWord {
  text: string;
  change: WordChange;
  /** Where the word was in the old text, for finding the reader's annotations on it. Null for added words. */
  was: WordAt | null;
}

export interface DiffLine {
  part: Part;
  /** The line's number in the new text; null for a line that was removed whole. */
  line: number | null;
  words: DiffWord[];
}

type Step = DiffWord & { line: number | null };

/** Old and new words in reading order: words that changed come out as the old one removed, then the new one added. */
const steps = ({ before, after }: { before: Page; after: Page }): (Step & { part: Part })[] => {
  const a = pageWords(before);
  const b = pageWords(after);
  const out: (Step & { part: Part })[] = [];
  const removed = (i: number) => {
    const w = a[i];
    if (w) out.push({ text: w.text, change: "removed", was: w.at, part: w.at.part, line: null });
  };
  const added = (j: number) => {
    const w = b[j];
    if (w) out.push({ text: w.text, change: "added", was: null, part: w.at.part, line: w.at.line });
  };
  let i = 0;
  let j = 0;
  for (const [pi, pj] of matchWords({ a, b })) {
    for (; i < pi; i++) removed(i);
    for (; j < pj; j++) added(j);
    const [old, now] = [a[pi], b[pj]];
    if (old && now && old.text === now.text) out.push({ text: now.text, change: "same", was: old.at, part: now.at.part, line: now.at.line });
    else {
      removed(pi);
      added(pj);
    }
    i = pi + 1;
    j = pj + 1;
  }
  for (; i < a.length; i++) removed(i);
  for (; j < b.length; j++) added(j);
  return out;
};

/**
 * A page's word diff, laid out on the new text's lines. Removed words sit beside the words they
 * were next to; a line removed whole is a line of its own. Only lines with a change are kept.
 */
export const pageDiff = ({ before, after }: { before: Page; after: Page }): DiffLine[] => {
  const lines: (DiffLine & { oldLines: Set<number> })[] = [];
  let pending: Step[] = [];
  let pendingPart: Part = "matn";
  const flush = () => {
    if (pending.length) lines.push({ part: pendingPart, line: null, oldLines: new Set(pending.flatMap((s) => (s.was ? [s.was.line] : []))), words: pending });
    pending = [];
  };
  for (const step of steps({ before, after })) {
    const current = lines.at(-1);
    if (step.change === "removed") {
      const oldLine = step.was?.line ?? 0;
      if (pending.length && (pendingPart !== step.part || !pending.some((s) => s.was?.line === oldLine))) flush();
      if (!pending.length && current && current.part === step.part && current.oldLines.has(oldLine)) current.words.push(step);
      else {
        pendingPart = step.part;
        pending.push(step);
      }
      continue;
    }
    const oldLine = step.was?.line ?? null;
    // A line removed whole stays a line of its own unless the next word took its place.
    if (pending.length && (pendingPart !== step.part || (step.change === "same" && !pending.some((s) => s.was?.line === oldLine)))) flush();
    if (current && !pending.length && current.part === step.part && current.line === step.line) current.words.push(step);
    else lines.push({ part: step.part, line: step.line, oldLines: new Set(), words: [...pending, step] });
    pending = [];
    if (oldLine !== null) lines.at(-1)?.oldLines.add(oldLine);
  }
  flush();
  return lines
    .filter((l) => l.words.some((w) => w.change !== "same"))
    .map(({ part, line, words }) => ({ part, line, words: words.map(({ text, change, was }) => ({ text, change, was })) }));
};

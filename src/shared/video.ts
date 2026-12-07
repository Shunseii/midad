import { wordsOf } from "./annotations";
import type { Page } from "./page";

/**
 * A lecture video reads like a book: each transcript segment is one page (its file id is the
 * segment's id, which never changes), so highlights, notes, harakat, Ask AI and Bahar work on it
 * unchanged. The segment's text is one paragraph, under its chapter's title when a chapter starts
 * there, and word i of that paragraph is word i of the corpus's text.trim().split(/\s+/), so the
 * corpus's word timings line up with the page's words.
 */

/** When a page's words are spoken, kept with the page on this device only. */
export interface SegmentTiming {
  startMs: number;
  endMs: number;
  /** [start0, end0, start1, end1, ...] in ms from the start of the video. */
  wordTimes: number[];
  /** Indexes of words the speech model was unsure of. */
  uncertain: number[];
}

/** A time in a video as its player shows it: "4:05", "1:02:09". */
export const clockTime = (ms: number): string => {
  const total = Math.max(0, Math.floor(ms / 1000));
  const [h, m, s] = [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60];
  const pad = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
};

/** A chapter title as a heading line: one line, without the markdown that would change its kind. */
const headingText = (title: string) => title.replace(/\s+/g, " ").replace(/^[#\s]+/, "").trim();

export const segmentSource = ({ text, chapter }: { text: string; chapter: string | null }): string => {
  const body = wordsOf(text.trim()).join(" ");
  const heading = chapter === null ? "" : headingText(chapter);
  return heading ? `## ${heading}\n${body}` : body;
};

/** The paragraph a segment's words are on, when its words still match the timings one for one. */
export const spokenLine = ({ page, timing }: { page: Page; timing: SegmentTiming }): number | null => {
  const paragraphs = page.matn.filter((b) => b.kind === "paragraph");
  const [only] = paragraphs;
  if (paragraphs.length !== 1 || !only) return null;
  return wordsOf(only.text).length * 2 === timing.wordTimes.length ? only.line : null;
};

/** Index of the last word whose start is at or before `ms`, or null before the first word. */
export const wordAt = ({ wordTimes, ms }: { wordTimes: number[]; ms: number }): number | null => {
  let lo = 0;
  let hi = wordTimes.length / 2 - 1;
  let found: number | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((wordTimes[mid * 2] ?? Infinity) <= ms) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
};

export interface SegmentSpan {
  position: number;
  startMs: number;
  endMs: number;
}

/** The page being spoken at `ms`: the last one started by then, so a gap between segments keeps the one before. */
export const segmentAt = ({ segments, ms }: { segments: SegmentSpan[]; ms: number }): SegmentSpan | null => {
  let found: SegmentSpan | null = null;
  for (const s of segments) {
    if (s.startMs > ms) break;
    found = s;
  }
  return found;
};

export interface PlayerSample {
  /** Seconds into the video, as the player last reported. */
  time: number;
  playing: boolean;
  rate: number;
  /** When the sample arrived, in the same clock as `now` (performance.now()). */
  at: number;
}

/** The video's time now, in ms: the last sample, moved on by how long it has played since at its rate. */
export const mediaTimeAt = ({ sample, now }: { sample: PlayerSample; now: number }): number =>
  sample.time * 1000 + (sample.playing ? Math.max(0, now - sample.at) * sample.rate : 0);

/** How far a reported time may sit from the interpolated one before it counts as a seek. */
export const SEEK_JUMP_MS = 700;

/**
 * Folds a new report from the player into the clock: every report restarts it, so drift never
 * builds up. A time far from where the clock says it should be is a seek.
 */
export const nextSample = ({ previous, report }: { previous: PlayerSample | null; report: PlayerSample }): { sample: PlayerSample; seeked: boolean } => {
  if (!previous || previous.playing !== report.playing || previous.rate !== report.rate) return { sample: report, seeked: false };
  return { sample: report, seeked: Math.abs(report.time * 1000 - mediaTimeAt({ sample: previous, now: report.at })) > SEEK_JUMP_MS };
};

/** How far back a report may pull the shown time without a seek before the highlight follows it. */
export const JITTER_MS = 250;

/**
 * The time to show: a report a little behind what was already shown (the clock ran slightly
 * ahead) holds the shown time, so the highlight never flickers back a word. A seek, or a step back
 * beyond the jitter, shows the new time at once.
 */
export const steadyTime = ({ shown, ms, seeked }: { shown: number | null; ms: number; seeked: boolean }): number =>
  shown !== null && !seeked && ms < shown && shown - ms < JITTER_MS ? shown : ms;

/** When a word of a segment's page is spoken, in ms from the start of the video; null for a word off the spoken paragraph. */
export const wordStart = ({ page, timing, line, word }: { page: Page; timing: SegmentTiming; line: number; word: number }): number | null =>
  spokenLine({ page, timing }) === line ? (timing.wordTimes[(word - 1) * 2] ?? null) : null;

/**
 * Where "previous word" or "next word" goes from `ms` within one segment's words: the start of the
 * word before (or after) the one being spoken. Null when that word is in another segment.
 */
export const neighbourWordMs = ({ wordTimes, ms, direction }: { wordTimes: number[]; ms: number; direction: -1 | 1 }): number | null => {
  const count = wordTimes.length / 2;
  if (count === 0) return null;
  const at = wordAt({ wordTimes, ms });
  const target = at === null ? (direction === 1 ? 0 : -1) : at + direction;
  return target >= 0 && target < count ? (wordTimes[target * 2] ?? null) : null;
};

/** How far through the video's segments `ms` is, as a share of the bar: each segment owns an equal stretch, untimed ones too. */
export const playheadFraction = ({ segments, ms }: { segments: { position: number; startMs: number | null; endMs: number | null }[]; ms: number }): number | null => {
  const timed = segments.flatMap((s) => (s.startMs === null || s.endMs === null ? [] : [{ position: s.position, startMs: s.startMs, endMs: s.endMs }]));
  const at = segmentAt({ segments: timed, ms });
  if (!at || segments.length === 0) return null;
  const within = at.endMs > at.startMs ? Math.min(Math.max((ms - at.startMs) / (at.endMs - at.startMs), 0), 1) : 0;
  return (at.position - 1 + within) / segments.length;
};

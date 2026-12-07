import { type RefObject, useEffect, useRef } from "react";
import type { PageSummary, StoredPage } from "../../../shared/library";
import { mediaTimeAt, nextSample, type PlayerSample, segmentAt, spokenLine, steadyTime, wordAt } from "../../../shared/video";
import type { VirtualSegments } from "./virtual-segments";
import { PLAYING, type PlayerReport } from "./youtube-player";

/** How often the player's latest report is folded into the clock; frames in between interpolate. */
export const POLL_MS = 200;

/** Where the spoken word's row is kept while following, as a share of the view from its top. */
const FOLLOW_AT = 0.38;
/** The glide's time constant: it covers about 63% of the way to the word's row in this long. */
const GLIDE_MS = 180;
/** A word further than this many view heights away is a seek: the transcript moves there at once. */
const JUMP_VIEWS = 2;
/** With reduced motion the view only moves when the word leaves this band, and then at once. */
const STILL_BAND = { top: 0.12, bottom: 0.78 };
/** After a seek, or follow turned back on, the view settles on the word even while paused. */
const SETTLE_MS = 1500;
/** How often the playhead's time is reported. */
const TIME_EVERY_MS = 200;

export type PlaybackAway = "up" | "down" | null;

/**
 * Follows a video on its vertical transcript. The player's reports are read every POLL_MS and
 * restart a clock that each animation frame moves on at the playback rate, so the word being
 * spoken stays in step at any speed; a change of play state, rate, or a seek restarts it at once.
 * The word gets data-playing (styled in styles.css). With `follow` on, the transcript glides to
 * keep the word's row in the upper part of the view; `held` pauses that while the reader is busy
 * with the text (a selection, a menu, a note). It reports the time for the playhead, and where the
 * spoken word is when it's out of view.
 */
export const useReadAlong = ({
  active,
  latest,
  pages,
  pageOf,
  scroller,
  transcript,
  follow,
  held,
  onTime,
  onAway,
}: {
  active: boolean;
  latest: RefObject<PlayerReport | null>;
  pages: PageSummary[];
  /** A segment's page when it has loaded. */
  pageOf: (position: number) => StoredPage | undefined;
  scroller: RefObject<HTMLElement | null>;
  transcript: RefObject<VirtualSegments | null>;
  follow: boolean;
  held: () => boolean;
  onTime: (ms: number | null) => void;
  onAway: (away: PlaybackAway) => void;
}) => {
  const now = useRef({ pages, pageOf, follow, held, onTime, onAway });
  now.current = { pages, pageOf, follow, held, onTime, onAway };
  const settleUntil = useRef(0);
  const wasFollowing = useRef(follow);
  if (follow && !wasFollowing.current) settleUntil.current = performance.now() + SETTLE_MS;
  wasFollowing.current = follow;

  useEffect(() => {
    if (!active) return;
    let sample: PlayerSample | null = null;
    let lastAt = -1;
    let started = false;
    let seeked = false;
    let shown: number | null = null;
    let marked: HTMLElement | null = null;
    let lastTime = -Infinity;
    let away: PlaybackAway = null;
    let lastFrame = performance.now();
    let jumpedTo: number | null = null;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

    const mark = (el: HTMLElement | null) => {
      if (el === marked) return;
      marked?.removeAttribute("data-playing");
      el?.setAttribute("data-playing", "");
      marked = el;
    };
    const report = (next: PlaybackAway) => {
      if (next === away) return;
      away = next;
      now.current.onAway(next);
    };

    const poll = setInterval(() => {
      const r = latest.current;
      if (!r || r.at === lastAt) return;
      lastAt = r.at;
      const next = nextSample({ previous: sample, report: { time: r.time, playing: r.state === PLAYING, rate: r.rate, at: r.at } });
      sample = next.sample;
      if (next.seeked) {
        seeked = true;
        settleUntil.current = performance.now() + SETTLE_MS;
      }
      started ||= r.state === PLAYING || r.time > 0;
    }, POLL_MS);

    let frame = 0;
    const tick = (at: number) => {
      frame = requestAnimationFrame(tick);
      const dt = Math.min(at - lastFrame, 100);
      lastFrame = at;
      const { pages: list, pageOf: page, follow: following, held: busy, onTime: time } = now.current;
      const s = scroller.current;
      if (!sample || !started || !s) {
        mark(null);
        report(null);
        return;
      }
      const ms = steadyTime({ shown, ms: mediaTimeAt({ sample, now: at }), seeked });
      shown = ms;
      seeked = false;
      if (Math.abs(ms - lastTime) >= TIME_EVERY_MS) {
        lastTime = ms;
        time(ms);
      }

      const spans = list.flatMap((p) => (p.startMs === null || p.endMs === null ? [] : [{ position: p.position, startMs: p.startMs, endMs: p.endMs }]));
      const segment = segmentAt({ segments: spans, ms });
      if (!segment) {
        mark(null);
        report(null);
        return;
      }
      const stored = page(segment.position);
      const line = stored?.timing ? spokenLine({ page: stored.page, timing: stored.timing }) : null;
      const word = line !== null && stored?.timing ? wordAt({ wordTimes: stored.timing.wordTimes, ms }) : null;
      const box = s.querySelector<HTMLElement>(`[data-segment="${segment.position}"]`);
      const el = box && word !== null ? box.querySelector<HTMLElement>(`[data-part="matn"][data-line="${line}"][data-w="${word + 1}"]`) : null;
      mark(el);

      const view = s.getBoundingClientRect();
      const target = el ?? box;
      if (target) {
        const r = target.getBoundingClientRect();
        report(r.bottom < view.top ? "up" : r.top > view.bottom ? "down" : null);
      } else {
        const v = transcript.current;
        report(v && segment.position - 1 < v.first ? "up" : "down");
      }

      const settling = at < settleUntil.current;
      if (!following || busy() || !(sample.playing || settling)) return;
      if (!target) {
        // Not rendered yet: go there, and glide on once it is.
        if (jumpedTo !== segment.position) {
          jumpedTo = segment.position;
          transcript.current?.scrollToIndex({ index: segment.position - 1 });
        }
        return;
      }
      jumpedTo = null;
      const r = target.getBoundingClientRect();
      const maxScroll = s.scrollHeight - s.clientHeight;
      const goal = Math.min(Math.max(s.scrollTop + r.top - view.top - s.clientHeight * FOLLOW_AT, 0), maxScroll);
      const distance = goal - s.scrollTop;
      if (Math.abs(distance) < 0.5) return;
      if (reduceMotion.matches) {
        const share = (r.top - view.top) / s.clientHeight;
        if (share < STILL_BAND.top || share > STILL_BAND.bottom || settling) s.scrollTop = goal;
        return;
      }
      if (Math.abs(distance) > s.clientHeight * JUMP_VIEWS) {
        s.scrollTop = goal;
        return;
      }
      s.scrollTop += distance * (1 - Math.exp(-dt / GLIDE_MS));
    };
    frame = requestAnimationFrame(tick);

    return () => {
      clearInterval(poll);
      cancelAnimationFrame(frame);
      mark(null);
      now.current.onAway(null);
      now.current.onTime(null);
    };
  }, [active, latest, scroller, transcript]);
};

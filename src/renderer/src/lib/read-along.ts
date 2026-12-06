import { type RefObject, useEffect, useRef } from "react";
import type { PageSummary, StoredPage } from "../../../shared/library";
import { mediaTimeAt, nextSample, type PlayerSample, segmentAt, spokenLine, steadyTime, wordAt } from "../../../shared/video";
import { PLAYING, type PlayerReport } from "./youtube-player";

/** How often the player's latest report is folded into the clock; frames in between interpolate. */
export const POLL_MS = 200;

/** Whether an element shows inside its scrolling page. */
const inView = ({ el, root }: { el: HTMLElement; root: HTMLElement }) => {
  const r = el.getBoundingClientRect();
  const view = root.getBoundingClientRect();
  return r.top >= view.top && r.bottom <= view.bottom - 96;
};

/**
 * Follows a lecture video on its transcript. The player's reports are read every POLL_MS and
 * restart a clock that each animation frame moves on at the playback rate, so the word being
 * spoken stays in step at any speed; a change of play state, rate, or a seek restarts it at once.
 * The word gets data-playing (styled in styles.css). When the video moves into another segment the
 * reader turns to its page, if `follow` is on; turning pages by hand doesn't fight the video, which
 * only takes the page along when it reaches the next segment.
 */
export const useReadAlong = ({
  active,
  latest,
  pages,
  stored,
  root,
  position,
  follow,
  go,
}: {
  active: boolean;
  latest: RefObject<PlayerReport | null>;
  pages: PageSummary[];
  stored: StoredPage | null;
  root: RefObject<HTMLElement | null>;
  position: number;
  follow: boolean;
  go: (position: number) => void;
}) => {
  const now = useRef({ pages, stored, position, follow, go });
  now.current = { pages, stored, position, follow, go };

  useEffect(() => {
    if (!active) return;
    let sample: PlayerSample | null = null;
    let lastAt = -1;
    let started = false;
    let seeked = false;
    let shown: number | null = null;
    let lastSegment: number | null = null;
    let marked: HTMLElement | null = null;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

    const mark = (el: HTMLElement | null) => {
      if (el === marked) return false;
      marked?.removeAttribute("data-playing");
      el?.setAttribute("data-playing", "");
      marked = el;
      return true;
    };

    const poll = setInterval(() => {
      const report = latest.current;
      if (!report || report.at === lastAt) return;
      lastAt = report.at;
      const next = nextSample({ previous: sample, report: { time: report.time, playing: report.state === PLAYING, rate: report.rate, at: report.at } });
      sample = next.sample;
      seeked ||= next.seeked;
      started ||= report.state === PLAYING || report.time > 0;
    }, POLL_MS);

    let frame = 0;
    const tick = (at: number) => {
      frame = requestAnimationFrame(tick);
      const { pages: list, stored: page, position: current, follow: following, go: turn } = now.current;
      if (!sample || !started) return void mark(null);
      const ms = steadyTime({ shown, ms: mediaTimeAt({ sample, now: at }), seeked });
      const jumped = seeked;
      shown = ms;
      seeked = false;
      const spans = list.flatMap((p) => (p.startMs === null || p.endMs === null ? [] : [{ position: p.position, startMs: p.startMs, endMs: p.endMs }]));
      const segment = segmentAt({ segments: spans, ms });
      if (segment && segment.position !== lastSegment) {
        lastSegment = segment.position;
        if (following && segment.position !== current && (sample.playing || jumped)) turn(segment.position);
      }
      const container = root.current;
      const line = page?.timing && segment?.position === page.position ? spokenLine({ page: page.page, timing: page.timing }) : null;
      const word = line !== null && page?.timing ? wordAt({ wordTimes: page.timing.wordTimes, ms }) : null;
      const el = container && word !== null ? container.querySelector<HTMLElement>(`[data-part="matn"][data-line="${line}"][data-w="${word + 1}"]`) : null;
      if (mark(el) && el && container && following && sample.playing && !inView({ el, root: container })) {
        el.scrollIntoView({ block: "center", behavior: reduceMotion.matches ? "auto" : "smooth" });
      }
    };
    frame = requestAnimationFrame(tick);

    return () => {
      clearInterval(poll);
      cancelAnimationFrame(frame);
      mark(null);
    };
  }, [active, latest, root]);
};

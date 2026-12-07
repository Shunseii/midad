import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";

/**
 * A video's transcript as one tall column of segments, of which only those near the view are in
 * the DOM. Segments start at an estimated height and keep their measured one once they have been
 * on screen; spacers above and below stand in for the rest.
 *
 * The scroll stays put while heights settle: a commit that changes the spacers holds the first
 * segment on screen where it was, and a segment that resizes wholly above the view (its text
 * loading, say) moves the scroll by as much.
 *
 * The reading point that picks the current segment is the middle of the view, eased to the top
 * at the start of the column and to the bottom at its end, so every segment can be current.
 */

/** Offsets of each segment's top in the column, with the column's height last. */
export const layoutOf = ({ count, heightOf }: { count: number; heightOf: (index: number) => number }): number[] => {
  const offsets = new Array<number>(count + 1);
  offsets[0] = 0;
  for (let i = 0; i < count; i++) offsets[i + 1] = (offsets[i] ?? 0) + heightOf(i);
  return offsets;
};

/** The segment at a point of the column (0-based), clamped to the column. */
export const indexAt = ({ offsets, y }: { offsets: number[]; y: number }): number => {
  const count = offsets.length - 1;
  if (count <= 0) return 0;
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((offsets[mid] ?? 0) <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
};

/** The segments to render for a stretch of the column, first and last inclusive. */
export const rangeOf = ({ offsets, top, bottom }: { offsets: number[]; top: number; bottom: number }): { first: number; last: number } => ({
  first: indexAt({ offsets, y: top }),
  last: indexAt({ offsets, y: Math.max(top, bottom) }),
});

/** Where in the view (0 top, 1 bottom) the reading point sits for a scroll offset. */
export const probeShare = ({ scrollTop, maxScroll, height }: { scrollTop: number; maxScroll: number; height: number }): number => {
  if (height <= 0) return 0.5;
  let share = scrollTop < height / 2 ? scrollTop / height : 0.5;
  const left = maxScroll - scrollTop;
  if (left < height / 2) share = Math.max(share, 1 - left / height);
  return Math.min(Math.max(share, 0), 1);
};

/** The scroll offset whose reading point lands on `y` (in scroll coordinates), found by bisection. */
export const scrollForProbe = ({ y, maxScroll, height }: { y: number; maxScroll: number; height: number }): number => {
  const probe = (s: number) => s + height * probeShare({ scrollTop: s, maxScroll, height });
  let lo = 0;
  let hi = Math.max(maxScroll, 0);
  if (probe(lo) >= y) return lo;
  if (probe(hi) <= y) return hi;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (probe(mid) < y) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
};

const DEFAULT_ESTIMATE = 180;

export interface VirtualSegments {
  first: number;
  last: number;
  before: number;
  after: number;
  /** Attach to each rendered segment's wrapper, which carries data-index. */
  measure: (el: HTMLElement | null) => void;
  /** The segment at the reading point (0-based). */
  current: () => number;
  /** Scrolls so a segment is under the reading point: centred, or its start near the top when it is tall. */
  scrollToIndex: (input: { index: number; behavior?: "instant" | "smooth" }) => void;
  /** The scroll offset that puts a point of the column (relative to the list) at a share of the view. */
  scrollTopFor: (input: { y: number; share: number }) => number;
  /** A segment's top in the column, relative to the list, measured when it is rendered. */
  topOf: (index: number) => number;
}

export const useVirtualSegments = ({
  scroller,
  list,
  count,
  overscan = 1,
  resetKey,
}: {
  scroller: RefObject<HTMLElement | null>;
  list: RefObject<HTMLElement | null>;
  count: number;
  /** How many view heights to render above and below the view. */
  overscan?: number;
  /** Changes when every height is stale (another book). */
  resetKey: string;
}): VirtualSegments => {
  const heights = useRef(new Map<number, number>());
  const lastReset = useRef(resetKey);
  if (lastReset.current !== resetKey) {
    lastReset.current = resetKey;
    heights.current = new Map();
  }
  const estimate = () => {
    const known = [...heights.current.values()];
    return known.length ? known.reduce((a, b) => a + b, 0) / known.length : DEFAULT_ESTIMATE;
  };
  const heightOf = (guess: number) => (i: number) => heights.current.get(i) ?? guess;
  const offsetsNow = () => layoutOf({ count, heightOf: heightOf(estimate()) });

  const listTop = () => {
    const s = scroller.current;
    const l = list.current;
    if (!s || !l) return 0;
    return l.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop;
  };

  const computeRange = () => {
    const s = scroller.current;
    if (!s || count === 0) return { first: 0, last: -1 };
    const top = s.scrollTop - listTop();
    const view = s.clientHeight;
    const { first, last } = rangeOf({ offsets: offsetsNow(), top: top - view * overscan, bottom: top + view * (1 + overscan) });
    return { first, last: Math.min(last, count - 1) };
  };

  const [range, setRange] = useState({ first: 0, last: Math.min(count, 4) - 1 });
  const update = useCallback(() => {
    const next = computeRange();
    setRange((r) => (r.first === next.first && r.last === next.last ? r : next));
  }, [count, overscan]);
  const latestUpdate = useRef(update);
  latestUpdate.current = update;

  // Held across a commit: the first rendered segment on screen and where it was.
  const anchor = useRef<{ index: number; offset: number } | null>(null);
  const snapshot = () => {
    const s = scroller.current;
    const l = list.current;
    if (!s || !l) return null;
    const viewTop = s.getBoundingClientRect().top;
    for (const el of l.querySelectorAll<HTMLElement>(":scope > [data-index]")) {
      const r = el.getBoundingClientRect();
      if (r.bottom > viewTop) return { index: Number(el.dataset.index), offset: r.top - viewTop };
    }
    return null;
  };
  anchor.current = snapshot();

  const pendingGo = useRef<{ index: number } | null>(null);

  const elementOf = (index: number) => list.current?.querySelector<HTMLElement>(`:scope > [data-index="${index}"]`) ?? null;

  const scrollTopFor = ({ y, share }: { y: number; share: number }) => {
    const s = scroller.current;
    if (!s) return 0;
    return Math.min(Math.max(listTop() + y - s.clientHeight * share, 0), s.scrollHeight - s.clientHeight);
  };

  const topOf = (index: number) => {
    const el = elementOf(index);
    const s = scroller.current;
    if (el && s) return el.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop - listTop();
    return offsetsNow()[index] ?? 0;
  };

  const targetFor = (index: number) => {
    const s = scroller.current;
    if (!s) return 0;
    const el = elementOf(index);
    const top = topOf(index);
    const height = el ? el.getBoundingClientRect().height : (heights.current.get(index) ?? estimate());
    const view = s.clientHeight;
    const y = listTop() + (height < view * 0.8 ? top + height / 2 : top + view * 0.4);
    return scrollForProbe({ y, maxScroll: s.scrollHeight - s.clientHeight, height: view });
  };

  const scrollToIndex = ({ index, behavior = "instant" }: { index: number; behavior?: "instant" | "smooth" }) => {
    const s = scroller.current;
    if (!s) return;
    pendingGo.current = behavior === "instant" ? { index } : null;
    s.scrollTo({ top: targetFor(index), behavior });
    latestUpdate.current();
  };

  const current = () => {
    const s = scroller.current;
    if (!s || count === 0) return 0;
    const maxScroll = s.scrollHeight - s.clientHeight;
    const y = s.scrollTop + s.clientHeight * probeShare({ scrollTop: s.scrollTop, maxScroll, height: s.clientHeight });
    const viewTop = s.getBoundingClientRect().top;
    for (const el of list.current?.querySelectorAll<HTMLElement>(":scope > [data-index]") ?? []) {
      const r = el.getBoundingClientRect();
      const top = r.top - viewTop + s.scrollTop;
      if (y >= top && y < top + r.height) return Number(el.dataset.index);
    }
    return indexAt({ offsets: offsetsNow(), y: y - listTop() });
  };

  // Every commit: put the anchor back, then take the rendered segments' real heights, so the
  // resize observer's first report for a new segment doesn't move the scroll a second time.
  useLayoutEffect(() => {
    const s = scroller.current;
    const held = anchor.current;
    if (s && held) {
      const el = elementOf(held.index);
      if (el) {
        const delta = el.getBoundingClientRect().top - s.getBoundingClientRect().top - held.offset;
        if (Math.abs(delta) >= 0.5) s.scrollTop += delta;
      }
    }
    for (const el of list.current?.querySelectorAll<HTMLElement>(":scope > [data-index]") ?? []) {
      heights.current.set(Number(el.dataset.index), el.getBoundingClientRect().height);
    }
    const go = pendingGo.current;
    if (s && go && elementOf(go.index)) {
      pendingGo.current = null;
      s.scrollTop = targetFor(go.index);
    }
  });

  const observer = useRef<ResizeObserver | null>(null);
  if (!observer.current && typeof ResizeObserver !== "undefined") {
    observer.current = new ResizeObserver((entries) => {
      const s = scroller.current;
      if (!s) return;
      const viewTop = s.getBoundingClientRect().top;
      let shift = 0;
      let changed = false;
      for (const entry of entries) {
        const el = entry.target as HTMLElement;
        if (!el.isConnected) continue;
        const index = Number(el.dataset.index);
        const height = el.getBoundingClientRect().height;
        const was = heights.current.get(index);
        if (was === undefined || Math.abs(height - was) < 0.5) {
          if (was === undefined) heights.current.set(index, height);
          continue;
        }
        heights.current.set(index, height);
        changed = true;
        if (el.getBoundingClientRect().bottom - (height - was) <= viewTop + 0.5) shift += height - was;
      }
      if (shift) s.scrollTop += shift;
      if (changed) latestUpdate.current();
    });
  }
  useLayoutEffect(() => () => observer.current?.disconnect(), []);

  const observed = useRef(new Set<HTMLElement>());
  const measure = useCallback((el: HTMLElement | null) => {
    const o = observer.current;
    if (!o) return;
    for (const old of observed.current) {
      if (!old.isConnected) {
        o.unobserve(old);
        observed.current.delete(old);
      }
    }
    if (el && !observed.current.has(el)) {
      observed.current.add(el);
      o.observe(el);
    }
  }, []);

  useLayoutEffect(() => {
    const s = scroller.current;
    if (!s) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => latestUpdate.current());
    };
    s.addEventListener("scroll", onScroll, { passive: true });
    const resized = new ResizeObserver(onScroll);
    resized.observe(s);
    latestUpdate.current();
    return () => {
      cancelAnimationFrame(frame);
      s.removeEventListener("scroll", onScroll);
      resized.disconnect();
    };
  }, [scroller, count]);

  const offsets = offsetsNow();
  const first = Math.min(range.first, Math.max(count - 1, 0));
  const last = Math.min(range.last, count - 1);
  return {
    first,
    last,
    before: offsets[first] ?? 0,
    after: Math.max((offsets[count] ?? 0) - (offsets[last + 1] ?? 0), 0),
    measure,
    current,
    scrollToIndex,
    scrollTopFor,
    topOf,
  };
};

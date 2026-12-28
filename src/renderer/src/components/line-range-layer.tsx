import { type CSSProperties, type RefObject, useLayoutEffect, useState } from "react";
import { linesLabel, type Note } from "../../../shared/annotations";
import { type LineRange, type RangeCluster, rangesOf } from "../lib/line-ranges";
import type { NoteMarkHandlers, NoteMarkTarget } from "./page-view";
import { cx } from "./ui";

/** Where a matn line sits in the page, relative to the page: its block, and its first row, where the number is. */
interface LineBox {
  top: number;
  bottom: number;
  numberBottom: number;
}

/** Lines being picked for a new range note, or the one being written. */
export interface RangeDraft {
  from: number;
  to: number;
  /** The line the pick started on, which the bracket grows from. */
  start: number;
  kind: "picking" | "preview" | "writing";
}

const blockOf = ({ root, line }: { root: HTMLElement; line: number }) => root.querySelector<HTMLElement>(`[data-line-block="matn-${line}"]`);

/** The screen box around a range's lines, for its peek or editor to anchor to. */
export const rangeRect = ({ root, from, to }: { root: HTMLElement; from: number; to: number }): DOMRect => {
  const first = blockOf({ root, line: from })?.getBoundingClientRect();
  const last = blockOf({ root, line: to })?.getBoundingClientRect();
  if (!first || !last) return root.getBoundingClientRect();
  return new DOMRect(Math.min(first.left, last.left), first.top, Math.max(first.right, last.right) - Math.min(first.left, last.left), last.bottom - first.top);
};

const useLineBoxes = ({ root, measureKey }: { root: RefObject<HTMLElement | null>; measureKey: string }) => {
  const [boxes, setBoxes] = useState<ReadonlyMap<number, LineBox>>(new Map());
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || measureKey === "") return;
    const measure = () => {
      const base = el.getBoundingClientRect();
      const next = new Map<number, LineBox>();
      for (const block of el.querySelectorAll<HTMLElement>('[data-line-block^="matn-"]')) {
        const r = block.getBoundingClientRect();
        const row = Number.parseFloat(getComputedStyle(block).lineHeight) || r.height;
        const top = r.top - base.top;
        next.set(Number(block.dataset.lineBlock?.slice("matn-".length)), { top, bottom: r.bottom - base.top, numberBottom: top + Math.min(row, r.height) });
      }
      setBoxes(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [root, measureKey]);
  return boxes;
};

const BRACKET_INSET = 4;

const spanStyle = ({ boxes, from, to, inset = 0 }: { boxes: ReadonlyMap<number, LineBox>; from: number; to: number; inset?: number }): CSSProperties | null => {
  const first = boxes.get(from);
  const last = boxes.get(to);
  if (!first || !last) return null;
  const top = first.top + inset;
  return { top, height: last.numberBottom - inset - top };
};

const washStyle = ({ boxes, from, to }: { boxes: ReadonlyMap<number, LineBox>; from: number; to: number }): CSSProperties | null => {
  const first = boxes.get(from);
  const last = boxes.get(to);
  return first && last ? { top: first.top, height: last.bottom - first.top } : null;
};

/** The soft wash over a range's lines while it's pointed at, peeked or picked. Fades, never moves. */
const Wash = ({ style, shown, range }: { style: CSSProperties; shown: boolean; range: string }) => (
  <span
    aria-hidden
    data-range-wash={range}
    data-shown={shown ? "" : undefined}
    style={style}
    className="pointer-events-none absolute -inset-x-2 rounded-md bg-accent-soft/55 opacity-0 transition-opacity duration-pop ease-out data-shown:opacity-100"
  />
);

/**
 * A saved range in the margin: a slim bracket from its first line's number to its last, in lane 1
 * beside the numbers or lane 2 outside them. Its hit strip fills the gap between the word-note mark and
 * the line chip, so it never covers either.
 */
const Bracket = ({
  note,
  lane,
  style,
  active,
  faded,
  handlers,
  target,
}: {
  note: Note;
  lane: 1 | 2;
  style: CSSProperties;
  active: boolean;
  faded: boolean;
  handlers: NoteMarkHandlers;
  target: () => NoteMarkTarget;
}) => (
  <button
    type="button"
    data-margin
    data-range-bracket={note.id}
    data-note-ids={note.id}
    data-lane={lane}
    data-active={active ? "" : undefined}
    aria-label={`${linesLabel({ part: "matn", line: note.span.start.line, to: note.span.end.line })} note`}
    style={style}
    onMouseDown={(e) => e.stopPropagation()}
    onMouseEnter={() => (handlers.onPeek ?? handlers.onHover)(target())}
    onMouseLeave={() => (handlers.onPeek ?? handlers.onHover)(null)}
    onClick={() => handlers.onOpen(target())}
    className={cx(
      "group/bracket range-draw absolute hidden w-2 cursor-pointer outline-none transition-opacity duration-pop ease-out focus-visible:opacity-100 @3xl:block",
      lane === 1 ? "-left-13" : "-left-15",
      faded && "opacity-35",
    )}
  >
    <span
      className={cx(
        "absolute inset-y-0 w-1.25 rounded-l-sm border-2 border-r-0 transition-colors duration-press ease-out group-hover/bracket:border-accent group-focus-visible/bracket:border-accent",
        lane === 1 ? "left-0.5" : "left-0.75",
        active ? "border-accent" : "border-ink-3/45",
      )}
    />
  </button>
);

const CountBadge = ({ ids, className, style, handlers, target }: { ids: string[]; className: string; style: CSSProperties; handlers: NoteMarkHandlers; target: () => NoteMarkTarget }) => (
  <button
    type="button"
    data-margin
    data-range-count={ids.length}
    data-note-ids={ids.join(" ")}
    aria-label={`${ids.length} range notes`}
    style={style}
    onMouseDown={(e) => e.stopPropagation()}
    onMouseEnter={() => (handlers.onPeek ?? handlers.onHover)(target())}
    onMouseLeave={() => (handlers.onPeek ?? handlers.onHover)(null)}
    onClick={() => handlers.onOpen(target())}
    className={cx(
      "absolute flex size-4.5 items-center justify-center rounded-full border border-line bg-surface-2 font-sans text-overline font-semibold tabular-nums text-ink-2 outline-none transition-[background-color,scale] duration-press ease-out hover:bg-accent-soft focus-visible:ring-2 focus-visible:ring-accent active:scale-94 motion-reduce:transition-colors",
      className,
    )}
  >
    {ids.length}
  </button>
);

export const LineRangeLayer = ({
  root,
  clusters,
  notes,
  tinted,
  draft,
  handlers,
  measureKey,
}: {
  root: RefObject<HTMLElement | null>;
  clusters: RangeCluster[];
  notes: ReadonlyMap<string, Note>;
  tinted: ReadonlySet<string>;
  draft: RangeDraft | null;
  handlers: NoteMarkHandlers;
  /** Changes when the lines may have moved. */
  measureKey: string;
}) => {
  const boxes = useLineBoxes({ root, measureKey: clusters.length === 0 && !draft ? "" : measureKey });
  const targetOf = (ranges: LineRange[]) => (): NoteMarkTarget => {
    const picked = ranges.flatMap((r) => notes.get(r.id) ?? []);
    const el = root.current;
    const from = Math.min(...ranges.map((r) => r.from));
    const to = Math.max(...ranges.map((r) => r.to));
    return { notes: picked, anchor: el ? rangeRect({ root: el, from, to }) : new DOMRect() };
  };
  const anyActive = clusters.some((c) => rangesOf(c).some((r) => tinted.has(r.id)));
  const draftSpan = draft && spanStyle({ boxes, from: draft.from, to: draft.to, inset: BRACKET_INSET });
  const draftWash = draft && draft.kind !== "preview" && washStyle({ boxes, from: draft.from, to: draft.to });
  const end = draft && boxes.get(draft.start === draft.from ? draft.to : draft.from);

  if (clusters.length === 0 && !draft) return null;
  return (
    <div data-range-layer className="contents">
      {clusters.flatMap((cluster) => {
        const ranges = rangesOf(cluster);
        const washes = ranges.flatMap((r) => {
          const style = washStyle({ boxes, ...r });
          return style ? [<Wash key={`wash-${r.id}`} range={r.id} style={style} shown={tinted.has(r.id)} />] : [];
        });
        const railStyle = spanStyle({ boxes, from: cluster.from, to: cluster.to });
        const first = boxes.get(cluster.from);
        const clusterActive = ranges.some((r) => tinted.has(r.id));
        const narrow = railStyle && (
          <span
            key={`rail-${cluster.from}`}
            data-margin
            data-range-rail={ranges.map((r) => r.id).join(" ")}
            data-note-ids={ranges.map((r) => r.id).join(" ")}
            data-active={clusterActive ? "" : undefined}
            style={railStyle}
            onMouseDown={(e) => e.stopPropagation()}
            onMouseEnter={() => (handlers.onPeek ?? handlers.onHover)(targetOf(ranges)())}
            onMouseLeave={() => (handlers.onPeek ?? handlers.onHover)(null)}
            onClick={() => handlers.onOpen(targetOf(ranges)())}
            className="range-draw absolute -left-6.5 w-6 cursor-pointer rounded-md bg-accent-soft/70 transition-colors duration-press ease-out hover:bg-accent-soft data-active:bg-accent-soft @3xl:hidden"
          />
        );
        const narrowBadge = ranges.length > 1 && first && (
          <CountBadge key={`count-narrow-${cluster.from}`} ids={ranges.map((r) => r.id)} className="z-10 -left-5.5 @3xl:hidden" style={{ top: first.top - 9 }} handlers={handlers} target={targetOf(ranges)} />
        );
        if (cluster.kind === "merged") {
          const rowMiddle = first ? first.top + (first.numberBottom - first.top) / 2 : 0;
          const last = boxes.get(cluster.to);
          const wide = first && last && (
            <span key={`merged-${cluster.from}`} className="contents">
              <CountBadge ids={ranges.map((r) => r.id)} className="-left-15.75 hidden @3xl:flex" style={{ top: rowMiddle - 9 }} handlers={handlers} target={targetOf(ranges)} />
              <button
                type="button"
                data-margin
                data-range-merged={ranges.map((r) => r.id).join(" ")}
                data-note-ids={ranges.map((r) => r.id).join(" ")}
                data-active={clusterActive ? "" : undefined}
                aria-label={`${ranges.length} range notes`}
                style={{ top: rowMiddle + 12, height: last.numberBottom - BRACKET_INSET - rowMiddle - 12 }}
                onMouseDown={(e) => e.stopPropagation()}
                onMouseEnter={() => (handlers.onPeek ?? handlers.onHover)(targetOf(ranges)())}
                onMouseLeave={() => (handlers.onPeek ?? handlers.onHover)(null)}
                onClick={() => handlers.onOpen(targetOf(ranges)())}
                className="group/merged absolute -left-15 hidden w-2 cursor-pointer outline-none @3xl:block"
              >
                <span
                  className={cx(
                    "absolute inset-y-0 left-1 w-1 rounded-full transition-colors duration-press ease-out group-hover/merged:bg-accent/45 group-focus-visible/merged:bg-accent",
                    clusterActive ? "bg-accent" : "bg-ink-3/40",
                  )}
                />
              </button>
            </span>
          );
          return [...washes, narrow, narrowBadge, wide];
        }
        const brackets = cluster.ranges.flatMap(({ range, lane }) => {
          const note = notes.get(range.id);
          const style = spanStyle({ boxes, ...range, inset: BRACKET_INSET });
          if (!note || !style) return [];
          const active = tinted.has(range.id);
          return [<Bracket key={range.id} note={note} lane={lane} style={style} active={active} faded={anyActive && !active} handlers={handlers} target={targetOf([range])} />];
        });
        return [...washes, narrow, narrowBadge, ...brackets];
      })}
      {draft && draftWash && <span aria-hidden data-range-draft-wash style={draftWash} className="range-fade pointer-events-none absolute -inset-x-2 rounded-md bg-accent-soft/55 transition-[top,height] duration-pop ease-out motion-reduce:transition-none" />}
      {draft && draftSpan && (
        <span
          aria-hidden
          data-range-draft={draft.kind}
          style={draftSpan}
          className={cx(
            "pointer-events-none absolute -left-12.5 hidden w-1.25 rounded-l-sm border-2 border-r-0 border-accent transition-[top,height] duration-pop ease-out motion-reduce:transition-none @3xl:block",
            draft.kind === "preview" ? "range-fade opacity-45" : cx("range-draw", draft.start === draft.to && draft.from !== draft.to && "range-draw-up"),
          )}
        />
      )}
      {draft?.kind === "picking" && draft.from !== draft.to && end && (
        <span
          data-range-label
          style={{ top: end.numberBottom + 8 }}
          className="range-fade pointer-events-none absolute -left-5.5 z-10 -translate-x-1/2 whitespace-nowrap rounded-md bg-foreground px-2 py-1 font-sans text-xs text-background transition-[top] duration-press ease-out @max-3xl:-left-3"
        >
          {linesLabel({ part: "matn", line: draft.from, to: draft.to })}
        </span>
      )}
    </div>
  );
};

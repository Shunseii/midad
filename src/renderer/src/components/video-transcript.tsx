import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import type { PageAnnotations } from "../../../shared/annotations";
import type { StoredPage } from "../../../shared/library";
import { useAnnotations, usePage } from "../lib/midad";
import { useVirtualSegments, type VirtualSegments } from "../lib/virtual-segments";
import { Skeleton } from "./ui";

const NO_ANNOTATIONS: PageAnnotations = { highlights: [], notes: [], pageNote: null, harakat: [] };

/** One segment of the transcript, with its own page and annotations, drawn by the reader's PageView. */
const SegmentPage = ({
  bookId,
  position,
  render,
}: {
  bookId: string;
  position: number;
  render: (input: { stored: StoredPage; annotations: PageAnnotations }) => ReactNode;
}) => {
  const page = usePage({ bookId, position });
  const annotations = useAnnotations({ bookId, position });
  const stored = page.data?.position === position ? page.data : null;
  if (!stored)
    return (
      <div className="mx-auto flex w-full max-w-160 flex-col gap-3 pt-5">
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-2/3" />
      </div>
    );
  return render({ stored, annotations: annotations.data ?? NO_ANNOTATIONS });
};

/**
 * A video's transcript as one vertical column: every segment in order, each drawn by the same
 * PageView a book's page uses, with only those near the view rendered. Each segment's wrapper
 * carries data-segment (its position), which the reader scopes its selection, menus and keys to.
 */
export const VideoTranscript = ({
  bookId,
  count,
  initial,
  scroller,
  api,
  onRange,
  render,
}: {
  bookId: string;
  count: number;
  /** The segment to open at. */
  initial: number;
  scroller: RefObject<HTMLElement | null>;
  api: RefObject<VirtualSegments | null>;
  /** Called when the rendered segments change. */
  onRange: (range: { first: number; last: number }) => void;
  render: (input: { position: number; stored: StoredPage; annotations: PageAnnotations }) => ReactNode;
}) => {
  const list = useRef<HTMLDivElement>(null);
  const virtual = useVirtualSegments({ scroller, list, count, resetKey: bookId });
  api.current = virtual;

  const opened = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (opened.current === bookId || count === 0) return;
    opened.current = bookId;
    virtual.scrollToIndex({ index: Math.min(Math.max(initial, 1), count) - 1 });
  });

  const report = useRef(onRange);
  report.current = onRange;
  useEffect(() => report.current({ first: virtual.first + 1, last: virtual.last + 1 }), [virtual.first, virtual.last]);

  const items: ReactNode[] = [];
  for (let i = virtual.first; i <= virtual.last; i++) {
    const position = i + 1;
    items.push(
      <div key={position} data-index={i} data-segment={position} ref={virtual.measure}>
        <SegmentPage bookId={bookId} position={position} render={(input) => render({ position, ...input })} />
      </div>,
    );
  }
  return (
    <div ref={list} data-transcript style={{ paddingTop: virtual.before, paddingBottom: virtual.after }}>
      {items}
    </div>
  );
};

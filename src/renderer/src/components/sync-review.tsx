import { ArrowRight, Check, CircleCheck, RefreshCw, Sparkles, TriangleAlert, X } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { type Highlight, lineRefOf, linesLabel, type Note, type NoteTarget, type PageAnnotations, type PageNote, spanContains } from "../../../shared/annotations";
import { flaggedAnnotations, syncFixQuestion } from "../../../shared/ask";
import type { LibraryBook, StoredPage } from "../../../shared/library";
import { parsePage } from "../../../shared/page";
import { annotationsAfter, changedWords } from "../../../shared/page-diff";
import { pageWords } from "../../../shared/realign";
import { NOTE_PEEK_DELAY_MS, useGlossMode, useHighlightStyle, useNoteIcons, useNoteOpen, useNotePeekDelay } from "../lib/appearance";
import { plural } from "../lib/format";
import { midad, useAnnotationActions, useAnnotations, useSyncBook } from "../lib/midad";
import { usePref } from "../lib/prefs";
import { endReview, type Review, type ReviewPage, updatePage, updateReview, useReview } from "../lib/sync-review";
import type { ReaderState } from "../routes/reader";
import { NoteEditor, NoteLayer, NotePeek, NoteRowPeek, SelectionToolbar } from "./annotation-popovers";
import { noteWhere, spanLabel } from "./annotations-panel";
import { type Display, type NoteMarkTarget, PageView, type WordMark } from "./page-view";
import { Button, cx, IconButton, Skeleton, WithTooltip } from "./ui";
import { Dialog as DialogRoot, DialogContent, DialogTitle } from "./ui/dialog";

const pageLabel = (p: { number: number | null; position: number }) => `Page ${p.number ?? p.position}`;

const REMOVED: WordMark = { kind: "removed", className: "text-danger line-through decoration-danger/60" };
const ADDED = "bg-ok-soft text-ok rounded-sm transition-colors delay-120 duration-sweep ease-out starting:bg-transparent motion-reduce:transition-none";
const FLAGGED = "rounded-sm outline-2 outline-offset-2 outline-warn outline-dashed";

const NO_TINTS: ReadonlySet<string> = new Set();
const NO_OP = () => {};

/** The words an annotation flagged (text changed) sits on, to outline on the After side. */
const flaggedWords = ({ page, annotations }: { page: StoredPage["page"]; annotations: PageAnnotations }) => {
  const words = new Set<string>();
  const spans = [...annotations.highlights, ...annotations.notes].filter((a) => a.stale).map((a) => a.span);
  for (const { at } of pageWords(page)) {
    if (spans.some((span) => spanContains({ span, part: at.part, ref: at }))) words.add(`${at.part}:${at.line}:${at.word}`);
  }
  for (const h of annotations.harakat) if (h.stale) words.add(`${h.part}:${h.line}:${h.word}`);
  return words;
};

/** Before the page is overwritten, the old text's annotations are the stored ones; after, the ones kept then, as since edited or deleted. */
const stillThere = ({ before, now }: { before: PageAnnotations; now: PageAnnotations | undefined }): PageAnnotations => {
  if (!now) return before;
  const notes = new Map([...now.notes, ...(now.pageNote ? [now.pageNote] : [])].map((n) => [n.id, n]));
  const highlights = new Map(now.highlights.map((h) => [h.id, h]));
  const pageNote = before.pageNote && notes.get(before.pageNote.id);
  return {
    ...before,
    highlights: before.highlights.flatMap((h) => {
      const current = highlights.get(h.id);
      return current ? [{ ...h, color: current.color }] : [];
    }),
    notes: before.notes.flatMap((n) => {
      const current = notes.get(n.id);
      return current ? [{ ...n, body: current.body, updatedAt: current.updatedAt }] : [];
    }),
    pageNote: pageNote ? { ...(before.pageNote as Note), body: pageNote.body, updatedAt: pageNote.updatedAt } : null,
  };
};

const sameFlags = (a: ReviewPage["flagged"], b: ReviewPage["flagged"]) => a?.map((f) => f.id).join() === b?.map((f) => f.id).join();

const STATUS = {
  differs: { icon: null, label: "Differs", tone: "text-ink-3" },
  checking: { icon: null, label: "Checking…", tone: "text-ink-3" },
  flagged: { icon: TriangleAlert, label: "", tone: "text-warn" },
  clean: { icon: CircleCheck, label: "Nothing flagged", tone: "text-ok" },
  resolved: { icon: Check, label: "Resolved", tone: "text-ok" },
} as const;

const statusOf = (p: ReviewPage): keyof typeof STATUS => {
  if (p.resolved) return "resolved";
  if (p.outcome !== "overwritten") return "differs";
  if (p.flagged === null) return "checking";
  return p.flagged.length > 0 ? "flagged" : "clean";
};

const PageRow = ({ page, selected, onSelect }: { page: ReviewPage; selected: boolean; onSelect: () => void }) => {
  const status = statusOf(page);
  const { icon: Icon, label, tone } = STATUS[status];
  return (
    <li>
      <button
        type="button"
        data-review-row={page.fileId}
        data-status={status}
        aria-current={selected || undefined}
        tabIndex={selected ? 0 : -1}
        onClick={onSelect}
        className={cx(
          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors duration-press ease-out outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent",
          selected && "bg-accent-soft font-medium hover:bg-accent-soft",
        )}
      >
        <span className="flex-1">{pageLabel(page)}</span>
        <span key={status} className={cx("flex items-center gap-1 text-xs font-normal transition-[opacity,translate] duration-pop ease-out starting:translate-y-1 starting:opacity-0 motion-reduce:transition-none", tone)}>
          {Icon ? (
            <Icon aria-hidden className="size-3.5 transition-[scale,opacity] duration-pop ease-out starting:scale-60 starting:opacity-0 motion-reduce:transition-none" />
          ) : (
            <span aria-hidden className="mx-1 size-1.5 rounded-full bg-current" />
          )}
          {status === "flagged" ? `${page.flagged?.length ?? 0} flagged` : label}
        </span>
      </button>
    </li>
  );
};

/** The bar under the pages: what's become of this page, and what the reader can do next. */
const ActionBar = ({ state, actions, stateKey }: { state: ReactNode; actions: ReactNode; stateKey: string }) => (
  <div className="flex items-center gap-4 border-t border-line bg-surface px-5 py-3">
    <div key={`${stateKey}-state`} className="flex flex-1 items-center gap-2 text-sm transition-[opacity,translate] duration-pop ease-out starting:translate-y-1 starting:opacity-0 motion-reduce:transition-none">
      {state}
    </div>
    <div key={`${stateKey}-actions`} className="flex gap-2 transition-[opacity,translate] duration-pop ease-out starting:translate-y-1 starting:opacity-0 motion-reduce:transition-none">
      {actions}
    </div>
  </div>
);

/** A note open on the After side: peeked on hover, being edited, or the list of a margin mark's notes. */
interface OpenNote {
  mode: "peek" | "edit" | "row";
  note: Note | PageNote | null;
  /** Where a new note goes. */
  target: NoteTarget;
  label: string;
  rect: DOMRect;
  row?: Note[];
}

const noteLabel = (note: Note) => noteWhere(note).toLowerCase();

/** The notes and highlights on the After side, opened and edited with the reader's own popovers and calls. */
const useAfterSide = ({ bookId, position, annotations, canAdd }: { bookId: string; position: number; annotations: PageAnnotations | undefined; canAdd: boolean }) => {
  const actions = useAnnotationActions({ bookId, position });
  const [noteOpen] = useNoteOpen();
  const [peekDelay] = useNotePeekDelay();
  const [open, setOpen] = useState<OpenNote | null>(null);
  const [toolbar, setToolbar] = useState<{ highlight: Highlight; rect: DOMRect } | null>(null);
  const [tint, setTint] = useState<string[]>([]);
  const shown = useRef<OpenNote | null>(null);
  if (open) shown.current = open;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pointerInside = useRef(false);
  const surface = useRef<HTMLDivElement>(null);

  const later = (run: () => void, ms: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(run, ms);
  };
  const closePeek = () => later(() => !pointerInside.current && setOpen((o) => (o?.mode === "edit" ? o : null)), 200);
  const editNote = ({ note, rect }: { note: Note; rect: DOMRect }) => {
    clearTimeout(timer.current);
    setToolbar(null);
    setOpen({ mode: "edit", note, target: note.kind === "line" ? { line: lineRefOf(note.span) } : { span: note.span }, label: noteLabel(note), rect });
  };

  const tinted = useMemo(() => {
    const ids = new Set(tint);
    if (open?.note) ids.add(open.note.id);
    for (const n of open?.mode === "row" ? (open.row ?? []) : []) ids.add(n.id);
    return ids;
  }, [tint, open]);

  const find = (selector: string) => surface.current?.querySelector<HTMLElement>(selector)?.getBoundingClientRect();

  const page = {
    tinted,
    onWordHover: (target: { element: HTMLElement }, note: Note | null) => {
      if (noteOpen === "click" || open?.mode === "edit" || toolbar) return;
      if (!note) return closePeek();
      if (open?.note?.id === note.id) return clearTimeout(timer.current);
      const rect = target.element.getBoundingClientRect();
      later(() => setOpen({ mode: "peek", note, target: { span: note.span }, label: noteLabel(note), rect }), open ? 0 : NOTE_PEEK_DELAY_MS[peekDelay]);
    },
    onWordClick: ({ target, highlight, note }: { target: { element: HTMLElement }; highlight: Highlight | null; note: Note | null }) => {
      if (!window.getSelection()?.isCollapsed) return;
      const rect = target.element.getBoundingClientRect();
      if (note) return editNote({ note, rect });
      if (highlight) {
        setOpen(null);
        setToolbar({ highlight, rect });
      }
    },
    noteMarkHandlers: {
      onHover: (target: NoteMarkTarget | null) => setTint(target ? target.notes.map((n) => n.id) : []),
      onOpen: (target: NoteMarkTarget) => {
        const [first] = target.notes;
        if (target.notes.length === 1 && first) return editNote({ note: first, rect: target.anchor });
        setOpen({ mode: "row", note: null, target: { page: true }, label: "", rect: target.anchor, row: target.notes });
      },
    },
    onAddLineNote: canAdd
      ? ({ line, to }: { line: number; to?: number }) => {
          const rect = find(`[data-line-block="matn-${to ?? line}"]`);
          const lines = { part: "matn" as const, line, ...(to ? { to } : {}) };
          if (rect) setOpen({ mode: "edit", note: null, target: { line: lines }, label: linesLabel(lines).toLowerCase(), rect });
        }
      : undefined,
    onPageNote: () => {
      const rect = find("[data-page-number]");
      if (!rect) return;
      const note = annotations?.pageNote ?? null;
      setOpen({ mode: "edit", note, target: { page: true }, label: "page", rect });
    },
  };

  const layer = shown.current && (
    <NoteLayer
      rect={shown.current.rect}
      open={open !== null}
      onClose={() => setOpen(null)}
      onPointerInside={(inside) => {
        pointerInside.current = inside;
        if (inside) clearTimeout(timer.current);
        else if (open?.mode !== "edit") closePeek();
      }}
    >
      {(() => {
        const current = shown.current;
        if (current.mode === "row" && current.row)
          return <NoteRowPeek notes={current.row} onTint={(id) => setTint(id ? [id] : [])} onEdit={(note) => editNote({ note, rect: current.rect })} />;
        const peeked = current.note && "span" in current.note ? current.note : null;
        if (current.mode === "peek" && peeked) return <NotePeek key={peeked.id} note={peeked} lineLabel={current.label} onEdit={() => editNote({ note: peeked, rect: current.rect })} />;
        const id = current.note?.id;
        return (
          <NoteEditor
            key={id ?? `new-${current.label}`}
            note={current.note}
            savedBody={id ? (annotations?.pageNote?.id === id ? annotations.pageNote.body : annotations?.notes.find((n) => n.id === id)?.body) : undefined}
            lineLabel={current.label}
            onCreate={(body) => actions.addNote({ ...current.target, body })}
            onUpdate={actions.updateNote}
            onDelete={actions.deleteNote}
            onClose={() => setOpen(null)}
          />
        );
      })()}
    </NoteLayer>
  );

  const menu = toolbar && (
    <SelectionToolbar
      open
      rect={toolbar.rect}
      mode="highlight"
      onDismiss={() => setToolbar(null)}
      onRemoveHighlight={() => {
        void actions.removeHighlight(toolbar.highlight.id);
        setToolbar(null);
      }}
      onNote={
        canAdd
          ? () => {
              const { span } = toolbar.highlight;
              const existing = annotations?.notes.find((n) => n.kind === "words" && spanContains({ span: n.span, part: span.part, ref: span.start }) && spanContains({ span: n.span, part: span.part, ref: span.end }));
              setToolbar(null);
              setOpen({ mode: "edit", note: existing ?? null, target: { span }, label: spanLabel(span).toLowerCase(), rect: toolbar.rect });
            }
          : undefined
      }
      onAsk={NO_OP}
      onHighlight={NO_OP}
      onCopy={NO_OP}
    />
  );

  return { surface, page, popovers: <>{layer}{menu}</> };
};

export const SyncReview = ({ book, onClose, onDone }: { book: LibraryBook; onClose: () => void; onDone: (message: string) => void }) => {
  const review = useReview(book.bookId);
  return review && review.pages.length > 0 ? <ReviewView book={book} review={review} onClose={onClose} onDone={onDone} /> : null;
};

const ReviewView = ({ book, review, onClose, onDone }: { book: LibraryBook; review: Review; onClose: () => void; onDone: (message: string) => void }) => {
  const { bookId } = book;
  const navigate = useNavigate();
  const sync = useSyncBook();
  const [direction, setDirection] = useState<"forward" | "back">("forward");
  const index = Math.min(review.current, review.pages.length - 1);
  const page = review.pages[index] as ReviewPage;
  const annotations = useAnnotations({ bookId, position: page.position });
  const overwritten = page.outcome === "overwritten";

  const [showHarakat] = usePref({ key: "reader.showHarakat", fallback: true });
  const [showMine] = usePref({ key: "reader.showMine", fallback: true });
  const [hashiyaMarkers] = usePref({ key: "reader.hashiyaMarkers", fallback: true });
  const [glosses] = useGlossMode();
  const [noteIcons] = useNoteIcons();
  const [highlightStyle] = useHighlightStyle();
  const display: Display = { showHarakat, showMine, lineNumbers: true, textScale: 1, target: null, glosses, hashiyaMarkers, noteIcons };

  const sides = useMemo(() => {
    const before = { source: page.before, page: parsePage(page.before) };
    const after = { source: page.after, page: parsePage(page.after) };
    return { before, after, changed: changedWords({ before: before.page, after: after.page }) };
  }, [page.before, page.after]);

  const beforeAnnotations = overwritten && page.annotationsBefore ? stillThere({ before: page.annotationsBefore, now: annotations.data }) : annotations.data;
  const afterAnnotations = useMemo(() => {
    if (overwritten) return annotations.data;
    return annotations.data && annotationsAfter({ before: sides.before, after: sides.after, annotations: annotations.data });
  }, [overwritten, annotations.data, sides]);

  const after = useAfterSide({ bookId, position: page.position, annotations: afterAnnotations, canAdd: overwritten });

  const marks = useMemo(() => {
    const before = new Map([...sides.changed.removed].map((key) => [key, REMOVED]));
    const stale = afterAnnotations ? flaggedWords({ page: sides.after.page, annotations: afterAnnotations }) : new Set<string>();
    const afterMarks = new Map<string, WordMark>();
    for (const key of new Set([...sides.changed.added, ...stale])) {
      const added = sides.changed.added.has(key);
      const flagged = stale.has(key);
      afterMarks.set(key, { kind: [added && "added", flagged && "flagged"].filter(Boolean).join(" "), className: cx(added && ADDED, flagged && FLAGGED) });
    }
    return { before, after: afterMarks };
  }, [sides, afterAnnotations]);

  // Once overwritten, what's flagged follows the page's annotations as they're edited, here or by Ask AI.
  useEffect(() => {
    if (!overwritten || !annotations.data || annotations.isFetching) return;
    const flagged = flaggedAnnotations(annotations.data);
    if (!sameFlags(flagged, page.flagged)) updatePage({ bookId, fileId: page.fileId, change: { flagged } });
  }, [overwritten, annotations.data, annotations.isFetching, bookId, page.fileId, page.flagged]);

  const list = useRef<HTMLUListElement>(null);
  const go = (next: number) => {
    if (next < 0 || next >= review.pages.length || next === index) return;
    setDirection(next > index ? "forward" : "back");
    updateReview({ bookId, change: (r) => ({ ...r, current: next }) });
  };
  const onListKey = (e: KeyboardEvent) => {
    const step = { ArrowDown: 1, PageDown: 1, ArrowUp: -1, PageUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = Math.max(0, Math.min(review.pages.length - 1, index + step));
    go(next);
    list.current?.querySelectorAll<HTMLElement>("[data-review-row]")[next]?.focus();
  };
  const nextUnresolved = () => {
    const order = [...review.pages.keys()].map((k) => (index + 1 + k) % review.pages.length);
    return order.find((k) => !review.pages[k]?.resolved) ?? index + 1;
  };

  const set = (change: Partial<ReviewPage>) => updatePage({ bookId, fileId: page.fileId, change });

  /** Takes the corpus text for this page, keeping the old text's annotations to draw on the Before side. */
  const overwrite = async () => {
    const before = annotations.data ?? null;
    await sync.mutateAsync({ bookId, mode: "overwrite", fileIds: [page.fileId] });
    updatePage({ bookId, fileId: page.fileId, change: { outcome: "overwritten", annotationsBefore: before, flagged: null } });
    const flagged = flaggedAnnotations(await midad["annotations.list"]({ bookId, position: page.position }));
    updatePage({ bookId, fileId: page.fileId, change: { flagged } });
    return flagged;
  };

  const fix = async () => {
    const flagged = overwritten ? flaggedAnnotations(await midad["annotations.list"]({ bookId, position: page.position })) : await overwrite();
    const ask = syncFixQuestion({ kind: book.kind, flagged });
    void navigate(`/read/${bookId}?p=${page.position}`, { state: { ask } satisfies ReaderState, viewTransition: true });
  };

  const done = () => {
    const replaced = review.pages.filter((p) => p.outcome === "overwritten").length;
    endReview(bookId);
    onDone(replaced > 0 ? `Replaced ${plural({ count: replaced, one: "page", many: "pages" })} with the corpus text` : "Kept your copy");
  };

  const resolvedCount = review.pages.filter((p) => p.resolved).length;
  const allResolved = resolvedCount === review.pages.length;
  const status = statusOf(page);

  const fixButton = (
    <WithTooltip label={overwritten ? "Asks AI to put your annotations back on their words" : "Overwrites this page, then asks AI to put your annotations back"}>
      <Button size="sm" icon={Sparkles} disabled={sync.isPending} onClick={() => void fix().catch(() => {})}>
        Fix with AI
      </Button>
    </WithTooltip>
  );
  const resolveButton = (
    <Button size="sm" variant="secondary" icon={Check} onClick={() => set({ resolved: true })}>
      Mark as resolved
    </Button>
  );

  const bar = (() => {
    if (allResolved)
      return (
        <ActionBar
          stateKey="all"
          state={<><CircleCheck aria-hidden className="size-4 text-ok" /> <span className="text-ink-2">All {plural({ count: review.pages.length, one: "page", many: "pages" })} resolved.</span></>}
          actions={<Button size="sm" onClick={done}>Done</Button>}
        />
      );
    if (page.resolved)
      return (
        <ActionBar
          stateKey="resolved"
          state={
            <>
              <CircleCheck aria-hidden className="size-4 text-ok transition-[scale,opacity] duration-pop ease-out starting:scale-60 starting:opacity-0" />
              <span className="text-ink-2">{page.outcome === "kept" ? "Resolved: you kept your copy" : "Resolved"}</span>
              <Button size="sm" variant="ghost" onClick={() => set(page.outcome === "kept" ? { outcome: "pending", resolved: false } : { resolved: false })}>
                Undo
              </Button>
            </>
          }
          actions={<Button size="sm" icon={ArrowRight} onClick={() => go(nextUnresolved())}>Next page</Button>}
        />
      );
    if (status === "differs")
      return (
        <ActionBar
          stateKey="differs"
          state={<span className="text-ink-3">{sync.error ? <span className="text-danger">{sync.error.message}</span> : "Fix with AI overwrites this page, then asks AI to put your annotations back. Edit or delete notes on the After side now; adding one waits until the page is overwritten."}</span>}
          actions={
            <>
              <Button size="sm" variant="secondary" disabled={sync.isPending} onClick={() => set({ outcome: "kept", resolved: true })}>
                Keep my copy
              </Button>
              <Button size="sm" variant="secondary" icon={RefreshCw} disabled={sync.isPending} onClick={() => void overwrite().catch(() => {})}>
                Overwrite page
              </Button>
              {fixButton}
            </>
          }
        />
      );
    if (status === "checking") return <ActionBar stateKey="checking" state={<Skeleton className="h-3 w-48" />} actions={null} />;
    if (status === "flagged")
      return (
        <ActionBar
          stateKey="flagged"
          state={<><TriangleAlert aria-hidden className="size-4 text-warn" /> <span className="text-warn">{plural({ count: page.flagged?.length ?? 0, one: "annotation", many: "annotations" })} flagged: text changed</span></>}
          actions={<>{resolveButton}{fixButton}</>}
        />
      );
    return (
      <ActionBar
        stateKey="clean"
        state={<><CircleCheck aria-hidden className="size-4 text-ok transition-[scale,opacity] duration-pop ease-out starting:scale-60 starting:opacity-0" /> <span className="text-ink-2">Nothing flagged. AI can still check every annotation is on its words.</span></>}
        actions={<>{resolveButton}{fixButton}</>}
      />
    );
  })();

  const stored = (side: "before" | "after"): StoredPage => ({ bookId, position: page.position, number: page.number, fileId: page.fileId, page: sides[side].page, timing: null });

  return (
    <DialogRoot open onOpenChange={(open) => !open && onClose()}>
      <DialogContent showCloseButton={false} data-sync-review className="inset-6 top-6 left-6 h-auto max-h-none w-auto max-w-none translate-x-0 translate-y-0">
        <header className="flex items-center border-b border-line py-3 ps-5 pe-4">
          <div className="flex flex-1 items-baseline gap-2">
            <DialogTitle className="text-base font-semibold">Review changes</DialogTitle>
            <span className="ar text-sm text-ink-3">{book.title}</span>
          </div>
          <span key={index} data-review-indicator className="text-sm tabular-nums transition-opacity duration-pop ease-out starting:opacity-0">
            {pageLabel(page)} · {index + 1} of {review.pages.length}
          </span>
          <div className="flex flex-1 justify-end">
            <IconButton icon={X} label="Close" onClick={onClose} />
          </div>
        </header>
        <div className="flex min-h-0 flex-1">
          <nav aria-label="Changed pages" className="flex w-56 shrink-0 flex-col gap-2 border-r border-line px-3 py-4">
            <h2 className="px-2 text-overline font-semibold tracking-widest text-ink-3 uppercase">Changed pages</h2>
            <ul ref={list} onKeyDown={onListKey} className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto">
              {review.pages.map((p, i) => (
                <PageRow key={p.fileId} page={p} selected={i === index} onSelect={() => go(i)} />
              ))}
            </ul>
            <span data-review-progress className="px-2 text-xs text-ink-3">
              {resolvedCount} of {review.pages.length} resolved
            </span>
          </nav>
          <div className="flex min-w-0 flex-1 flex-col">
            <div
              key={page.fileId}
              data-direction={direction}
              className="flex min-h-0 flex-1 gap-5 overflow-y-auto bg-bg p-5 transition-[opacity,translate] duration-panel ease-sheet starting:translate-x-4 starting:opacity-0 data-[direction=back]:starting:-translate-x-4 motion-reduce:transition-none"
            >
              {(["before", "after"] as const).map((side) => {
                const shown = side === "before" ? beforeAnnotations : afterAnnotations;
                return (
                  <section key={side} data-side={side} className="flex min-w-0 flex-1 flex-col gap-2">
                    <div data-side-heading className="sticky -top-5 z-10 -mt-5 flex items-baseline gap-2 bg-bg pt-5 pb-1">
                      <h3 className="text-sm font-medium">{side === "before" ? "Before" : "After"}</h3>
                      <span className="text-xs text-ink-3">
                        {side === "before"
                          ? `Your copy · ${plural({ count: sides.changed.removed.size, one: "word", many: "words" })} removed`
                          : `Corpus · ${plural({ count: sides.changed.added.size, one: "word", many: "words" })} added`}
                      </span>
                    </div>
                    {shown ? (
                      <div
                        ref={side === "after" ? after.surface : undefined}
                        inert={side === "before"}
                        className="@container flex-1 rounded-xl border border-line bg-surface pt-6 pr-6 pl-10"
                      >
                        <PageView
                          stored={stored(side)}
                          chapter={null}
                          width="narrow"
                          highlightStyle={highlightStyle}
                          annotations={shown}
                          freshHighlight={null}
                          display={display}
                          marker={null}
                          onClearMark={NO_OP}
                          dimNoteMarks={false}
                          wordMarks={side === "before" ? marks.before : marks.after}
                          {...(side === "after"
                            ? after.page
                            : { tinted: NO_TINTS, onWordHover: NO_OP, onWordClick: NO_OP, noteMarkHandlers: { onHover: NO_OP, onOpen: NO_OP }, onPageNote: NO_OP })}
                        />
                      </div>
                    ) : (
                      <div className="flex flex-1 flex-col gap-4 rounded-xl border border-line bg-surface p-6">
                        <Skeleton className="h-3 w-2/5" />
                        <Skeleton className="h-3 w-full" />
                        <Skeleton className="h-3 w-11/12" />
                        <Skeleton className="h-3 w-full" />
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
            {bar}
          </div>
        </div>
        {after.popovers}
      </DialogContent>
    </DialogRoot>
  );
};

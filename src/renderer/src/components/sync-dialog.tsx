import { useQueries } from "@tanstack/react-query";
import { Check, ChevronRight, Download, RefreshCw, Sparkles, TriangleAlert } from "lucide-react";
import { Fragment, useState } from "react";
import { useNavigate } from "react-router";
import { highlightAt, noteAt, type PageAnnotations, type WordRef } from "../../../shared/annotations";
import { type FlaggedAnnotation, flaggedAnnotations, syncFixQuestion } from "../../../shared/ask";
import type { LibraryBook, SyncPreviewWithDiff } from "../../../shared/library";
import type { DiffLine, DiffWord } from "../../../shared/page-diff";
import { plural } from "../lib/format";
import { keys, midad, useSyncBook, useSyncPreview } from "../lib/midad";
import type { ReaderState } from "../routes/reader";
import { MARK_BAND } from "./page-view";
import { Button, cx, Dialog, Skeleton } from "./ui";

type ChangedPage = SyncPreviewWithDiff["changedPages"][number];

/** A page just overwritten, and what it flagged (text changed); null while that's being read. */
interface Overwritten {
  fileId: string;
  label: number;
  position: number;
  flagged: FlaggedAnnotation[] | null;
}

const pageLabel = (p: { number: number | null; position: number }) => p.number ?? p.position;

/** How many words changed: a word replaced by another counts once. */
const changedWords = (diff: DiffLine[]) =>
  diff.reduce((sum, line) => {
    const count = (change: DiffWord["change"]) => line.words.filter((w) => w.change === change).length;
    return sum + Math.max(count("removed"), count("added"));
  }, 0);

const annotationsOn = ({ annotations, word }: { annotations: PageAnnotations | undefined; word: DiffWord }) => {
  if (!annotations || !word.was) return { highlight: null, note: null, harakat: [] };
  const { part, line, word: w } = word.was;
  const ref: WordRef = { line, word: w };
  return {
    highlight: highlightAt({ highlights: annotations.highlights, part, ref }),
    note: noteAt({ notes: annotations.notes, part, ref }),
    harakat: annotations.harakat.filter((h) => h.part === part && h.line === line && h.word === w),
  };
};

/** The reader's annotations that sit on a word the sync removes. */
const touchedBy = ({ diff, annotations }: { diff: DiffLine[]; annotations: PageAnnotations | undefined }) => {
  const ids = new Set<string>();
  for (const word of diff.flatMap((l) => l.words).filter((w) => w.change === "removed")) {
    const { highlight, note, harakat } = annotationsOn({ annotations, word });
    for (const id of [highlight?.id, note?.id, ...harakat.map((h) => h.id)]) if (id) ids.add(id);
  }
  return ids.size;
};

const WORD_CHANGE = {
  same: "",
  removed: "text-danger line-through decoration-danger/60",
  added: "bg-ok-soft text-ok",
} as const;

const DiffWordView = ({ word, annotations, order }: { word: DiffWord; annotations: PageAnnotations | undefined; order: number }) => {
  const { highlight, note, harakat } = annotationsOn({ annotations, word });
  return (
    <span
      data-change={word.change}
      data-highlight={highlight?.id}
      data-note={note?.id}
      data-harakat={harakat.length > 0 ? harakat.map((h) => h.id).join(" ") : undefined}
      style={word.change === "added" ? { transitionDelay: `${order * 40}ms` } : undefined}
      className={cx(
        "rounded-sm px-0.5 transition-colors duration-sweep ease-out starting:bg-transparent motion-reduce:transition-none",
        WORD_CHANGE[word.change],
        highlight && MARK_BAND[highlight.color],
        note && "border-b-2 border-dotted border-accent",
        harakat.length > 0 && word.change === "same" && "text-ink-added",
      )}
    >
      {word.text}
    </span>
  );
};

const PageDiff = ({ diff, annotations }: { diff: DiffLine[]; annotations: PageAnnotations | undefined }) => {
  let changes = 0;
  const order = (word: DiffWord) => (word.change === "same" ? 0 : (changes += 1));
  return (
    <div
      data-diff
      className="ms-6 flex flex-col gap-2 rounded-lg bg-bg p-3 transition-[opacity,translate] duration-pop ease-out starting:-translate-y-1 starting:opacity-0 motion-reduce:transition-none"
    >
      {diff.map((line, i) => {
        const previous = diff[i - 1];
        const skipped = previous && (previous.part !== line.part || line.line === null || previous.line === null || line.line - previous.line > 1);
        return (
          <Fragment key={i}>
            {skipped && (
              <span aria-hidden className="text-center text-xs text-ink-3">
                ⋯
              </span>
            )}
            <p dir="rtl" className="ar flex flex-wrap gap-1 text-ar-small">
              {line.words.map((word, j) => (
                <DiffWordView key={j} word={word} annotations={annotations} order={order(word)} />
              ))}
            </p>
          </Fragment>
        );
      })}
      <div className="flex flex-wrap gap-3 border-t border-line pt-2 text-xs text-ink-3">
        <span className="flex items-center gap-1">
          <span aria-hidden className="h-1.5 w-4 border-b-2 border-danger" /> Removed
        </span>
        <span className="flex items-center gap-1">
          <span aria-hidden className="h-2.5 w-4 rounded-sm bg-ok-soft" /> Added
        </span>
        <span className="flex items-center gap-1">
          <span aria-hidden className="h-2.5 w-4 rounded-sm bg-mark-1" /> Your highlight
        </span>
        <span className="flex items-center gap-1">
          <span aria-hidden className="h-1.5 w-4 border-b-2 border-dotted border-accent" /> Your note
        </span>
      </div>
    </div>
  );
};

const ChangedPageRow = ({
  page,
  annotations,
  selected,
  open,
  onToggleSelected,
  onToggleOpen,
}: {
  page: ChangedPage;
  annotations: PageAnnotations | undefined;
  selected: boolean;
  open: boolean;
  onToggleSelected: () => void;
  onToggleOpen: () => void;
}) => {
  const words = changedWords(page.diff);
  const touches = touchedBy({ diff: page.diff, annotations });
  return (
    <li data-changed-page={page.fileId} className="flex flex-col gap-2">
      <div className="flex items-center gap-2 rounded-md px-1 py-1 text-sm hover:bg-surface-2">
        <label className="flex flex-1 items-center gap-2">
          <input type="checkbox" className="accent-accent" checked={selected} onChange={onToggleSelected} />
          Page {pageLabel(page)}
          <span className="text-xs text-ink-3">{words > 0 ? `${plural({ count: words, one: "word", many: "words" })} changed` : "Layout changed"}</span>
        </label>
        {touches > 0 && <span className="text-xs text-warn">Touches {plural({ count: touches, one: "annotation", many: "annotations" })}</span>}
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${open ? "Hide" : "Show"} the changes on page ${pageLabel(page)}`}
          onClick={onToggleOpen}
          disabled={page.diff.length === 0}
          className="rounded-md p-1 text-ink-3 transition-[background-color,scale] duration-press ease-out outline-none hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent active:scale-95 disabled:opacity-45"
        >
          <ChevronRight aria-hidden className={cx("size-3.5 transition-[rotate] duration-pop ease-out", open && "rotate-90")} />
        </button>
      </div>
      {open && <PageDiff diff={page.diff} annotations={annotations} />}
    </li>
  );
};

const OverwrittenRow = ({ page, order, onFix }: { page: Overwritten; order: number; onFix: () => void }) => {
  const flagged = page.flagged;
  return (
    <li
      data-overwritten-page={page.fileId}
      style={{ transitionDelay: `${order * 40}ms` }}
      className="flex min-h-9 items-center gap-2 px-1 py-1.5 transition-[opacity,translate] duration-panel ease-out starting:translate-y-1.5 starting:opacity-0 motion-reduce:transition-none"
    >
      <span className="w-16 text-sm">Page {page.label}</span>
      {flagged === null ? (
        <Skeleton className="h-3 w-40" />
      ) : flagged.length > 0 ? (
        <>
          <TriangleAlert aria-hidden className="size-3.5 shrink-0 text-warn" />
          <span className="flex-1 text-xs text-warn">{plural({ count: flagged.length, one: "annotation", many: "annotations" })} flagged Text changed</span>
          <Button size="sm" variant="secondary" icon={Sparkles} onClick={onFix}>
            Fix with Ask AI
          </Button>
        </>
      ) : (
        <>
          <Check aria-hidden className="size-3.5 shrink-0 text-ok transition-[scale,opacity] delay-120 duration-pop ease-out starting:scale-60 starting:opacity-0 motion-reduce:transition-none" />
          <span className="flex-1 text-xs text-ink-3">Nothing to fix</span>
        </>
      )}
    </li>
  );
};

export const SyncDialog = ({
  book,
  onClose,
  onSynced,
}: {
  book: LibraryBook;
  onClose: () => void;
  onSynced: (message: string) => void;
}) => {
  const preview = useSyncPreview({ bookId: book.bookId, enabled: true });
  const sync = useSyncBook();
  const navigate = useNavigate();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [opened, setOpened] = useState<Set<string> | null>(null);
  const [overwritten, setOverwritten] = useState<Overwritten[] | null>(null);

  const data = preview.data;
  const changed = data?.changedPages ?? [];
  const pageAnnotations = useQueries({
    queries: changed.map((p) => ({ queryKey: keys.annotations(book.bookId, p.position), queryFn: () => midad["annotations.list"]({ bookId: book.bookId, position: p.position }) })),
  });
  // The first changed page opens by itself, so the diff is there to see.
  const open = opened ?? new Set(changed.slice(0, 1).map((p) => p.fileId));

  const toggleIn = (set: Set<string>, fileId: string) => {
    const next = new Set(set);
    if (next.has(fileId)) next.delete(fileId);
    else next.add(fileId);
    return next;
  };

  const toggleAll = (fileIds: string[]) =>
    setSelected((prev) => (fileIds.every((id) => prev.has(id)) ? new Set() : new Set(fileIds)));

  const pullNew = () =>
    sync.mutate(
      { bookId: book.bookId, mode: "new" },
      { onSuccess: (r) => onSynced(`Added ${plural({ count: r.added, one: "page", many: "pages" })}`) },
    );

  const overwrite = () => {
    const pages = changed.filter((p) => selected.has(p.fileId));
    sync.mutate(
      { bookId: book.bookId, mode: "overwrite", fileIds: pages.map((p) => p.fileId) },
      {
        onSuccess: () => {
          setOverwritten(pages.map((p) => ({ fileId: p.fileId, label: pageLabel(p), position: p.position, flagged: null })));
          for (const p of pages) {
            void midad["annotations.list"]({ bookId: book.bookId, position: p.position }).then((annotations) =>
              setOverwritten((rows) => rows?.map((row) => (row.fileId === p.fileId ? { ...row, flagged: flaggedAnnotations(annotations) } : row)) ?? null),
            );
          }
        },
      },
    );
  };

  const fix = (page: Overwritten) => {
    if (!page.flagged) return;
    const ask = syncFixQuestion({ kind: book.kind, flagged: page.flagged });
    void navigate(`/read/${book.bookId}?p=${page.position}`, { state: { ask } satisfies ReaderState, viewTransition: true });
  };

  if (overwritten) {
    const anyFlagged = overwritten.some((p) => p.flagged && p.flagged.length > 0);
    return (
      <Dialog
        title="Sync with corpus"
        description={`${book.title}. Your copy only changes when you choose to pull or overwrite.`}
        onClose={() => onSynced(`Replaced ${plural({ count: overwritten.length, one: "page", many: "pages" })} with the corpus text`)}
        footer={
          <Button onClick={() => onSynced(`Replaced ${plural({ count: overwritten.length, one: "page", many: "pages" })} with the corpus text`)}>Done</Button>
        }
      >
        <section className="flex flex-col gap-3 rounded-xl border border-line p-4">
          <div className="flex flex-col gap-0.5">
            <span className="text-sm font-medium">Overwrote {plural({ count: overwritten.length, one: "page", many: "pages" })}</span>
            <span className="text-xs text-ink-3">
              {anyFlagged || overwritten.some((p) => p.flagged === null)
                ? "Annotations on words that changed are flagged Text changed. Ask AI reads the page from before the sync and moves them back."
                : "Every annotation on these pages is still on its words."}
            </span>
          </div>
          <ul className="flex flex-col">
            {overwritten.map((p, i) => (
              <OverwrittenRow key={p.fileId} page={p} order={i} onFix={() => fix(p)} />
            ))}
          </ul>
        </section>
      </Dialog>
    );
  }

  const upToDate = data && data.newPages.length === 0 && changed.length === 0;

  return (
    <Dialog
      title="Sync with corpus"
      description={`${book.title}. Your copy only changes when you choose to pull or overwrite.`}
      onClose={onClose}
    >
      <div className="flex flex-col gap-5">
        {preview.isPending && (
          <div className="flex flex-col gap-3 rounded-xl border border-line p-4">
            <Skeleton className="h-3 w-44" />
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        )}
        {preview.error && (
          <div className="flex items-center gap-3 rounded-xl bg-danger-soft p-4 text-sm text-danger">
            <span className="flex-1">Couldn't reach the corpus: {preview.error.message}</span>
            <Button size="sm" onClick={() => void preview.refetch()}>
              Retry
            </Button>
          </div>
        )}
        {sync.error && <p className="text-sm text-danger">{sync.error.message}</p>}

        {upToDate && (
          <p className="rounded-xl bg-surface-2 p-4 text-sm text-ink-2">
            Your copy matches the corpus.
            {data.pending > 0 && ` ${plural({ count: data.pending, one: "page is", many: "pages are" })} still being transcribed.`}
          </p>
        )}

        {data && data.newPages.length > 0 && (
          <section className="flex items-center gap-4 rounded-xl border border-line p-4">
            <div className="flex flex-1 flex-col gap-0.5">
              <span className="text-sm font-medium">{plural({ count: data.newPages.length, one: "new page", many: "new pages" })}</span>
              <span className="text-xs text-ink-3">Added in page order. Existing pages stay as they are.</span>
            </div>
            <Button size="sm" icon={Download} disabled={sync.isPending} onClick={pullNew}>
              Pull new pages
            </Button>
          </section>
        )}

        {changed.length > 0 && (
          <section className="flex flex-col gap-3 rounded-xl border border-line p-4">
            <div className="flex items-start gap-3">
              <div className="flex flex-1 flex-col gap-0.5">
                <span className="text-sm font-medium">
                  {plural({ count: changed.length, one: "page differs", many: "pages differ" })} from the corpus
                </span>
                <span className="text-xs text-ink-3">
                  Overwriting replaces your copy of the page with the corpus text. Open a page to see what changed and which of your annotations sit on it.
                </span>
              </div>
              {changed.length > 1 && (
                <Button size="sm" variant="ghost" className="text-accent hover:bg-accent-soft" onClick={() => toggleAll(changed.map((p) => p.fileId))}>
                  {changed.every((p) => selected.has(p.fileId)) ? "Select none" : "Select all"}
                </Button>
              )}
            </div>
            <ul className="flex max-h-96 flex-col gap-1 overflow-y-auto">
              {changed.map((p, i) => (
                <ChangedPageRow
                  key={p.fileId}
                  page={p}
                  annotations={pageAnnotations[i]?.data}
                  selected={selected.has(p.fileId)}
                  open={open.has(p.fileId)}
                  onToggleSelected={() => setSelected((prev) => toggleIn(prev, p.fileId))}
                  onToggleOpen={() => setOpened(toggleIn(open, p.fileId))}
                />
              ))}
            </ul>
            <div className="flex justify-end">
              <Button size="sm" variant="secondary" icon={RefreshCw} disabled={selected.size === 0 || sync.isPending} onClick={overwrite}>
                Overwrite {selected.size > 0 ? plural({ count: selected.size, one: "page", many: "pages" }) : "selected"}
              </Button>
            </div>
          </section>
        )}

        {data && !upToDate && data.pending > 0 && (
          <p className="text-xs text-ink-3">
            {plural({ count: data.pending, one: "page is", many: "pages are" })} still being transcribed and will show up here once done.
          </p>
        )}
      </div>
    </Dialog>
  );
};

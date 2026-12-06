import { Download, MonitorPlay, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CorpusVideoListing } from "../../../shared/corpus";
import type { BookKind, ImportProgress } from "../../../shared/library";
import { Link } from "react-router";
import { duration, plural } from "../lib/format";
import { useCorpusBooks, useCorpusVideos, useImportBook, useLibrary } from "../lib/midad";
import { usePref } from "../lib/prefs";
import { Badge, Button, Dialog, Segmented, Skeleton, TextField, cx } from "./ui";

const KINDS: { value: BookKind; label: string }[] = [
  { value: "book", label: "Books" },
  { value: "video", label: "Lectures" },
];

const unit = (kind: BookKind) => (kind === "video" ? { one: "segment", many: "segments" } : { one: "page", many: "pages" });

const lectureMeta = (v: CorpusVideoListing) => {
  if (v.status === "failed") return `Transcription failed${v.error ? `: ${v.error}` : ""}`;
  if (v.status !== "done") return "Transcribing…";
  return `${duration(v.durationMs)} · ${plural({ count: v.segmentCount, ...unit("video") })}`;
};

export const ImportDialog = ({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: (message: string) => void;
}) => {
  const [kind, setKind] = usePref<BookKind>({ key: "import.kind", fallback: "book" });
  const corpusBooks = useCorpusBooks({ enabled: kind === "book" });
  const corpusVideos = useCorpusVideos({ enabled: kind === "video" });
  const listing = kind === "book" ? corpusBooks : corpusVideos;
  const library = useLibrary();
  const importBook = useImportBook();
  const [filter, setFilter] = useState("");
  const [importingId, setImportingId] = useState<string | null>(null);
  const filterField = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<ImportProgress | null>(null);

  useEffect(() => {
    if (!importingId) return;
    setProgress(null);
    return window.midadEvents.onImportProgress((corpusBookId, next) => {
      if (corpusBookId === importingId) setProgress(next);
    });
  }, [importingId]);

  const imported = useMemo(() => new Set(library.data?.map((b) => b.bookId)), [library.data]);
  const query = filter.trim().toLowerCase();
  const matches = (fields: (string | null)[]) => !query || fields.some((s) => s?.toLowerCase().includes(query));
  const books = (corpusBooks.data ?? []).filter((b) => matches([b.title, b.author, b.workTitle]));
  const videos = (corpusVideos.data ?? []).filter((v) => matches([v.title, v.channel]));
  const shown = kind === "book" ? books.length : videos.length;
  const total = kind === "book" ? corpusBooks.data?.length : corpusVideos.data?.length;

  const runImport = ({ id, kind: importing }: { id: string; kind: BookKind }) => {
    setImportingId(id);
    importBook.mutate(
      { corpusBookId: id, kind: importing },
      {
        onSuccess: (result) => {
          const pending = result.pending ? `, ${plural({ count: result.pending, ...unit(importing) })} still transcribing` : "";
          onImported(`Imported ${plural({ count: result.imported, ...unit(importing) })}${pending}`);
        },
        onSettled: () => setImportingId(null),
      },
    );
  };

  const action = ({ id, ready, kind: rowKind }: { id: string; ready: boolean; kind: BookKind }) =>
    imported.has(id) ? (
      <Badge tone="accent">In library</Badge>
    ) : importingId === id ? (
      <ImportBar progress={progress} />
    ) : ready ? (
      <Button size="sm" variant="secondary" icon={Download} disabled={importingId !== null} onClick={() => runImport({ id, kind: rowKind })}>
        Import
      </Button>
    ) : null;

  return (
    <Dialog
      title="Import from corpus"
      description="Pulls a book's pages or a lecture's transcript into Midad. You read from this copy; sync it later to get changes."
      onClose={onClose}
      initialFocus={filterField}
    >
      <div className="flex flex-col gap-4">
        <Segmented label="What to import" value={kind} onChange={setKind} options={KINDS} className="self-start" />
        <TextField
          ref={filterField}
          icon={Search}
          placeholder={kind === "book" ? "Filter by title or author" : "Filter by title or channel"}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {importBook.error && <p className="text-sm text-danger">{importBook.error.message}</p>}

        {listing.isPending && (
          <div className="flex flex-col gap-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-16" />
            ))}
          </div>
        )}

        {listing.error && (
          <div className="flex flex-col items-start gap-3 rounded-xl bg-danger-soft p-4">
            <p className="text-sm text-danger">Couldn't reach the corpus: {listing.error.message}</p>
            <div className="flex gap-2">
              <Button size="sm" onClick={() => void listing.refetch()}>
                Retry
              </Button>
              <Link to="/settings" viewTransition onClick={onClose}>
                <Button size="sm" variant="secondary">
                  Open settings
                </Button>
              </Link>
            </div>
          </div>
        )}

        {listing.data && shown === 0 && (
          <p className="py-6 text-center text-sm text-ink-3">
            {total === 0 ? (kind === "book" ? "The corpus has no books yet." : "The corpus has no lectures yet.") : `No ${kind === "book" ? "books" : "lectures"} match that filter.`}
          </p>
        )}

        {kind === "book" && (
          <ul className="flex flex-col divide-y divide-line">
            {books.map((b) => (
              <li key={b.id} className={cx("flex items-center gap-4 py-3", b.pagesReady === 0 && "opacity-60")}>
                <div className="flex min-w-0 flex-1 flex-col items-end text-right">
                  <span className="ar truncate text-ar-body font-bold">{b.title}</span>
                  <span className="ar truncate text-ar-small text-ink-2">{[b.author, b.workTitle].filter(Boolean).join(" · ") || " "}</span>
                  <span className="text-xs text-ink-3 tabular-nums">
                    {importingId === b.id
                      ? importStatus({ progress, kind: "book" })
                      : b.pagesReady === 0
                        ? "Not transcribed yet"
                        : `${b.pagesReady.toLocaleString("en")} of ${plural({ count: b.pagesTotal, one: "page", many: "pages" })} transcribed`}
                  </span>
                </div>
                <div className="flex w-28 shrink-0 justify-end">{action({ id: b.id, ready: b.pagesReady > 0, kind: "book" })}</div>
              </li>
            ))}
          </ul>
        )}

        {kind === "video" && (
          <ul data-lectures className="flex flex-col divide-y divide-line">
            {videos.map((v) => (
              <li key={v.id} data-lecture={v.id} className={cx("flex items-center gap-4 py-3", v.status !== "done" && "opacity-60")}>
                <div className="flex min-w-0 flex-1 flex-col items-end text-right">
                  <span className="flex max-w-full items-center gap-1.5">
                    <span className="ar truncate text-ar-body font-bold">{v.title}</span>
                    <MonitorPlay aria-hidden className="size-4 shrink-0 text-ink-3" />
                  </span>
                  {v.channel && <span className="ar truncate text-ar-small text-ink-2">{v.channel}</span>}
                  <span className="text-xs text-ink-3 tabular-nums">{importingId === v.id ? importStatus({ progress, kind: "video" }) : lectureMeta(v)}</span>
                </div>
                <div className="flex w-28 shrink-0 justify-end">{action({ id: v.id, ready: v.status === "done", kind: "video" })}</div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
};

const importStatus = ({ progress, kind }: { progress: ImportProgress | null; kind: BookKind }) => {
  if (progress?.phase === "saving") return "Saving to your library…";
  if (!progress) return "Importing…";
  return `Importing ${progress.done.toLocaleString("en")} of ${plural({ count: progress.total, ...unit(kind) })}`;
};

const ImportBar = ({ progress }: { progress: ImportProgress | null }) => {
  const saving = progress?.phase === "saving";
  const percent = saving ? 100 : progress && progress.total > 0 ? (progress.done / progress.total) * 100 : 0;
  return (
    <div
      role="progressbar"
      aria-label="Import progress"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}
      className="flex h-8 w-full animate-in items-center fade-in duration-press"
    >
      <div className="h-1 w-full overflow-hidden rounded-full bg-line">
        <div
          className={cx("h-full rounded-full bg-accent transition-[width] duration-pop ease-out motion-reduce:transition-none", saving && "animate-pulse")}
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
};

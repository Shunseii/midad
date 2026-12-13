import { Download, GitCompare } from "lucide-react";
import { useState } from "react";
import type { LibraryBook } from "../../../shared/library";
import { plural } from "../lib/format";
import { useSyncBook, useSyncPreview } from "../lib/midad";
import { startReview, unresolvedCount, useReview } from "../lib/sync-review";
import { SyncReview } from "./sync-review";
import { Button, Dialog, Skeleton } from "./ui";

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
  const review = useReview(book.bookId);
  const [reviewing, setReviewing] = useState(false);

  const pullNew = () =>
    sync.mutate(
      { bookId: book.bookId, mode: "new" },
      { onSuccess: (r) => onSynced(`Added ${plural({ count: r.added, one: "page", many: "pages" })}`) },
    );

  const data = preview.data;
  const unresolved = unresolvedCount(review);
  const upToDate = data && data.newPages.length === 0 && data.changedPages.length === 0 && unresolved === 0;

  const openReview = () => {
    if (data) startReview({ bookId: book.bookId, changedPages: data.changedPages });
    setReviewing(true);
  };

  if (reviewing) return <SyncReview book={book} onClose={onClose} onDone={onSynced} />;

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

        {data && (data.changedPages.length > 0 || unresolved > 0) && (
          <section className="flex flex-col gap-3 rounded-xl border border-line p-4">
            <div className="flex flex-col gap-0.5">
              <span className="text-sm font-medium">
                {data.changedPages.length > 0
                  ? `${plural({ count: data.changedPages.length, one: "page differs", many: "pages differ" })} from the corpus`
                  : `${plural({ count: unresolved, one: "page", many: "pages" })} left to review`}
              </span>
              <span className="text-xs text-ink-3">Review them side by side, then keep your copy or overwrite each page.</span>
            </div>
            <div className="flex justify-end">
              <Button size="sm" icon={GitCompare} onClick={openReview}>
                {review ? "Continue review" : "Review changes"}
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

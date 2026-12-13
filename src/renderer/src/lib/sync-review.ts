import { useSyncExternalStore } from "react";
import type { PageAnnotations } from "../../../shared/annotations";
import type { FlaggedAnnotation } from "../../../shared/ask";
import type { SyncPreviewWithDiff } from "../../../shared/library";

type ChangedPage = SyncPreviewWithDiff["changedPages"][number];

/** What the reader did with a page: nothing yet, kept their copy, or took the corpus text. */
export type ReviewOutcome = "pending" | "kept" | "overwritten";

export interface ReviewPage extends ChangedPage {
  outcome: ReviewOutcome;
  resolved: boolean;
  /** The reader's annotations as they were on the old text, kept once the page is overwritten. */
  annotationsBefore: PageAnnotations | null;
  /** After overwriting, the annotations flagged (text changed); null until they've been read. */
  flagged: FlaggedAnnotation[] | null;
}

export interface Review {
  pages: ReviewPage[];
  current: number;
}

/**
 * Each book's sync review, kept in memory for the app session: closing the review, or leaving
 * for the reader to fix a page with Ask AI, comes back to the same pages and what was resolved.
 */
const reviews = new Map<string, Review>();
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useReview = (bookId: string): Review | null => useSyncExternalStore(subscribe, () => reviews.get(bookId) ?? null);

/** Pages a review hasn't settled: not resolved yet. */
export const unresolvedCount = (review: Review | null) => review?.pages.filter((p) => !p.resolved).length ?? 0;

/**
 * Starts a book's review from a sync preview, or picks up the one already open: its pages keep
 * what was done with them, and pages that newly differ join at the end.
 */
export const startReview = ({ bookId, changedPages }: { bookId: string; changedPages: ChangedPage[] }) => {
  const existing = reviews.get(bookId);
  // A page not acted on yet takes the corpus's latest text, or leaves if it no longer differs.
  const kept = (existing?.pages ?? []).flatMap((p) => {
    if (p.outcome !== "pending") return [p];
    const now = changedPages.find((c) => c.fileId === p.fileId);
    return now ? [{ ...p, ...now }] : [];
  });
  const fresh = changedPages.filter((c) => !kept.some((p) => p.fileId === c.fileId));
  const pages = [...kept, ...fresh.map((c) => ({ ...c, outcome: "pending" as const, resolved: false, annotationsBefore: null, flagged: null }))];
  reviews.set(bookId, { pages, current: Math.min(existing?.current ?? 0, Math.max(pages.length - 1, 0)) });
  changed();
};

export const updateReview = ({ bookId, change }: { bookId: string; change: (review: Review) => Review }) => {
  const review = reviews.get(bookId);
  if (!review) return;
  reviews.set(bookId, change(review));
  changed();
};

export const updatePage = ({ bookId, fileId, change }: { bookId: string; fileId: string; change: Partial<ReviewPage> }) =>
  updateReview({ bookId, change: (r) => ({ ...r, pages: r.pages.map((p) => (p.fileId === fileId ? { ...p, ...change } : p)) }) });

export const endReview = (bookId: string) => {
  reviews.delete(bookId);
  changed();
};

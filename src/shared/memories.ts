/**
 * Ask AI's memory: short facts about the reader that carry over from one chat to the next.
 * `reader`: who they are. `preference`: how they want answers. `feedback`: a correction they gave.
 * `book`: their goals and context for one book. `ocr_correction`: a mistake the OCR keeps making in
 * one book, with the pages it was corrected on, gathered to improve the book's OCR instructions.
 * A memory is global, or tied to one book.
 */
export const MEMORY_TYPES = ["reader", "preference", "feedback", "book", "ocr_correction"] as const;

export type MemoryType = (typeof MEMORY_TYPES)[number];

export type MemoryAuthor = "reader" | "agent";

/** Types that only make sense for one book. */
export const BOOK_MEMORY_TYPES: readonly MemoryType[] = ["book", "ocr_correction"];

/** A page an OCR correction was made on. */
export interface MemoryOccurrence {
  fileId: string;
  /** The page's position in the book, as for `midad page`, or null when this device doesn't have the page. */
  position: number | null;
  seenAt: number;
}

export interface Memory {
  id: string;
  name: string;
  description: string;
  type: MemoryType;
  body: string;
  /** Null for a memory every chat sees. */
  bookId: string | null;
  bookTitle: string | null;
  /** Who first wrote it. */
  author: MemoryAuthor;
  /** Pages the mistake was corrected on, oldest first. Only an ocr_correction memory has any. */
  occurrences: MemoryOccurrence[];
  /** When anyone last changed it after it was written, or null if nobody has. */
  editedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface MemoryInput {
  name: string;
  description: string;
  type: MemoryType;
  body: string;
  bookId?: string | null;
}

export const MEMORY_LIMITS = { name: 60, description: 200, body: 1000 } as const;

export const isMemoryType = (value: unknown): value is MemoryType => MEMORY_TYPES.includes(value as MemoryType);


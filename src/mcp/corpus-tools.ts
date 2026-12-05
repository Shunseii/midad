import type { CorpusBookDetails, TextEdit, TextEditResult, TextHistory } from "../shared/corpus";
import type { StoredPage } from "../shared/library";

/**
 * The corpus tools Ask AI gets: fix a page's transcription, read its history,
 * and put an earlier version back. Pages are named as in `midad page <book> <page>`.
 */

/** A problem the model can fix by changing its call; shown to it as the tool's error. */
export class ToolError extends Error {}

interface PageText {
  bookId: string;
  fileId: string;
}

export interface CorpusTextApi {
  bookDetails(bookId: string): Promise<CorpusBookDetails>;
  /** The global OCR rules every page gets, before a book's own instructions. */
  ocrPrompt(): Promise<string>;
  setInstructions(input: { bookId: string; instructions: string | null }): Promise<void>;
  getText(input: PageText & { rev?: string }): Promise<string>;
  editText(input: PageText & { edits: TextEdit[]; note: string }): Promise<TextEditResult>;
  textHistory(input: PageText): Promise<TextHistory>;
}

export const validateEdits = (edits: TextEdit[]): TextEdit[] => {
  if (edits.length === 0) throw new ToolError("Give at least one edit.");
  edits.forEach((edit, i) => {
    if (!edit.old) throw new ToolError(`Edit ${i + 1} has an empty "old". Copy the exact text to replace from this page.`);
    if (edit.old === edit.new) throw new ToolError(`Edit ${i + 1} changes nothing: "old" and "new" are the same.`);
  });
  return edits;
};

const MIDAD_PREFIX = "midad: ";

export const midadNote = (note: string): string => {
  const text = note.trim().replace(/^midad:\s*/i, "");
  return `${MIDAD_PREFIX}${text || "hand edit"}`;
};

/** The image types and size Claude can look at. */
const SCAN_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const SCAN_MAX_BYTES = 5 * 1024 * 1024;

const describePage = (page: StoredPage, title: string) =>
  `${title} page ${page.position}${page.number === null ? "" : ` (printed ${page.number})`}`;

const STATE_ORDER = ["approved", "needs_review", "done", "queued", "processing", "failed"];

export const createCorpusTools = ({
  findBook,
  findPage,
  bookTitle,
  corpus,
  syncPage,
  scan,
}: {
  findBook: (query: string) => Promise<{ bookId: string; title: string }>;
  findPage: (input: { book: string; position: number }) => Promise<StoredPage>;
  bookTitle: (bookId: string) => Promise<string>;
  corpus: CorpusTextApi;
  /** Pulls the page's new text into the local library so the reader shows it. `edits` made the change, when they're an agent's own find-and-replace. */
  syncPage: (input: PageText & { edits: TextEdit[] | null }) => Promise<void>;
  /** The page's scan, from Midad's scan cache or else the corpus. */
  scan: (input: PageText) => Promise<{ bytes: Uint8Array; contentType: string }>;
}) => {
  const resolve = async ({ book, page }: { book: string; page: number }) => {
    const stored = await findPage({ book, position: page });
    return { stored, where: describePage(stored, await bookTitle(stored.bookId)), target: { bookId: stored.bookId, fileId: stored.fileId } };
  };

  const applied = async ({ result, where, target, undo, edits }: { result: TextEditResult; where: string; target: PageText; undo: boolean; edits: TextEdit[] | null }) => {
    if (result.kind === "failed") {
      throw new ToolError(
        `Edit ${result.failedEdit + 1} didn't apply (${result.reason}), so nothing was changed. Each "old" must match the page's text exactly once, as it stands after the edits before it; read it with corpus_text and include more surrounding text if it isn't unique.`,
      );
    }
    if (result.kind === "conflict") {
      throw new ToolError(`The corpus refused the edit: the page isn't finished, or it changed while editing (${result.message}). Nothing was changed. Read the page again with corpus_text and retry.`);
    }
    if (!result.changed) return `Nothing changed on ${where}: the text came out identical.`;
    const synced = await syncPage({ ...target, edits }).then(
      () => "The reader shows the change now.",
      (err: unknown) => `The edit is saved, but the reader couldn't update yet (${err instanceof Error ? err.message : String(err)}); it shows the change after the next sync.`,
    );
    const revert = result.revisionId ? ` corpus_restore with rev ${result.revisionId} ${undo ? "undoes this restore" : "undoes it"}.` : "";
    return `${undo ? "Restored" : "Edited"} ${where}.${revert} ${synced}`;
  };

  return {
    /** The book's OCR settings and how far its pages have got, so the agent can see what the transcriptions were made with. */
    async book({ book }: { book: string }): Promise<string> {
      const { bookId, title } = await findBook(book);
      const [d, globalRules] = await Promise.all([corpus.bookDetails(bookId), corpus.ocrPrompt().catch(() => null)]);
      const states = Object.entries(d.counts)
        .filter(([, n]) => (n ?? 0) > 0)
        .sort(([a], [b]) => (STATE_ORDER.indexOf(a) + 1 || 99) - (STATE_ORDER.indexOf(b) + 1 || 99))
        .map(([state, n]) => `${n} ${state}`);
      const instructions = d.ocr_instructions?.trim();
      return [
        `${title} (${bookId}) in the corpus: ${d.files_total} pages${states.length ? ` (${states.join(", ")})` : ""}.`,
        `OCR engine: ${d.ocr_engine ?? "default (inkling)"}${d.paused ? ", paused" : ""}. Review against the scan: ${d.review_enabled ? "on" : "off"}.`,
        instructions
          ? `Book-specific OCR instructions (the OCR model gets these after the corpus's global rules):\n${instructions}`
          : "This book has no book-specific OCR instructions; its pages were transcribed with the corpus's global rules alone.",
        globalRules
          ? `The corpus's global OCR rules, which every page gets first (read-only; only the book's instructions can be changed):\n${globalRules.trim()}`
          : "The corpus's global OCR rules couldn't be read just now.",
        "corpus_set_instructions changes this book's instructions; they apply to pages OCR'd from then on. Write them as additions to the global rules, not repeats of them.",
      ].join("\n");
    },

    async setInstructions({ book, instructions }: { book: string; instructions: string }): Promise<string> {
      const { bookId, title } = await findBook(book);
      const before = (await corpus.bookDetails(bookId)).ocr_instructions?.trim() ?? "";
      const after = instructions.trim();
      if (before === after) return `${title}'s OCR instructions already read that; nothing changed.`;
      await corpus.setInstructions({ bookId, instructions: after || null });
      return [
        after ? `Saved ${title}'s OCR instructions.` : `Cleared ${title}'s OCR instructions.`,
        `Before:\n${before || "(none)"}`,
        `Now:\n${after || "(none)"}`,
        "They apply to pages OCR'd from now on; pages already transcribed keep their text.",
      ].join("\n");
    },

    async text({ book, page, rev }: { book: string; page: number; rev?: string }): Promise<string> {
      const { target } = await resolve({ book, page });
      return corpus.getText({ ...target, rev });
    },

    async edit({ book, page, edits, note }: { book: string; page: number; edits: TextEdit[]; note: string }): Promise<string> {
      const valid = validateEdits(edits);
      const { where, target } = await resolve({ book, page });
      const result = await corpus.editText({ ...target, edits: valid, note: midadNote(note) });
      return applied({ result, where, target, undo: false, edits: valid });
    },

    async scan({ book, page }: { book: string; page: number }): Promise<{ where: string; data: string; mimeType: string }> {
      const { where, target } = await resolve({ book, page });
      const image = await scan(target);
      if (!SCAN_TYPES.has(image.contentType)) throw new ToolError(`The scan of ${where} is a ${image.contentType} file, which can't be shown here.`);
      if (image.bytes.byteLength > SCAN_MAX_BYTES) throw new ToolError(`The scan of ${where} is too large to show here (${Math.round(image.bytes.byteLength / 1e6)} MB).`);
      return { where, data: Buffer.from(image.bytes).toString("base64"), mimeType: image.contentType };
    },

    async history({ book, page }: { book: string; page: number }): Promise<string> {
      const { where, target } = await resolve({ book, page });
      const { textEditedAt, revisions } = await corpus.textHistory(target);
      if (revisions.length === 0) return `${where} has no recorded changes.`;
      const when = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
      return [
        `${where}${textEditedAt === null ? "" : `, hand-edited ${when(textEditedAt)} UTC`}. Changes, newest first:`,
        ...revisions.map((r) => `rev ${r.id}\t${when(r.createdAt)}\t${r.change === "ocr" ? `re-OCR${r.model ? ` (${r.model})` : ""}` : "edit"}${r.note ? `\t${r.note}` : ""}`),
        "Each rev names the text just before that change: corpus_text with rev shows it, corpus_restore with rev puts it back.",
      ].join("\n");
    },

    async restore({ book, page, rev }: { book: string; page: number; rev: string }): Promise<string> {
      const { where, target } = await resolve({ book, page });
      const [current, earlier] = await Promise.all([corpus.getText(target), corpus.getText({ ...target, rev })]);
      if (current === earlier) return `${where} already reads as it did before rev ${rev}; nothing to restore.`;
      if (!current) throw new ToolError(`${where} has no text to replace.`);
      const result = await corpus.editText({ ...target, edits: [{ old: current, new: earlier }], note: midadNote(`restore rev ${rev}`) });
      // A restore replaces the whole page in one edit, which says nothing about where words went.
      return applied({ result, where, target, undo: true, edits: null });
    },
  };
};

export type CorpusTools = ReturnType<typeof createCorpusTools>;

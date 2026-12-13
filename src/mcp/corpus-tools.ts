import type { CorpusBookDetails, CorpusSegment, SegmentEditResult, SegmentHistory, TextEdit, TextEditResult, TextHistory } from "../shared/corpus";
import type { BookKind, StoredPage } from "../shared/library";
import { clockTime } from "../shared/video";
import { cropScan, regionProblem, type ScanRegion } from "./scan-crop";

/**
 * The corpus tools Ask AI gets: fix a page's transcription, read its history,
 * and put an earlier version back. Pages are named as in `midad page <book> <page>`.
 * A video's pages are transcript segments, which have their own tools: the
 * corpus stores them apart from book pages, with word timings and no scan.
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
  getSegment(input: SegmentText & { rev?: string }): Promise<CorpusSegment>;
  editSegment(input: SegmentText & { change: { edits: TextEdit[] } | { text: string }; note: string }): Promise<SegmentEditResult>;
  segmentHistory(input: SegmentText): Promise<SegmentHistory>;
}

interface SegmentText {
  videoId: string;
  segmentId: string;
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
const CROPPABLE_TYPES = new Set(["image/jpeg", "image/png"]);

const describePage = (page: StoredPage, title: string) =>
  `${title} page ${page.position}${page.number === null ? "" : ` (printed ${page.number})`}`;

const STATE_ORDER = ["approved", "needs_review", "done", "queued", "processing", "failed"];

const describeSegment = (page: StoredPage, title: string) =>
  `${title} segment ${page.position}${page.timing ? ` (at ${clockTime(page.timing.startMs)})` : ""}`;

const notABook = (title: string) => new ToolError(`${title} is a video, not a book: its pages are transcript segments, read and fixed with corpus_segment_text and corpus_segment_edit.`);

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export const createCorpusTools = ({
  findBook,
  findPage,
  bookOf,
  corpus,
  syncPage,
  syncSegment,
  scan,
}: {
  findBook: (query: string) => Promise<{ bookId: string; title: string; kind: BookKind }>;
  findPage: (input: { book: string; position: number }) => Promise<StoredPage>;
  bookOf: (bookId: string) => Promise<{ title: string; kind: BookKind }>;
  corpus: CorpusTextApi;
  /** Pulls the page's new text into the local library so the reader shows it. `edits` made the change, when they're an agent's own find-and-replace. */
  syncPage: (input: PageText & { edits: TextEdit[] | null }) => Promise<void>;
  /** Stores the segment's new words and timings, as the corpus returned them, in the local library. */
  syncSegment: (input: { bookId: string; segment: CorpusSegment; edits: TextEdit[] | null }) => Promise<void>;
  /** The page's scan, from Midad's scan cache or else the corpus. */
  scan: (input: PageText) => Promise<{ bytes: Uint8Array; contentType: string }>;
}) => {
  const resolve = async ({ book, page }: { book: string; page: number }) => {
    const stored = await findPage({ book, position: page });
    const { title, kind } = await bookOf(stored.bookId);
    if (kind === "video") throw notABook(title);
    return { stored, where: describePage(stored, title), target: { bookId: stored.bookId, fileId: stored.fileId } };
  };

  const findBookOnly = async (query: string) => {
    const found = await findBook(query);
    if (found.kind === "video") throw notABook(found.title);
    return found;
  };

  const resolveSegment = async ({ video, segment }: { video: string; segment: number }) => {
    const stored = await findPage({ book: video, position: segment });
    const { title, kind } = await bookOf(stored.bookId);
    if (kind !== "video") throw new ToolError(`${title} is a book, not a video: fix its pages with corpus_text and corpus_edit.`);
    return { where: describeSegment(stored, title), target: { videoId: stored.bookId, segmentId: stored.fileId } };
  };

  const appliedToSegment = async ({ result, where, target, undo, edits }: { result: SegmentEditResult; where: string; target: SegmentText; undo: boolean; edits: TextEdit[] | null }) => {
    if (result.kind === "failed") {
      throw new ToolError(
        `Edit ${result.failedEdit + 1} didn't apply (${result.reason}), so nothing was changed. Each "old" must match the segment's text exactly once, as it stands after the edits before it; read it with corpus_segment_text and include more surrounding words if it isn't unique.`,
      );
    }
    if (result.kind === "conflict") {
      throw new ToolError(`The corpus refused the edit (${result.message}). Nothing was changed. Read the segment again with corpus_segment_text and retry.`);
    }
    if (!result.changed) return `Nothing changed in ${where}: the text came out identical.`;
    const synced = await syncSegment({ bookId: target.videoId, segment: result.segment, edits }).then(
      () => "The reader shows the change now, and the word timings follow the new words.",
      (err: unknown) => `The edit is saved, but the reader couldn't update yet (${errorText(err)}); it shows the change after the next sync.`,
    );
    const revert = result.revisionId ? ` corpus_segment_restore with rev ${result.revisionId} ${undo ? "undoes this restore" : "undoes it"}.` : "";
    return `${undo ? "Restored" : "Edited"} ${where}.${revert} ${synced}`;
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
      const { bookId, title } = await findBookOnly(book);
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
      const { bookId, title } = await findBookOnly(book);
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

    async scan({ book, page, region }: { book: string; page: number; region?: ScanRegion }): Promise<{ where: string; data: string; mimeType: string }> {
      const problem = region ? regionProblem(region) : null;
      if (problem) throw new ToolError(problem);
      const { where, target } = await resolve({ book, page });
      const image = await scan(target);
      if (region) {
        if (!CROPPABLE_TYPES.has(image.contentType)) throw new ToolError(`The scan of ${where} is a ${image.contentType} file, which can't be cropped; look at the whole page instead.`);
        let crop: ReturnType<typeof cropScan>;
        try {
          crop = cropScan({ bytes: image.bytes, contentType: image.contentType, region });
        } catch {
          throw new ToolError(`The scan of ${where} couldn't be read to crop it; look at the whole page instead.`);
        }
        const pct = (n: number) => `${Math.round(n * 100)}%`;
        const part = `top ${pct(region.top)} to ${pct(region.bottom)}, left ${pct(region.left)} to ${pct(region.right)}`;
        return {
          where: `${where}, ${part} of the page (${crop.crop.width}×${crop.crop.height} of its ${crop.page.width}×${crop.page.height} pixels, shown ${crop.zoom.toFixed(1)}×)`,
          data: Buffer.from(crop.bytes).toString("base64"),
          mimeType: "image/jpeg",
        };
      }
      if (!SCAN_TYPES.has(image.contentType)) throw new ToolError(`The scan of ${where} is a ${image.contentType} file, which can't be shown here.`);
      if (image.bytes.byteLength > SCAN_MAX_BYTES) throw new ToolError(`The scan of ${where} is too large to show here whole (${Math.round(image.bytes.byteLength / 1e6)} MB); look at it in parts with region.`);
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

    async segmentText({ video, segment, rev }: { video: string; segment: number; rev?: string }): Promise<string> {
      const { where, target } = await resolveSegment({ video, segment });
      const stored = await corpus.getSegment({ ...target, rev });
      const words = stored.text.trim().split(/\s+/);
      const unsure = stored.uncertain.flatMap((i) => (words[i] ? [words[i]] : []));
      return [
        `${where}, spoken ${clockTime(stored.start_ms)}–${clockTime(stored.end_ms)}${rev === undefined ? "" : `, as it was before rev ${rev}`}:`,
        stored.text,
        ...(unsure.length ? [`Words the speech model was unsure of: ${unsure.join(", ")}`] : []),
      ].join("\n");
    },

    async segmentEdit({ video, segment, edits, note }: { video: string; segment: number; edits: TextEdit[]; note: string }): Promise<string> {
      const valid = validateEdits(edits);
      const { where, target } = await resolveSegment({ video, segment });
      const result = await corpus.editSegment({ ...target, change: { edits: valid }, note: midadNote(note) });
      return appliedToSegment({ result, where, target, undo: false, edits: valid });
    },

    async segmentHistory({ video, segment }: { video: string; segment: number }): Promise<string> {
      const { where, target } = await resolveSegment({ video, segment });
      const { textEditedAt, revisions } = await corpus.segmentHistory(target);
      if (revisions.length === 0) return `${where} has no recorded changes.`;
      const when = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
      return [
        `${where}${textEditedAt === null ? "" : `, hand-edited ${when(textEditedAt)} UTC`}. Changes, newest first:`,
        ...revisions.map((r) => `rev ${r.id}\t${when(r.createdAt)}\t${r.change === "review" ? `review${r.model ? ` (${r.model})` : ""}` : "edit"}${r.note ? `\t${r.note}` : ""}`),
        "Each rev names the text just before that change: corpus_segment_text with rev shows it, corpus_segment_restore with rev puts it back.",
      ].join("\n");
    },

    async segmentRestore({ video, segment, rev }: { video: string; segment: number; rev: string }): Promise<string> {
      const { where, target } = await resolveSegment({ video, segment });
      const [current, earlier] = await Promise.all([corpus.getSegment(target), corpus.getSegment({ ...target, rev })]);
      if (current.text === earlier.text) return `${where} already reads as it did before rev ${rev}; nothing to restore.`;
      const result = await corpus.editSegment({ ...target, change: { text: earlier.text }, note: midadNote(`restore rev ${rev}`) });
      return appliedToSegment({ result, where, target, undo: true, edits: null });
    },
  };
};

export type CorpusTools = ReturnType<typeof createCorpusTools>;

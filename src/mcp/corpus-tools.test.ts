import { PNG } from "pngjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CorpusSegment, TextEditResult } from "../shared/corpus";
import type { StoredPage } from "../shared/library";
import { type CorpusTextApi, createCorpusTools, midadNote, ToolError, validateEdits } from "./corpus-tools";

const stored: StoredPage = { bookId: "wiqaya-1", position: 21, number: 40, fileId: "file-21", page: { header: null, matn: [], hashiya: [], glosses: [] }, timing: null };
const storedSegment: StoredPage = {
  bookId: "video-1",
  position: 3,
  number: 3,
  fileId: "seg-3",
  page: { header: null, matn: [], hashiya: [], glosses: [] },
  timing: { startMs: 245_000, endMs: 262_000, wordTimes: [], uncertain: [] },
};
const BOOKS: Record<string, { title: string; kind: "book" | "video" }> = {
  "wiqaya-1": { title: "شرح الوقاية", kind: "book" },
  "video-1": { title: "شرح الآجرومية ١", kind: "video" },
};
const corpusSegment = (overrides: Partial<CorpusSegment> = {}): CorpusSegment => ({
  id: "seg-3",
  idx: 2,
  start_ms: 245_000,
  end_ms: 262_000,
  chapter_idx: null,
  text: "قال ابن اجروم رحمه الله",
  word_times: [245_000, 245_400, 245_500, 245_900, 246_000, 246_600, 246_700, 247_000, 247_100, 247_500],
  uncertain: [2],
  ...overrides,
});

let corpus: { [K in keyof CorpusTextApi]: ReturnType<typeof vi.fn<CorpusTextApi[K]>> };
let syncSegment: ReturnType<typeof vi.fn<(input: { bookId: string; segment: CorpusSegment; edits: { old: string; new: string }[] | null }) => Promise<void>>>;
let syncPage: ReturnType<typeof vi.fn<(input: { bookId: string; fileId: string; edits: { old: string; new: string }[] | null }) => Promise<void>>>;
let tools: ReturnType<typeof createCorpusTools>;
let scanned: { bytes: Uint8Array; contentType: string };
let scan: ReturnType<typeof vi.fn<(input: { bookId: string; fileId: string }) => Promise<{ bytes: Uint8Array; contentType: string }>>>;

const edited = (overrides: Partial<Extract<TextEditResult, { kind: "edited" }>> = {}): TextEditResult => ({
  kind: "edited",
  changed: true,
  revisionId: "12",
  textEditedAt: 1700,
  ...overrides,
});

beforeEach(() => {
  corpus = {
    ocrPrompt: vi.fn<CorpusTextApi["ocrPrompt"]>(async () => "Rules:\n- Preserve paragraph and line structure reasonably."),
    bookDetails: vi.fn<CorpusTextApi["bookDetails"]>(async () => ({
      id: "wiqaya-1",
      title: "الوقاية",
      created_at: 0,
      files_total: 30,
      counts: { done: 24, queued: 2, approved: 4 },
      ocr_instructions: "Keep the matn and sharh apart.",
      ocr_engine: null,
      review_enabled: false,
    })),
    setInstructions: vi.fn<CorpusTextApi["setInstructions"]>(async () => {}),
    getText: vi.fn<CorpusTextApi["getText"]>(async () => ""),
    editText: vi.fn<CorpusTextApi["editText"]>(async () => edited()),
    textHistory: vi.fn<CorpusTextApi["textHistory"]>(async () => ({ textEditedAt: null, revisions: [] })),
    getSegment: vi.fn<CorpusTextApi["getSegment"]>(async () => corpusSegment()),
    editSegment: vi.fn<CorpusTextApi["editSegment"]>(async () => ({ kind: "edited", changed: true, revisionId: "7", segment: corpusSegment({ text: "قال ابن آجروم رحمه الله" }) })),
    segmentHistory: vi.fn<CorpusTextApi["segmentHistory"]>(async () => ({ textEditedAt: null, revisions: [] })),
  };
  syncSegment = vi.fn(async () => {});
  syncPage = vi.fn(async () => {});
  scanned = { bytes: new Uint8Array([0xff, 0xd8, 0xff]), contentType: "image/jpeg" };
  scan = vi.fn(async () => scanned);
  tools = createCorpusTools({
    findBook: async (query) => {
      if (query === "الآجرومية") return { bookId: "video-1", title: "شرح الآجرومية ١", kind: "video" };
      if (query !== "الوقاية") throw new Error(`No book matches "${query}".`);
      return { bookId: "wiqaya-1", title: "شرح الوقاية", kind: "book" };
    },
    findPage: async ({ book, position }) => {
      if (book === "الآجرومية" && position === 3) return storedSegment;
      if (book !== "الوقاية" || position !== 21) throw new Error(`No book matches "${book}".`);
      return stored;
    },
    bookOf: async (bookId) => BOOKS[bookId] ?? { title: bookId, kind: "book" },
    corpus,
    syncPage,
    syncSegment,
    scan,
  });
});

describe("scan", () => {
  it("gives the named page's scan as an image Claude can look at", async () => {
    expect(await tools.scan({ book: "الوقاية", page: 21 })).toEqual({ where: "شرح الوقاية page 21 (printed 40)", data: "/9j/", mimeType: "image/jpeg" });
    expect(scan).toHaveBeenCalledWith({ bookId: "wiqaya-1", fileId: "file-21" });
  });

  it("shows part of the scan close up when given a region, saying which part", async () => {
    const png = new PNG({ width: 100, height: 200 });
    png.data.fill(255);
    scanned = { bytes: new Uint8Array(PNG.sync.write(png)), contentType: "image/png" };
    const close = await tools.scan({ book: "الوقاية", page: 21, region: { top: 0.3, bottom: 0.4, left: 0, right: 1 } });
    expect(close.mimeType).toBe("image/jpeg");
    expect(close.where).toBe("شرح الوقاية page 21 (printed 40), top 30% to 40%, left 0% to 100% of the page (100×20 of its 100×200 pixels, shown 3.0×)");
  });

  it("refuses a region outside the page before fetching the scan, and one it can't crop", async () => {
    await expect(tools.scan({ book: "الوقاية", page: 21, region: { top: 0.5, bottom: 0.2, left: 0, right: 1 } })).rejects.toThrow(/too small/);
    expect(scan).not.toHaveBeenCalled();
    await expect(tools.scan({ book: "الوقاية", page: 21, region: { top: 0, bottom: 0.5, left: 0, right: 1 } })).rejects.toThrow(/couldn't be read to crop it/);
    scanned = { bytes: new Uint8Array(3), contentType: "image/webp" };
    await expect(tools.scan({ book: "الوقاية", page: 21, region: { top: 0, bottom: 0.5, left: 0, right: 1 } })).rejects.toThrow(/can't be cropped; look at the whole page/);
  });

  it("refuses a scan Claude can't read, saying why", async () => {
    scanned = { bytes: new Uint8Array(3), contentType: "image/heic" };
    await expect(tools.scan({ book: "الوقاية", page: 21 })).rejects.toThrow(/image\/heic file, which can't be shown/);
    scanned = { bytes: new Uint8Array(6 * 1024 * 1024), contentType: "image/png" };
    await expect(tools.scan({ book: "الوقاية", page: 21 })).rejects.toThrow(/too large to show here whole \(6 MB\); look at it in parts with region/);
  });
});

describe("validateEdits", () => {
  it("accepts real replacements", () => {
    expect(validateEdits([{ old: "قال", new: "قالَ" }])).toEqual([{ old: "قال", new: "قالَ" }]);
  });

  it("refuses no edits, an empty old, or an edit that changes nothing", () => {
    expect(() => validateEdits([])).toThrow(ToolError);
    expect(() => validateEdits([{ old: "a", new: "b" }, { old: "", new: "x" }])).toThrow(/Edit 2 has an empty "old"/);
    expect(() => validateEdits([{ old: "a", new: "a" }])).toThrow(/Edit 1 changes nothing/);
  });
});

describe("midadNote", () => {
  it("always starts the note with midad:", () => {
    expect(midadNote("gloss on the wrong word")).toBe("midad: gloss on the wrong word");
    expect(midadNote("  midad: already prefixed ")).toBe("midad: already prefixed");
    expect(midadNote("")).toBe("midad: hand edit");
  });
});

describe("edit", () => {
  it("edits the page's corpus file, then syncs that page", async () => {
    const text = await tools.edit({ book: "الوقاية", page: 21, edits: [{ old: "الماءِ", new: "الماءُ" }], note: "misread haraka" });

    expect(corpus.editText).toHaveBeenCalledWith({ bookId: "wiqaya-1", fileId: "file-21", edits: [{ old: "الماءِ", new: "الماءُ" }], note: "midad: misread haraka" });
    expect(syncPage).toHaveBeenCalledWith({ bookId: "wiqaya-1", fileId: "file-21", edits: [{ old: "الماءِ", new: "الماءُ" }] });
    expect(text).toBe("Edited شرح الوقاية page 21 (printed 40). corpus_restore with rev 12 undoes it. The reader shows the change now.");
  });

  it("validates before calling the corpus", async () => {
    await expect(tools.edit({ book: "الوقاية", page: 21, edits: [], note: "x" })).rejects.toThrow(ToolError);
    expect(corpus.editText).not.toHaveBeenCalled();
  });

  it("passes on a page lookup error", async () => {
    await expect(tools.edit({ book: "nope", page: 21, edits: [{ old: "a", new: "b" }], note: "x" })).rejects.toThrow(/No book matches "nope"/);
  });

  it("explains a failed edit (422) and doesn't sync", async () => {
    corpus.editText.mockResolvedValue({ kind: "failed", failedEdit: 1, reason: "not found" });
    await expect(tools.edit({ book: "الوقاية", page: 21, edits: [{ old: "a", new: "b" }, { old: "c", new: "d" }], note: "x" })).rejects.toThrow(
      /Edit 2 didn't apply \(not found\), so nothing was changed/,
    );
    expect(syncPage).not.toHaveBeenCalled();
  });

  it("says to re-read and retry on a conflict (409)", async () => {
    corpus.editText.mockResolvedValue({ kind: "conflict", message: "changed during edit" });
    await expect(tools.edit({ book: "الوقاية", page: 21, edits: [{ old: "a", new: "b" }], note: "x" })).rejects.toThrow(/Read the page again with corpus_text and retry/);
    expect(syncPage).not.toHaveBeenCalled();
  });

  it("doesn't sync when nothing changed", async () => {
    corpus.editText.mockResolvedValue(edited({ changed: false, revisionId: null }));
    expect(await tools.edit({ book: "الوقاية", page: 21, edits: [{ old: "a", new: "b" }], note: "x" })).toMatch(/Nothing changed/);
    expect(syncPage).not.toHaveBeenCalled();
  });

  it("still reports the edit when the sync fails", async () => {
    syncPage.mockRejectedValue(new Error("offline"));
    expect(await tools.edit({ book: "الوقاية", page: 21, edits: [{ old: "a", new: "b" }], note: "x" })).toMatch(/The edit is saved, but the reader couldn't update yet \(offline\)/);
  });
});

describe("history", () => {
  it("lists the revisions with their revs", async () => {
    corpus.textHistory.mockResolvedValue({
      textEditedAt: Date.UTC(2026, 10, 21, 14, 3),
      revisions: [
        { id: "12", change: "edit", model: null, note: "midad: misread haraka", createdAt: Date.UTC(2026, 10, 21, 14, 3) },
        { id: "3", change: "ocr", model: "gemini-3", note: null, createdAt: Date.UTC(2026, 10, 20, 9, 0) },
      ],
    });
    const text = await tools.history({ book: "الوقاية", page: 21 });
    expect(corpus.textHistory).toHaveBeenCalledWith({ bookId: "wiqaya-1", fileId: "file-21" });
    expect(text).toContain("rev 12\t2026-11-21 14:03\tedit\tmidad: misread haraka");
    expect(text).toContain("rev 3\t2026-11-20 09:00\tre-OCR (gemini-3)");
  });

  it("says when there are no changes", async () => {
    expect(await tools.history({ book: "الوقاية", page: 21 })).toBe("شرح الوقاية page 21 (printed 40) has no recorded changes.");
  });
});

describe("restore", () => {
  it("replaces the whole current text with the text before rev, then syncs", async () => {
    corpus.getText.mockImplementation(async ({ rev }) => (rev === "12" ? "النص القديم" : "النص الجديد"));
    corpus.editText.mockResolvedValue(edited({ revisionId: "13" }));

    const text = await tools.restore({ book: "الوقاية", page: 21, rev: "12" });

    expect(corpus.editText).toHaveBeenCalledWith({
      bookId: "wiqaya-1",
      fileId: "file-21",
      edits: [{ old: "النص الجديد", new: "النص القديم" }],
      note: "midad: restore rev 12",
    });
    expect(syncPage).toHaveBeenCalledOnce();
    expect(text).toBe("Restored شرح الوقاية page 21 (printed 40). corpus_restore with rev 13 undoes this restore. The reader shows the change now.");
  });

  it("does nothing when the page already matches", async () => {
    corpus.getText.mockResolvedValue("same");
    expect(await tools.restore({ book: "الوقاية", page: 21, rev: "12" })).toMatch(/nothing to restore/);
    expect(corpus.editText).not.toHaveBeenCalled();
  });
});

describe("text", () => {
  it("reads the page's corpus text, optionally before a rev", async () => {
    corpus.getText.mockResolvedValue("نص");
    expect(await tools.text({ book: "الوقاية", page: 21, rev: "12" })).toBe("نص");
    expect(corpus.getText).toHaveBeenCalledWith({ bookId: "wiqaya-1", fileId: "file-21", rev: "12" });
  });
});

describe("book", () => {
  it("shows the book's OCR instructions, engine, review setting and pages by state", async () => {
    const text = await tools.book({ book: "الوقاية" });
    expect(text).toContain("شرح الوقاية (wiqaya-1) in the corpus: 30 pages (4 approved, 24 done, 2 queued).");
    expect(text).toContain("OCR engine: default (inkling). Review against the scan: off.");
    expect(text).toContain("Book-specific OCR instructions (the OCR model gets these after the corpus's global rules):\nKeep the matn and sharh apart.");
  });

  it("shows the corpus's global OCR rules, and still answers when they can't be read", async () => {
    expect(await tools.book({ book: "الوقاية" })).toContain("global OCR rules, which every page gets first (read-only; only the book's instructions can be changed):\nRules:\n- Preserve paragraph and line structure reasonably.");
    corpus.ocrPrompt.mockRejectedValueOnce(new Error("404"));
    const text = await tools.book({ book: "الوقاية" });
    expect(text).toContain("global OCR rules couldn't be read just now");
    expect(text).toContain("Keep the matn and sharh apart.");
  });

  it("says when the book has no instructions of its own", async () => {
    corpus.bookDetails.mockResolvedValueOnce({ id: "wiqaya-1", title: "t", created_at: 0, files_total: 1, counts: {}, ocr_instructions: null });
    expect(await tools.book({ book: "الوقاية" })).toContain("has no book-specific OCR instructions");
  });
});

describe("setInstructions", () => {
  it("saves the whole new text and reports it before and after", async () => {
    const text = await tools.setInstructions({ book: "الوقاية", instructions: "  One line per printed line.  " });
    expect(corpus.setInstructions).toHaveBeenCalledWith({ bookId: "wiqaya-1", instructions: "One line per printed line." });
    expect(text).toContain("Before:\nKeep the matn and sharh apart.");
    expect(text).toContain("Now:\nOne line per printed line.");
  });

  it("clears them with empty text, and saves nothing when they already read that", async () => {
    await tools.setInstructions({ book: "الوقاية", instructions: " " });
    expect(corpus.setInstructions).toHaveBeenLastCalledWith({ bookId: "wiqaya-1", instructions: null });
    corpus.setInstructions.mockClear();
    expect(await tools.setInstructions({ book: "الوقاية", instructions: "Keep the matn and sharh apart." })).toMatch(/nothing changed/);
    expect(corpus.setInstructions).not.toHaveBeenCalled();
  });
});

describe("books and videos", () => {
  it("keeps the page tools to books, pointing at the segment tools for a video", async () => {
    await expect(tools.text({ book: "الآجرومية", page: 3 })).rejects.toThrow(/is a video, not a book: .*corpus_segment_text and corpus_segment_edit/);
    await expect(tools.edit({ book: "الآجرومية", page: 3, edits: [{ old: "a", new: "b" }], note: "x" })).rejects.toThrow(ToolError);
    await expect(tools.book({ book: "الآجرومية" })).rejects.toThrow(/is a video, not a book/);
    expect(corpus.editText).not.toHaveBeenCalled();
  });

  it("keeps the segment tools to videos", async () => {
    await expect(tools.segmentText({ video: "الوقاية", segment: 21 })).rejects.toThrow(/شرح الوقاية is a book, not a video: fix its pages with corpus_text and corpus_edit/);
    expect(corpus.getSegment).not.toHaveBeenCalled();
  });
});

describe("segmentText", () => {
  it("shows when the segment is spoken, its words as stored, and the words the speech model was unsure of", async () => {
    expect(await tools.segmentText({ video: "الآجرومية", segment: 3 })).toBe(
      ["شرح الآجرومية ١ segment 3 (at 4:05), spoken 4:05–4:22:", "قال ابن اجروم رحمه الله", "Words the speech model was unsure of: اجروم"].join("\n"),
    );
    expect(corpus.getSegment).toHaveBeenCalledWith({ videoId: "video-1", segmentId: "seg-3", rev: undefined });
  });

  it("reads the words before a rev", async () => {
    corpus.getSegment.mockResolvedValue(corpusSegment({ text: "قال ابن جروم", uncertain: [] }));
    expect(await tools.segmentText({ video: "الآجرومية", segment: 3, rev: "7" })).toBe("شرح الآجرومية ١ segment 3 (at 4:05), spoken 4:05–4:22, as it was before rev 7:\nقال ابن جروم");
    expect(corpus.getSegment).toHaveBeenCalledWith({ videoId: "video-1", segmentId: "seg-3", rev: "7" });
  });
});

describe("segmentEdit", () => {
  it("edits the corpus segment, then stores the returned words and timings with the agent's edits", async () => {
    const text = await tools.segmentEdit({ video: "الآجرومية", segment: 3, edits: [{ old: "اجروم", new: "آجروم" }], note: "misheard name" });

    expect(corpus.editSegment).toHaveBeenCalledWith({ videoId: "video-1", segmentId: "seg-3", change: { edits: [{ old: "اجروم", new: "آجروم" }] }, note: "midad: misheard name" });
    expect(syncSegment).toHaveBeenCalledWith({ bookId: "video-1", segment: corpusSegment({ text: "قال ابن آجروم رحمه الله" }), edits: [{ old: "اجروم", new: "آجروم" }] });
    expect(text).toBe(
      "Edited شرح الآجرومية ١ segment 3 (at 4:05). corpus_segment_restore with rev 7 undoes it. The reader shows the change now, and the word timings follow the new words.",
    );
  });

  it("validates before calling the corpus", async () => {
    await expect(tools.segmentEdit({ video: "الآجرومية", segment: 3, edits: [{ old: "", new: "x" }], note: "x" })).rejects.toThrow(/Edit 1 has an empty "old"/);
    expect(corpus.editSegment).not.toHaveBeenCalled();
  });

  it("explains a failed edit or a refusal, and doesn't sync", async () => {
    corpus.editSegment.mockResolvedValueOnce({ kind: "failed", failedEdit: 0, reason: "not found" });
    await expect(tools.segmentEdit({ video: "الآجرومية", segment: 3, edits: [{ old: "a", new: "b" }], note: "x" })).rejects.toThrow(
      /Edit 1 didn't apply \(not found\), so nothing was changed\. .*corpus_segment_text/,
    );
    corpus.editSegment.mockResolvedValueOnce({ kind: "conflict", message: "The segment changed while editing; re-read it and retry" });
    await expect(tools.segmentEdit({ video: "الآجرومية", segment: 3, edits: [{ old: "a", new: "b" }], note: "x" })).rejects.toThrow(
      /The corpus refused the edit \(The segment changed while editing; re-read it and retry\)\. Nothing was changed\./,
    );
    expect(syncSegment).not.toHaveBeenCalled();
  });

  it("doesn't sync when nothing changed, and still reports an edit the reader couldn't take yet", async () => {
    corpus.editSegment.mockResolvedValueOnce({ kind: "edited", changed: false, revisionId: null, segment: corpusSegment() });
    expect(await tools.segmentEdit({ video: "الآجرومية", segment: 3, edits: [{ old: "a", new: "b" }], note: "x" })).toMatch(/^Nothing changed in شرح الآجرومية ١ segment 3/);
    expect(syncSegment).not.toHaveBeenCalled();
    syncSegment.mockRejectedValueOnce(new Error("Segment seg-3 of video-1 isn't in the library."));
    expect(await tools.segmentEdit({ video: "الآجرومية", segment: 3, edits: [{ old: "a", new: "b" }], note: "x" })).toMatch(/The edit is saved, but the reader couldn't update yet \(Segment seg-3/);
  });
});

describe("segmentHistory", () => {
  it("lists hand edits and reviews with their revs", async () => {
    corpus.segmentHistory.mockResolvedValue({
      textEditedAt: Date.UTC(2026, 11, 7, 10, 0),
      revisions: [
        { id: "7", change: "edit", model: null, note: "midad: misheard name", createdAt: Date.UTC(2026, 11, 7, 10, 0) },
        { id: "2", change: "review", model: "claude-opus-5-5", note: null, createdAt: Date.UTC(2026, 11, 6, 8, 30) },
      ],
    });
    const text = await tools.segmentHistory({ video: "الآجرومية", segment: 3 });
    expect(corpus.segmentHistory).toHaveBeenCalledWith({ videoId: "video-1", segmentId: "seg-3" });
    expect(text).toContain("شرح الآجرومية ١ segment 3 (at 4:05), hand-edited 2026-12-07 10:00 UTC. Changes, newest first:");
    expect(text).toContain("rev 7\t2026-12-07 10:00\tedit\tmidad: misheard name");
    expect(text).toContain("rev 2\t2026-12-06 08:30\treview (claude-opus-5-5)");
    expect(text).toContain("corpus_segment_text with rev shows it, corpus_segment_restore with rev puts it back");
  });

  it("says when there are no changes", async () => {
    expect(await tools.segmentHistory({ video: "الآجرومية", segment: 3 })).toBe("شرح الآجرومية ١ segment 3 (at 4:05) has no recorded changes.");
  });
});

describe("segmentRestore", () => {
  it("puts back the whole text from before rev, then stores the result without edits to follow", async () => {
    corpus.getSegment.mockImplementation(async ({ rev }) => corpusSegment({ text: rev === "7" ? "قال ابن اجروم رحمه الله" : "قال ابن آجروم رحمه الله" }));
    corpus.editSegment.mockResolvedValue({ kind: "edited", changed: true, revisionId: "8", segment: corpusSegment() });

    const text = await tools.segmentRestore({ video: "الآجرومية", segment: 3, rev: "7" });

    expect(corpus.editSegment).toHaveBeenCalledWith({ videoId: "video-1", segmentId: "seg-3", change: { text: "قال ابن اجروم رحمه الله" }, note: "midad: restore rev 7" });
    expect(syncSegment).toHaveBeenCalledWith({ bookId: "video-1", segment: corpusSegment(), edits: null });
    expect(text).toMatch(/^Restored شرح الآجرومية ١ segment 3 \(at 4:05\)\. corpus_segment_restore with rev 8 undoes this restore\./);
  });

  it("does nothing when the segment already matches", async () => {
    expect(await tools.segmentRestore({ video: "الآجرومية", segment: 3, rev: "7" })).toMatch(/nothing to restore/);
    expect(corpus.editSegment).not.toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TextEditResult } from "../shared/corpus";
import type { StoredPage } from "../shared/library";
import { type CorpusTextApi, createCorpusTools, midadNote, ToolError, validateEdits } from "./corpus-tools";

const stored: StoredPage = { bookId: "wiqaya-1", position: 21, number: 40, fileId: "file-21", page: { header: null, matn: [], hashiya: [], glosses: [] }, timing: null };

let corpus: { [K in keyof CorpusTextApi]: ReturnType<typeof vi.fn<CorpusTextApi[K]>> };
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
  };
  syncPage = vi.fn(async () => {});
  scanned = { bytes: new Uint8Array([0xff, 0xd8, 0xff]), contentType: "image/jpeg" };
  scan = vi.fn(async () => scanned);
  tools = createCorpusTools({
    findBook: async (query) => {
      if (query !== "الوقاية") throw new Error(`No book matches "${query}".`);
      return { bookId: "wiqaya-1", title: "شرح الوقاية" };
    },
    findPage: async ({ book, position }) => {
      if (book !== "الوقاية" || position !== 21) throw new Error(`No book matches "${book}".`);
      return stored;
    },
    bookTitle: async () => "شرح الوقاية",
    corpus,
    syncPage,
    scan,
  });
});

describe("scan", () => {
  it("gives the named page's scan as an image Claude can look at", async () => {
    expect(await tools.scan({ book: "الوقاية", page: 21 })).toEqual({ where: "شرح الوقاية page 21 (printed 40)", data: "/9j/", mimeType: "image/jpeg" });
    expect(scan).toHaveBeenCalledWith({ bookId: "wiqaya-1", fileId: "file-21" });
  });

  it("refuses a scan Claude can't read, saying why", async () => {
    scanned = { bytes: new Uint8Array(3), contentType: "image/heic" };
    await expect(tools.scan({ book: "الوقاية", page: 21 })).rejects.toThrow(/image\/heic file, which can't be shown/);
    scanned = { bytes: new Uint8Array(6 * 1024 * 1024), contentType: "image/png" };
    await expect(tools.scan({ book: "الوقاية", page: 21 })).rejects.toThrow(/too large to show here \(6 MB\)/);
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

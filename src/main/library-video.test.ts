import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CorpusSegment, CorpusVideoDetail } from "../shared/corpus";
import { createCorpusClient, type CorpusSource, type ExportProgress, SEGMENT_BATCH, videoFiles } from "./corpus";
import { createLibrary, type Library } from "./library";
import { createAnnotations } from "./annotations";
import { openUserStore } from "./user-store";

const VIDEO: CorpusVideoDetail = {
  id: "v1",
  youtube_id: "ti0Ovt6M0-k",
  url: "https://www.youtube.com/watch?v=ti0Ovt6M0-k",
  title: "شرح الآجرومية ١",
  channel: "قناة الدروس",
  duration_ms: 90_000,
  published_at: null,
  status: "done",
  error: null,
  work_id: null,
  segment_count: 3,
  word_count: 9,
  created_at: 1,
  updated_at: 1,
  chapters: [
    { start_ms: 0, title: "المقدمة" },
    { start_ms: 60_000, title: "باب الكلام" },
  ],
};

const segment = ({ idx, text, chapter }: { idx: number; text: string; chapter: number }): CorpusSegment => {
  const words = text.split(" ");
  const start = idx * 30_000;
  return {
    id: `seg-${idx}`,
    idx,
    start_ms: start,
    end_ms: start + 29_000,
    chapter_idx: chapter,
    text,
    word_times: words.flatMap((_, i) => [start + i * 1000, start + i * 1000 + 800]),
    uncertain: [],
  };
};

const SEGMENTS = [
  segment({ idx: 0, text: "الحمد لله رب", chapter: 0 }),
  segment({ idx: 1, text: "العالمين والصلاة والسلام", chapter: 0 }),
  segment({ idx: 2, text: "الكلام هو اللفظ", chapter: 1 }),
];

class FakeCorpus implements CorpusSource {
  segments = structuredClone(SEGMENTS);
  async getBook(): Promise<never> {
    throw new Error("not a book");
  }
  async exportBook(): Promise<never> {
    throw new Error("not a book");
  }
  async exportVideo(_id: string, { onProgress }: { onProgress?: (progress: ExportProgress) => void } = {}) {
    onProgress?.({ done: this.segments.length, total: this.segments.length });
    return { video: VIDEO, files: videoFiles({ video: VIDEO, segments: this.segments }) };
  }
}

let corpus: FakeCorpus;
let library: Library;
let db: DatabaseSync;

beforeEach(() => {
  corpus = new FakeCorpus();
  db = new DatabaseSync(":memory:");
  library = createLibrary({ db, corpus, now: () => 1000 });
});

describe("importing a lecture video", () => {
  it("stores each segment as a page, with its timings and its chapter's title above the chapter's first segment", async () => {
    const result = await library.importBook({ corpusBookId: "v1", kind: "video" });
    expect(result).toEqual({ bookId: "v1", imported: 3, pending: 0 });

    const book = await library.getBook("v1");
    expect(book).toMatchObject({ kind: "video", youtubeId: "ti0Ovt6M0-k", title: "شرح الآجرومية ١", author: "قناة الدروس" });
    expect(book?.pages.map((p) => [p.position, p.fileId, p.startMs, p.endMs, p.headings.map((h) => h.text)])).toEqual([
      [1, "seg-0", 0, 29_000, ["المقدمة"]],
      [2, "seg-1", 30_000, 59_000, []],
      [3, "seg-2", 60_000, 89_000, ["باب الكلام"]],
    ]);

    const page = await library.getPage({ bookId: "v1", position: 2 });
    expect(page?.page.matn).toEqual([{ kind: "paragraph", text: "العالمين والصلاة والسلام", line: 1 }]);
    expect(page?.timing?.wordTimes).toEqual(SEGMENTS[1]?.word_times);
  });

  it("lists the video as a video on other devices until it's imported there", async () => {
    await library.importBook({ corpusBookId: "v1", kind: "video" });
    const user = openUserStore({ db });
    expect(user.row({ table: "library", id: "v1" })).toMatchObject({ kind: "video", title: "شرح الآجرومية ١" });
    db.prepare("DELETE FROM pages WHERE book_id = 'v1'").run();
    db.prepare("DELETE FROM books WHERE book_id = 'v1'").run();
    expect(await library.waitingBooks()).toEqual([{ bookId: "v1", kind: "video", title: "شرح الآجرومية ١", author: "قناة الدروس", addedAt: 1000 }]);
  });

  it("refreshes edited segments from the corpus, moving notes with their words and taking the new timings", async () => {
    await library.importBook({ corpusBookId: "v1", kind: "video" });
    const annotations = createAnnotations({ db });
    const word = (w: number) => ({ line: 1, word: w });
    await annotations.addHighlight({ bookId: "v1", position: 2, span: { part: "matn", start: word(3), end: word(3) }, color: "yellow" });

    const edited = segment({ idx: 1, text: "رب العالمين والصلاة والسلام", chapter: 0 });
    corpus.segments[1] = edited;
    const preview = await library.previewSync({ bookId: "v1" });
    expect(preview).toMatchObject({ newPages: [], changedPages: [{ fileId: "seg-1", number: 2, position: 2 }], pending: 0 });
    // The segment's words diff like a page's, so the sync dialog can show them.
    expect(preview.changedPages[0]?.diff.map((l) => l.words.map((w) => [w.change, w.text]))).toEqual([
      [["added", "رب"], ["same", "العالمين"], ["same", "والصلاة"], ["same", "والسلام"]],
    ]);

    await library.syncBook({ bookId: "v1", mode: "overwrite", fileIds: ["seg-1"] });
    const page = await library.getPage({ bookId: "v1", position: 2 });
    expect(page?.timing?.wordTimes).toEqual(edited.word_times);
    const { highlights } = await annotations.listForPage({ bookId: "v1", position: 2 });
    expect(highlights.map((h) => [h.span.start.word, h.quote, h.stale])).toEqual([[4, "والسلام", false]]);
  });

  it("takes one segment's edited words and timings as Ask AI's edit returned them, keeping its chapter and moving notes with their words", async () => {
    await library.importBook({ corpusBookId: "v1", kind: "video" });
    const exportVideo = vi.spyOn(corpus, "exportVideo");
    const annotations = createAnnotations({ db });
    const before = await library.getPage({ bookId: "v1", position: 1 });
    const line = before?.page.matn.find((b) => b.kind === "paragraph")?.line ?? 0;
    await annotations.addHighlight({ bookId: "v1", position: 1, span: { part: "matn", start: { line, word: 3 }, end: { line, word: 3 } }, color: "yellow" });

    const edited = segment({ idx: 0, text: "إن الحمد لله رب", chapter: 0 });
    await library.applySegment({ bookId: "v1", segment: edited, edits: [{ old: "الحمد", new: "إن الحمد" }] });

    expect(exportVideo).not.toHaveBeenCalled();
    const page = await library.getPage({ bookId: "v1", position: 1 });
    expect(page?.page.matn).toEqual([
      { kind: "heading", level: 2, text: "المقدمة", line: expect.any(Number) },
      { kind: "paragraph", text: "إن الحمد لله رب", line },
    ]);
    expect(page?.timing).toEqual({ startMs: 0, endMs: 29_000, wordTimes: edited.word_times, uncertain: [] });
    const { highlights } = await annotations.listForPage({ bookId: "v1", position: 1 });
    expect(highlights.map((h) => [h.span.start.word, h.quote, h.stale])).toEqual([[4, "رب", false]]);
    expect((await library.getBook("v1"))?.pages[0]?.headings.map((h) => h.text)).toEqual(["المقدمة"]);
  });

  it("refuses a segment that isn't in the library", async () => {
    await library.importBook({ corpusBookId: "v1", kind: "video" });
    await expect(library.applySegment({ bookId: "v1", segment: { ...segment({ idx: 9, text: "كلام", chapter: 1 }), id: "seg-x" }, edits: null })).rejects.toThrow(/isn't in the library/);
  });
});

describe("the corpus client", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("pages through a video's segments until next_from is null", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        const { pathname, searchParams } = new URL(url);
        if (pathname === "/api/videos/v1") return Response.json({ success: true, video: VIDEO, segments: [], review_queue: [] });
        const from = Number(searchParams.get("from"));
        return Response.json({ success: true, segments: SEGMENTS.slice(from, from + 2), next_from: from + 2 < SEGMENTS.length ? from + 2 : null });
      }),
    );
    const progress: ExportProgress[] = [];
    const { files } = await createCorpusClient({ endpoint: "https://corpus.test", key: "k" }).exportVideo("v1", { onProgress: (p) => progress.push(p) });
    expect(urls).toEqual([
      "https://corpus.test/api/videos/v1",
      `https://corpus.test/api/videos/v1/segments?from=0&limit=${SEGMENT_BATCH}`,
      `https://corpus.test/api/videos/v1/segments?from=2&limit=${SEGMENT_BATCH}`,
    ]);
    expect(files.map((f) => f.file_id)).toEqual(["seg-0", "seg-1", "seg-2"]);
    expect(progress).toEqual([
      { done: 2, total: 3 },
      { done: 3, total: 3 },
    ]);
  });

  it("refuses a video that isn't transcribed yet", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: true, video: { ...VIDEO, status: "transcribing" } })));
    await expect(createCorpusClient({ endpoint: "https://corpus.test", key: "k" }).exportVideo("v1")).rejects.toThrow("isn't transcribed yet");
  });
});

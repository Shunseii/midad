import type {
  BookWithStatus,
  CorpusBookDetails,
  CorpusBookListing,
  CorpusSegment,
  CorpusVideo,
  CorpusVideoDetail,
  CorpusVideoListing,
  ExportFile,
  SegmentEditResult,
  SegmentHistory,
  TextEdit,
  TextEditResult,
  TextHistory,
  Work,
} from "../shared/corpus";
import { segmentSource, type SegmentTiming } from "../shared/video";

/** Files fetched so far out of the book's latest file count. */
export interface ExportProgress {
  done: number;
  total: number;
}

/** A video segment as a page to store: its text laid out as a page, and when its words are spoken. */
export type VideoFile = ExportFile & { text: string; timing: SegmentTiming };

export interface VideoExport {
  video: CorpusVideoDetail;
  files: VideoFile[];
}

/** What the library needs from a book source. The corpus is the only one today. */
export interface CorpusSource {
  getBook(id: string): Promise<{ id: string; title: string; work: { name: string; author: string | null } | null }>;
  exportBook(id: string, options?: { onProgress?: (progress: ExportProgress) => void }): Promise<ExportFile[]>;
  /** Sources without lecture videos (the CLI, tests) leave it out. */
  exportVideo?(id: string, options?: { onProgress?: (progress: ExportProgress) => void }): Promise<VideoExport>;
}

/** Segments per request: the most the API gives at once. */
export const SEGMENT_BATCH = 100;

/** Each segment as a page, with its chapter's title above the first segment of each chapter. */
export const videoFiles = ({ video, segments }: { video: CorpusVideoDetail; segments: CorpusSegment[] }): VideoFile[] => {
  const ordered = [...segments].sort((a, b) => a.idx - b.idx);
  return ordered.map((s, i) => {
    const startsChapter = s.chapter_idx !== null && s.chapter_idx !== (ordered[i - 1]?.chapter_idx ?? null);
    const chapter = startsChapter ? (video.chapters?.[s.chapter_idx ?? -1]?.title ?? null) : null;
    return {
      file_id: s.id,
      page_number: s.idx + 1,
      role: null,
      order_hint: s.start_ms,
      state: "done",
      text: segmentSource({ text: s.text, chapter }),
      timing: { startMs: s.start_ms, endMs: s.end_ms, wordTimes: s.word_times, uncertain: s.uncertain },
    };
  });
};

/** Files per export request; each batch reports progress. */
export const EXPORT_BATCH = 50;

export class CorpusError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "CorpusError";
  }
}

const jsonOrNull = <T>(text: string): T | null => {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
};

/** A segment of a video in the corpus: the video is the library book, the segment a page's file. */
export interface SegmentRef {
  videoId: string;
  segmentId: string;
}

const READY_STATES =["done", "needs_review", "approved"] as const;

export const createCorpusClient = ({ endpoint, key }: { endpoint: string; key: string }) => {
  const base = endpoint.replace(/\/+$/, "");

  const get = async <T>(path: string): Promise<T> => {
    const res = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${key}` } });
    if (!res.ok) throw new CorpusError(res.status, `${res.status} ${await res.text().catch(() => res.statusText)}`);
    return (await res.json()) as T;
  };

  const fail = async (res: Response) => new CorpusError(res.status, `${res.status} ${await res.text().catch(() => res.statusText)}`);

  const filePath = ({ bookId, fileId }: { bookId: string; fileId: string }) =>
    `${base}/api/books/${encodeURIComponent(bookId)}/files/${encodeURIComponent(fileId)}`;

  const segmentPath = ({ videoId, segmentId }: SegmentRef) => `/api/videos/${encodeURIComponent(videoId)}/segments/${encodeURIComponent(segmentId)}`;

  const listWorks = async () => (await get<{ works: Work[] }>("/api/works")).works;

  const client = {
    async listBooks(): Promise<CorpusBookListing[]> {
      const [books, works] = await Promise.all([
        get<{ books: BookWithStatus[] }>("/api/books").then((r) => r.books),
        listWorks(),
      ]);
      const workById = new Map(works.map((w) => [w.id, w]));
      return books.map((b) => {
        const work = b.work_id ? workById.get(b.work_id) : undefined;
        return {
          id: b.id,
          title: work?.name ?? b.title,
          author: work?.author ?? null,
          workTitle: work && b.title !== work.name ? b.title : null,
          pagesTotal: b.files_total,
          pagesReady: READY_STATES.reduce((n, s) => n + (b.counts[s] ?? 0), 0),
        };
      });
    },

    async getBook(id: string) {
      const book = (await get<{ book: BookWithStatus }>(`/api/books/${id}`)).book;
      const work = book.work_id ? (await listWorks()).find((w) => w.id === book.work_id) : undefined;
      return {
        id: book.id,
        title: book.title,
        work: work ? { name: work.name, author: work.author ?? null } : null,
      };
    },

    async ocrPrompt(): Promise<string> {
      return (await get<{ system_prompt: string }>("/api/ocr/prompt")).system_prompt;
    },
    async bookDetails(id: string): Promise<CorpusBookDetails> {
      return (await get<{ book: CorpusBookDetails }>(`/api/books/${encodeURIComponent(id)}`)).book;
    },

    /** Replaces the book's OCR instructions; null clears them. Pages already transcribed stay as they are. */
    async setInstructions({ bookId, instructions }: { bookId: string; instructions: string | null }): Promise<void> {
      const res = await fetch(`${base}/api/books/${encodeURIComponent(bookId)}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ocr_instructions: instructions }),
      });
      if (!res.ok) throw await fail(res);
    },

    /** The book's files in batches, so a long book reports progress as it arrives. */
    async exportBook(id: string, { onProgress }: { onProgress?: (progress: ExportProgress) => void } = {}): Promise<ExportFile[]> {
      const files = new Map<string, ExportFile>();
      let cursor: string | null = null;
      do {
        const query: string = cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`;
        const batch = await get<{ files: ExportFile[]; files_total: number; next_cursor: string | null }>(
          `/api/books/${encodeURIComponent(id)}/export?limit=${EXPORT_BATCH}${query}`,
        );
        for (const f of batch.files) files.set(f.file_id, f);
        cursor = batch.next_cursor;
        onProgress?.({ done: files.size, total: Math.max(batch.files_total, files.size) });
      } while (cursor !== null);
      return [...files.values()];
    },

    /** The page's original scan image. */
    async fetchScan({ bookId, fileId }: { bookId: string; fileId: string }): Promise<{ bytes: Uint8Array; contentType: string }> {
      const res = await fetch(`${base}/api/books/${encodeURIComponent(bookId)}/files/${encodeURIComponent(fileId)}/image`, {
        headers: { Authorization: `Bearer ${key}` },
      });
      if (!res.ok) throw new CorpusError(res.status, `${res.status} ${await res.text().catch(() => res.statusText)}`);
      return { bytes: new Uint8Array(await res.arrayBuffer()), contentType: res.headers.get("content-type")?.split(";")[0] ?? "image/jpeg" };
    },

    /** The page's current text, or with `rev` the text just before that change. */
    async getText({ bookId, fileId, rev }: { bookId: string; fileId: string; rev?: string }): Promise<string> {
      const query = rev === undefined ? "" : `?rev=${encodeURIComponent(rev)}`;
      const res = await fetch(`${filePath({ bookId, fileId })}/text${query}`, { headers: { Authorization: `Bearer ${key}` } });
      if (!res.ok) throw await fail(res);
      return res.text();
    },

    /** Hand-edits the page's text. All or nothing: a failed edit or a conflict changes nothing. */
    async editText({ bookId, fileId, edits, note }: { bookId: string; fileId: string; edits: TextEdit[]; note: string }): Promise<TextEditResult> {
      const res = await fetch(`${filePath({ bookId, fileId })}/text`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ edits, note }),
      });
      if (res.status === 422) {
        const body = (await res.json()) as { failed_edit: number; reason: string };
        return { kind: "failed", failedEdit: body.failed_edit, reason: body.reason };
      }
      if (res.status === 409) return { kind: "conflict", message: await res.text().catch(() => res.statusText) };
      if (!res.ok) throw await fail(res);
      const body = (await res.json()) as { changed: boolean; revision_id: string | number | null; text_edited_at: number | null };
      return {
        kind: "edited",
        changed: body.changed,
        revisionId: body.revision_id === null ? null : String(body.revision_id),
        textEditedAt: body.text_edited_at,
      };
    },

    async textHistory({ bookId, fileId }: { bookId: string; fileId: string }): Promise<TextHistory> {
      const res = await fetch(`${filePath({ bookId, fileId })}/text/history`, { headers: { Authorization: `Bearer ${key}` } });
      if (!res.ok) throw await fail(res);
      const body = (await res.json()) as {
        text_edited_at: number | null;
        revisions: { id: string | number; change: "edit" | "ocr"; model: string | null; note: string | null; created_at: number }[];
      };
      return {
        textEditedAt: body.text_edited_at,
        revisions: body.revisions.map((r) => ({ id: String(r.id), change: r.change, model: r.model ?? null, note: r.note ?? null, createdAt: r.created_at })),
      };
    },

    /** The segment as stored, or with `rev` its text and timings just before that change. */
    async getSegment({ videoId, segmentId, rev }: SegmentRef & { rev?: string }): Promise<CorpusSegment> {
      const query = rev === undefined ? "" : `?rev=${encodeURIComponent(rev)}`;
      return (await get<{ segment: CorpusSegment }>(`${segmentPath({ videoId, segmentId })}${query}`)).segment;
    },

    /** Hand-edits the segment's words by find-and-replace, or replaces them all with `text`. All or nothing; the corpus carries the word timings over. */
    async editSegment({ videoId, segmentId, change, note }: SegmentRef & { change: { edits: TextEdit[] } | { text: string }; note: string }): Promise<SegmentEditResult> {
      const res = await fetch(`${base}${segmentPath({ videoId, segmentId })}/text`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ ...change, note }),
      });
      if (res.status === 422 || res.status === 409) {
        const raw = await res.text().catch(() => res.statusText);
        const body = jsonOrNull<{ failed_edit?: number; reason?: string; error?: string }>(raw);
        if (typeof body?.failed_edit === "number") return { kind: "failed", failedEdit: body.failed_edit, reason: body.reason ?? "not applied" };
        return { kind: "conflict", message: body?.error ?? raw };
      }
      if (!res.ok) throw await fail(res);
      const body = (await res.json()) as { changed: boolean; revision_id: string | number | null; segment: CorpusSegment };
      return { kind: "edited", changed: body.changed, revisionId: body.revision_id === null ? null : String(body.revision_id), segment: body.segment };
    },

    async segmentHistory({ videoId, segmentId }: SegmentRef): Promise<SegmentHistory> {
      const body = await get<{
        text_edited_at: number | null;
        revisions: { id: string | number; change: "edit" | "review"; model: string | null; note: string | null; created_at: number }[];
      }>(`${segmentPath({ videoId, segmentId })}/history`);
      return {
        textEditedAt: body.text_edited_at,
        revisions: body.revisions.map((r) => ({ id: String(r.id), change: r.change, model: r.model ?? null, note: r.note ?? null, createdAt: r.created_at })),
      };
    },

    async listVideos(): Promise<CorpusVideoListing[]> {
      const { videos } = await get<{ videos: CorpusVideo[] }>("/api/videos");
      return videos.map((v) => ({
        id: v.id,
        youtubeId: v.youtube_id,
        title: v.title,
        channel: v.channel,
        durationMs: v.duration_ms,
        status: v.status,
        error: v.error,
        segmentCount: v.segment_count,
      }));
    },

    /** The video and every segment with its word timings, a page of segments at a time. */
    async exportVideo(id: string, { onProgress }: { onProgress?: (progress: ExportProgress) => void } = {}): Promise<VideoExport> {
      const path = `/api/videos/${encodeURIComponent(id)}`;
      const { video } = await get<{ video: CorpusVideoDetail }>(path);
      if (video.status !== "done") throw new Error(`"${video.title}" isn't transcribed yet (${video.status}).`);
      const segments = new Map<string, CorpusSegment>();
      let from: number | null = 0;
      while (from !== null) {
        const batch: { segments: CorpusSegment[]; next_from: number | null } = await get(`${path}/segments?from=${from}&limit=${SEGMENT_BATCH}`);
        for (const s of batch.segments) segments.set(s.id, s);
        from = batch.next_from;
        onProgress?.({ done: segments.size, total: Math.max(video.segment_count, segments.size) });
      }
      return { video, files: videoFiles({ video, segments: [...segments.values()] }) };
    },

    async ping(): Promise<void> {
      await get("/api/books");
    },
  };

  return client satisfies CorpusSource;
};

export type CorpusClient = ReturnType<typeof createCorpusClient>;

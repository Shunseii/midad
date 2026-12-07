// The subset of the arabic-digitization API types Midad uses. Copied from
// packages/shared in that repo rather than linked, since Midad is a separate
// repo; keep field names identical so responses parse without mapping.

export type FileState =
  | "captured"
  | "queued"
  | "processing"
  | "rate_limited"
  | "done"
  | "needs_review"
  | "approved"
  | "failed";

export interface Work {
  id: string;
  name: string;
  author?: string | null;
  created_at: number;
  tags: string[];
}

export interface BookWithStatus {
  id: string;
  title: string;
  created_at: number;
  work_id?: string | null;
  files_total: number;
  counts: Partial<Record<FileState, number>>;
}

/** A corpus book's settings and progress, as GET /api/books/:id gives them. */
export interface CorpusBookDetails extends BookWithStatus {
  /** Book-specific notes the OCR model gets after the global rules; null when there are none. */
  ocr_instructions?: string | null;
  ocr_engine?: string | null;
  paused?: boolean;
  review_enabled?: boolean;
}

export interface ExportFile {
  file_id: string;
  page_number: number | null;
  role: string | null;
  order_hint: number | null;
  state: FileState;
  text: string | null;
}

export interface CorpusBookListing {
  id: string;
  title: string;
  author: string | null;
  workTitle: string | null;
  pagesTotal: number;
  pagesReady: number;
}

export interface TextEdit {
  old: string;
  new: string;
}

export type TextEditResult =
  | { kind: "edited"; changed: boolean; revisionId: string | null; textEditedAt: number | null }
  /** 422: edit number `failedEdit` (from 0) didn't apply, so none did. */
  | { kind: "failed"; failedEdit: number; reason: string }
  /** 409: the page isn't done, or it changed during the edit. */
  | { kind: "conflict"; message: string };

export interface TextRevision {
  /** Addresses the text as it was just before this change. */
  id: string;
  change: "edit" | "ocr";
  model: string | null;
  note: string | null;
  createdAt: number;
}

export interface TextHistory {
  textEditedAt: number | null;
  /** Newest first. */
  revisions: TextRevision[];
}

export type VideoStatus = "transcribing" | "processing" | "done" | "failed";

/** A lecture video in the corpus, as GET /api/videos lists it. */
export interface CorpusVideo {
  id: string;
  youtube_id: string;
  url: string;
  title: string;
  channel: string | null;
  duration_ms: number;
  published_at: number | null;
  status: VideoStatus;
  error: string | null;
  work_id: string | null;
  segment_count: number;
  word_count: number;
  created_at: number;
  updated_at: number;
}

/** GET /api/videos/:id: the video with its chapters (from timestamped lines in its description). */
export interface CorpusVideoDetail extends CorpusVideo {
  chapters: { start_ms: number; title: string }[] | null;
}

/**
 * One segment of a video's transcript, a run of whole sentences. Its id never changes, even
 * after edits and reviews. `word_times` is [start0, end0, start1, end1, ...] in ms from the start
 * of the video; word i of text.trim().split(/\s+/) is pair i.
 */
export interface CorpusSegment {
  id: string;
  idx: number;
  start_ms: number;
  end_ms: number;
  chapter_idx: number | null;
  text: string;
  word_times: number[];
  uncertain: number[];
}

export type SegmentEditResult =
  /** The segment as it now stands, with the timings the corpus carried over to its new words. */
  | { kind: "edited"; changed: boolean; revisionId: string | null; segment: CorpusSegment }
  /** 422: edit number `failedEdit` (from 0) didn't apply, so none did. */
  | { kind: "failed"; failedEdit: number; reason: string }
  /** 409: the segment changed during the edit; or a 422 without a failed edit, such as a text left empty. */
  | { kind: "conflict"; message: string };

export interface SegmentRevision {
  /** Addresses the text and timings as they were just before this change. */
  id: string;
  /** A hand edit, or the corpus's review correcting misheard words. */
  change: "edit" | "review";
  model: string | null;
  note: string | null;
  createdAt: number;
}

export interface SegmentHistory {
  textEditedAt: number | null;
  /** Newest first. */
  revisions: SegmentRevision[];
}

export interface CorpusVideoListing {
  id: string;
  youtubeId: string;
  title: string;
  channel: string | null;
  durationMs: number;
  status: VideoStatus;
  error: string | null;
  segmentCount: number;
}

import type { DatabaseSync } from "node:sqlite";
import type { CorpusSegment, ExportFile, FileState } from "../shared/corpus";
import type {
  BookDetail,
  BookKind,
  ImportProgress,
  ImportResult,
  LibraryBook,
  ScrollAnchor,
  StoredPage,
  SyncPreview,
  SyncPreviewWithDiff,
  SyncResult,
  WaitingBook,
} from "../shared/library";
import { lineSpan, type Span } from "../shared/annotations";
import type { TextEdit } from "../shared/corpus";
import { bookIndex } from "../shared/fihris";
import type { SyncInput } from "../shared/ipc";
import { realignPage, type WordAt } from "../shared/realign";
import { parsePage } from "../shared/page";
import type { CorpusSource } from "./corpus";
import { segmentSource, type SegmentTiming } from "../shared/video";
import { pageNoteId, tidyHarakat } from "./annotations";
import { bookmarkId } from "./bookmarks";
import { dropRemovedBook } from "./book-removal";
import { migrateLegacyTable, openUserStore, textRev, type UserStore } from "./user-store";

/**
 * Midad's local library: imported books and their parsed pages. This is the
 * source of truth for reading, agent tools and Ask AI. Only importBook,
 * previewSync and syncBook talk to the corpus.
 *
 * Pages are parsed from `source` whenever they're read, so a parser fix reaches
 * every stored page without a migration. The `header`, `matn` and `hashiya`
 * columns keep the parse from import time and nothing reads them.
 */

/** Enough of a first line to fill the scrubber preview; the rest is cut off anyway. */
const FIRST_LINE_MAX = 160;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS books (
  book_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  author TEXT,
  edition TEXT,
  imported_at INTEGER NOT NULL,
  synced_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pages (
  book_id TEXT NOT NULL REFERENCES books(book_id) ON DELETE CASCADE,
  file_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  number INTEGER,
  order_hint INTEGER,
  header TEXT,
  matn TEXT NOT NULL,
  hashiya TEXT NOT NULL,
  source TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (book_id, file_id)
);
CREATE INDEX IF NOT EXISTS pages_by_position ON pages (book_id, position);
`;

/** Adds a column an older library file lacks. Another process (the CLI) may add it at the same moment. */
const addColumn = ({ db, table, column, definition }: { db: DatabaseSync; table: string; column: string; definition: string }) => {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (columns.some((c) => c.name === column)) return;
  try {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  } catch (err) {
    if (!(err instanceof Error && err.message.includes("duplicate column"))) throw err;
  }
};

/** Lecture videos live in the same tables as books: a kind, the YouTube id, and each segment's word timings with its page. */
const addVideoColumns = (db: DatabaseSync) => {
  addColumn({ db, table: "books", column: "kind", definition: "TEXT NOT NULL DEFAULT 'book'" });
  addColumn({ db, table: "books", column: "youtube_id", definition: "TEXT" });
  addColumn({ db, table: "pages", column: "timing", definition: "TEXT" });
};

const parseTiming = (raw: string | null): SegmentTiming | null => {
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as SegmentTiming;
    return Array.isArray(value.wordTimes) ? value : null;
  } catch {
    return null;
  }
};

const addProgressAnchor = (db: DatabaseSync) => {
  const columns = db.prepare("PRAGMA table_info(progress)").all() as { name: string }[];
  if (!columns.some((c) => c.name === "anchor")) db.exec("ALTER TABLE progress ADD COLUMN anchor TEXT");
};

const isScrollAnchor = (value: unknown): value is ScrollAnchor => {
  if (typeof value !== "object" || value === null) return false;
  const { part, line, word, offset } = value as Record<string, unknown>;
  return (part === "matn" || part === "hashiya") && Number.isInteger(line) && Number.isInteger(word) && typeof offset === "number" && Number.isFinite(offset);
};

const parseAnchor = (raw: string | null): ScrollAnchor | null => {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return isScrollAnchor(value) ? value : null;
  } catch {
    return null;
  }
};

/**
 * Progress used to be stored by page position, which a sync renumbers. Re-key each row by the
 * page at that position, or the nearest page if the position is out of range.
 */
const migrateProgressToFileId = (db: DatabaseSync) => {
  const columns = db.prepare("PRAGMA table_info(progress)").all() as { name: string }[];
  if (columns.some((c) => c.name === "file_id")) return;
  const rows = db.prepare("SELECT book_id, position, updated_at FROM progress").all() as {
    book_id: string;
    position: number;
    updated_at: number;
  }[];
  const nearestPage = db.prepare(
    "SELECT file_id FROM pages WHERE book_id = ? ORDER BY ABS(position - ?), position LIMIT 1",
  );
  // Runs inside the user store migration's transaction.
  const own = !db.isTransaction;
  if (own) db.exec("BEGIN");
  try {
    db.exec(`CREATE TABLE progress_by_page (
      book_id TEXT PRIMARY KEY REFERENCES books(book_id) ON DELETE CASCADE,
      file_id TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )`);
    const insert = db.prepare("INSERT INTO progress_by_page (book_id, file_id, updated_at) VALUES (?, ?, ?)");
    for (const row of rows) {
      const page = nearestPage.get(row.book_id, row.position) as { file_id: string } | undefined;
      if (page) insert.run(row.book_id, page.file_id, row.updated_at);
    }
    db.exec("DROP TABLE progress");
    db.exec("ALTER TABLE progress_by_page RENAME TO progress");
    if (own) db.exec("COMMIT");
  } catch (err) {
    if (own) db.exec("ROLLBACK");
    throw err;
  }
};

interface PageRow {
  book_id: string;
  file_id: string;
  position: number;
  number: number | null;
  order_hint: number | null;
  header: string | null;
  matn: string;
  hashiya: string;
  source: string;
  timing: string | null;
}

interface BookRow {
  book_id: string;
  kind: BookKind;
  youtube_id: string | null;
  title: string;
  author: string | null;
  edition: string | null;
  imported_at: number;
  synced_at: number;
  page_count: number;
}

/** Reading progress from before the user store, brought up to date and copied in once. */
const legacyProgress = (db: DatabaseSync) => {
  migrateProgressToFileId(db);
  addProgressAnchor(db);
  const rows = db.prepare("SELECT pr.*, p.source FROM progress pr LEFT JOIN pages p ON p.book_id = pr.book_id AND p.file_id = pr.file_id").all() as {
    book_id: string;
    file_id: string;
    updated_at: number;
    anchor: string | null;
    source: string | null;
  }[];
  return rows.map((r) => ({
    table: "progress" as const,
    id: r.book_id,
    row: { fileId: r.file_id, updatedAt: r.updated_at, anchor: r.anchor, textRev: r.source === null ? "" : textRev(r.source) },
    at: r.updated_at,
  }));
};

/** Which books are in the library, from the books imported before the user store. Their text stays in SQLite. */
const legacyMembership = (db: DatabaseSync) =>
  (db.prepare("SELECT book_id, title, author, imported_at FROM books").all() as { book_id: string; title: string; author: string | null; imported_at: number }[]).map((b) => ({
    table: "library" as const,
    id: b.book_id,
    // The title and author let a device without the book's text name it.
    row: { addedAt: b.imported_at, title: b.title, author: b.author },
    at: b.imported_at,
  }));

/**
 * Names library entries that have no title, from the book's copy here. Builds before titles were
 * synced entered books with only `addedAt`, and the migration that adds titles runs once, so
 * those entries stayed unnamed on every device without the book's text.
 */
export const nameUnnamedEntries = ({ db, user }: { db: DatabaseSync; user: UserStore }): number => {
  const books = db.prepare("SELECT book_id, title, author FROM books").all() as { book_id: string; title: string; author: string | null }[];
  const unnamed = books.filter((b) => {
    const entry = user.row({ table: "library", id: b.book_id });
    return entry && typeof entry.title !== "string";
  });
  if (unnamed.length === 0) return 0;
  user.store.transaction(() => {
    for (const b of unnamed) user.store.setPartialRow("library", b.book_id, { title: b.title, ...(b.author ? { author: b.author } : {}) });
  });
  return unnamed.length;
};

const byCorpusOrder = (
  a: { number: number | null; orderHint: number | null; fileId: string },
  b: { number: number | null; orderHint: number | null; fileId: string },
): number => {
  const nullsLast = (x: number | null, y: number | null) =>
    x === y ? 0 : x === null ? 1 : y === null ? -1 : x - y;
  return nullsLast(a.number, b.number) || nullsLast(a.orderHint, b.orderHint) || a.fileId.localeCompare(b.fileId);
};

const TRANSCRIBED: readonly FileState[] = ["done", "needs_review", "approved"];

/** A page to store: one with text, or one the corpus finished with nothing on it to transcribe (a blank page, or one left out by the book's instructions). */
const isReady = (f: ExportFile): f is ExportFile & { text: string } =>
  typeof f.text === "string" && (f.text.trim().length > 0 || TRANSCRIBED.includes(f.state));

export const createLibrary = ({
  db,
  corpus,
  now = Date.now,
  onRepinned,
  scansDir,
  onBookDropped,
}: {
  db: DatabaseSync;
  corpus: CorpusSource;
  now?: () => number;
  /** Where page scans are cached, cleared for a book removed on another device. */
  scansDir?: string;
  /** Called between moving the user store's pins and writing the new text: a seam for crash tests. */
  onRepinned?: () => void;
  /** Called after dropping the pages of a book removed on another device. */
  onBookDropped?: (bookId: string) => void;
}) => {
  const user = openUserStore({ db });
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  addVideoColumns(db);
  migrateLegacyTable({ user, db, table: "progress", rows: () => legacyProgress(db) });
  migrateLegacyTable({ user, db, table: "books", rows: () => legacyMembership(db) });
  nameUnnamedEntries({ db, user });
  user.afterMerge({ name: "unnamed-books", hook: () => nameUnnamedEntries({ db, user }) });

  // A book removed on another device (or by a process that died before dropping its pages) leaves
  // its library entry deleted: its pages here go too, so it neither stays nor comes back as waiting.
  const hasLocalCopy = (bookId: string) => db.prepare("SELECT 1 FROM books WHERE book_id = ?").get(bookId) !== undefined;
  const removedElsewhere = new Set<string>();
  user.store.addRowListener("library", null, (_store, _table, bookId) => {
    if (!user.row({ table: "library", id: bookId })) removedElsewhere.add(bookId);
  });
  const dropRemoved = ({ announce }: { announce: boolean }) => {
    for (const bookId of removedElsewhere) {
      if (hasLocalCopy(bookId) && !user.row({ table: "library", id: bookId })) {
        dropRemovedBook({ db, user, bookId, scansDir });
        if (announce) onBookDropped?.(bookId);
      }
    }
    removedElsewhere.clear();
  };
  user.afterMerge({ name: "removed-books", hook: () => dropRemoved({ announce: true }) });
  const unlisted = (db.prepare("SELECT book_id FROM books").all() as { book_id: string }[]).filter(({ book_id }) => !user.row({ table: "library", id: book_id }));
  if (unlisted.length > 0) {
    // Only a deleted entry counts: a book never entered in the store stays.
    const entries = user.store.getMergeableContent()[0][0].library?.[0] ?? {};
    for (const { book_id } of unlisted) if (entries[book_id]) removedElsewhere.add(book_id);
    // Nothing is showing the library yet.
    dropRemoved({ announce: false });
  }

  const transaction = <T>(fn: () => T): T => {
    db.exec("BEGIN");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  };

  const insertPage = db.prepare(
    `INSERT INTO pages (book_id, file_id, position, number, order_hint, header, matn, hashiya, source, updated_at, timing)
     VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const updatePage = db.prepare(
    `UPDATE pages SET number = ?, order_hint = ?, header = ?, matn = ?, hashiya = ?, source = ?, updated_at = ?, timing = ?
     WHERE book_id = ? AND file_id = ?`,
  );

  const writePage = (bookId: string, f: ExportFile & { text: string; timing?: SegmentTiming }, mode: "insert" | "update") => {
    const page = parsePage(f.text);
    const fields = [JSON.stringify(page.matn), JSON.stringify(page.hashiya), f.text, now(), f.timing ? JSON.stringify(f.timing) : null] as const;
    if (mode === "insert") {
      insertPage.run(bookId, f.file_id, f.page_number, f.order_hint, page.header, ...fields);
    } else {
      updatePage.run(f.page_number, f.order_hint, page.header, ...fields, bookId, f.file_id);
    }
  };

  /**
   * Moves what the reader pinned to words on a page (highlights, notes, harakat, the last-read
   * marker, the saved reading place) to the same words in its new text. Pins whose words can't be
   * followed stay where they were, for the "Text changed" check to flag.
   */
  const realignerFor = ({ before, after, edits }: { before: string; after: string; edits: TextEdit[] | null }) =>
    realignPage({ before: { source: before, page: parsePage(before) }, after: { source: after, page: parsePage(after) }, edits });

  /**
   * Moves the pins kept in the user store. Only rows pinned to the "before" text move, and each is
   * stamped with the "after" text's rev, so running it again (after a crash, or on another device
   * that already received the moved rows) moves nothing twice.
   */
  const repinUserStore = ({ bookId, fileId, before, after, edits }: { bookId: string; fileId: string; before: string; after: string; edits: TextEdit[] | null }) => {
    const realign = realignerFor({ before, after, edits });
    const [beforeRev, afterRev] = [textRev(before), textRev(after)];
    // Every row is stamped with its page's rev when it's written. One without (copied from an old
    // row whose page wasn't in the library) may be pinned to any text, so it stays put, and the
    // text-changed check flags it if the words under it changed.
    const pinnedBefore = (row: { textRev?: unknown }) => row.textRev === beforeRev;
    const afterPage = parsePage(after);
    const pinned = (table: "highlights" | "notes" | "harakat") => user.rows({ table, ids: user.onPage({ table, bookId, fileId }) }).filter(([, row]) => pinnedBefore(row));
    user.store.transaction(() => {
      for (const table of ["highlights", "notes"] as const) {
        for (const [id, row] of pinned(table)) {
          if (row.kind !== "page") {
            const moved = realign.span(JSON.parse(String(row.span)) as Span);
            // A line note keeps covering its whole line, wherever the line's words went.
            const span = moved && row.kind === "line" ? (lineSpan({ page: afterPage, part: moved.part, line: moved.start.line }) ?? moved) : moved;
            if (span) user.store.setCell(table, id, "span", JSON.stringify(span));
          }
          user.store.setCell(table, id, "textRev", afterRev);
        }
      }
      for (const [id, row] of pinned("harakat")) {
        const moved = realign.word({ part: row.part as WordAt["part"], line: Number(row.line), word: Number(row.word) });
        if (moved) user.store.setPartialRow("harakat", id, { part: moved.part, line: moved.line, word: moved.word });
        user.store.setCell("harakat", id, "textRev", afterRev);
      }
      const marker = user.row({ table: "markers", id: bookId });
      if (marker && marker.fileId === fileId && pinnedBefore(marker)) {
        const moved = realign.word({ part: marker.part as WordAt["part"], line: Number(marker.line), word: Number(marker.word) });
        user.store.setPartialRow("markers", bookId, { ...(moved ?? {}), textRev: afterRev });
      }
      const progress = user.row({ table: "progress", id: bookId });
      if (progress && progress.fileId === fileId && pinnedBefore(progress)) {
        const anchor = typeof progress.anchor === "string" ? parseAnchor(progress.anchor) : null;
        const moved = anchor && realign.word(anchor);
        user.store.setPartialRow("progress", bookId, { ...(anchor && moved ? { anchor: JSON.stringify({ ...anchor, ...moved }) } : {}), textRev: afterRev });
      }
    });
    // Two marks can land on one letter, as SQLite's UNIQUE used to settle with UPDATE OR REPLACE.
    tidyHarakat(user);
  };

  const renumber = (bookId: string) => {
    const rows = db
      .prepare("SELECT file_id, number, order_hint FROM pages WHERE book_id = ?")
      .all(bookId) as unknown as Pick<PageRow, "file_id" | "number" | "order_hint">[];
    const ordered = rows
      .map((r) => ({ fileId: r.file_id, number: r.number, orderHint: r.order_hint }))
      .sort(byCorpusOrder);
    const setPosition = db.prepare("UPDATE pages SET position = ? WHERE book_id = ? AND file_id = ?");
    ordered.forEach((p, i) => setPosition.run(i + 1, bookId, p.fileId));
  };

  const localPages = (bookId: string) =>
    db.prepare("SELECT file_id, position, number, source FROM pages WHERE book_id = ?").all(bookId) as unknown as Pick<
      PageRow,
      "file_id" | "position" | "number" | "source"
    >[];

  /**
   * Moves everything kept about a page to another page of the book, as it stood: re-pinning is
   * separate. A page note or bookmark the other page already has stays; a page note gains the
   * moved one's text.
   */
  const movePageRows = ({ bookId, from, to }: { bookId: string; from: string; to: string }) => {
    user.store.transaction(() => {
      for (const table of ["highlights", "notes", "harakat"] as const) {
        for (const id of user.onPage({ table, bookId, fileId: from })) if (user.row({ table, id })?.kind !== "page") user.store.setCell(table, id, "fileId", to);
      }
      const reId = ({ table, idOf }: { table: "notes" | "bookmarks"; idOf: typeof pageNoteId }) => {
        const [oldId, newId] = [idOf({ bookId, fileId: from }), idOf({ bookId, fileId: to })];
        const moving = user.row({ table, id: oldId });
        if (!moving) return;
        const there = user.row({ table, id: newId });
        if (!there) user.rewriteRow({ table, id: newId, row: { ...moving, fileId: to } });
        else if (table === "notes") user.store.setCell("notes", newId, "body", `${String(there.body)}\n\n${String(moving.body)}`);
        user.store.delRow(table, oldId);
      };
      reId({ table: "notes", idOf: pageNoteId });
      reId({ table: "bookmarks", idOf: bookmarkId });
      for (const table of ["markers", "progress"] as const) {
        if (user.row({ table, id: bookId })?.fileId === from) user.store.setCell(table, bookId, "fileId", to);
      }
      for (const [id, row] of user.rows({ table: "memoryOccurrences" })) {
        if (row.bookId === bookId && row.fileId === from) user.store.setCell("memoryOccurrences", id, "fileId", to);
      }
    });
  };

  const bookExists = (bookId: string) =>
    db.prepare("SELECT 1 FROM books WHERE book_id = ?").get(bookId) !== undefined;

  const progressOf = (bookId: string): LibraryBook["progress"] => {
    const progress = user.row({ table: "progress", id: bookId });
    if (!progress) return null;
    const page = db.prepare("SELECT position FROM pages WHERE book_id = ? AND file_id = ?").get(bookId, String(progress.fileId)) as { position: number } | undefined;
    if (!page) return null;
    return { position: page.position, updatedAt: Number(progress.updatedAt), anchor: typeof progress.anchor === "string" ? parseAnchor(progress.anchor) : null };
  };

  const pinnedAtOf = (bookId: string): number | null => {
    const pinnedAt = user.row({ table: "library", id: bookId })?.pinnedAt;
    return typeof pinnedAt === "number" ? pinnedAt : null;
  };

  const toBook = (r: BookRow): LibraryBook => ({
    bookId: r.book_id,
    kind: r.kind === "video" ? "video" : "book",
    youtubeId: r.youtube_id,
    title: r.title,
    author: r.author,
    edition: r.edition,
    pageCount: r.page_count,
    importedAt: r.imported_at,
    syncedAt: r.synced_at,
    pinnedAt: pinnedAtOf(r.book_id),
    progress: progressOf(r.book_id),
  });

  const BOOK_SELECT = `SELECT b.*, (SELECT COUNT(*) FROM pages p WHERE p.book_id = b.book_id) AS page_count FROM books b`;

  /**
   * A page deleted from the corpus and scanned again comes back as a new file. When exactly one
   * local page the corpus no longer has, and exactly one corpus page, share a page number, the
   * new file replaces the old page, keeping what was pinned to it.
   */
  const replacementsFor = ({ local, files }: { local: Pick<PageRow, "file_id" | "position" | "number" | "source">[]; files: ExportFile[] }) => {
    const inCorpus = new Set(files.map((f) => f.file_id));
    const gone = local.filter((p) => !inCorpus.has(p.file_id) && p.number !== null);
    const only = <T,>(items: T[]) => (items.length === 1 ? items[0] : undefined);
    return new Map(
      gone.flatMap((page) => {
        const sameNumber = only(gone.filter((g) => g.number === page.number)) && only(files.filter((f) => f.page_number === page.number));
        return sameNumber && isReady(sameNumber) ? [[sameNumber.file_id, page] as const] : [];
      }),
    );
  };

  const previewFrom = (bookId: string, files: ExportFile[]): SyncPreview => {
    const local = new Map(localPages(bookId).map((p) => [p.file_id, p]));
    const ready = files.filter(isReady);
    const replacing = replacementsFor({ local: [...local.values()], files });
    return {
      newPages: ready.filter((f) => !local.has(f.file_id) && !replacing.has(f.file_id)).map((f) => ({ fileId: f.file_id, number: f.page_number })),
      changedPages: ready.flatMap((f) => {
        const old = replacing.get(f.file_id);
        if (old) return [{ fileId: f.file_id, number: f.page_number, position: old.position, replaces: old.file_id }];
        const mine = local.get(f.file_id);
        return mine && mine.source !== f.text
          ? [{ fileId: f.file_id, number: f.page_number, position: mine.position }]
          : [];
      }),
      pending: files.length - ready.length,
    };
  };

  const exportVideo = (bookId: string, options?: { onProgress?: (progress: { done: number; total: number }) => void }) => {
    if (!corpus.exportVideo) throw new Error("Videos come from the corpus, which isn't reachable from here.");
    return corpus.exportVideo(bookId, options);
  };

  const kindOf = (bookId: string): BookKind =>
    (db.prepare("SELECT kind FROM books WHERE book_id = ?").get(bookId) as { kind: string } | undefined)?.kind === "video" ? "video" : "book";

  /** The corpus's latest pages of a book, or segments of a video as pages. */
  const exportOf = async (bookId: string): Promise<(ExportFile & { timing?: SegmentTiming })[]> =>
    kindOf(bookId) === "video" ? (await exportVideo(bookId)).files : corpus.exportBook(bookId);

  /** What an import fetches: the entry's names, and the pages to store. */
  const fetchForImport = async ({ corpusBookId, kind, onProgress }: { corpusBookId: string; kind: BookKind; onProgress?: (progress: ImportProgress) => void }) => {
    const downloading = (p: { done: number; total: number }) => onProgress?.({ phase: "downloading", ...p });
    if (kind === "video") {
      const { video, files } = await exportVideo(corpusBookId, { onProgress: downloading });
      return { title: video.title, author: video.channel, edition: null, youtubeId: video.youtube_id, files };
    }
    const [meta, files] = await Promise.all([corpus.getBook(corpusBookId), corpus.exportBook(corpusBookId, { onProgress: downloading })]);
    return {
      title: meta.work?.name ?? meta.title,
      author: meta.work?.author ?? null,
      edition: meta.work && meta.work.name !== meta.title ? meta.title : null,
      youtubeId: null,
      files,
    };
  };

  return {
    async importBook({ corpusBookId, kind = "book", onProgress }: { corpusBookId: string; kind?: BookKind; onProgress?: (progress: ImportProgress) => void }): Promise<ImportResult> {
      if (bookExists(corpusBookId)) {
        throw new Error(`Book ${corpusBookId} is already imported. Sync it to pull changes from the corpus.`);
      }
      const meta = await fetchForImport({ corpusBookId, kind, onProgress });
      const files: (ExportFile & { timing?: SegmentTiming })[] = meta.files;
      onProgress?.({ phase: "saving" });
      // Lets the saving step reach the window before the write holds the main process.
      await new Promise((resolve) => setImmediate(resolve));
      const ready = files.filter(isReady);
      transaction(() => {
        const at = now();
        db.prepare(
          "INSERT INTO books (book_id, title, author, edition, imported_at, synced_at, kind, youtube_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        ).run(corpusBookId, meta.title, meta.author, meta.edition, at, at, kind, meta.youtubeId);
        for (const f of ready) writePage(corpusBookId, f, "insert");
        renumber(corpusBookId);
      });
      // Other devices import a waiting video as a video.
      const entry = { addedAt: now(), title: meta.title, author: meta.author, ...(kind === "video" ? { kind } : {}) };
      // A book waiting from another device keeps its other cells (its pin): only these are restamped.
      // One removed earlier, or never listed, is freshly stamped whole so every cell comes back.
      if (user.row({ table: "library", id: corpusBookId })) user.store.setPartialRow("library", corpusBookId, entry);
      else user.rewriteRow({ table: "library", id: corpusBookId, row: entry });
      return { bookId: corpusBookId, imported: ready.length, pending: files.length - ready.length };
    },

    async previewSync({ bookId }: { bookId: string }): Promise<SyncPreviewWithDiff> {
      const files = await exportOf(bookId);
      const preview = previewFrom(bookId, files);
      const local = new Map(localPages(bookId).map((p) => [p.file_id, p.source]));
      const corpusText = new Map(files.map((f) => [f.file_id, f.text]));
      return {
        ...preview,
        changedPages: preview.changedPages.map((p) => ({
          ...p,
          before: local.get(p.replaces ?? p.fileId) ?? "",
          after: corpusText.get(p.fileId) ?? "",
        })),
      };
    },

    async syncBook(input: SyncInput): Promise<SyncResult> {
      const { bookId } = input;
      if (!bookExists(bookId)) throw new Error(`Book ${bookId} is not in the library.`);
      const files = await exportOf(bookId);
      const preview = previewFrom(bookId, files);
      const byId = new Map(files.filter(isReady).map((f) => [f.file_id, f]));
      const replaces = new Map(preview.changedPages.flatMap((p) => (p.replaces ? [[p.fileId, p.replaces] as const] : [])));
      const localSource = () => new Map(localPages(bookId).map((p) => [p.file_id, p.source]));

      // The user store's pins move first: if the process dies before the text is written, the next
      // sync sees the page still changed and moves only what is still pinned to the old text.
      if (input.mode === "overwrite") {
        const local = localSource();
        for (const fileId of input.fileIds) {
          const f = byId.get(fileId);
          const old = replaces.get(fileId);
          if (old) movePageRows({ bookId, from: old, to: fileId });
          const before = local.get(old ?? fileId);
          if (f && before !== undefined && before !== f.text) repinUserStore({ bookId, fileId, before, after: f.text, edits: input.edits?.[fileId] ?? null });
        }
        onRepinned?.();
      }

      return transaction(() => {
        let added = 0;
        let overwritten = 0;
        if (input.mode === "new") {
          for (const { fileId } of preview.newPages) {
            const f = byId.get(fileId);
            if (f) {
              writePage(bookId, f, "insert");
              added += 1;
            }
          }
        } else {
          const local = localSource();
          for (const fileId of input.fileIds) {
            const f = byId.get(fileId);
            const old = replaces.get(fileId);
            if (f && local.has(old ?? fileId)) {
              if (old) db.prepare("DELETE FROM pages WHERE book_id = ? AND file_id = ?").run(bookId, old);
              writePage(bookId, f, local.has(fileId) ? "update" : "insert");
              overwritten += 1;
            }
          }
        }
        renumber(bookId);
        db.prepare("UPDATE books SET synced_at = ? WHERE book_id = ?").run(now(), bookId);
        return { added, overwritten, pending: preview.pending };
      });
    },

    /**
     * Takes a video segment's new words and timings, as the corpus returned them after an edit,
     * without fetching the whole video. The page keeps its chapter heading, and what the reader
     * pinned to its words moves with them, as after a sync.
     */
    async applySegment({ bookId, segment, edits }: { bookId: string; segment: CorpusSegment; edits: TextEdit[] | null }): Promise<void> {
      const row = db.prepare("SELECT number, order_hint, source FROM pages WHERE book_id = ? AND file_id = ?").get(bookId, segment.id) as
        | Pick<PageRow, "number" | "order_hint" | "source">
        | undefined;
      if (!row) throw new Error(`Segment ${segment.id} of ${bookId} isn't in the library.`);
      const chapter = row.source.match(/^## (.*)\n/)?.[1] ?? null;
      const text = segmentSource({ text: segment.text, chapter });
      if (text !== row.source) {
        repinUserStore({ bookId, fileId: segment.id, before: row.source, after: text, edits });
        onRepinned?.();
      }
      const timing: SegmentTiming = { startMs: segment.start_ms, endMs: segment.end_ms, wordTimes: segment.word_times, uncertain: segment.uncertain };
      transaction(() => writePage(bookId, { file_id: segment.id, page_number: row.number, role: null, order_hint: row.order_hint, state: "done", text, timing }, "update"));
    },

    /** Books in the library (on any device) whose text isn't on this one: synced membership with nothing to read yet. */
    async waitingBooks(): Promise<WaitingBook[]> {
      return user
        .rows({ table: "library" })
        .filter(([bookId]) => !bookExists(bookId))
        .map(([bookId, row]) => ({
          bookId,
          kind: row.kind === "video" ? ("video" as const) : ("book" as const),
          title: typeof row.title === "string" ? row.title : null,
          author: typeof row.author === "string" ? row.author : null,
          addedAt: Number(row.addedAt),
        }))
        .sort((a, b) => b.addedAt - a.addedAt);
    },

    async listBooks(): Promise<LibraryBook[]> {
      const books = (db.prepare(BOOK_SELECT).all() as unknown as BookRow[]).map(toBook);
      const lastOpened = (b: LibraryBook) => b.progress?.updatedAt ?? b.importedAt;
      const pinned = (b: LibraryBook) => (b.pinnedAt === null ? 0 : 1);
      return books.sort((a, b) => pinned(b) - pinned(a) || lastOpened(b) - lastOpened(a));
    },

    /** Pins the book to the top of the shelf, or unpins it, on every synced device. */
    async setPinned({ bookId, pinned }: { bookId: string; pinned: boolean }): Promise<void> {
      if (!bookExists(bookId) || !user.row({ table: "library", id: bookId })) throw new Error(`Book ${bookId} is not in the library.`);
      if (!pinned) user.store.delCell("library", bookId, "pinnedAt");
      else if (pinnedAtOf(bookId) === null) user.store.setCell("library", bookId, "pinnedAt", now());
    },

    async getBook(bookId: string): Promise<BookDetail | null> {
      const row = db.prepare(`${BOOK_SELECT} WHERE b.book_id = ?`).get(bookId) as unknown as BookRow | undefined;
      if (!row) return null;
      const pages = db
        .prepare(
          "SELECT file_id, position, number, source, json_extract(timing, '$.startMs') AS start_ms, json_extract(timing, '$.endMs') AS end_ms FROM pages WHERE book_id = ? ORDER BY position",
        )
        .all(bookId) as unknown as (Pick<PageRow, "file_id" | "position" | "number" | "source"> & { start_ms: number | null; end_ms: number | null })[];
      const parsed = pages.map((p) => ({ row: p, page: parsePage(p.source) }));
      return {
        ...toBook(row),
        pages: parsed.map(({ row: p, page }) => ({
          position: p.position,
          number: p.number,
          fileId: p.file_id,
          header: page.header,
          headings: page.matn.flatMap((b) => (b.kind === "heading" ? [{ text: b.text, level: b.level }] : [])),
          startMs: p.start_ms,
          endMs: p.end_ms,
        })),
        index: bookIndex(
          parsed.map(({ row: p, page }) => ({
            position: p.position,
            number: p.number,
            header: page.header,
            headings: page.matn.flatMap((b) => (b.kind === "heading" ? [b.text] : [])),
            lines: page.matn.flatMap((b) => (b.kind === "heading" ? [] : [b.text])),
          })),
        ),
      };
    },

    async getPage({ bookId, position }: { bookId: string; position: number }): Promise<StoredPage | null> {
      const row = db
        .prepare("SELECT * FROM pages WHERE book_id = ? AND position = ?")
        .get(bookId, position) as unknown as PageRow | undefined;
      if (!row) return null;
      return {
        bookId,
        position: row.position,
        number: row.number,
        fileId: row.file_id,
        page: parsePage(row.source),
        timing: parseTiming(row.timing),
      };
    },

    /** The page's first line of main text, for the scrubber's preview; null when the page has none. */
    async getFirstLine({ bookId, position }: { bookId: string; position: number }): Promise<string | null> {
      const row = db.prepare("SELECT source FROM pages WHERE book_id = ? AND position = ?").get(bookId, position) as
        | Pick<PageRow, "source">
        | undefined;
      if (!row) return null;
      const first = parsePage(row.source).matn.find((b) => b.kind === "paragraph" && b.text.trim());
      return first?.text.trim().split("\n")[0]?.trim().slice(0, FIRST_LINE_MAX) ?? null;
    },

    /**
     * Without an anchor, a save on the page already stored keeps its anchor, so
     * reopening a book doesn't forget where on the page the reader was.
     */
    async setProgress({ bookId, position, anchor }: { bookId: string; position: number; anchor?: ScrollAnchor }): Promise<void> {
      const page = db.prepare("SELECT file_id, source FROM pages WHERE book_id = ? AND position = ?").get(bookId, position) as
        | Pick<PageRow, "file_id" | "source">
        | undefined;
      if (!page) throw new Error(`Book ${bookId} has no page ${position} in the library.`);
      const stored = user.row({ table: "progress", id: bookId });
      const keep = !anchor && stored?.fileId === page.file_id;
      user.rewriteRow({
        table: "progress",
        id: bookId,
        row: {
          fileId: page.file_id,
          updatedAt: now(),
          anchor: keep ? (stored.anchor ?? null) : anchor ? JSON.stringify(anchor) : null,
          textRev: keep ? String(stored.textRev ?? "") : textRev(page.source),
        },
      });
    },
  };
};

export type Library = ReturnType<typeof createLibrary>;

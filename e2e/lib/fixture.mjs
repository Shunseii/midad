import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const LONG_BOOK = "e2e-long-book";
export const SHORT_BOOK = "e2e-short-book";
export const LONG_PAGES = 300;
export const SHORT_PAGES = 20;
/** The long book's first heading. Pages before it belong to no contents entry. */
export const FIRST_HEADING_PAGE = 5;

// The subset of src/main/library.ts and src/main/bookmarks.ts the seed writes to. The app
// runs its own CREATE TABLE IF NOT EXISTS and migrations on top when it opens the file.
const SCHEMA = `
CREATE TABLE books (
  book_id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT, edition TEXT,
  imported_at INTEGER NOT NULL, synced_at INTEGER NOT NULL
);
CREATE TABLE pages (
  book_id TEXT NOT NULL REFERENCES books(book_id) ON DELETE CASCADE,
  file_id TEXT NOT NULL, position INTEGER NOT NULL, number INTEGER, order_hint INTEGER,
  header TEXT, matn TEXT NOT NULL, hashiya TEXT NOT NULL, source TEXT NOT NULL,
  updated_at INTEGER NOT NULL, PRIMARY KEY (book_id, file_id)
);
CREATE INDEX pages_by_position ON pages (book_id, position);
CREATE TABLE progress (
  book_id TEXT PRIMARY KEY REFERENCES books(book_id) ON DELETE CASCADE,
  file_id TEXT NOT NULL, updated_at INTEGER NOT NULL, anchor TEXT
);
CREATE TABLE bookmarks (
  book_id TEXT NOT NULL, file_id TEXT NOT NULL, name TEXT, created_at INTEGER NOT NULL,
  PRIMARY KEY (book_id, file_id),
  FOREIGN KEY (book_id, file_id) REFERENCES pages (book_id, file_id) ON DELETE CASCADE
);
`;

const WORDS = "قال الشيخ رحمه الله تعالى في بيان هذا الباب إن العلم نور يهدي به الله من يشاء من عباده والكلام فيه على وجوه كثيرة نذكر منها ما يليق بالمقام".split(" ");

const line = (seed) => Array.from({ length: 14 }, (_, i) => WORDS[(seed * 7 + i * 3) % WORDS.length]).join(" ");

const LONG_TITLE = "في بيان أقسام الكلام وأحكامه وما يتعلق به من المسائل التي ذكرها أهل العلم في كتبهم المطولة";

/** Headings every ten pages from FIRST_HEADING_PAGE; every third has a title long enough to wrap. */
const headingOn = (position) => {
  if (position < FIRST_HEADING_PAGE || (position - FIRST_HEADING_PAGE) % 10 !== 0) return null;
  const n = (position - FIRST_HEADING_PAGE) / 10 + 1;
  return n % 3 === 0 ? `باب ${n} ${LONG_TITLE}` : `باب ${n} في العلم`;
};

/** A long book page with interlinear glosses over Quran quotes, as دروس البلاغة prints them (its page 55). */
export const GLOSS_PAGE = 270;
const GLOSS_LINES = [
  "٤- والتعظيم نحو: <ruby>﴿إِنَّ هَٰذَا ٱلْقُرْءَانَ يَهْدِى لِلَّتِى هِىَ أَقْوَمُ﴾<rt>(الإسراء: ٩)</rt></ruby>. و<ruby>﴿ذَٰلِكَ ٱلْكِتَٰبُ لَا رَيْبَ ۛ فِيهِ﴾<rt>(البقرة: ٢)</rt></ruby>.",
  "٥- والتحقير نحو: <ruby>﴿أَهَٰذَا ٱلَّذِى يَذْكُرُ ءَالِهَتَكُمْ﴾<rt>(الأنبياء: ٣٦)</rt></ruby>. <ruby>﴿فَذَٰلِكَ ٱلَّذِى يَدُعُّ ٱلْيَتِيمَ ﴿٢﴾﴾<rt>(الماعون: ٢)</rt></ruby>.",
];

export const pageSource = ({ position, heading }) => {
  const matn = Array.from({ length: 16 }, (_, i) => line(position + i));
  if (position === GLOSS_PAGE) matn.splice(1, 2, ...GLOSS_LINES);
  if (heading) matn.splice(3, 0, `## ${heading}`);
  return [...matn, "", "---", "### الحاشية", `(١) ${line(position + 99)}`].join("\n");
};

const insertBook = ({ db, bookId, title, author, pages, withHeadings }) => {
  const now = Date.now();
  db.prepare("INSERT INTO books VALUES (?, ?, ?, NULL, ?, ?)").run(bookId, title, author, now, now);
  const insert = db.prepare("INSERT INTO pages VALUES (?, ?, ?, ?, ?, NULL, '[]', '[]', ?, ?)");
  for (let position = 1; position <= pages; position++) {
    const heading = withHeadings ? headingOn(position) : null;
    insert.run(bookId, `${bookId}-f${position}`, position, position + 2, position, pageSource({ position, heading }), now);
  }
};

const FAKE_CLAUDE = `#!/usr/bin/env node
// Stands in for Claude Code: streams stream-json text deltas slowly, then a result.
// A question with "[N words]" in it gets an answer that long (about a second per 60 words); others get 1000 words.
const prompt = process.argv[process.argv.indexOf("-p") + 1] ?? "";
// Like Claude Code, a stop ends the process with code 143 rather than by the signal.
process.on("SIGTERM", () => process.exit(143));
// Naming a conversation: one JSON result, after a moment.
if (process.argv.includes("--output-format") && process.argv[process.argv.indexOf("--output-format") + 1] === "json") {
  setTimeout(() => { process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: '"Kalam and its parts."' })); process.exit(0); }, 600);
} else {
// The question comes last; earlier ones may be quoted above it.
const length = Number([...prompt.matchAll(/\\[(\\d+) words\\]/g)].at(-1)?.[1] ?? 1000);
const words = Array.from({ length }, (_, i) => (i % 40 === 39 ? "word.\\n\\n" : "word" + i + " "));
// Says so when it was told about a stopped earlier message, so a check can see it got through.
// "[cite page N]" in the question: the answer cites line 2 of page N.
const citePage = /\\[cite page (\\d+)\\]/.exec(prompt.split("</reading-context>").at(-1))?.[1];
if (citePage) words.unshift("See [[page " + citePage + ", line 2]] here. ");
// "[cite: X]" in the question: the answer opens with the citation [[X]], as written.
const citeAs = /\\[cite: ([^\\]]+)\\]/.exec(prompt.split("</reading-context>").at(-1))?.[1];
if (citeAs) words.unshift("See [[" + citeAs + "]] here. ");
// Says how many passages from the page the question quoted, and whether a selection came along, so a check can see what got through.
const context = prompt.split("</reading-context>")[0];
const quoted = (context.match(/^quote \\d+: /gm) ?? []).length;
if (quoted) words.unshift("QUOTED-" + quoted + " ");
if (/^selection: /m.test(context)) words.unshift("SELECTION-SEEN ");
if (prompt.includes("<cut-off-messages>")) words.unshift(prompt.includes("Reader: Stopped first") ? "CUTOFF-SEEN " : "CUTOFF-OTHER ");
// Names the model it was asked for when that isn't Ask AI's default, so a check can see the reader's choice got through.
const model = process.argv.includes("--model") ? process.argv[process.argv.indexOf("--model") + 1] : null;
if (model && model !== "claude-opus-5-5") words.unshift("MODEL-" + model + " ");
let i = 0;
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const tick = () => {
  if (i >= words.length) { out({ type: "result", subtype: "success", result: words.join(""), session_id: "fake-session" }); process.exit(0); }
  out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: words.slice(i, i + 6).join("") } } });
  i += 6;
  setTimeout(tick, 100);
};
// "[tool: <command>]" in the question: first runs that midad command, as Claude Code reports a
// tool call (its start, then the whole call), and takes a moment over it, so a check can read the status.
const tool = /\\[tool: ([^\\]]+)\\]/.exec(prompt.split("</reading-context>").at(-1))?.[1];
if (tool) {
  out({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "tool_use", name: "Bash" } } });
  setTimeout(() => out({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: tool } }] } }), 1000);
  setTimeout(tick, 2500);
} else setTimeout(tick, 200);
}
`;

const cli = ({ dbPath, cliPath, args }) =>
  execFileSync(process.execPath, ["--no-warnings", cliPath, ...args], { env: { ...process.env, MIDAD_DB: dbPath }, stdio: "pipe" });

/** Writes a synthetic library and a fake `claude` into a fresh user-data folder. */
export const seedUserData = ({ dir, cliPath }) => {
  mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, "midad.db");
  const db = new DatabaseSync(dbPath);
  db.exec(SCHEMA);
  insertBook({ db, bookId: LONG_BOOK, title: "كتاب الاختبار الطويل", author: "مؤلف تجريبي", pages: LONG_PAGES, withHeadings: true });
  insertBook({ db, bookId: SHORT_BOOK, title: "رسالة قصيرة", author: null, pages: SHORT_PAGES, withHeadings: false });
  const now = Date.now();
  // The long book is being read (page 10); the short one is finished.
  db.prepare("INSERT INTO progress VALUES (?, ?, ?, NULL)").run(LONG_BOOK, `${LONG_BOOK}-f10`, now);
  db.prepare("INSERT INTO progress VALUES (?, ?, ?, NULL)").run(SHORT_BOOK, `${SHORT_BOOK}-f${SHORT_PAGES}`, now - 1000);
  const bookmark = db.prepare("INSERT INTO bookmarks VALUES (?, ?, ?, ?)");
  bookmark.run(LONG_BOOK, `${LONG_BOOK}-f40`, "علامة", now);
  bookmark.run(LONG_BOOK, `${LONG_BOOK}-f200`, null, now);
  db.close();

  for (const [page, color] of [[60, "yellow"], [120, "green"], [250, "pink"]]) {
    cli({ dbPath, cliPath, args: ["highlight", "add", LONG_BOOK, String(page), "--line", "2", "--words", "1-3", "--color", color] });
  }
  for (const page of [90, 160]) {
    cli({ dbPath, cliPath, args: ["note", "add", LONG_BOOK, String(page), "--line", "5", "--words", "2-3", "--body", "ملاحظة تجريبية"] });
  }

  // What Ask AI remembers: one global preference, one memory about the long book.
  cli({ dbPath, cliPath, args: ["memory", "add", "--type", "preference", "--name", "transliterate", "--description", "Transliterate Arabic terms", "--body", "Write الاسم (ism)."] });
  cli({ dbPath, cliPath, args: ["memory", "add", "--book", LONG_BOOK, "--type", "book", "--name", "goal", "--description", "Reading for the exam", "--body", "Exam in spring."] });

  const bin = join(dir, "ask", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "claude"), FAKE_CLAUDE);
  chmodSync(join(bin, "claude"), 0o755);
};

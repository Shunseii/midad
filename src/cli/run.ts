import type { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { HIGHLIGHT_COLORS, type HighlightColor, type LetterRef, type LineRef, lineRefOf, type NoteTarget, type PageAnnotations, type Part, type Span, wordsOf } from "../shared/annotations";
import { MARK, type MarkName } from "../shared/harakat";
import { type BookRemoval, removalCounts, type StoredPage } from "../shared/library";
import { createAnnotations } from "../main/annotations";
import { createBookmarks } from "../main/bookmarks";
import { createBookRemoval } from "../main/book-removal";
import { createPageFinder } from "../main/find-page";
import type { CorpusSource } from "../main/corpus";
import { createLibrary } from "../main/library";
import { createMemories } from "../main/memories";
import { isMemoryType, MEMORY_TYPES, type Memory, type MemoryType } from "../shared/memories";
import { isMark } from "../shared/harakat";
import { type Bahar, BAHAR_WORD_TYPES, type BaharWord, isBaharWordType } from "./bahar";
import { describeChanges, EDITABLE_FIELDS, formatFullEntry, LIST_FIELDS, parseFieldsJson, planAdd } from "./bahar-edit";
import { DEFAULT_LIMIT, formatEntries, MAX_LIMIT } from "./bahar-search";

export const MEMORY_USAGE = `Memory (what Ask AI remembers about the reader across chats; labelled as written by the agent)
  midad memory list [--type <type>] [--global | --book <book> | --all]
                                                Newest first: global memories and this book's, unless a flag narrows it
  midad memory search <query> [--type <type>] [--global | --book <book>] [--limit <n>]
                                                Memories matching any of the words, best match first
  midad memory get <id>                         One memory in full, with the pages an ocr_correction was seen on
  midad memory add --type <type> --name <slug> --description <line> --body <text> [--book <book>] [--from-page <page>]
  midad memory seen <id> <page>                 Record another page an ocr_correction's mistake was corrected on
  midad memory update <id> [--description <line>] [--body <text>] [--name <slug>] [--type <type>] [--book <book> | --global]
  midad memory delete <id>

A memory is global unless added with --book: then only chats about that book see it.
Global: who the reader is and how they want answers in general. --book: about that
book's text, its author's terms, or how to read it. "This book" is the book in the
chat's <reading-context>; --book takes its id as other commands do.
Memory types: reader (who they are: level, teacher, madhab), preference (how to
answer: language, transliteration, length), feedback (a correction, with Why: and
How to apply: lines), book (goals and context for one book; needs --book),
ocr_correction (a mistake the OCR makes in one book; needs --book). One fact
per memory; the description is one line, written so a later search finds it.

An ocr_correction memory is one pattern, not one fix: what the OCR wrote, what the
scan says, and where it happens (a letter, a word, headings, footnote numbers). It
records the pages it was corrected on (positions, as for midad page; --from-page on
add records the first), so the patterns that keep coming up can later be turned into
the book's OCR instructions. After correcting a page, search with --type
ocr_correction --book <book>; if the pattern is there, run seen with its id and the
page, otherwise add it. Only ocr_correction memories record pages, and the chat's
memory list leaves them out: list or search with --type ocr_correction to see them.
Examples:
  midad memory add --type preference --name transliterate-terms --description "Transliterate Arabic terms, in brackets after the Arabic" --body "Write الاسم (ism), not ism or الاسم alone."
  midad memory add --type ocr_correction --book sharh-ajurrumiyya --from-page 41 --name final-ha-as-ta-marbuta --description "Final ـه read as ـة at line ends" --body "OCR writes ـة where the scan has ـه on words ending a line (e.g. عليه → علية). Check the scan."
  midad memory seen 3f9a2c1d 57
`;

export const BAHAR_USAGE = `Bahar (the reader's own Arabic dictionary and flashcard app)
  midad bahar search [<query>] [--tags <a,b>] [--type <type>] [--root <letters>] [--added-since <when>] [--limit <n>]
                                                Words in their dictionary matching an Arabic word (harakat
                                                and hamza ignored), its root letters, or an English meaning.
                                                Best match first, ${DEFAULT_LIMIT} by default (at most ${MAX_LIMIT}).
                                                The filters narrow it; with filters alone, it lists the
                                                newest words that match them all.
  midad bahar show <id>                         One word with every field, as Bahar stores it.
  midad bahar add --word <arabic> --translation <meaning> --type <${BAHAR_WORD_TYPES.join("|")}>
                  [--root <letters>] [--definition <text>] [--tags <a,b>]
                  [--example <sentence> [--example-translation <text>] [--from-page <page>] [--context <text>]]
                  [--set <json>]
                                                Add one word, with its flashcards. Only after the reader
                                                confirmed this exact entry.
  midad bahar edit <id> [--set <json>] [--add <json>] [--remove <json>]
                                                Change a saved word. Only after the reader confirmed this
                                                exact change.

Search before adding, to avoid a duplicate. add always tags the word "midad". An
--example is the sentence the word was read in; its context is the book's title and
the page's printed number (--from-page <page> is the page's position, as for midad
page; the book is this chat's unless --book names another), or --context.
--root takes the letters with or without spaces: "ف ع ل", "ف-ع-ل" or فعل.

Filtering. --tags a,b keeps words with every tag named (whole tags, any case);
"midad" finds the words added from here. --type is one of ${BAHAR_WORD_TYPES.join(", ")}.
--root keeps words with exactly that root. --added-since takes a date (2026-12-05),
"today", or days back ("7d"). Each result shows the day it was added.

Adding every field at once. --set takes the same JSON object as edit's --set, so one
add can save morphology, antonyms, several examples and the rest; no edit afterwards.
Flags and --set combine, but a field can't be in both (tags merge). A verb's word is
its past tense alone; the present tense, masdar and the rest go in morphology.
Before writing a morphology, find a saved word of the same type that has one
(midad bahar search --type "fi'l", then show) and use the same shape.

Editing. Each of --set, --add and --remove takes a JSON object keyed by field name.
The fields: ${EDITABLE_FIELDS.join(", ")}.
  --set     replaces fields with the values given; null clears an optional field
            (definition, root, tags, examples, antonyms, morphology).
  --add     appends items to the list fields (${LIST_FIELDS.join(", ")}). Items the word
            already has are skipped; a lone item counts as a list of one.
  --remove  takes items out of the list fields. Every item must be on the word exactly
            as midad bahar show prints it, or nothing is saved.
Midad reads the word first and sends Bahar the whole new value of each field it
changes: Bahar replaces a list it's sent, so adding a tag means sending every tag.
--remove runs before --add, so removing an item and adding its corrected version
replaces it. A field can't be in --set and also in --add or --remove. The edit is
one save, and it syncs to the reader's other devices. Values take Bahar's shapes:
  root        ["ك","ت","ب"]
  examples    [{"sentence":"…","translation":"…","context":"…"}] (only sentence is required)
  antonyms    [{"word":"…"}]
  morphology  {"ism":{"singular":"…","dual":"…","plurals":[{"word":"…","details":"…"}]}}
              or {"verb":{…}}; read the word with show and change what's there.
Examples:
  midad bahar search --tags midad --added-since today
  midad bahar search كتب --type "fi'l"
  midad bahar add --word أَوْفَى --translation "to fulfil" --type "fi'l" --root "و ف ي" \\
    --set '{"antonyms":[{"word":"نَقَضَ"}],"examples":[{"sentence":"أَوْفَى بِعَهْدِهِ"},{"sentence":"…"}]}'
  midad bahar edit e1 --add '{"tags":["مختارات من أدب العرب"]}'
  midad bahar edit e1 --set '{"translation":"to fall down, to collapse"}'
  midad bahar edit e1 --remove '{"tags":["draft"]}' --add '{"examples":[{"sentence":"خَرَّ ساجدًا"}]}'
`;

export const USAGE = `Usage: midad <command> [options]

Reading
  midad books                                   List the books in the library
  midad page <book> <page> [--words]            Print a page: numbered matn lines, then ḥāshiya (ḥ1, ḥ2…)
  midad lines <book> <page> --line <n[-m]>      Print some matn lines, words numbered (add --hashiya for footnotes)
  midad lines <book> <page> --line <n> --words <a[-b]>   Print just those words, to check a citation
  midad annotations <book> <page>               List highlights, notes and harakat with their ids
  midad changed <book> [--since <when>]         Pages whose text was replaced (a sync, an edit) under annotations
                                                made before it, newest change first. --since: a date, today or 7d
                                                (the default)

Writing (labelled as written by the agent)
  midad highlight add <book> <page> <span> [--color yellow|green|pink|blue]
  midad highlight remove <id>
  midad highlight move <id> <span>              Put it on other words of its page, keeping who made it
  midad note add <book> <page> <span> --body <text>
  midad note add <book> <page> --line <n[-m]> --body <text> A note on the whole line, or lines n to m
  midad note add <book> <page> --page --body <text>         The page's note (one per page)
  midad note update <id> --body <text>
  midad note move <id> <span>                   Put it on other words (a line note: --line <n[-m]>), keeping who wrote it
  midad note delete <id>
  midad harakat set <book> <page> --line <n> --word <n> --letter <n> --marks <names>
  midad harakat remove <book> <page> --line <n> --word <n> --letter <n>
  midad harakat clear <book> <page> <span>      Remove every added mark inside the span
  midad harakat move <book> <page> --line <n> --word <n> --letter <n> --to <line:word:letter>
                                                Move the marks on one letter to another, keeping who put them

Bookmarks (one per page, with an optional name; not labelled by who made them)
  midad bookmark list <book>                    The book's bookmarks in page order
  midad bookmark add <book> <page> [--name <text>]
                                                Bookmark the page, or rename its bookmark (--name ""
                                                clears the name; without --name it's kept)
  midad bookmark remove <book> <page>

${MEMORY_USAGE}
${BAHAR_USAGE}
Corpus
  midad sync <book> [--preview] [--changed]     Bring the book up to date with the corpus: add the pages
                                                scanned since it was imported. --preview only lists what
                                                would change. --changed also replaces the text of pages
                                                the corpus has corrected; annotations move with their words.
                                                Uses the corpus URL and key saved in Settings (kept in the
                                                OS keyring); MIDAD_CORPUS_URL and MIDAD_CORPUS_KEY override them.

Library management (not for agents)
  midad book remove <book> [--yes]              Remove the book, its pages and everything about it,
                                                on every synced device. Without --yes, only lists
                                                what would go. Can't be undone; the corpus keeps it.
  midad book pin <book>                         Pin the book to the top of the library, on every
                                                synced device
  midad book unpin <book>                       Unpin it

<book> is a book id, the start of one, or part of its title. <page> is the page's
position in the book (1 = first page), as shown in the reader's pager.
<span> is --line <n> --words <a[-b]>, or --from <line:word> --to <line:word>.
Add --hashiya to address the ḥāshiya: its footnotes are lines 1, 2… in order.
--words on page numbers each word, the numbers spans use. Letters count every
character that isn't a mark, so a leading [ or ( is letter 1; only Arabic
letters take harakat. Mark names: ${Object.keys(MARK).join(", ")}; join two with +.
Add --json to any command for JSON output.
`;

class UsageError extends Error {}

const OPTIONS = {
  json: { type: "boolean" },
  words: { type: "string" },
  line: { type: "string" },
  from: { type: "string" },
  to: { type: "string" },
  hashiya: { type: "boolean" },
  page: { type: "boolean" },
  color: { type: "string" },
  body: { type: "string" },
  word: { type: "string" },
  letter: { type: "string" },
  marks: { type: "string" },
  book: { type: "string" },
  all: { type: "boolean" },
  global: { type: "boolean" },
  type: { type: "string" },
  name: { type: "string" },
  description: { type: "string" },
  limit: { type: "string" },
  yes: { type: "boolean" },
  translation: { type: "string" },
  root: { type: "string" },
  definition: { type: "string" },
  tags: { type: "string" },
  example: { type: "string" },
  "example-translation": { type: "string" },
  "from-page": { type: "string" },
  context: { type: "string" },
  set: { type: "string" },
  add: { type: "string" },
  remove: { type: "string" },
  "added-since": { type: "string" },
  since: { type: "string" },
  preview: { type: "boolean" },
  changed: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

type Options = ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>["values"];

const int = (value: string | undefined, flag: string): number => {
  const n = Number(value);
  if (!value || !Number.isInteger(n)) throw new Error(`${flag} needs a whole number${value ? `, not "${value}"` : ""}.`);
  return n;
};

const range = (value: string, flag: string): [number, number] => {
  const [a, b = a] = value.split("-");
  return [int(a, flag), int(b, flag)];
};

const ref = (value: string | undefined, flag: string) => {
  const [line, word] = (value ?? "").split(":");
  return { line: int(line, `${flag} line`), word: int(word, `${flag} word`) };
};

const spanFrom = (opts: Options): Span => {
  const part: Part = opts.hashiya ? "hashiya" : "matn";
  if (opts.from || opts.to) return { part, start: ref(opts.from, "--from"), end: ref(opts.to ?? opts.from, "--to") };
  if (!opts.line || opts.words === undefined) throw new Error("Name the words with --line <n> --words <a[-b]>, or --from <line:word> --to <line:word>.");
  const line = int(opts.line, "--line");
  const [from, to] = range(opts.words, "--words");
  return { part, start: { line, word: from }, end: { line, word: to } };
};

/** The lines a line note is on, from --line <n> or --line <n-m>, or null when the flags name words. */
const linesFrom = (opts: Options): LineRef | null => {
  if (!opts.line || opts.words !== undefined || opts.from) return null;
  const [line, to] = range(opts.line, "--line");
  const part: Part = opts.hashiya ? "hashiya" : "matn";
  return to === line ? { part, line } : { part, line, to };
};

const marksFrom = (names: string | undefined): string => {
  if (!names) throw new Error("Give the harakat with --marks, e.g. --marks fatha or --marks shadda+kasra.");
  return names
    .split("+")
    .map((name) => {
      const mark = MARK[name.trim() as MarkName];
      if (!mark) throw new Error(`"${name}" isn't a haraka name. Use: ${Object.keys(MARK).join(", ")}.`);
      return mark;
    })
    .join("");
};

const color = (value: string | undefined): HighlightColor => {
  const c = (value ?? "yellow") as HighlightColor;
  if (!HIGHLIGHT_COLORS.includes(c)) throw new Error(`--color is one of ${HIGHLIGHT_COLORS.join(", ")}.`);
  return c;
};

const memoryType = (value: string | undefined): MemoryType => {
  if (!isMemoryType(value)) throw new Error(`--type is one of ${MEMORY_TYPES.join(", ")}.`);
  return value;
};

/** Root letters from what was typed: "ف ي د", "ف-ي-د" and "فيد" are all three letters. */
const splitTags = (input: string) => input.split(/[,،]/).map((t) => t.trim()).filter(Boolean);

/** A --added-since or --since as Unix seconds: a date (2026-12-05, from the start of that day here), "today", or a number of days back ("7d"). */
export const sinceSeconds = ({ input, flag, now = new Date() }: { input: string; flag: string; now?: Date }): number => {
  const text = input.trim().toLowerCase();
  const startOfDay = (d: Date) => Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 1000);
  if (text === "today") return startOfDay(now);
  const days = /^(\d+)d$/.exec(text);
  if (days) return startOfDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - Number(days[1])));
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (date) return startOfDay(new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3])));
  throw new UsageError(`${flag} takes a date (2026-12-05), "today", or days back ("7d"), not "${input}".`);
};

export const parseRoot = (input: string): string[] => [...input].filter((ch) => /\p{L}/u.test(ch) && !isMark(ch));

const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const arabicNumber = (n: number) => String(n).replace(/\d/g, (d) => ARABIC_DIGITS[Number(d)] ?? d);

const writtenBy = (m: Memory) => `${m.author === "reader" ? "the reader" : "Ask AI"}${m.editedAt === null ? "" : ", edited"}`;

const seenCount = (m: Memory) => (m.type === "ocr_correction" ? `  (seen on ${m.occurrences.length} page${m.occurrences.length === 1 ? "" : "s"})` : "");

const memoryLine = (m: Memory) =>
  `${m.id}  ${m.type}  ${m.name}  ${m.description}  [${m.bookId ? `book: ${m.bookTitle ?? m.bookId}` : "global"}]${seenCount(m)}${m.author === "reader" || m.editedAt !== null ? ` (${writtenBy(m)})` : ""}`;

const dateOf = (at: number) => new Date(at).toISOString().slice(0, 10);

const occurrenceLines = (m: Memory) =>
  m.type === "ocr_correction"
    ? [
        `seen on ${m.occurrences.length} page${m.occurrences.length === 1 ? "" : "s"}:${m.occurrences.length ? "" : " none recorded"}`,
        ...m.occurrences.map((o) => `  ${o.position === null ? `file ${o.fileId} (not on this device)` : `page ${o.position}`}  ${dateOf(o.seenAt)}`),
      ]
    : [];

const formatMemories = ({ found, empty }: { found: Memory[]; empty: string }) => (found.length === 0 ? `${empty}\n` : `${found.map(memoryLine).join("\n")}\n`);

const formatMemory = (m: Memory) =>
  [
    `id: ${m.id}`,
    `name: ${m.name}`,
    `type: ${m.type}`,
    `scope: ${m.bookId ? `book ${m.bookId} (${m.bookTitle ?? "?"})` : "global"}`,
    `written by: ${writtenBy(m)}, updated ${dateOf(m.updatedAt)}`,
    `description: ${m.description}`,
    ...occurrenceLines(m),
    "",
    m.body,
    "",
  ].join("\n");

const numberWords = (text: string) => wordsOf(text).map((w, i) => `${i + 1}:${w}`).join(" ");

/** Each interlinear gloss on a line, under it: its words, then the gloss. Word numbers stay those of the line. */
const glossLines = ({ stored, part, line, text }: { stored: StoredPage; part: Part; line: number; text: string }): string[] =>
  stored.page.glosses
    .filter((g) => g.part === part && g.line === line)
    .map((g) => {
      const base = wordsOf(text).slice(g.from - 1, g.to).join(" ");
      const where = g.from === g.to ? `word ${g.from}` : `words ${g.from}-${g.to}`;
      return `\tgloss on ${where}: ${base} (gloss: ${g.text.replace(/\n/g, " / ")})`;
    });

const formatPage = ({ stored, words, lines, hashiya }: { stored: StoredPage; words: boolean; lines?: [number, number]; hashiya?: boolean }) => {
  const show = (text: string) => (words ? numberWords(text) : text);
  const inRange = (n: number) => !lines || (n >= lines[0] && n <= lines[1]);
  const out: string[] = [];
  if (!lines) out.push(`Page ${stored.position}${stored.number === null ? "" : ` (printed ${stored.number})`}${stored.page.header ? ` · ${stored.page.header}` : ""}`, "");
  if (!hashiya) {
    for (const b of stored.page.matn) {
      if (!inRange(b.line)) continue;
      out.push(`${b.line}\t${b.kind === "heading" ? "# " : ""}${show(b.text)}`, ...glossLines({ stored, part: "matn", line: b.line, text: b.text }));
    }
  }
  if (!lines || hashiya) {
    if (!lines && stored.page.hashiya.length > 0) out.push("", "الحاشية");
    stored.page.hashiya.forEach((f, i) => {
      if (!inRange(i + 1)) return;
      out.push(`ḥ${i + 1}\t${f.marker ? `(${f.marker}) ` : ""}${show(f.text)}`, ...glossLines({ stored, part: "hashiya", line: i + 1, text: f.text }));
    });
  }
  return `${out.join("\n")}\n`;
};

const formatAnnotations = (a: PageAnnotations) => {
  const where = (s: Span) => `${s.part === "hashiya" ? "ḥ" : ""}${s.start.line}:${s.start.word}–${s.end.line}:${s.end.word}`;
  const by = (author: string) => (author === "agent" ? " [agent]" : "");
  const lineWhere = (s: Span) => {
    const { line, to } = lineRefOf(s);
    return `${to ? "lines" : "line"} ${s.part === "hashiya" ? "ḥ" : ""}${line}${to ? `-${to}` : ""}`;
  };
  const out = [
    ...a.highlights.map((h) => `highlight ${h.id} ${h.color} ${where(h.span)}${by(h.author)}${h.stale ? " (text changed)" : ""}\t${h.quote}`),
    ...(a.pageNote ? [`note ${a.pageNote.id} page${by(a.pageNote.author)}\t\t${a.pageNote.body}`] : []),
    ...a.notes.map((n) => `note ${n.id} ${n.kind === "line" ? lineWhere(n.span) : where(n.span)}${by(n.author)}${n.stale ? " (text changed)" : ""}\t${n.quote}\t${n.body}`),
    ...a.harakat.map((h) => `harakat ${h.part === "hashiya" ? "ḥ" : ""}${h.line}:${h.word} letter ${h.letter}${by(h.author)}\t${h.base}${h.marks}`),
  ];
  return out.length === 0 ? "No annotations on this page.\n" : `${out.join("\n")}\n`;
};

interface ChangedPage {
  position: number;
  textChangedAt: number;
  /** Highlights, word and line notes, and harakat made before the text changed. */
  annotations: number;
  /** Of those, the ones marked (text changed). */
  stale: number;
}

const formatChanged = (pages: ChangedPage[]) => {
  if (pages.length === 0) return "No page's text changed under its annotations in that time.\n";
  const when = (ms: number) => {
    const d = new Date(ms);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  return `${pages.map((p) => `page ${p.position}\ttext changed ${when(p.textChangedAt)}\t${p.annotations} annotation${p.annotations === 1 ? "" : "s"}, ${p.stale} marked (text changed)`).join("\n")}\n`;
};

interface SyncPage {
  position: number;
  number: number | null;
  annotations: number;
}

interface SyncReport {
  /** Positions are null in a preview: a page has one only once it's added. */
  added: { position: number | null; number: number | null }[];
  changed: SyncPage[];
  replaced: boolean;
  pending: number;
}

const formatSync = ({ report, preview }: { report: SyncReport; preview: boolean }) => {
  const page = (p: { position: number | null; number: number | null }) => `${p.number ?? "?"}${p.position === null ? "" : ` (page ${p.position})`}`;
  const lines = [
    report.added.length === 0
      ? "No new pages."
      : `${preview ? "Would add" : "Added"} ${report.added.length} page${report.added.length === 1 ? "" : "s"}, printed ${report.added.map(page).join(", ")}.`,
  ];
  if (report.changed.length > 0) {
    lines.push(
      report.replaced
        ? `Replaced the text of ${report.changed.length} page${report.changed.length === 1 ? "" : "s"}:`
        : `${report.changed.length} page${report.changed.length === 1 ? "" : "s"} changed in the corpus${preview ? "" : ", left as they were (run again with --changed to replace them)"}:`,
      ...report.changed.map((p) => `  page ${p.position} (printed ${p.number ?? "?"})\t${p.annotations} annotation${p.annotations === 1 ? "" : "s"}`),
    );
  }
  if (report.pending > 0) lines.push(`${report.pending} page${report.pending === 1 ? " is" : "s are"} still being read by the OCR.`);
  return `${lines.join("\n")}\n`;
};

const NO_CORPUS: CorpusSource = {
  getBook: () => Promise.reject(new Error("The CLI doesn't talk to the corpus.")),
  exportBook: () => Promise.reject(new Error("sync needs the corpus: set MIDAD_CORPUS_URL and MIDAD_CORPUS_KEY.")),
};

export const runCli = async ({
  argv,
  db,
  stdout,
  stderr,
  currentBook,
  scansDir,
  bahar,
  corpus = NO_CORPUS,
}: {
  argv: string[];
  db: DatabaseSync;
  /** The corpus, for sync; set when the environment has its URL and key. */
  corpus?: CorpusSource;
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  /** The book Ask AI is open on (MIDAD_BOOK), which memory commands are scoped to unless --book names another. */
  currentBook?: string;
  /** Where the app caches page scans, cleared for a removed book. */
  scansDir?: string;
  /** The reader's Bahar dictionary, for the bahar commands. */
  bahar?: Bahar;
}): Promise<number> => {
  const library = createLibrary({ db, corpus });
  const annotations = createAnnotations({ db });

  const memories = createMemories({ db });
  const bookmarks = createBookmarks({ db });
  const removal = createBookRemoval({ db, ...(scansDir ? { scansDir } : {}) });

  const finder = createPageFinder({ library });

  const findPage = async ({ book, position }: { book: string | undefined; position: string | undefined }) => {
    if (!book) throw new UsageError("Name a book.");
    return finder.findPage({ book, position: int(position, "<page>") });
  };

  let parsed: { values: Options; positionals: string[] };
  try {
    // `page --words` takes no value, while a span's --words does.
    const args = argv.map((arg, i) => (arg === "--words" && (argv[i + 1] === undefined || argv[i + 1]?.startsWith("--")) ? "--words=" : arg));
    parsed = parseArgs({ args, options: OPTIONS, allowPositionals: true });
  } catch (err) {
    stderr(`${(err as Error).message}\n\n${USAGE}`);
    return 2;
  }
  const { values: opts, positionals } = parsed;
  const [command, ...rest] = positionals;
  const print = ({ json, text }: { json: unknown; text: string }) => stdout(opts.json ? `${JSON.stringify(json, null, 2)}\n` : text);
  const done = (what: string, json: unknown = { ok: true }) => print({ json, text: `${what}\n` });

  try {
    if (!command || opts.help) {
      stdout(command === "memory" ? MEMORY_USAGE : command === "bahar" ? BAHAR_USAGE : USAGE);
      return command || opts.help ? 0 : 2;
    }
    const [a, b, c] = rest;
    const letterRef = (): LetterRef => ({
      part: opts.hashiya ? "hashiya" : "matn",
      line: int(opts.line, "--line"),
      word: int(opts.word, "--word"),
      letter: int(opts.letter, "--letter"),
    });

    const bookNamed = async (query: string) => (await finder.findBook(query)).bookId;
    /** What list and search look at: --global or --book narrow it; otherwise the chat's book and the global memories, or everything outside a chat. */
    const memoryFilter = async () => {
      if (opts.global && opts.book) throw new UsageError("Pass --global or --book, not both.");
      if (opts.all) return undefined;
      if (opts.global) return { global: true };
      if (opts.book) return { bookId: await bookNamed(opts.book) };
      return currentBook ? { global: true, bookId: await bookNamed(currentBook) } : undefined;
    };

    switch (`${command} ${["highlight", "note", "harakat", "memory", "book", "bookmark", "bahar"].includes(command) ? (a ?? "") : ""}`.trim()) {
      case "books": {
        const books = await library.listBooks();
        print({
          json: books,
          text: books.length === 0 ? "The library is empty.\n" : `${books.map((bk) => `${bk.bookId}\t${bk.title}${bk.edition ? ` · ${bk.edition}` : ""}\t${bk.pageCount} pages`).join("\n")}\n`,
        });
        return 0;
      }
      case "page": {
        const stored = await findPage({ book: a, position: b });
        print({ json: { position: stored.position, number: stored.number, ...stored.page }, text: formatPage({ stored, words: opts.words !== undefined }) });
        return 0;
      }
      case "lines": {
        const stored = await findPage({ book: a, position: b });
        if (!opts.line) throw new Error("Say which lines with --line <n> or --line <n-m>.");
        const lines = range(opts.line, "--line");
        if (opts.words) {
          // `--line 4 --words 9-10` prints exactly the words a citation covers, to check it before citing.
          if (lines[0] !== lines[1]) throw new Error("Check a span on one line: --line <n> --words <a[-b]>.");
          const [from, to] = range(opts.words, "--words");
          const text = opts.hashiya ? stored.page.hashiya[lines[0] - 1]?.text : stored.page.matn.find((l) => l.line === lines[0])?.text;
          if (text === undefined) throw new Error(`This page has no ${opts.hashiya ? "ḥāshiya " : ""}line ${lines[0]}.`);
          const all = wordsOf(text);
          if (to > all.length) throw new Error(`${opts.hashiya ? "Ḥāshiya l" : "L"}ine ${lines[0]} has ${all.length} words.`);
          const covered = all.slice(from - 1, to);
          print({ json: { line: lines[0], from, to, words: covered }, text: `${opts.hashiya ? "ḥ" : ""}${lines[0]}:${from}${to === from ? "" : `-${to}`}\t${covered.map((w, i) => `${from + i}:${w}`).join(" ")}\n` });
          return 0;
        }
        print({
          json: opts.hashiya
            ? stored.page.hashiya.map((f, i) => ({ line: i + 1, ...f })).filter((f) => f.line >= lines[0] && f.line <= lines[1])
            : stored.page.matn.filter((l) => l.line >= lines[0] && l.line <= lines[1]),
          text: formatPage({ stored, words: true, lines, hashiya: opts.hashiya }),
        });
        return 0;
      }
      case "annotations": {
        const stored = await findPage({ book: a, position: b });
        const found = await annotations.listForPage({ bookId: stored.bookId, position: stored.position });
        print({ json: found, text: formatAnnotations(found) });
        return 0;
      }
      case "changed": {
        if (!a) throw new UsageError("Name a book.");
        const bookId = await bookNamed(a);
        const since = sinceSeconds({ input: opts.since ?? "7d", flag: "--since" }) * 1000;
        const rewritten = db
          .prepare("SELECT position, updated_at FROM pages WHERE book_id = ? AND updated_at >= ? ORDER BY updated_at DESC, position")
          .all(bookId, since) as { position: number; updated_at: number }[];
        const changed: ChangedPage[] = [];
        for (const { position, updated_at: textChangedAt } of rewritten) {
          const found = await annotations.listForPage({ bookId, position });
          // A page note isn't on any words, so a new text can't move it off them.
          const before = [...found.highlights, ...found.notes, ...found.harakat].filter((x) => x.createdAt < textChangedAt);
          if (before.length > 0) changed.push({ position, textChangedAt, annotations: before.length, stale: before.filter((x) => x.stale).length });
        }
        print({ json: changed, text: formatChanged(changed) });
        return 0;
      }
      case "sync": {
        if (!a) throw new UsageError("Name a book.");
        const bookId = await bookNamed(a);
        const preview = await library.previewSync({ bookId });
        const changed: SyncPage[] = [];
        for (const p of preview.changedPages) {
          const found = await annotations.listForPage({ bookId, position: p.position });
          changed.push({ position: p.position, number: p.number, annotations: found.highlights.length + found.notes.length + found.harakat.length });
        }
        const replace = Boolean(opts.changed) && changed.length > 0;
        if (!opts.preview) {
          await library.syncBook({ bookId, mode: "new" });
          if (replace) await library.syncBook({ bookId, mode: "overwrite", fileIds: preview.changedPages.map((p) => p.fileId) });
        }
        const positionOf = (fileId: string) =>
          opts.preview ? null : ((db.prepare("SELECT position FROM pages WHERE book_id = ? AND file_id = ?").get(bookId, fileId) as { position: number } | undefined)?.position ?? null);
        const report: SyncReport = {
          added: preview.newPages.map((p) => ({ position: positionOf(p.fileId), number: p.number })),
          changed: changed.map((p, i) => ({ ...p, position: positionOf(preview.changedPages[i]?.fileId ?? "") ?? p.position })),
          replaced: replace && !opts.preview,
          pending: preview.pending,
        };
        print({ json: report, text: formatSync({ report, preview: Boolean(opts.preview) }) });
        return 0;
      }
      case "highlight add": {
        const stored = await findPage({ book: b, position: c });
        const h = await annotations.addHighlight({ bookId: stored.bookId, position: stored.position, span: spanFrom(opts), color: color(opts.color), author: "agent" });
        done(`Highlighted "${h.quote}" (${h.id}).`, h);
        return 0;
      }
      case "highlight remove":
        await annotations.removeHighlight({ id: b ?? "" });
        done("Removed the highlight.");
        return 0;
      case "note add": {
        const stored = await findPage({ book: b, position: c });
        const lines = linesFrom(opts);
        const target: NoteTarget = opts.page ? { page: true } : lines ? { line: lines } : { span: spanFrom(opts) };
        const n = await annotations.addNote({ bookId: stored.bookId, position: stored.position, ...target, body: opts.body ?? "", author: "agent" });
        done("quote" in n ? `Added a note on "${n.quote}" (${n.id}).` : `Added a page note (${n.id}).`, n);
        return 0;
      }
      case "highlight move":
      case "note move": {
        const table = command === "highlight" ? "highlights" : "notes";
        const lines = linesFrom(opts);
        const target = lines ? { line: lines } : { span: spanFrom(opts) };
        const moved = await annotations.moveAnchored({ table, id: b ?? "", target });
        done(`Moved the ${command} onto "${moved.quote}".`, moved);
        return 0;
      }
      case "note update":
        await annotations.updateNote({ id: b ?? "", body: opts.body ?? "" });
        done("Updated the note.");
        return 0;
      case "note delete":
        await annotations.deleteNote({ id: b ?? "" });
        done("Deleted the note.");
        return 0;
      case "harakat set": {
        const stored = await findPage({ book: b, position: c });
        await annotations.setHarakat({ bookId: stored.bookId, position: stored.position, ...letterRef(), marks: marksFrom(opts.marks), author: "agent" });
        done("Set the harakat.");
        return 0;
      }
      case "harakat move": {
        const stored = await findPage({ book: b, position: c });
        const [line, word, letter] = (opts.to ?? "").split(":").map((n) => Number(n));
        if (![line, word, letter].every((n) => Number.isInteger(n) && (n ?? 0) > 0)) throw new UsageError("Give where the marks go with --to <line:word:letter>.");
        const to: LetterRef = { part: opts.hashiya ? "hashiya" : "matn", line: line ?? 0, word: word ?? 0, letter: letter ?? 0 };
        await annotations.moveHarakat({ bookId: stored.bookId, position: stored.position, from: letterRef(), to });
        done("Moved the harakat.");
        return 0;
      }
      case "harakat remove": {
        const stored = await findPage({ book: b, position: c });
        await annotations.removeHarakat({ bookId: stored.bookId, position: stored.position, ...letterRef() });
        done("Removed the harakat.");
        return 0;
      }
      case "harakat clear": {
        const stored = await findPage({ book: b, position: c });
        const removed = await annotations.clearHarakat({ bookId: stored.bookId, position: stored.position, span: spanFrom(opts) });
        done(removed.length === 0 ? "There were no added harakat in that span." : `Removed harakat from ${removed.length} letter${removed.length === 1 ? "" : "s"}.`, { removed });
        return 0;
      }
      case "memory list": {
        const filter = await memoryFilter();
        const found = await memories.list({ ...(filter ? { filter } : {}), ...(opts.type ? { type: memoryType(opts.type) } : {}) });
        print({ json: found, text: formatMemories({ found, empty: "No memories saved yet." }) });
        return 0;
      }
      case "memory search": {
        const query = rest.slice(1).join(" ");
        if (!query.trim()) throw new UsageError("Say what to search for: midad memory search <words>.");
        const filter = await memoryFilter();
        const found = await memories.search({
          query,
          ...(filter ? { filter } : {}),
          ...(opts.type ? { type: memoryType(opts.type) } : {}),
          ...(opts.limit ? { limit: int(opts.limit, "--limit") } : {}) });
        print({ json: found, text: formatMemories({ found, empty: "No memories match." }) });
        return 0;
      }
      case "memory get": {
        const found = await memories.get({ id: b ?? "" });
        if (!found) throw new Error(`There is no memory ${b ?? ""}. Run \`midad memory list\` to see them.`);
        print({ json: found, text: formatMemory(found) });
        return 0;
      }
      case "memory add": {
        const missing = (["type", "name", "description", "body"] as const).filter((flag) => !opts[flag]?.trim());
        if (missing.length || rest.length > 1) {
          throw new Error(
            `${missing.length ? `Missing ${missing.map((f) => `--${f}`).join(", ")}. ` : "Pass every value with its flag. "}Use: midad memory add --type <${MEMORY_TYPES.join("|")}> --name <slug> --description <one line> --body <text>`,
          );
        }
        if (opts["from-page"] && !opts.book) throw new UsageError("--from-page needs the memory's book: pass --book <book>.");
        const firstPage = opts["from-page"] ? await findPage({ book: opts.book, position: opts["from-page"] }) : null;
        const m = await memories.add({
          type: memoryType(opts.type),
          name: opts.name ?? "",
          description: opts.description ?? "",
          body: opts.body ?? "",
          bookId: opts.book ? await bookNamed(opts.book) : null,
          author: "agent",
          ...(firstPage ? { fileId: firstPage.fileId } : {}),
        });
        done(`Saved memory ${m.id} (${m.name}, ${m.bookId ? `for ${m.bookTitle ?? m.bookId}` : "global"}).`, m);
        return 0;
      }
      case "memory seen": {
        const memory = await memories.get({ id: b ?? "" });
        if (!memory) throw new Error(`There is no memory ${b ?? ""}. Run \`midad memory list --type ocr_correction\` to see them.`);
        if (!memory.bookId) throw new Error("Only an ocr_correction memory records the pages it was seen on.");
        if (!c) throw new UsageError("Say which page: midad memory seen <id> <page>.");
        const stored = await findPage({ book: memory.bookId, position: c });
        const { memory: m, added } = await memories.seen({ id: memory.id, fileId: stored.fileId });
        const count = `${m.occurrences.length} page${m.occurrences.length === 1 ? "" : "s"}`;
        done(added ? `Recorded page ${stored.position} on ${m.name}: seen on ${count}.` : `Page ${stored.position} was already recorded on ${m.name} (seen on ${count}).`, m);
        return 0;
      }
      case "memory update": {
        if (opts.global && opts.book) throw new UsageError("Pass --global or --book, not both.");
        const m = await memories.update({
          id: b ?? "",
          ...(opts.type ? { type: memoryType(opts.type) } : {}),
          ...(opts.book ? { bookId: await bookNamed(opts.book) } : opts.global ? { bookId: null } : {}),
          ...(opts.name !== undefined ? { name: opts.name } : {}),
          ...(opts.description !== undefined ? { description: opts.description } : {}),
          ...(opts.body !== undefined ? { body: opts.body } : {}),
        });
        done(`Updated memory ${m.id} (${m.name}).`, m);
        return 0;
      }
      case "bookmark list": {
        if (!b) throw new UsageError("Name a book: midad bookmark list <book>.");
        const book = await finder.findBook(b);
        const marks = await bookmarks.list({ bookId: book.bookId });
        const numbers = new Map(
          (db.prepare("SELECT position, number FROM pages WHERE book_id = ?").all(book.bookId) as { position: number; number: number | null }[]).map((p) => [p.position, p.number]),
        );
        const rows = marks.map((m) => ({ ...m, number: numbers.get(m.position) ?? null }));
        print({
          json: rows,
          text:
            rows.length === 0
              ? `${book.title} has no bookmarks.\n`
              : `${rows.map((m) => `page ${m.position}${m.number ? ` (printed ${m.number})` : ""}${m.name ? `\t${m.name}` : ""}`).join("\n")}\n`,
        });
        return 0;
      }
      case "bookmark add": {
        const stored = await findPage({ book: b, position: c });
        const existing = (await bookmarks.list({ bookId: stored.bookId })).find((m) => m.position === stored.position);
        const mark = await bookmarks.set({ bookId: stored.bookId, position: stored.position, name: opts.name ?? existing?.name ?? null });
        done(`Bookmarked page ${stored.position}${stored.number ? ` (printed ${stored.number})` : ""}${mark.name ? `: ${mark.name}` : ""}.`, { ...mark, number: stored.number });
        return 0;
      }
      case "bookmark remove": {
        const stored = await findPage({ book: b, position: c });
        const had = (await bookmarks.list({ bookId: stored.bookId })).some((m) => m.position === stored.position);
        if (!had) throw new Error(`Page ${stored.position} has no bookmark.`);
        await bookmarks.remove({ bookId: stored.bookId, position: stored.position });
        done(`Removed the bookmark on page ${stored.position}.`);
        return 0;
      }
      case "book remove": {
        if (currentBook) throw new Error("Ask AI can't remove books. The reader removes them from the Library.");
        if (!b) throw new UsageError("Name the book to remove: midad book remove <book> --yes.");
        const book = await finder.findBook(b);
        const name = `${book.title} (${book.bookId})`;
        const what = (summary: BookRemoval) => removalCounts(summary) || "no pages";
        if (!opts.yes) {
          const summary = await removal.preview({ bookId: book.bookId });
          if (!summary) throw new Error(`Book ${book.bookId} is not in the library.`);
          print({
            json: { removed: false, ...summary },
            text: `Would remove ${name}: ${what(summary)}.\nRun again with --yes to remove it here and on your other synced devices. Can't be undone; the corpus copy stays.\n`,
          });
          return 1;
        }
        const removed = await removal.remove({ bookId: book.bookId });
        done(`Removed ${name}: ${what(removed)}.`, { removed: true, ...removed });
        return 0;
      }
      case "book pin":
      case "book unpin": {
        const pinned = a === "pin";
        if (currentBook) throw new Error("Ask AI can't pin books. The reader pins them in the Library.");
        if (!b) throw new UsageError(`Name the book to ${a}: midad book ${a} <book>.`);
        const book = await finder.findBook(b);
        await library.setPinned({ bookId: book.bookId, pinned });
        done(`${pinned ? "Pinned" : "Unpinned"} ${book.title} (${book.bookId}).`, { bookId: book.bookId, pinned });
        return 0;
      }
      case "bahar search": {
        if (!bahar) throw new Error("Bahar isn't available here.");
        const query = rest.slice(1).join(" ");
        const since = opts["added-since"] === undefined ? undefined : sinceSeconds({ input: opts["added-since"], flag: "--added-since" });
        const filters = {
          ...(opts.tags && { tags: splitTags(opts.tags) }),
          ...(opts.type && { type: opts.type }),
          ...(opts.root && { root: parseRoot(opts.root) }),
          ...(since !== undefined && { since }),
        };
        if (!query.trim() && Object.keys(filters).length === 0) {
          throw new UsageError("Say what to search for: midad bahar search <word or meaning>, or filter with --tags, --type, --root or --added-since.");
        }
        const found = await bahar.search({ query, filters, ...(opts.limit ? { limit: int(opts.limit, "--limit") } : {}) });
        print({ json: found, text: formatEntries(found) });
        return 0;
      }
      case "bahar show": {
        if (!bahar) throw new Error("Bahar isn't available here.");
        if (rest.length !== 2) throw new UsageError("Say which word: midad bahar show <id>. midad bahar search gives each word's id.");
        const entry = await bahar.show({ id: rest[1] ?? "" });
        print({ json: entry, text: formatFullEntry(entry) });
        return 0;
      }
      case "bahar edit": {
        if (!bahar) throw new Error("Bahar isn't available here.");
        if (rest.length !== 2) throw new UsageError("Say which word: midad bahar edit <id> --set|--add|--remove <json>. midad bahar search gives each word's id.");
        const fields = (flag: "set" | "add" | "remove") => (opts[flag] === undefined ? undefined : parseFieldsJson({ flag: `--${flag}`, text: opts[flag] }));
        const [set, add, remove] = [fields("set"), fields("add"), fields("remove")];
        const result = await bahar.edit({ id: rest[1] ?? "", ...(set && { set }), ...(add && { add }), ...(remove && { remove }) });
        const skipped = result.alreadyThere.map(({ field, items }) => `Already in ${field}, not added again: ${items.map((i) => JSON.stringify(i)).join(", ")}.`);
        const text = result.changed
          ? [`Edited ${result.before.word} in the reader's Bahar dictionary (id ${result.before.id}):`, ...describeChanges({ before: result.before, updates: result.updates }).map((l) => `  ${l}`), ...skipped]
          : [`Nothing to change: ${result.before.word} (id ${result.before.id}) already has that. Nothing was saved.`, ...skipped];
        print({ json: result, text: `${text.join("\n")}\n` });
        return 0;
      }
      case "bahar add": {
        if (!bahar) throw new Error("Bahar isn't available here.");
        if (rest.length > 1) throw new UsageError(`Pass every value with its flag. Use: midad bahar add --word <arabic> --translation <meaning> --type <${BAHAR_WORD_TYPES.join("|")}> [--set <json>]`);
        const set = opts.set === undefined ? undefined : parseFieldsJson({ flag: "--set", text: opts.set });
        const sentence = opts.example?.trim();
        if (sentence && set && "examples" in set) throw new UsageError("Give the examples once: either --example or examples in --set.");
        const context = async (): Promise<string | undefined> => {
          if (opts.context?.trim()) return opts.context.trim();
          const book = opts.book ?? currentBook;
          if (!book) return undefined;
          if (!opts["from-page"]) return (await finder.findBook(book)).title;
          const stored = await findPage({ book, position: opts["from-page"] });
          const { title } = await finder.findBook(stored.bookId);
          return `${title} · ص ${arabicNumber(stored.number ?? stored.position)}`;
        };
        const where = sentence ? await context() : undefined;
        const exampleTranslation = opts["example-translation"]?.trim();
        const definition = opts.definition?.trim();
        const root = parseRoot(opts.root ?? "");
        const flags = {
          ...(opts.word?.trim() && { word: opts.word.trim() }),
          ...(opts.translation?.trim() && { translation: opts.translation.trim() }),
          ...(opts.type && { type: opts.type }),
          ...(root.length > 0 && { root }),
          ...(opts.tags && { tags: splitTags(opts.tags) }),
          ...(definition && { definition }),
          ...(sentence && { examples: [{ sentence, ...(where && { context: where }), ...(exampleTranslation && { translation: exampleTranslation }) }] }),
        };
        const planned = planAdd({ flags, ...(set && { set }), types: BAHAR_WORD_TYPES });
        if (!isBaharWordType(planned.type as string)) throw new Error(`--type is one of ${BAHAR_WORD_TYPES.join(", ")}.`);
        const word = planned as BaharWord;
        const added = await bahar.add(word);
        done(`Added ${added.word} to the reader's Bahar dictionary (id ${added.id}).`, { added: true, ...added, entry: word });
        return 0;
      }
      case "memory delete":
        await memories.remove({ id: b ?? "" });
        done("Deleted the memory.");
        return 0;
      default:
        throw new UsageError(`Unknown command "${[command, a].filter(Boolean).join(" ")}".`);
    }
  } catch (err) {
    if (err instanceof UsageError) {
      stderr(`${err.message}\n\n${USAGE}`);
      return 2;
    }
    stderr(`${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
};

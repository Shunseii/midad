import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import type { ExportFile } from "../shared/corpus";
import { createAnnotations } from "../main/annotations";
import { createBookmarks } from "../main/bookmarks";
import type { CorpusSource } from "../main/corpus";
import { createLibrary } from "../main/library";
import { type BaharRunner, createBahar } from "./bahar";
import { dictionaryDb, sqliteBaharDb } from "./bahar-test-db";
import { runCli, sinceSeconds } from "./run";

// Page 1: matn line 1 is a heading, line 2 has five words (word 4 carries an
// interlinear gloss), line 3 has three; one footnote with four words.
const PAGE_1 = [
  "باب الكلام",
  "",
  "---",
  "## باب الكلام",
  "الكلام هو اللفظ <ruby>المركب<rt>من كلمتين فأكثر</rt></ruby> المفيد",
  "بالوضع وأقسامه ثلاثة",
  "---",
  "### الحاشية",
  "(١) المراد بالوضع القصد هنا",
].join("\n");

const page = (fileId: string, pageNumber: number, text: string): ExportFile => ({
  file_id: fileId,
  page_number: pageNumber,
  role: null,
  order_hint: null,
  state: "done",
  text,
});

const corpus: CorpusSource = {
  getBook: async (id) => ({ id, title: id === "b1" ? "الآجرومية" : "دروس البلاغة", work: null }),
  exportBook: async (id) => (id === "b1" ? [page("f1", 1, PAGE_1), page("f2", 2, "h\n\n---\nصفحة ثانية")] : [page("g1", 1, "h\n\n---\nبلاغة")]),
};

let db: DatabaseSync;

beforeEach(async () => {
  db = new DatabaseSync(":memory:");
  const library = createLibrary({ db, corpus });
  await library.importBook({ corpusBookId: "b1" });
  await library.importBook({ corpusBookId: "b2" });
});

const runIn = async ({ currentBook, argv, bahar }: { currentBook?: string; argv: string[]; bahar?: ReturnType<typeof createBahar> }) => {
  let stdout = "";
  let stderr = "";
  const code = await runCli({ argv, db, stdout: (s) => (stdout += s), stderr: (s) => (stderr += s), ...(currentBook ? { currentBook } : {}), ...(bahar ? { bahar } : {}) });
  return { code, stdout, stderr };
};

const run = (...argv: string[]) => runIn({ argv });

const annotations = () => createAnnotations({ db }).listForPage({ bookId: "b1", position: 1 });

describe("reading", () => {
  it("lists the books in the library with their page counts", async () => {
    const { code, stdout } = await run("books");
    expect(code).toBe(0);
    expect(stdout).toContain("الآجرومية");
    expect(stdout).toContain("دروس البلاغة");
    expect(stdout).toMatch(/2 pages/);
  });

  it("prints a page as numbered matn lines and ḥāshiya footnotes", async () => {
    const { code, stdout } = await run("page", "b1", "1");
    expect(code).toBe(0);
    expect(stdout).toMatch(/^2\s+الكلام هو اللفظ المركب المفيد$/m);
    expect(stdout).toMatch(/^3\s+بالوضع وأقسامه ثلاثة$/m);
    expect(stdout).toMatch(/^ḥ1\s+.*المراد بالوضع القصد هنا$/m);
  });

  it("numbers the words when asked", async () => {
    const { stdout } = await run("page", "b1", "1", "--words");
    expect(stdout).toMatch(/^3\s+1:بالوضع 2:وأقسامه 3:ثلاثة$/m);
  });

  it("prints each interlinear gloss under its line without any tags, keeping the line's word numbers", async () => {
    const { stdout } = await run("page", "b1", "1", "--words");
    expect(stdout).toMatch(/^2\s+1:الكلام 2:هو 3:اللفظ 4:المركب 5:المفيد\n\s+gloss on word 4: المركب \(gloss: من كلمتين فأكثر\)$/m);
    expect(stdout).not.toMatch(/<|rt>|ruby/);
    expect((await run("lines", "b1", "1", "--line", "2")).stdout).toContain("(gloss: من كلمتين فأكثر)");
  });

  it("prints only the lines asked for", async () => {
    const { stdout } = await run("lines", "b1", "1", "--line", "3");
    expect(stdout).toContain("بالوضع");
    expect(stdout).not.toContain("المفيد");
  });

  it("finds a book by part of its title or the start of its id", async () => {
    expect((await run("page", "البلاغة", "1")).stdout).toContain("بلاغة");
    expect((await run("page", "b2", "1")).stdout).toContain("بلاغة");
  });

  it("gives JSON with --json", async () => {
    const { stdout } = await run("page", "b1", "1", "--json");
    const parsed = JSON.parse(stdout) as { position: number; matn: { line: number; text: string }[] };
    expect(parsed.position).toBe(1);
    expect(parsed.matn.find((l) => l.line === 3)?.text).toBe("بالوضع وأقسامه ثلاثة");
  });
});

describe("writing", () => {
  it("adds a highlight as the agent and prints its id", async () => {
    const { code, stdout } = await run("highlight", "add", "b1", "1", "--line", "2", "--words", "4-5", "--color", "green", "--json");
    expect(code).toBe(0);
    const { highlights } = await annotations();
    expect(highlights[0]).toMatchObject({ quote: "المركب المفيد", color: "green", author: "agent" });
    expect(JSON.parse(stdout)).toMatchObject({ id: highlights[0]?.id });
  });

  it("names a span across lines with --from and --to", async () => {
    await run("highlight", "add", "b1", "1", "--from", "2:5", "--to", "3:1");
    expect((await annotations()).highlights[0]?.quote).toBe("المفيد بالوضع");
  });

  it("addresses the ḥāshiya with --hashiya", async () => {
    await run("note", "add", "b1", "1", "--hashiya", "--line", "1", "--words", "2", "--body", "wad': convention");
    expect((await annotations()).notes[0]).toMatchObject({ quote: "بالوضع", span: { part: "hashiya" }, author: "agent" });
  });

  it("adds, edits and deletes a note", async () => {
    const added = JSON.parse((await run("note", "add", "b1", "1", "--line", "2", "--words", "3", "--body", "utterance", "--json")).stdout) as { id: string };
    await run("note", "update", added.id, "--body", "what the tongue utters");
    expect((await annotations()).notes[0]?.body).toBe("what the tongue utters");
    await run("note", "delete", added.id);
    expect((await annotations()).notes).toHaveLength(0);
  });

  it("adds a note on a range of lines with --line <n-m>, and lists it as lines", async () => {
    const { code } = await run("note", "add", "b1", "1", "--line", "2-3", "--body", "one argument");
    expect(code).toBe(0);
    const [note] = (await annotations()).notes;
    expect(note).toMatchObject({ kind: "line", span: { start: { line: 2, word: 1 }, end: { line: 3 } }, author: "agent" });
    expect((await run("annotations", "b1", "1")).stdout).toContain(`note ${note?.id} lines 2-3 [agent]`);
  });

  it("sets harakat by name and removes them", async () => {
    const { code } = await run("harakat", "set", "b1", "1", "--line", "2", "--word", "3", "--letter", "3", "--marks", "kasra+shadda");
    expect(code).toBe(0);
    expect((await annotations()).harakat[0]).toMatchObject({ letter: 3, marks: "ِّ", author: "agent" });
    await run("harakat", "remove", "b1", "1", "--line", "2", "--word", "3", "--letter", "3");
    expect((await annotations()).harakat).toHaveLength(0);
  });

  it("clears every added mark inside a span", async () => {
    await run("harakat", "set", "b1", "1", "--line", "2", "--word", "3", "--letter", "3", "--marks", "kasra");
    await run("harakat", "set", "b1", "1", "--line", "2", "--word", "1", "--letter", "2", "--marks", "fatha");
    const { code, stdout } = await run("harakat", "clear", "b1", "1", "--line", "2", "--words", "2-3");
    expect(code).toBe(0);
    expect(stdout).toContain("1 letter");
    expect((await annotations()).harakat).toEqual([expect.objectContaining({ word: 1, letter: 2 })]);
  });

  it("lists a page's annotations with their ids", async () => {
    await run("highlight", "add", "b1", "1", "--line", "2", "--words", "1");
    const { highlights } = await annotations();
    const { stdout } = await run("annotations", "b1", "1");
    expect(stdout).toContain(highlights[0]?.id);
    expect(stdout).toContain("الكلام");
  });
});

describe("refusals", () => {
  it.each([
    ["an unknown book", ["page", "nope", "1"], /No book matches "nope"/],
    ["an ambiguous book", ["page", "b", "1"], /matches 2 books/],
    ["a page that doesn't exist", ["page", "b1", "9"], /no page 9/],
    ["a span that doesn't fit", ["highlight", "add", "b1", "1", "--line", "3", "--words", "4"], /has 3 words/],
    ["a missing span", ["highlight", "add", "b1", "1"], /--line/],
    ["an unknown haraka", ["harakat", "set", "b1", "1", "--line", "2", "--word", "1", "--letter", "1", "--marks", "zamma"], /zamma/],
  ])("explains %s on stderr and exits 1", async (_label, argv, message) => {
    const { code, stderr } = await run(...argv);
    expect(code).toBe(1);
    expect(stderr).toMatch(message);
    expect((await annotations()).highlights).toHaveLength(0);
  });

  it("prints usage and exits 2 for an unknown command", async () => {
    const { code, stderr } = await run("frobnicate");
    expect(code).toBe(2);
    expect(stderr).toMatch(/Usage/);
  });
});

describe("memory", () => {
  const add = (...extra: string[]) =>
    run("memory", "add", "--type", "preference", "--name", "transliterate", "--description", "Always transliterate Arabic terms", "--body", "Write kalām after الكلام.", ...extra);

  it("documents the memory commands in the help", async () => {
    const { stdout } = await run("--help");
    for (const command of ["memory list", "memory search", "memory get", "memory add", "memory seen", "memory update", "memory delete"]) expect(stdout).toContain(command);
  });

  it("keeps OCR corrections as patterns that record the pages they were corrected on", async () => {
    const ocr = (...extra: string[]) =>
      runIn({
        currentBook: "b1",
        argv: ["memory", "add", "--type", "ocr_correction", "--name", "final-ha", "--description", "Final ـه read as ـة", "--body", "Check the scan.", ...extra],
      });
    expect((await ocr("--from-page", "1")).stderr).toContain("--from-page needs the memory's book");
    const id = (JSON.parse((await ocr("--book", "b1", "--from-page", "1", "--json")).stdout) as { id: string }).id;
    expect((await run("memory", "seen", id, "2")).stdout).toBe("Recorded page 2 on final-ha: seen on 2 pages.\n");
    expect((await run("memory", "seen", id, "2")).stdout).toBe("Page 2 was already recorded on final-ha (seen on 2 pages).\n");
    expect((await run("memory", "seen", id)).code).toBe(2);
    expect((await run("memory", "seen", id, "9")).code).toBe(1);
    const { stdout } = await run("memory", "get", id);
    expect(stdout).toMatch(/seen on 2 pages:\n  page 1  \d{4}-\d{2}-\d{2}\n  page 2 /);
    expect((await run("memory", "list", "--type", "ocr_correction")).stdout).toContain("(seen on 2 pages)");
    await add();
    expect((await run("memory", "search", "final", "transliterate", "--type", "ocr_correction")).stdout).not.toContain("transliterate");
  });

  it("prints just the memory help, with an example, for midad memory --help", async () => {
    const { code, stdout } = await run("memory", "add", "--help");
    expect(code).toBe(0);
    expect(stdout).toContain("Examples:\n  midad memory add --type preference");
    expect(stdout).not.toContain("midad highlight add");
  });

  it("adds a memory as the agent and gets it in full", async () => {
    const added = await add("--json");
    expect(added.code).toBe(0);
    const memory = JSON.parse(added.stdout) as { id: string; author: string; bookId: string | null };
    expect(memory).toMatchObject({ author: "agent", bookId: null });
    const { stdout } = await run("memory", "get", memory.id);
    expect(stdout).toContain("name: transliterate");
    expect(stdout).toContain("scope: global");
    expect(stdout).toContain("written by: Ask AI");
    expect(stdout).toContain("Write kalām after الكلام.");
  });

  it("refuses a duplicate name and points at the memory to update", async () => {
    await add();
    const again = await add();
    expect(again.code).toBe(1);
    expect(again.stderr).toMatch(/already exists \([0-9a-f]{8}\)\. Update it/);
  });

  it("updates and deletes a memory", async () => {
    const id = (JSON.parse((await add("--json")).stdout) as { id: string }).id;
    expect((await run("memory", "update", id, "--body", "Write kalām (الكلام).")).stdout).toContain(`Updated memory ${id}`);
    expect((await run("memory", "get", id)).stdout).toContain("Write kalām (الكلام).");
    expect((await run("memory", "delete", id)).code).toBe(0);
    const gone = await run("memory", "get", id);
    expect(gone.code).toBe(1);
    expect(gone.stderr).toContain(`There is no memory ${id}`);
  });

  it("searches by any of the words, best match first", async () => {
    await add();
    await run("memory", "add", "--type", "reader", "--name", "level", "--description", "Second-year student of nahw", "--body", "Studies with a teacher.");
    const { stdout } = await run("memory", "search", "how", "to", "write", "terms");
    expect(stdout.split("\n")[0]).toContain("transliterate");
    expect(stdout).not.toContain("level");
    expect((await run("memory", "search", "zzz")).stdout).toBe("No memories match.\n");
    expect((await run("memory", "search")).code).toBe(2);
  });

  it("adds a memory globally unless --book names a book, even in a chat about one", async () => {
    const global = await runIn({ currentBook: "b1", argv: ["memory", "add", "--type", "preference", "--name", "terms", "--description", "Transliterate terms", "--body", "x"] });
    expect(global.stdout).toContain("global)");
    const book = await runIn({ currentBook: "b1", argv: ["memory", "add", "--book", "b1", "--type", "book", "--name", "goal", "--description", "Memorising the definitions for an exam", "--body", "Exam in spring."] });
    expect(book.stdout).toContain("for الآجرومية)");
    const byTitle = await run("memory", "add", "--book", "البلاغة", "--type", "feedback", "--name", "terms", "--description", "Use the author's terms", "--body", "y");
    expect(byTitle.stdout).toContain("for دروس البلاغة)");
    const noBook = await run("memory", "add", "--type", "book", "--name", "g", "--description", "d", "--body", "b");
    expect(noBook.stderr).toContain("needs the book");
  });

  it("lists and searches the chat's book and the global memories, or what --global or --book narrows it to", async () => {
    await run("memory", "add", "--type", "preference", "--name", "terms", "--description", "Transliterate exam terms", "--body", "x");
    await run("memory", "add", "--book", "b1", "--type", "book", "--name", "goal", "--description", "Memorising definitions for an exam", "--body", "y");
    await run("memory", "add", "--book", "b2", "--type", "book", "--name", "goal", "--description", "Reading for the exam examples", "--body", "z");
    const listed = (argv: string[], currentBook?: string) => runIn({ argv, ...(currentBook ? { currentBook } : {}) }).then((r) => r.stdout);

    const inChat = await listed(["memory", "list"], "b1");
    expect(inChat).toContain("[book: الآجرومية]");
    expect(inChat).toContain("[global]");
    expect(inChat).not.toContain("دروس البلاغة");
    expect((await listed(["memory", "list"])).split("\n").filter(Boolean)).toHaveLength(3);
    expect(await listed(["memory", "list", "--global"], "b1")).not.toContain("[book:");
    expect((await listed(["memory", "list", "--book", "b2"], "b1")).split("\n").filter(Boolean)).toEqual([expect.stringContaining("[book: دروس البلاغة]")]);
    expect((await listed(["memory", "list", "--all"], "b1")).split("\n").filter(Boolean)).toHaveLength(3);
    expect((await listed(["memory", "search", "exam", "--global"])).split("\n").filter(Boolean)).toEqual([expect.stringContaining("terms")]);
    expect((await listed(["memory", "search", "exam"], "b2")).split("\n").filter(Boolean)).toHaveLength(2);
    expect((await runIn({ argv: ["memory", "list", "--global", "--book", "b1"] })).code).toBe(2);
  });

  it("moves a memory between a book and global, and labels it edited by its first author", async () => {
    const id = (JSON.parse((await run("memory", "add", "--type", "feedback", "--name", "terms", "--description", "Use the author's terms", "--body", "x", "--json")).stdout) as { id: string }).id;
    expect((await run("memory", "update", id, "--book", "b1")).code).toBe(0);
    expect((await run("memory", "get", id)).stdout).toContain("scope: book b1 (الآجرومية)");
    await run("memory", "update", id, "--global");
    const shown = (await run("memory", "get", id)).stdout;
    expect(shown).toContain("scope: global");
    expect(shown).toContain("written by: Ask AI, edited");
  });

  it("rejects an unknown type", async () => {
    const { code, stderr } = await run("memory", "add", "--type", "note", "--name", "n", "--description", "d", "--body", "b");
    expect(code).toBe(1);
    expect(stderr).toContain("--type is one of reader, preference, feedback, book");
  });

  it("names the missing flags and shows the full form, rather than guessing", async () => {
    const { code, stderr } = await run("memory", "add", "--type", "reader", "--description", "Second-year student", "The reader is a second-year student.");
    expect(code).toBe(1);
    expect(stderr).toContain("Missing --name, --body.");
    expect(stderr).toContain("Use: midad memory add --type <reader|preference|feedback|book|ocr_correction> --name <slug>");
  });
});

describe("book remove", () => {
  const books = async () => (await run("books")).stdout;

  it("without --yes, lists what would go with counts, changes nothing and exits non-zero", async () => {
    await run("note", "add", "b1", "1", "--line", "2", "--words", "1-2", "--body", "a note");
    const { code, stdout } = await run("book", "remove", "الآجرومية");
    expect(code).toBe(1);
    expect(stdout).toContain("Would remove الآجرومية (b1): 2 pages · 1 note.");
    expect(stdout).toContain("--yes");
    expect(await books()).toContain("b1");
    expect((await annotations()).notes).toHaveLength(1);
  });

  it("with --yes, removes the book and everything about it, leaving the other", async () => {
    await run("highlight", "add", "b1", "1", "--line", "2", "--words", "1-2");
    const { code, stdout } = await run("book", "remove", "b1", "--yes", "--json");
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ removed: true, bookId: "b1", pages: 2, highlights: 1 });
    expect(await books()).not.toContain("b1");
    expect(await books()).toContain("b2");
    expect((await run("page", "b1", "1")).code).toBe(1);
  });

  it("gives the dry run as JSON too", async () => {
    const { code, stdout } = await run("book", "remove", "b2", "--json");
    expect(code).toBe(1);
    expect(JSON.parse(stdout)).toMatchObject({ removed: false, bookId: "b2", pages: 1, notes: 0 });
  });

  it("refuses inside Ask AI, whatever the flags", async () => {
    const { code, stderr } = await runIn({ currentBook: "b1", argv: ["book", "remove", "b2", "--yes"] });
    expect(code).toBe(1);
    expect(stderr).toContain("Ask AI can't remove books");
    expect(await books()).toContain("b2");
  });

  it("lists it under its own heading in the help, apart from the agent's commands", async () => {
    const { stdout } = await run("--help");
    expect(stdout).toMatch(/Library management \(not for agents\)\n {2}midad book remove <book> \[--yes\]/);
  });
});

describe("book pin and unpin", () => {
  const shelf = async () => (JSON.parse((await run("books", "--json")).stdout) as { bookId: string; pinnedAt: number | null }[]).map((b) => [b.bookId, b.pinnedAt !== null]);

  it("pins a book to the top of the list, and unpins it", async () => {
    const before = await shelf();
    const last = before.at(-1)?.[0];
    const lastTitle = last === "b1" ? "الآجرومية" : "دروس البلاغة";
    expect((await run("book", "pin", String(last))).stdout).toBe(`Pinned ${lastTitle} (${last}).\n`);
    expect((await shelf())[0]).toEqual([last, true]);
    expect((await run("book", "unpin", String(last), "--json")).stdout).toContain('"pinned": false');
    expect(await shelf()).toEqual(before);
  });

  it("refuses inside Ask AI", async () => {
    const { code, stderr } = await runIn({ currentBook: "b1", argv: ["book", "pin", "b2"] });
    expect(code).toBe(1);
    expect(stderr).toContain("Ask AI can't pin books");
    expect((await shelf()).every(([, pinned]) => !pinned)).toBe(true);
  });
});

describe("bahar", () => {
  const TOKEN = "eyJhbGciOiJFZERTQSJ9.eyJhIjoicm8ifQ.c2VjcmV0";
  const fakeBahar = () => {
    const calls: Parameters<BaharRunner>[0][] = [];
    const run: BaharRunner = async (input) => {
      calls.push(input);
      if (input.args[0] === "db-info") return { code: 0, stdout: JSON.stringify({ hostname: "h.turso.io", db_name: "h", access_token: TOKEN }), stderr: "" };
      if (input.args[0] === "edit") return { code: 0, stdout: `Update available.\n${JSON.stringify({ edited: 1, skipped: 0, results: [], missing: [] })}`, stderr: "" };
      const [word] = JSON.parse(input.stdin ?? "[]") as { word: string }[];
      return { code: 0, stdout: `Update available.\n${JSON.stringify({ added: 1, results: [{ id: "new1", word: word?.word }] })}`, stderr: "" };
    };
    const dictionary = dictionaryDb([{ id: "e1", word: "اللَّفْظُ", translation: "utterance", root: ["ل", "ف", "ظ"], tags: ["midad"] }]);
    return { bahar: createBahar({ run, candidates: ["bahar"], connect: () => sqliteBaharDb(dictionary) }), calls };
  };

  it("searches the reader's dictionary in compact lines, without the token", async () => {
    const { bahar } = fakeBahar();
    const { code, stdout, stderr } = await runIn({ argv: ["bahar", "search", "اللفظ"], bahar });
    expect(code).toBe(0);
    expect(stdout).toBe("اللَّفْظُ — utterance · ism · root ل-ف-ظ · tags midad · id e1\n");
    expect(stdout + stderr).not.toContain(TOKEN);
    const json = await runIn({ argv: ["bahar", "search", "utterance", "--json"], bahar });
    expect(JSON.parse(json.stdout)).toMatchObject([{ id: "e1" }]);
    expect(json.stdout).not.toContain(TOKEN);
  });

  it("says when nothing matches", async () => {
    const { stdout } = await runIn({ argv: ["bahar", "search", "كتاب"], bahar: fakeBahar().bahar });
    expect(stdout).toMatch(/^No matches/);
  });

  it("adds a word tagged midad, with the book and printed page as the example's context", async () => {
    const { bahar, calls } = fakeBahar();
    const { code, stdout } = await runIn({
      currentBook: "b1",
      bahar,
      argv: ["bahar", "add", "--word", "المُرَكَّبُ", "--translation", "compound", "--type", "ism", "--root", "ر ك ب", "--tags", "nahw, ajurrumiyya", "--example", "الكلام هو اللفظ المركب", "--example-translation", "Speech is a compound utterance", "--from-page", "1"],
    });
    expect(code).toBe(0);
    expect(stdout).toBe("Added المُرَكَّبُ to the reader's Bahar dictionary (id new1).\n");
    const add = calls.find((c) => c.args[0] === "add");
    expect(JSON.parse(add?.stdin ?? "")).toEqual([
      {
        word: "المُرَكَّبُ",
        translation: "compound",
        type: "ism",
        root: ["ر", "ك", "ب"],
        tags: ["nahw", "ajurrumiyya", "midad"],
        examples: [{ sentence: "الكلام هو اللفظ المركب", context: "الآجرومية · ص ١", translation: "Speech is a compound utterance" }],
      },
    ]);
  });

  it("adds just the required fields, still tagged midad", async () => {
    const { bahar, calls } = fakeBahar();
    await runIn({ bahar, argv: ["bahar", "add", "--word", "نور", "--translation", "light", "--type", "ism", "--tags", "midad"] });
    expect(JSON.parse(calls[0]?.stdin ?? "")).toEqual([{ word: "نور", translation: "light", type: "ism", tags: ["midad"] }]);
  });

  it("refuses an incomplete or mistyped entry without running bahar", async () => {
    const { bahar, calls } = fakeBahar();
    const missing = await runIn({ bahar, argv: ["bahar", "add", "--word", "نور"] });
    expect(missing.code).toBe(1);
    expect(missing.stderr).toMatch(/Missing --translation, --type/);
    const badType = await runIn({ bahar, argv: ["bahar", "add", "--word", "نور", "--translation", "light", "--type", "noun"] });
    expect(badType.stderr).toMatch(/--type is one of ism, fi'l, harf, expression/);
    expect(calls).toHaveLength(0);
  });

  it("adds every field in one go with --set, morphology included", async () => {
    const { bahar, calls } = fakeBahar();
    const set = JSON.stringify({ morphology: { verb: { present_tense: "يَنْزِعُ" } }, antonyms: [{ word: "غَرَسَ" }], tags: ["أفعال"] });
    const { code, stdout } = await runIn({ bahar, argv: ["bahar", "add", "--word", "نَزَعَ", "--translation", "to pull out", "--type", "fi'l", "--set", set] });
    expect(code).toBe(0);
    expect(stdout).toMatch(/Added نَزَعَ/);
    const adds = calls.filter((c) => c.args[0] === "add");
    expect(adds).toHaveLength(1);
    expect(JSON.parse(adds[0]?.stdin ?? "[]")).toEqual([
      { word: "نَزَعَ", translation: "to pull out", type: "fi'l", morphology: { verb: { present_tense: "يَنْزِعُ" } }, antonyms: [{ word: "غَرَسَ" }], tags: ["أفعال", "midad"] },
    ]);
  });

  it("refuses examples given both by --example and in --set, saving nothing", async () => {
    const { bahar, calls } = fakeBahar();
    const result = await runIn({ bahar, argv: ["bahar", "add", "--word", "نور", "--translation", "light", "--type", "ism", "--example", "نور", "--set", '{"examples":[{"sentence":"x"}]}'] });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toMatch(/examples once/);
    expect(calls.filter((c) => c.args[0] === "add")).toHaveLength(0);
  });

  it("lists words by tag without a query, and asks for something to search by", async () => {
    const { bahar } = fakeBahar();
    const { code, stdout } = await runIn({ bahar, argv: ["bahar", "search", "--tags", "midad"] });
    expect(code).toBe(0);
    expect(stdout).toContain("id e1");
    expect((await runIn({ bahar, argv: ["bahar", "search", "--tags", "nahw"] })).stdout).toMatch(/^No matches/);
    const empty = await runIn({ bahar, argv: ["bahar", "search"] });
    expect(empty.code).toBe(2);
    expect(empty.stderr).toMatch(/--tags, --type, --root or --added-since/);
  });

  it("reads --added-since as a date, today or days back, and refuses anything else", () => {
    const now = new Date(2026, 11, 5, 15, 30);
    const start = new Date(2026, 11, 5).getTime() / 1000;
    expect(sinceSeconds({ input: "today", flag: "--added-since", now })).toBe(start);
    expect(sinceSeconds({ input: "2026-12-05", flag: "--added-since", now })).toBe(start);
    expect(sinceSeconds({ input: "7d", flag: "--added-since", now })).toBe(new Date(2026, 10, 28).getTime() / 1000);
    expect(() => sinceSeconds({ input: "last week", flag: "--added-since", now })).toThrow(/--added-since takes a date/);
  });

  it("has no delete or grade commands", async () => {
    for (const sub of ["delete", "grade"]) expect((await runIn({ bahar: fakeBahar().bahar, argv: ["bahar", sub] })).code).toBe(2);
  });

  it("shows a whole saved word, without the token", async () => {
    const { code, stdout } = await runIn({ bahar: fakeBahar().bahar, argv: ["bahar", "show", "e1"] });
    expect(code).toBe(0);
    expect(stdout).toBe("اللَّفْظُ — utterance\nid e1\ntype: ism\nroot: ل-ف-ظ\ntags: midad\n");
    expect(stdout).not.toContain(TOKEN);
    const json = await runIn({ bahar: fakeBahar().bahar, argv: ["bahar", "show", "e1", "--json"] });
    expect(JSON.parse(json.stdout)).toMatchObject({ id: "e1", tags: ["midad"], examples: null });
  });

  it("edits a word with --add, reporting each field before and after", async () => {
    const { bahar, calls } = fakeBahar();
    const { code, stdout } = await runIn({ bahar, argv: ["bahar", "edit", "e1", "--add", '{"tags":["مختارات من أدب العرب","midad"]}', "--set", '{"translation":"utterance, word"}'] });
    expect(code).toBe(0);
    expect(JSON.parse(calls.find((c) => c.args[0] === "edit")?.stdin ?? "")).toEqual([{ id: "e1", translation: "utterance, word", tags: ["midad", "مختارات من أدب العرب"] }]);
    expect(stdout).toBe(
      'Edited اللَّفْظُ in the reader\'s Bahar dictionary (id e1):\n  translation: utterance → utterance, word\n  tags: ["midad"] → ["midad","مختارات من أدب العرب"]\nAlready in tags, not added again: "midad".\n',
    );
  });

  it("says when an edit changes nothing, and saves nothing", async () => {
    const { bahar, calls } = fakeBahar();
    const { code, stdout } = await runIn({ bahar, argv: ["bahar", "edit", "e1", "--add", '{"tags":["midad"]}'] });
    expect(code).toBe(0);
    expect(stdout).toMatch(/^Nothing to change: اللَّفْظُ \(id e1\) already has that. Nothing was saved./);
    expect(calls.some((c) => c.args[0] === "edit")).toBe(false);
  });

  it("refuses a malformed edit without running bahar edit", async () => {
    const { bahar, calls } = fakeBahar();
    const noId = await runIn({ bahar, argv: ["bahar", "edit", "--add", '{"tags":["x"]}'] });
    expect(noId.code).toBe(2);
    expect(noId.stderr).toMatch(/Say which word: midad bahar edit <id>/);
    const badJson = await runIn({ bahar, argv: ["bahar", "edit", "e1", "--set", "{translation:"] });
    expect(badJson.code).toBe(1);
    expect(badJson.stderr).toMatch(/--set takes a JSON object of fields/);
    const nothing = await runIn({ bahar, argv: ["bahar", "edit", "e1"] });
    expect(nothing.stderr).toMatch(/Say what to change with --set, --add or --remove/);
    expect(calls.some((c) => c.args[0] === "edit")).toBe(false);
  });

  it("documents editing in midad bahar --help", async () => {
    const { stdout } = await runIn({ argv: ["bahar", "--help"] });
    expect(stdout).toContain("midad bahar edit <id> [--set <json>] [--add <json>] [--remove <json>]");
    expect(stdout).toContain("midad bahar show <id>");
    expect(stdout).toContain("Bahar replaces a list it's sent, so adding a tag means sending every tag.");
  });
});

describe("changed", () => {
  const syncWith = async ({ text, at }: { text: string; at: number }) => {
    const changedCorpus: CorpusSource = { ...corpus, exportBook: async () => [page("f1", 1, text), page("f2", 2, "h\n\n---\nصفحة ثانية")] };
    await createLibrary({ db, corpus: changedCorpus, now: () => at }).syncBook({ bookId: "b1", mode: "overwrite", fileIds: ["f1"] });
  };
  const fixedTypo = PAGE_1.replace("ثلاثة", "ثلثة");

  it("lists pages whose text was replaced under earlier annotations, counting the ones marked (text changed)", async () => {
    await run("highlight", "add", "b1", "1", "--line", "3", "--words", "1");
    await run("highlight", "add", "b1", "1", "--line", "3", "--words", "3");
    await run("highlight", "add", "b1", "2", "--line", "1", "--words", "1");
    await syncWith({ text: fixedTypo, at: Date.now() + 60_000 });
    const { code, stdout } = await run("changed", "b1");
    expect(code).toBe(0);
    expect(stdout).toMatch(/^page 1\ttext changed \d{4}-\d{2}-\d{2} \d{2}:\d{2}\t2 annotations, 1 marked \(text changed\)$/m);
    expect(stdout).not.toMatch(/^page 2/m);
  });

  it("leaves out pages whose annotations were all made after the text changed", async () => {
    await syncWith({ text: fixedTypo, at: Date.now() - 60_000 });
    await run("highlight", "add", "b1", "1", "--line", "3", "--words", "1");
    expect((await run("changed", "b1")).stdout).toBe("No page's text changed under its annotations in that time.\n");
  });

  it("only looks as far back as --since", async () => {
    await run("highlight", "add", "b1", "1", "--line", "3", "--words", "1");
    await syncWith({ text: fixedTypo, at: Date.now() + 60_000 });
    const tomorrow = new Date(Date.now() + 86_400_000);
    const day = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
    expect((await run("changed", "b1", "--since", day)).stdout).toMatch(/^No page's text changed/);
    expect((await run("changed", "b1", "--since", "nope")).stderr).toMatch(/--since takes a date/);
  });
});

describe("bookmark", () => {
  it("adds, renames, lists and removes a page's bookmark through the app's store", async () => {
    expect((await run("bookmark", "list", "b1")).stdout).toBe("الآجرومية has no bookmarks.\n");
    expect((await run("bookmark", "add", "b1", "2", "--name", "today: end")).stdout).toBe("Bookmarked page 2 (printed 2): today: end.\n");
    await run("bookmark", "add", "b1", "1", "--name", "today: start");
    const firstDate = (await createBookmarks({ db }).list({ bookId: "b1" }))[0]?.createdAt;
    await run("bookmark", "add", "b1", "1", "--name", "  start  ");
    await run("bookmark", "add", "b1", "1");
    expect(await createBookmarks({ db }).list({ bookId: "b1" })).toEqual([
      { position: 1, name: "start", createdAt: firstDate },
      { position: 2, name: "today: end", createdAt: expect.any(Number) },
    ]);
    expect((await run("bookmark", "list", "b1")).stdout).toBe("page 1 (printed 1)\tstart\npage 2 (printed 2)\ttoday: end\n");
    expect(JSON.parse((await run("bookmark", "list", "b1", "--json")).stdout)).toMatchObject([{ position: 1, number: 1, name: "start" }, { position: 2 }]);
    expect((await run("bookmark", "list", "b2")).stdout).toBe("دروس البلاغة has no bookmarks.\n");

    await run("bookmark", "add", "b1", "2", "--name", "");
    expect((await createBookmarks({ db }).list({ bookId: "b1" }))[1]?.name).toBeNull();
    expect((await run("bookmark", "remove", "b1", "2")).code).toBe(0);
    expect((await createBookmarks({ db }).list({ bookId: "b1" })).map((m) => m.position)).toEqual([1]);
  });

  it("refuses a page the book doesn't have, and a page with no bookmark", async () => {
    const missing = await run("bookmark", "add", "b1", "9");
    expect(missing.code).not.toBe(0);
    expect(missing.stderr).toContain("has no page 9");
    const unmarked = await run("bookmark", "remove", "b1", "2");
    expect(unmarked.code).not.toBe(0);
    expect(unmarked.stderr).toContain("Page 2 has no bookmark.");
  });
});

describe("sync", () => {
  const PAGE_2 = "h\n\n---\nصفحة ثانية";
  let files: ExportFile[];
  const live: CorpusSource = { getBook: corpus.getBook, exportBook: async () => structuredClone(files) };
  const sync = (...argv: string[]) => {
    let stdout = "";
    let stderr = "";
    return runCli({ argv: ["sync", ...argv], db, corpus: live, stdout: (s) => (stdout += s), stderr: (s) => (stderr += s) }).then((code) => ({ code, stdout, stderr }));
  };
  const pageCount = () => (db.prepare("SELECT COUNT(*) AS n FROM pages WHERE book_id = 'b1'").get() as { n: number }).n;

  beforeEach(() => {
    files = [page("f1", 1, PAGE_1.replace("بالوضع وأقسامه", "بالوضع ونحوه وأقسامه")), page("f2", 2, PAGE_2), page("f3", 3, "h\n\n---\nصفحة ثالثة"), { ...page("f4", 4, ""), state: "queued", text: null }];
  });

  it("previews the new and corrected pages without changing the library", async () => {
    await run("highlight", "add", "b1", "1", "--line", "3", "--words", "3");
    const { code, stdout } = await sync("b1", "--preview");
    expect(code).toBe(0);
    expect(stdout).toMatch(/^Would add 1 page, printed 3\.$/m);
    expect(stdout).toMatch(/^1 page changed in the corpus:\n {2}page 1 \(printed 1\)\t1 annotation$/m);
    expect(stdout).toMatch(/^1 page is still being read by the OCR\.$/m);
    expect(pageCount()).toBe(2);
    expect((await run("lines", "b1", "1", "--line", "3")).stdout).toContain("وأقسامه");
  });

  it("adds the new pages and leaves corrected pages alone unless told to replace them", async () => {
    const { stdout } = await sync("b1");
    expect(stdout).toMatch(/^Added 1 page, printed 3 \(page 3\)\.$/m);
    expect(stdout).toMatch(/left as they were \(run again with --changed/);
    expect(pageCount()).toBe(3);
    expect((await run("page", "b1", "3")).stdout).toContain("صفحة ثالثة");
    expect((await run("lines", "b1", "1", "--line", "3")).stdout).toContain("وأقسامه");
    expect((await sync("b1", "--preview")).stdout).toMatch(/^No new pages\.$/m);
  });

  it("replaces a corrected page's text with --changed, moving annotations with their words", async () => {
    await run("highlight", "add", "b1", "1", "--line", "3", "--words", "3");
    const { stdout } = await sync("b1", "--changed", "--json");
    expect(JSON.parse(stdout)).toMatchObject({ added: [{ position: 3, number: 3 }], changed: [{ position: 1, annotations: 1 }], replaced: true, pending: 1 });
    expect((await run("lines", "b1", "1", "--line", "3")).stdout).toContain("ونحوه");
    const [highlight] = (await annotations()).highlights;
    expect(highlight).toMatchObject({ quote: "ثلاثة", span: { start: { line: 3, word: 4 } }, stale: false });
    expect((await sync("b1", "--preview")).stdout).toBe("No new pages.\n1 page is still being read by the OCR.\n");
  });

  it("says what it needs when the corpus isn't configured", async () => {
    const { code, stderr } = await run("sync", "b1");
    expect(code).not.toBe(0);
    expect(stderr).toContain("MIDAD_CORPUS_URL and MIDAD_CORPUS_KEY");
    expect(pageCount()).toBe(2);
  });
});

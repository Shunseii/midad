import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { formatEntries, normalizeArabic, normalizeArabicLoose, normalizedLooseSql, normalizedSql, type SearchFilters, searchArgs, searchQuery, searchSql, toEntry } from "./bahar-search";
import { dictionaryDb } from "./bahar-test-db";

const ALL_COLUMNS = new Set(["id", "word", "translation", "type", "root", "tags", "definition"]);

const search = ({ db, query, limit = 10 }: { db: DatabaseSync; query: string; limit?: number }) => {
  const args = searchArgs({ query, limit });
  if (!args) throw new Error("empty query");
  return db.prepare(searchSql(ALL_COLUMNS)).all(...args).map((row) => toEntry(row as Record<string, unknown>));
};

const SAMPLES = ["كِتَابٌ", "كتاب", "أَكَلَ", "إِسْلَام", "آمَنَ", "ٱلْحَمْدُ", "قـــال", "هٰذَا", "عَلَى", "عَلِيّ", "مَدْرَسَةٌ", "مدرسه", "a_b%c", "مُؤْمِن"];

describe("Arabic folding", () => {
  it("folds the same in JS and in the generated SQL", () => {
    const db = dictionaryDb([]);
    for (const sample of SAMPLES) {
      const row = db.prepare(`SELECT ${normalizedSql("?1")} AS strict, ${normalizedLooseSql("?1")} AS loose`).get(sample) as { strict: string; loose: string };
      expect(row.strict).toBe(normalizeArabic(sample));
      expect(row.loose).toBe(normalizeArabicLoose(sample));
    }
  });

  it("strips harakat, tatweel and dagger alef, and folds hamza-carrying alefs", () => {
    expect(normalizeArabic("كِتَابٌ")).toBe("كتاب");
    expect(normalizeArabic("قـــال")).toBe("قال");
    expect(normalizeArabic("هٰذَا")).toBe("هذا");
    expect(normalizeArabic("أإآٱ")).toBe("اااا");
  });

  it("keeps ى and ي apart, and ة only folds loosely", () => {
    expect(normalizeArabic("عَلَى")).not.toBe(normalizeArabic("عَلِي"));
    expect(normalizeArabic("مدرسة")).toBe("مدرسة");
    expect(normalizeArabicLoose("مدرسة")).toBe("مدرسه");
  });
});

describe("searching the dictionary", () => {
  const db = dictionaryDb([
    { id: "e1", word: "كِتَابٌ", translation: "Book", root: ["ك", "ت", "ب"], tags: ["nouns"] },
    { id: "e2", word: "كَاتِب", translation: "writer", root: ["ك", "ت", "ب"] },
    { id: "e3", word: "مَكْتَبَةٌ", translation: "library", root: ["ك", "ت", "ب"] },
    { id: "e4", word: "كتابة", translation: "writing" },
    { id: "e5", word: "عَلَى", translation: "on", type: "harf" },
    { id: "e6", word: "عَلِيّ", translation: "high, exalted" },
    { id: "e7", word: "أَكَلَ", translation: "to eat", type: "fi'l", root: ["أ", "ك", "ل"] },
    { id: "e8", word: "مَدْرَسَة", translation: "school" },
    { id: "e9", word: "مدرسه", translation: "school (misspelt)" },
    { id: "e10", word: "100%_off", translation: "a_b" },
    { id: "e11", word: "1000Xoff", translation: "aXb" },
  ]);

  it("matches unvowelled queries against vowelled words and the reverse", () => {
    expect(search({ db, query: "كتاب" })[0]?.id).toBe("e1");
    expect(search({ db, query: "كَاتِبٌ" }).map((e) => e.id)).toEqual(["e2"]);
  });

  it("folds alef with hamza both ways", () => {
    expect(search({ db, query: "اكل" }).map((e) => e.id)).toEqual(["e7"]);
    expect(search({ db, query: "إكل" }).map((e) => e.id)).toEqual(["e7"]);
  });

  it("ranks an exact match, then a prefix, then a substring", () => {
    expect(search({ db, query: "كتاب" }).map((e) => e.id)).toEqual(["e1", "e4"]);
    expect(search({ db, query: "تاب" }).map((e) => e.id)).toEqual(["e1", "e4"]);
    expect(search({ db, query: "كاتب" }).map((e) => e.id)).toEqual(["e2"]);
    expect(search({ db, query: "كات" }).map((e) => e.id)).toEqual(["e2"]);
    expect(search({ db, query: "كتا" }).map((e) => e.id)).toEqual(["e1", "e4"]);
  });

  it("finds words by their root letters, spaced or not", () => {
    expect(search({ db, query: "ك ت ب" }).map((e) => e.id).sort()).toEqual(["e1", "e2", "e3"]);
    expect(search({ db, query: "ا ك ل" }).map((e) => e.id)).toEqual(["e7"]);
  });

  it("does not fold ى into ي", () => {
    expect(search({ db, query: "على" }).map((e) => e.id)).toEqual(["e5"]);
    expect(search({ db, query: "علي" }).map((e) => e.id)).toEqual(["e6"]);
  });

  it("matches ة and ه, ranking the exact spelling first", () => {
    expect(search({ db, query: "مدرسة" }).map((e) => e.id)).toEqual(["e8", "e9"]);
    expect(search({ db, query: "مدرسه" }).map((e) => e.id)).toEqual(["e9", "e8"]);
  });

  it("matches translations case-insensitively", () => {
    expect(search({ db, query: "BOOK" }).map((e) => e.id)).toEqual(["e1"]);
    expect(search({ db, query: "school" }).map((e) => e.id)).toEqual(["e8", "e9"]);
  });

  it("treats % and _ in the query literally", () => {
    expect(search({ db, query: "0%_" }).map((e) => e.id)).toEqual(["e10"]);
    expect(search({ db, query: "a_b" }).map((e) => e.id)).toEqual(["e10"]);
    expect(search({ db, query: "%" }).map((e) => e.id)).toEqual(["e10"]);
  });

  it("stops at the limit", () => {
    expect(search({ db, query: "ك", limit: 2 })).toHaveLength(2);
  });

  it("has nothing to search for in harakat alone", () => {
    expect(searchArgs({ query: " ً ", limit: 10 })).toBeNull();
  });

  it("works on a table without the optional columns", () => {
    const bare = dictionaryDb([]);
    bare.exec("CREATE TABLE t AS SELECT id, word, translation FROM dictionary_entries; DROP TABLE dictionary_entries; ALTER TABLE t RENAME TO dictionary_entries;");
    bare.prepare("INSERT INTO dictionary_entries VALUES ('x', 'كتاب', 'book')").run();
    const args = searchArgs({ query: "كتب", limit: 10 }) ?? [];
    const rows = bare.prepare(searchSql(new Set(["id", "word", "translation"]))).all(...args);
    expect(rows).toEqual([]);
    expect(bare.prepare(searchSql(new Set(["id", "word", "translation"]))).all(...(searchArgs({ query: "كتاب", limit: 10 }) ?? [])).map((r) => toEntry(r as Record<string, unknown>))).toMatchObject([{ id: "x", root: [], tags: [], type: null }]);
  });
});

describe("formatting", () => {
  it("prints one compact line per entry", () => {
    expect(formatEntries([{ id: "e1", word: "كِتَابٌ", translation: "book", type: "ism", root: ["ك", "ت", "ب"], tags: ["nouns", "midad"], definition: null }])).toBe(
      "كِتَابٌ — book · ism · root ك-ت-ب · tags nouns, midad · id e1\n",
    );
  });

  it("says clearly when nothing matches", () => {
    expect(formatEntries([])).toMatch(/^No matches/);
  });
});

describe("filtering", () => {
  const DEC_5 = Date.UTC(2026, 11, 5) / 1000;
  const DAY = 86_400;
  const db = dictionaryDb([
    { id: "old", word: "كِتَابٌ", translation: "book", type: "ism", root: ["ك", "ت", "ب"], tags: ["midad", "nouns"], createdAt: DEC_5 - 10 * DAY },
    { id: "ms", word: "كَتَبَ", translation: "to write", type: "fi'l", root: ["ك", "ت", "ب"], tags: ["Midad"], createdAt: (DEC_5 + 60) * 1000 },
    { id: "iso", word: "نَزَعَ", translation: "to pull out", type: "fi'l", root: ["ن", "ز", "ع"], tags: ["midad"], createdAt: "2026-12-05T09:00:00Z" },
    { id: "obj", word: "مَكْتَب", translation: "desk", type: "ism", root: ["ك", "ت", "ب"], tags: [{ name: "midad" }] as unknown as string[], createdAt: DEC_5 - DAY },
    { id: "none", word: "نُور", translation: "light", type: "ism", tags: ["nature"] },
  ]);
  const columns = new Set(["id", "word", "translation", "type", "root", "tags", "definition", "created_at"]);
  const find = ({ query, filters, limit = 10 }: { query?: string; filters?: SearchFilters; limit?: number }) => {
    const built = searchQuery({ columns, ...(query && { query }), ...(filters && { filters }), limit });
    if (!built) throw new Error("nothing to search");
    return db.prepare(built.sql).all(...built.args).map((row) => toEntry(row as Record<string, unknown>));
  };
  const ids = (entries: { id: string }[]) => entries.map((e) => e.id);

  it("lists the words with a tag, any case, plain or as {name}, newest first", () => {
    expect(ids(find({ filters: { tags: ["midad"] } }))).toEqual(["iso", "ms", "obj", "old"]);
  });

  it("needs every tag named", () => {
    expect(ids(find({ filters: { tags: ["midad", "nouns"] } }))).toEqual(["old"]);
  });

  it("filters by type and by root", () => {
    expect(ids(find({ filters: { type: "fi'l" } }))).toEqual(["iso", "ms"]);
    expect(ids(find({ filters: { root: ["ك", "ت", "ب"], type: "ism" } }))).toEqual(["obj", "old"]);
  });

  it("keeps words added since a moment, however Bahar stored the time", () => {
    expect(ids(find({ filters: { since: DEC_5 } }))).toEqual(["iso", "ms"]);
    expect(ids(find({ filters: { since: DEC_5 - 2 * DAY, tags: ["midad"] } }))).toEqual(["iso", "ms", "obj"]);
  });

  it("narrows a ranked search without changing its order", () => {
    expect(ids(find({ query: "كتب" }))).toContain("old");
    expect(ids(find({ query: "كتب", filters: { type: "fi'l" } }))).toEqual(["ms"]);
  });

  it("gives each word the day it was added", () => {
    expect(find({ filters: { type: "fi'l" } }).map((e) => e.added)).toEqual(["2026-12-05", "2026-12-05"]);
    expect(find({ query: "نور" })[0]?.added).toBeUndefined();
    expect(formatEntries(find({ filters: { tags: ["nouns"] } }))).toContain("· added 2026-11-25 · id old");
  });

  it("stops at the limit, and has nothing to run without a query or a filter", () => {
    expect(find({ filters: { tags: ["midad"] }, limit: 2 })).toHaveLength(2);
    expect(searchQuery({ columns, limit: 10 })).toBeNull();
    expect(searchQuery({ columns, filters: { tags: [] }, limit: 10 })).toBeNull();
  });

  it("matches nothing on a filter for a column the table lacks", () => {
    const bare = new Set(["id", "word", "translation"]);
    const built = searchQuery({ columns: bare, filters: { tags: ["midad"] }, limit: 10 });
    expect(built && db.prepare(built.sql).all(...built.args)).toEqual([]);
  });
});

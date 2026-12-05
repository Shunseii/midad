import { DatabaseSync } from "node:sqlite";
import type { BaharDb } from "./bahar";

export interface TestEntry {
  id: string;
  word: string;
  translation: string;
  type?: string;
  definition?: string;
  root?: string[];
  tags?: string[];
  examples?: unknown[];
  antonyms?: unknown[];
  morphology?: unknown;
  /** As Bahar might store it: Unix seconds or milliseconds, or an ISO date. */
  createdAt?: number | string;
}

const json = (value: unknown) => (value === undefined ? null : JSON.stringify(value));

/** A Bahar-shaped dictionary in an in-memory SQLite, for tests. */
export const dictionaryDb = (entries: TestEntry[]): DatabaseSync => {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE dictionary_entries (id TEXT PRIMARY KEY, word TEXT NOT NULL, translation TEXT NOT NULL, definition TEXT, type TEXT, root TEXT, tags TEXT, antonyms TEXT, examples TEXT, morphology TEXT, created_at INTEGER)",
  );
  const insert = db.prepare("INSERT INTO dictionary_entries (id, word, translation, definition, type, root, tags, antonyms, examples, morphology, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const e of entries) {
    insert.run(e.id, e.word, e.translation, e.definition ?? null, e.type ?? "ism", json(e.root), json(e.tags), json(e.antonyms), json(e.examples), json(e.morphology), e.createdAt ?? null);
  }
  return db;
};

export const sqliteBaharDb = (db: DatabaseSync): BaharDb => ({
  execute: async ({ sql, args }) => ({ rows: db.prepare(sql).all(...args) as Record<string, unknown>[] }),
  close: () => {},
});

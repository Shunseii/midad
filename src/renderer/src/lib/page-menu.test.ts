import { describe, expect, it } from "vitest";
import type { Highlight, Note, PageAnnotations } from "../../../shared/annotations";
import { hasPageMenu, pageMenuTargets } from "./page-menu";

const span = (from: number, to: number, line = 2) => ({ part: "matn" as const, start: { line, word: from }, end: { line, word: to } });
const base = { bookId: "b", position: 1, quote: "", stale: false, author: "me" as const };
const highlight = ({ id, from, to, createdAt = 0 }: { id: string; from: number; to: number; createdAt?: number }): Highlight => ({ ...base, id, span: span(from, to), color: "yellow", createdAt });
const note = ({ id, from, to, line = 2, kind = "words" }: { id: string; from: number; to: number; line?: number; kind?: Note["kind"] }): Note => ({
  ...base,
  id,
  span: span(from, to, line),
  kind,
  body: `body ${id}`,
  createdAt: 0,
  updatedAt: 0,
});
const page = (input: Partial<PageAnnotations>): PageAnnotations => ({ highlights: [], notes: [], pageNote: null, harakat: [], ...input });
const word = (w: number, line = 2) => ({ kind: "word" as const, part: "matn" as const, ref: { line, word: w } });

describe("pageMenuTargets", () => {
  it("offers the highlight under the pointer, with Add note when it has no note", () => {
    const targets = pageMenuTargets({ annotations: page({ highlights: [highlight({ id: "h", from: 2, to: 4 })] }), hit: word(3) });
    expect(targets.highlight?.id).toBe("h");
    expect(targets.highlightNote).toEqual({ existing: null });
    expect(targets.note).toBeNull();
  });

  it("picks the newest of two overlapping highlights, as the page draws it", () => {
    const highlights = [highlight({ id: "old", from: 1, to: 5, createdAt: 1 }), highlight({ id: "new", from: 3, to: 3, createdAt: 2 })];
    expect(pageMenuTargets({ annotations: page({ highlights }), hit: word(3) }).highlight?.id).toBe("new");
  });

  it("leaves the highlight's note to the note group when they are the same note", () => {
    const annotations = page({ highlights: [highlight({ id: "h", from: 2, to: 4 })], notes: [note({ id: "n", from: 2, to: 4 })] });
    const targets = pageMenuTargets({ annotations, hit: word(3) });
    expect(targets.note?.id).toBe("n");
    expect(targets.highlightNote).toBeNull();
  });

  it("edits the note covering the highlight from the highlight group when the pointer is off that note's words", () => {
    const annotations = page({ highlights: [highlight({ id: "h", from: 3, to: 3 })], notes: [note({ id: "wide", from: 1, to: 6 }), note({ id: "inner", from: 3, to: 3 })] });
    const targets = pageMenuTargets({ annotations, hit: word(3) });
    expect(targets.note?.id).toBe("wide");
    expect(targets.highlightNote?.existing?.id).toBe("inner");
  });

  it("finds a note on its words, and only the line's Add line note on a plain word", () => {
    const annotations = page({ notes: [note({ id: "n", from: 5, to: 6 })] });
    expect(pageMenuTargets({ annotations, hit: word(6) }).note?.id).toBe("n");
    const plain = pageMenuTargets({ annotations, hit: word(1) });
    expect(plain).toMatchObject({ highlight: null, note: null, rowNotes: [], line: { line: 2, note: null } });
    expect(hasPageMenu(plain)).toBe(true);
  });

  it("offers no line note off the matn", () => {
    const hashiya = pageMenuTargets({ annotations: page({}), hit: { kind: "word", part: "hashiya", ref: { line: 1, word: 1 } } });
    expect(hashiya.line).toBeNull();
    expect(hasPageMenu(hashiya)).toBe(false);
  });

  it("doesn't treat a line note as covering the line's words", () => {
    const annotations = page({ notes: [note({ id: "l", from: 1, to: 8, kind: "line" })] });
    const targets = pageMenuTargets({ annotations, hit: word(3) });
    expect(targets.note).toBeNull();
    expect(targets.line).toEqual({ line: 2, note: expect.objectContaining({ id: "l" }) });
  });

  it("finds a line note from its line's number chip", () => {
    const annotations = page({ notes: [note({ id: "l", from: 1, to: 8, line: 4, kind: "line" })] });
    const noted = pageMenuTargets({ annotations, hit: { kind: "line", line: 4 } });
    expect(noted.note?.id).toBe("l");
    expect(noted.line).toBeNull();
    expect(pageMenuTargets({ annotations, hit: { kind: "line", line: 3 } }).line).toEqual({ line: 3, note: null });
  });

  it("takes a margin mark's one note, or lists several", () => {
    const annotations = page({ notes: [note({ id: "a", from: 1, to: 2 }), note({ id: "b", from: 4, to: 5 })] });
    expect(pageMenuTargets({ annotations, hit: { kind: "notes", ids: ["a"] } }).note?.id).toBe("a");
    const row = pageMenuTargets({ annotations, hit: { kind: "notes", ids: ["a", "b"] } });
    expect(row.note).toBeNull();
    expect(row.rowNotes.map((n) => n.id)).toEqual(["a", "b"]);
    expect(hasPageMenu(row)).toBe(true);
  });
});

describe("pageMenuTargets on a range note's first line", () => {
  it("offers a one-line note there rather than editing the range", () => {
    const range: Note = { ...note({ id: "r", from: 1, to: 3, line: 2, kind: "line" }), span: { part: "matn", start: { line: 2, word: 1 }, end: { line: 4, word: 3 } } };
    const targets = pageMenuTargets({ annotations: page({ notes: [range] }), hit: { kind: "line", line: 2 } });
    expect(targets.line).toEqual({ line: 2, note: null });
  });
});

import { existingNoteFor, type Highlight, highlightAt, type Note, noteAt, type PageAnnotations, type Part, type WordRef } from "../../../shared/annotations";

/** What was right-clicked on the page: a word, a matn line's number chip, or a margin mark naming its notes. */
export type PageMenuHit = { kind: "word"; part: Part; ref: WordRef } | { kind: "line"; line: number } | { kind: "notes"; ids: string[] };

export interface PageMenuTargets {
  highlight: Highlight | null;
  /**
   * The note the highlight group adds or edits: `{ existing: null }` offers "Add note".
   * Null when the note group already covers the highlight's note.
   */
  highlightNote: { existing: Note | null } | null;
  note: Note | null;
  /** A margin mark with several notes; the menu only offers to list them. */
  rowNotes: Note[];
  /** The matn line under the pointer, with its line note to edit, or null to add one. Null off a matn line, or when the note group already is its line note. */
  line: { line: number; note: Note | null } | null;
}

const NOTHING: PageMenuTargets = { highlight: null, highlightNote: null, note: null, rowNotes: [], line: null };

const lineNoteOn = ({ notes, line }: { notes: Note[]; line: number }) =>
  notes.find((n) => n.kind === "line" && n.span.part === "matn" && n.span.start.line === line && n.span.end.line === line) ?? null;

/** The highlight and note a right-click lands on, from the annotations the page draws. */
export const pageMenuTargets = ({ annotations, hit }: { annotations: PageAnnotations; hit: PageMenuHit }): PageMenuTargets => {
  if (hit.kind === "line") {
    const note = lineNoteOn({ notes: annotations.notes, line: hit.line });
    return { ...NOTHING, note, line: note ? null : { line: hit.line, note: null } };
  }
  if (hit.kind === "notes") {
    const notes = hit.ids.flatMap((id) => annotations.notes.filter((n) => n.id === id));
    return notes.length === 1 ? { ...NOTHING, note: notes[0] ?? null } : { ...NOTHING, rowNotes: notes };
  }
  const wordNotes = annotations.notes.filter((n) => n.kind === "words");
  const highlight = highlightAt({ highlights: annotations.highlights, part: hit.part, ref: hit.ref });
  const note = noteAt({ notes: wordNotes, part: hit.part, ref: hit.ref });
  const existing = highlight ? existingNoteFor({ notes: annotations.notes, span: highlight.span }) : null;
  const highlightNote = highlight && !(existing && existing.id === note?.id) ? { existing } : null;
  const line = hit.part === "matn" ? { line: hit.ref.line, note: lineNoteOn({ notes: annotations.notes, line: hit.ref.line }) } : null;
  return { highlight, highlightNote, note, rowNotes: [], line };
};

export const hasPageMenu = (targets: PageMenuTargets): boolean => targets.highlight !== null || targets.note !== null || targets.rowNotes.length > 0 || targets.line !== null;

/** Reads what a right-click landed on from the page's markup, or null off the words and note marks. */
export const pageMenuHit = (target: Element): PageMenuHit | null => {
  const marks = target.closest<HTMLElement>("[data-note-ids]");
  if (marks?.dataset.noteIds) return { kind: "notes", ids: marks.dataset.noteIds.split(" ") };
  const chip = target.closest<HTMLElement>("[data-line-chip]");
  if (chip?.dataset.lineRange) return { kind: "notes", ids: [chip.dataset.lineRange] };
  if (chip) return { kind: "line", line: Number(chip.dataset.lineChip) };
  if (target.closest("[data-overlay]")) return null;
  const word = target.closest<HTMLElement>("[data-w]");
  if (!word) {
    const block = target.closest<HTMLElement>('[data-line-block^="matn-"]');
    return block ? { kind: "line", line: Number(block.dataset.lineBlock?.slice("matn-".length)) } : null;
  }
  return { kind: "word", part: word.dataset.part as Part, ref: { line: Number(word.dataset.line), word: Number(word.dataset.w) } };
};

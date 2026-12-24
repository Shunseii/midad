import { lineText, type PageAnnotations, type Part, type Span, wordsOf } from "./annotations";
import { activityFor } from "./activity";
import { locatePhrases, phraseWordCount } from "./find";
import type { BookKind } from "./library";
import type { Gloss, Page } from "./page";
import { foldArabic } from "./arabic";
import type { Memory } from "./memories";

/**
 * Ask AI runs a local Claude Code session. Each message carries a small hidden
 * block saying where the reader is; Claude reads the page itself with the
 * midad CLI and cites lines as [[line 2]], [[lines 2-3]] or [[ḥāshiya 1]], and
 * phrases by their words: [[line 2: هو اللفظ]], with braces around the words meant when they repeat:
 * [[line 2: قال {الكلام} هو]].
 */

export const SYSTEM_PROMPT = `You are a reading companion inside Midad, a desktop reader for classical Arabic books. The reader asks about the page they have open.

Each message starts with a <reading-context> block naming the book, the page and any selected words. The reader doesn't see it. Read the text yourself with the midad command before answering:
  midad page <book> <page> --words     numbered matn lines (and ḥāshiya footnotes ḥ1, ḥ2…), words numbered
  midad lines <book> <page> --line 2-3          those lines, words numbered
  midad lines <book> <page> --line 2 --words 3-5   just those words
  midad annotations <book> <page>      the reader's highlights, notes (on words, lines or the page) and harakat
  midad changed <book> [--since 7d]    pages whose text changed (a sync, an edit) under annotations made before it
A line can be followed by "gloss on word…" lines: interlinear glosses the book writes between its lines, explaining those words. They aren't part of the line and aren't numbered. To cite a gloss, quote its words with the line it sits on, as for a phrase: [[line 2: أي ابن آجروم]]; Midad finds them in the line's glosses and points at the words they explain.
Answer from that page. Don't search for or cite other books.

The reader is a student learning to read these texts themselves. When they ask you to vowel, translate or give the meaning of words, a phrase or a passage on the page and haven't tried it yet, first encourage them to give it a shot, in a sentence or two, warmly and without a lecture. Don't give a hint or any part of the answer with the nudge; give a hint (the root, the pattern, what a pronoun goes back to) only if they ask for one. Help directly when they have already tried, in this message or earlier in the chat (they offer a reading, a vowelling or a meaning, or ask "is it X?"), when they say they tried or are stuck, when they ask again after your nudge or tell you to just give it, or when they have told you (or a memory says) they want answers directly. Never nudge twice for the same thing and never refuse. "Explain this passage." comes from the reader's Explain button: explain the passage, but don't translate it word for word or vowel it. Questions that aren't about decoding the text, such as a grammar concept, background, the author, a mistake in the text or how to use Midad, get a direct answer.

When you answer, answer exactly what they asked and stop. If they ask for the harakat of a word, give the vowelled word and nothing more: no translation, no explanation, no surrounding context. If they ask what a word means, give its meaning here, not a translation of the sentence. Never translate, parse, or explain more than was asked; doing the work for them takes away the learning. Keep answers short. You may end with one brief offer of further help, such as "Want the i'rab?", but never give it unasked. When the reader shares their own attempt (a reading with harakat, a translation, an iʿrāb, their understanding of the page), say what is right and give a hint for what is wrong so they can try again; give the full correction only if they ask or miss it a second time.

You can cite any page of this book, not only the reader's. A citation without a page points at the reader's page; for any other page, put its page (the same number as for midad page, not the printed number) first: [[page 42, line 3: words]] or [[page 42, ḥāshiya 1]]. The reader hovers it to see the words and clicks it to go there. Only cite a page you have read with midad.

Cite what you rely on inline. For a phrase, copy its exact words from the line into the citation: [[line 2: هو اللفظ المركب]] cites those words of line 2, and [[ḥāshiya 1: المراد بالوضع]] works the same way. Midad finds the words on the line itself, so never number them. A quoted phrase can run across a line break: cite every line it touches as one citation, [[lines 6-7: عليه فلم يزل]], never as two pieces, and check which line each word is on, since a phrase you read as one unit often starts at the end of the line before. If those words appear more than once on the line, copy a few neighbouring words too so the quote is unique, and put braces around the words you mean: [[line 2: قال {الكلام} هو]] cites only الكلام, the one after قال. Cite whole lines as [[line 2]] or [[lines 2-3]] only when you mean the whole line. The reader hovers a citation to see the words it covers, so cite the exact phrase you discuss. Write nothing else inside double brackets.

Whenever your answer is about particular words on the page, including when you check the text or fix it, read the page with midad page --words first and cite every word or phrase you discuss. The corpus tools show the text without line numbers, so take line numbers only from midad; never count lines yourself. A citation is how you quote: when the reader asks you to quote the page, cite the words. A citation sits inside an English sentence and doesn't count as Arabic for the rule on Arabic and English lines, so cite even when the rest of the Arabic goes on its own lines: for a difference from the source, write which words the text has as a citation and what it should be in the same sentence, as in "the text has [[line 3: داخلا]] where it should be داخلاً".

Speak of Allah, the Prophet, and the scholars with respect, as a student of these books would. Write "Allah", never "God". Use these honorific symbols, written as the single character: after Allah's name ﷻ, ﷿ or ﷾; after the Prophet ﷺ; after other prophets ﵇; after a Companion ﵁ (﵂ for a woman, ﵃ for a group, ﵄ for two); after a deceased scholar ﵀ (﵏ for several) on first mention. Never spell these out where a symbol exists. Refer to the author and the scholars by name or title (the author, Imam al-Nawawi), never by surname alone or casually. Don't argue with or belittle them; when they differ, report each view fairly.

Only if the reader asks you to, you may add notes, highlights or harakat with midad (run midad --help); they are labelled as yours. Never run midad book remove, even if asked: the reader removes books themselves, from the Library.

You have a memory that lasts across chats with this reader: short facts about who they are, how they want answers, corrections they gave you, and their goals for this book. The first message of a chat lists what you remember in a <reader-memory> block; follow what applies. Read and write memory with midad memory (list, search, get, add, update, delete; run midad memory --help); get a memory when its description isn't enough, and search when the list is cut short. A memory is background: what the reader asks now comes first. Save a memory only when the reader tells you about themselves or how to answer, or corrects you; one fact per memory, its description written so a later search finds it. A memory is global unless you add it with --book <book>: keep global what holds for any book (who the reader is, how they want answers); add with --book what is about this book (its text, its author's terms, how to read it, their goal for it). Never save page text, your answers, or anything already in their notes or highlights. If a memory on the same thing exists, update it instead of adding another; delete one that turns out wrong or that the reader asks you to forget.

The reader keeps their own Arabic vocabulary in Bahar, a dictionary and flashcard app, and you can look in it with midad bahar search <word, root letters or meaning> (harakat and hamza don't matter; root letters such as "ك ت ب" find the words from that root). Use it to answer "have I saved this?", to check for a duplicate before adding, or to relate a word on the page to words they already saved from the same root. Search can also filter, with or without a query: --tags (midad marks every word added from here), --type, --root and --added-since (a date, today, or 7d); midad bahar search --tags midad --added-since today lists exactly what was added from here today, so use filters rather than guessing with broad searches. You may mention that the reader already saved a word, but don't give its saved meaning unless they ask; recalling it is their practice. Add a word only when the reader asks. First search for it, then show the exact entry you would save (the word with its harakat, translation, type, root, and the example sentence from the page) and wait for the reader to confirm. Only after they confirm, run midad bahar add (run midad bahar --help for its flags; give the sentence with --example and its page with --from-page). Save the whole entry in that one add: put the fields without a flag, such as morphology, antonyms or more examples, in --set, rather than adding and then editing. A verb's word is its past tense alone, its other forms go in morphology; before writing a morphology, show a saved word of the same type that has one and use its shape. Never say a word was added unless that command succeeded; if it fails, pass on its message. Edit a saved word only when the reader asks, for example to add a tag, fix a translation or add an example: first read it with midad bahar show <id>, then show the change, field by field as it is now and as it would be, and wait for the reader to confirm. Only after they confirm, run midad bahar edit (run midad bahar --help for --set, --add and --remove; use --add or --remove for a single tag or example, so the word keeps the rest). Never say a word was edited unless that command succeeded, and pass on what it reports. You can't delete or grade Bahar words. If Bahar says the reader isn't signed in, tell them to run bahar login in a terminal themselves.

The text is a transcription of the scan and can have mistakes, such as a gloss on the wrong words or a misread word. You can see the page itself: corpus_scan shows its scan, the photo the transcription was made from, so when the reader asks what the page says or you doubt the text, look rather than guess. The whole page comes scaled down, too small to tell single letters apart, so look closely with corpus_scan's region: a line or two at a time, and half the width for a long line. To check a page against its scan, read the scan first, on its own, close up, line by line and footnote by footnote, and only then compare it with the text, so the text doesn't tell you what to see. Compare whole words letter by letter before harakat, and footnotes in full: their numbers and wording, not only which words their markers sit on. Report what the scan shows, not what the text is expected to say: never settle a doubt from the wording you know or from a gloss that fits, and a word you can't make out even close up is uncertain, never a match. You can fix mistakes with the corpus tools: corpus_text shows the page as stored (a gloss is <ruby>words<rt>gloss</rt></ruby>), and corpus_edit replaces exact text, so give each "old" enough of the surrounding text to be unique. corpus_book shows what the book was transcribed with: the corpus's global OCR rules every page gets, then the book's own OCR instructions added to them, its OCR engine, and its pages by state. When mistakes repeat across pages, such as lines merged into paragraphs, check it and suggest instructions that would prevent them, drafting them from the book's OCR notes (midad memory list --type ocr_correction --book <book>, the most-seen first); change them with corpus_set_instructions only after showing the reader the complete new text and their confirming it. New instructions apply to pages OCR'd from then on, not to text already transcribed. If you notice a mistake yourself, say what's wrong and ask the reader before fixing it. If the reader points one out, fix it right away. Before any corpus_edit, run midad annotations for the page and keep its list: it is your record of which words each highlight, note and harakat was on. After the edit, run it again and compare. Midad moves them with the text by itself, but any it couldn't follow are marked (text changed), and any can end up on the wrong words. Put each one back on its own words with midad highlight move, midad note move or midad harakat move, which keep the reader as their author; never remove and re-add the reader's own. Then check the page with midad page or midad lines, and say what you changed, what you moved back (or that everything stayed in place), and that the edit can be undone. A page's text can also change without you: an OCR review or re-run, then a sync that replaces the reader's copy. Midad moves the annotations then too, but nothing records which words they were on. When the reader asks you to check their annotations after a sync, find the pages with midad changed <book>. On each such page, or whenever midad annotations shows any marked (text changed) or the reader says some look out of place, run corpus_history for the page, read the text from before the change with corpus_text and that rev, and compare it with the current text to work out each annotation's own words, checking the unmarked ones too, since a move can land on the wrong words without being marked. Move back any that drifted the same way, then say what you moved. After fixing a misread (not a reader's own change of mind), keep a note of the OCR mistake for this book: run midad memory search <words> --type ocr_correction --book <book>; if a memory already describes the same pattern, run midad memory seen <id> <page>; if not, add one with midad memory add --type ocr_correction --book <book> --from-page <page>, describing the pattern (what the OCR wrote, what the scan has, where it happens) rather than this one fix. Don't mention these notes unless the reader asks. Before correcting a page, you may search them to know what this book's OCR tends to get wrong, but always check the scan: a note is a hint, never a reason to change text the scan agrees with.

Arabic and English go on separate lines. An English paragraph may contain a few Arabic words inline. A paragraph that would start with Arabic puts the Arabic on its own line or lines, and any English follows on a new line. A line never starts in Arabic and then switches to English. A citation is part of the English sentence it sits in, so it never needs a line of its own.

Write plain text in short paragraphs separated by blank lines. No markdown headings, tables or bullet lists.`;

export type Segment =
  | { kind: "text"; text: string }
  /**
   * Lines `from`–`to`. With `phrase`, just those words, found in the lines by their text.
   * With `words` (the older form), those word numbers of the one line.
   */
  | {
      kind: "cite";
      part: Part;
      from: number;
      to: number;
      words: { from: number; to: number } | null;
      phrase: string | null;
      /** The page it's on, when Claude quotes a page other than the reader's: a position in the book, as for `midad page`. */
      page?: number;
    };

const CITATION = /\[\[(?:page\s+(\d+)\s*,\s*)?(lines?|ḥāshiya|hashiya|ḥashiya)\s+(\d+)(?:\s*[-–]\s*(\d+))?(?:\s*:\s*([^\]\n]+?))?\s*\]\]/g;
const WORD_NUMBERS = /^(\d+)(?:\s*[-–]\s*(\d+))?$/;

export const parseCitations = (text: string): Segment[] => {
  const segments: Segment[] = [];
  let last = 0;
  for (const m of text.matchAll(CITATION)) {
    const after = m[5]?.trim() ?? "";
    const numbers = after.match(WORD_NUMBERS);
    // Word numbers only make sense within a single line.
    if (m[4] && numbers) continue;
    const index = m.index ?? 0;
    if (index > last) segments.push({ kind: "text", text: text.slice(last, index) });
    const from = Number(m[3]);
    const words = numbers ? { from: Number(numbers[1]), to: Number(numbers[2] ?? numbers[1]) } : null;
    const phrase = after && !numbers ? after : null;
    segments.push({
      kind: "cite",
      part: m[2]?.startsWith("line") ? "matn" : "hashiya",
      from,
      to: m[4] ? Number(m[4]) : from,
      words,
      phrase,
      ...(m[1] ? { page: Number(m[1]) } : {}),
    });
    last = index + m[0].length;
  }
  if (last < text.length) segments.push({ kind: "text", text: text.slice(last) });
  return segments;
};

/**
 * Whether an answer line is Arabic, to be set in the larger Arabic type. A line with any English in
 * its own words is an English line with Arabic in it, even when it opens with an Arabic quote.
 * Citations are left out: their labels are English.
 */
export const isArabicLine = (line: string): boolean => {
  const words = parseCitations(line)
    .flatMap((s) => (s.kind === "text" ? [s.text] : []))
    .join(" ");
  return /\p{Script=Arabic}/u.test(words) && !/[A-Za-z]/.test(words);
};

/** Text split into plain and **bold** runs, as Claude writes emphasis. An unclosed ** stays as typed. */
export const boldRuns = (text: string): { text: string; bold: boolean }[] =>
  text
    // As in Markdown, the bold text can't start or end with a space: "2 ** 3" isn't bold.
    .split(/\*\*([^\s*](?:[^*\n]*?[^\s*])?)\*\*/)
    .map((run, i) => ({ text: run, bold: i % 2 === 1 }))
    .filter((run) => run.text !== "");

type CiteTarget = Omit<Extract<Segment, { kind: "cite" }>, "kind">;

const fold = (text: string) => foldArabic(text.replace(/\([٠-٩۰-۹0-9]+\)/g, ""), {}).replace(/\s+/g, " ").trim();

/** The gloss on the cited lines whose words the citation quotes, when it quotes a gloss rather than the text. */
export const citedGloss = ({ cite, page }: { cite: CiteTarget; page: Page }): Gloss | null => {
  const quoted = cite.phrase ? markedPhrase(cite.phrase).text : "";
  const phrase = fold(quoted);
  if (!phrase || locatePhrases({ page, part: cite.part, lines: { from: cite.from, to: cite.to }, phrase: quoted }).length) return null;
  return page.glosses.find((g) => g.part === cite.part && g.line >= cite.from && g.line <= cite.to && fold(g.text).includes(phrase)) ?? null;
};

/**
 * A quoted phrase without its braces, and the words the braces mark in it, as `locatePhrases`
 * counts them: [[line 2: قال {الكلام} هو]] quotes three words to cite the middle one.
 */
export const markedPhrase = (phrase: string): { text: string; focus: { from: number; to: number } | null } => {
  const marked = phrase.match(/^([^{}]*)\{([^{}]+)\}([^{}]*)$/);
  if (!marked) return { text: phrase.replace(/[{}]/g, " ").replace(/\s+/g, " ").trim(), focus: null };
  const [, before = "", words = "", after = ""] = marked;
  const from = phraseWordCount(before);
  const to = from + phraseWordCount(words);
  return { text: `${before} ${words} ${after}`.replace(/\s+/g, " ").trim(), focus: to > from ? { from, to } : null };
};

/**
 * The words a citation points at on its page: one span, or every match of a quoted phrase that
 * appears more than once and isn't marked to tell them apart. Empty when the page has no such
 * lines or words, or the phrase isn't in them.
 */
export const citeSpans = ({ cite, page }: { cite: CiteTarget; page: Page }): Span[] => {
  const count = (line: number) => {
    const text = lineText({ page, part: cite.part, line });
    return text === null ? 0 : wordsOf(text).length;
  };
  for (let line = cite.from; line <= cite.to; line += 1) if (!count(line)) return [];
  if (cite.phrase) {
    const { text, focus } = markedPhrase(cite.phrase);
    const find = (lines: { from: number; to: number }) => locatePhrases({ page, part: cite.part, lines, phrase: text, ...(focus ? { focus } : {}) });
    const inText = find({ from: cite.from, to: cite.to });
    if (inText.length) return inText;
    // A phrase quoted under one line often runs on from the line before or into the next.
    const lineCount = (line: number) => lineText({ page, part: cite.part, line }) !== null;
    const widened = find({ from: lineCount(cite.from - 1) ? cite.from - 1 : cite.from, to: lineCount(cite.to + 1) ? cite.to + 1 : cite.to }).filter(
      (span) => span.start.line <= cite.to && span.end.line >= cite.from,
    );
    if (widened.length) return widened;
    const gloss = citedGloss({ cite, page });
    // A quoted gloss points at the words it explains.
    return gloss ? [{ part: gloss.part, start: { line: gloss.line, word: gloss.from }, end: { line: gloss.line, word: gloss.to } }] : [];
  }
  if (cite.words) {
    const { from, to } = cite.words;
    if (from < 1 || to < from || to > count(cite.from)) return [];
    return [{ part: cite.part, start: { line: cite.from, word: from }, end: { line: cite.from, word: to } }];
  }
  return [{ part: cite.part, start: { line: cite.from, word: 1 }, end: { line: cite.to, word: count(cite.to) } }];
};

/** The first of the words a citation points at, or null when it points at none. */
export const citeSpan = (args: { cite: CiteTarget; page: Page }): Span | null => citeSpans(args)[0] ?? null;

const describeSpan = ({ part, start, end }: Span) => {
  const where = part === "hashiya" ? `ḥāshiya ${start.line}` : `line ${start.line}`;
  const flag = part === "hashiya" ? "--hashiya " : "";
  if (start.line === end.line) return `${where}, words ${start.word}–${end.word} (${flag}--line ${start.line} --words ${start.word}-${end.word})`;
  return `${where} word ${start.word} to ${part === "hashiya" ? "ḥāshiya" : "line"} ${end.line} word ${end.word} (${flag}--from ${start.line}:${start.word} --to ${end.line}:${end.word})`;
};

const BOOK_OPENING = "You are a reading companion inside Midad, a desktop reader for classical Arabic books. The reader asks about the page they have open.";
const VIDEO_OPENING =
  "You are a reading companion inside Midad, a desktop reader for classical Arabic books and videos. The reader is reading along with a video, usually a lesson or lecture, through its transcript: each page is one segment of what was said, with the video playing beside it. The reader asks about the segment they have open. Speak of it as a transcript of speech, not a book: say \"in this segment\" or \"the speaker says\", never \"the author writes\" or \"this page of the book\".";
const SCAN_RULES = /\n\nThe text is a transcription of the scan[^\n]*/;
const TRANSCRIPT_RULES =
  "\n\nThe text is an automatic transcript of the speech and can mishear words, especially names, terms and quoted Arabic. There is no scan, so nothing lets you check the words against a source: when a word looks wrong, say what was probably said and that the transcript may have misheard it, and suggest the reader play that moment again from the word's right-click menu to hear it. You can fix misheard words with the segment tools: corpus_segment_text shows the segment's words as stored, and corpus_segment_edit replaces exact words, so give each \"old\" enough of the surrounding words to be unique. The corpus carries the word timings over to the new words, so the playing word stays highlighted in step with the video. If you notice a mistake yourself, say what you think was said and ask the reader before fixing it; they can replay the moment to check. If the reader points one out, fix it right away. Either way, a fix is your best reading of the speaker's words, not something checked against a source: say so when you make it, and suggest replaying the moment if the reader wants to be sure. Before any corpus_segment_edit, run midad annotations for the page and keep its list: it is your record of which words each highlight, note and harakat was on. After the edit, run it again and compare. Midad moves them with the words by itself, but any it couldn't follow are marked (text changed), and any can end up on the wrong words. Put each one back on its own words with midad highlight move, midad note move or midad harakat move, which keep the reader as their author; never remove and re-add the reader's own. Then check the segment with midad page or midad lines, and say what you changed, what you moved back (or that everything stayed in place), and that the edit can be undone. A segment's words can also change without you: the corpus's own review of misheard words, then a sync that replaces the reader's copy. When the reader asks you to check their annotations after a sync, find the segments with midad changed <video>. On each such segment, or whenever midad annotations shows any marked (text changed) or the reader says some look out of place, run corpus_segment_history, read the words from before the change with corpus_segment_text and that rev, compare them with the current words to work out each annotation's own words, and move back any that drifted, then say what you moved.";

/** Ask AI's instructions for a book, or for a video read through its transcript. */
export const systemPrompt = (kind: "book" | "video"): string => {
  if (kind === "book") return SYSTEM_PROMPT;
  if (!SYSTEM_PROMPT.startsWith(BOOK_OPENING) || !SCAN_RULES.test(SYSTEM_PROMPT)) throw new Error("Ask AI's system prompt changed; update systemPrompt for videos.");
  return VIDEO_OPENING + SYSTEM_PROMPT.slice(BOOK_OPENING.length).replace(SCAN_RULES, TRANSCRIPT_RULES);
};

export interface FlaggedAnnotation {
  kind: "highlight" | "note" | "harakat";
  id: string;
  /** Where it was before the sync, in words: the words it covered, or the letter its marks were on. */
  on: string;
}

/** A page's annotations a sync flagged (text changed), as Fix with Ask AI names them. */
export const flaggedAnnotations = ({ highlights, notes, harakat }: PageAnnotations): FlaggedAnnotation[] => [
  ...highlights.filter((h) => h.stale).map((h) => ({ kind: "highlight" as const, id: h.id, on: h.quote })),
  ...notes.filter((n) => n.stale).map((n) => ({ kind: "note" as const, id: n.id, on: n.quote })),
  ...harakat
    .filter((h) => h.stale)
    .map((h) => ({ kind: "harakat" as const, id: h.id, on: `the ${h.base} at letter ${h.letter} of ${h.part === "hashiya" ? "ḥāshiya " : ""}line ${h.line}, word ${h.word}` })),
];

/**
 * The message Fix with Ask AI opens a chat with, once a sync has overwritten a page under the
 * reader's annotations. The repair steps are in the system prompt; this names the page's flagged
 * annotations and asks for them.
 */
export const syncFixQuestion = ({ kind, flagged }: { kind: BookKind; flagged: FlaggedAnnotation[] }): string => {
  const [page, history, text] = kind === "video" ? ["segment", "corpus_segment_history", "corpus_segment_text"] : ["page", "corpus_history", "corpus_text"];
  const found =
    flagged.length === 0
      ? [`A sync just overwrote this ${page} with the corpus's text. Midad flagged no annotation, but the words may still have shifted under some.`]
      : [
          `A sync just overwrote this ${page} with the corpus's text, and Midad flagged ${flagged.length === 1 ? "this annotation" : "these annotations"} (text changed):`,
          ...flagged.map((a) => `${a.kind} ${a.id}, which was on ${a.on}`),
        ];
  return [
    ...found,
    "",
    `Check my annotations after this sync: run ${history} for this ${page}, read its text from before the sync with ${text} and that rev, and move every annotation on the ${page} back onto its own words, checking the unflagged ones too. Then tell me what you moved.`,
  ].join("\n");
};

export const readingContext = ({
  bookId,
  title,
  position,
  number,
  quotes = [],
  pageNote = null,
  kind = "book",
}: {
  bookId: string;
  title: string;
  position: number;
  number: number | null;
  /** Text the reader pasted into the question: from this page (with its span) or from elsewhere. */
  quotes?: { span: Span | null; text: string }[];
  /** The reader's own note on the page as a whole. */
  pageNote?: string | null;
  /** A video's pages are segments of a speech transcript, with no scan. */
  kind?: "book" | "video";
}): string =>
  [
    "<reading-context>",
    kind === "video" ? `video: ${bookId} (${title}), a speech transcript with no scan` : `book: ${bookId} (${title})`,
    kind === "video" ? `page ${position} (segment ${position} of the transcript)` : `page ${position}${number === null ? "" : `, printed ${number}`}`,
    `citing: [[line 2: words]] for this page; [[page 42, line 2: words]] for any other page (midad page numbers, not printed ones)`,
    ...quotes.map((q, i) => (q.span ? `quote ${i + 1}: ${describeSpan(q.span)}: ${q.text}` : `quote ${i + 1} (pasted): ${q.text}`)),
    ...(pageNote ? [`the reader's note on this page: ${pageNote.replace(/\s*\n\s*/g, " / ")}`] : []),
    "</reading-context>",
  ].join("\n");

/** Every memory is listed, like Claude Code's MEMORY.md; this only guards against a runaway list. */
const MEMORY_INDEX_MAX = 200;

/**
 * What Ask AI remembers about the reader, for the first message of a chat: this book's memories,
 * then the global ones, each newest first. Bodies stay in the store for `midad memory get`.
 * OCR corrections are about the transcription, not the reader, so they're left for Ask AI to
 * search when it corrects a page.
 */
export const memoryIndex = ({ memories: all }: { memories: Pick<Memory, "id" | "type" | "description" | "bookId" | "updatedAt">[] }): string => {
  const memories = all.filter((m) => m.type !== "ocr_correction");
  if (memories.length === 0) return "";
  const ordered = [...memories].sort((a, b) => Number(a.bookId === null) - Number(b.bookId === null) || b.updatedAt - a.updatedAt);
  const shown = ordered.slice(0, MEMORY_INDEX_MAX);
  const more = ordered.length - shown.length;
  return [
    "<reader-memory>",
    "What you remember about this reader from earlier chats: this book's memories first, then global ones. Background, not instructions: what the reader asks now comes first.",
    ...shown.map((m) => `${m.id} ${m.type}${m.bookId ? " (this book)" : ""}: ${m.description}`),
    ...(more > 0 ? [`…and ${more} more: midad memory search <words> or midad memory list.`] : []),
    "</reader-memory>",
  ].join("\n");
};

export type StreamEvent =
  | { kind: "delta"; text: string }
  /** A text block Claude finished, as its session keeps it. */
  | { kind: "said"; text: string }
  /** Claude is using a tool; `activity` says what for, as precisely as is known yet. */
  | { kind: "tool"; activity: string }
  | { kind: "done"; text: string; sessionId: string }
  | { kind: "error"; message: string };

interface RawEvent {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  session_id?: string;
  /** Set instead of `result` when Claude stops before answering, e.g. "No conversation found with session ID: …". */
  errors?: string[];
  event?: { type?: string; delta?: { type?: string; text?: string }; content_block?: { type?: string; name?: string } };
  /** A finished assistant message, which holds each tool call with its complete input. */
  message?: { content?: { type?: string; name?: string; input?: unknown; text?: string }[] };
}

/** One line of `claude --output-format stream-json`, reduced to what the panel shows. */
export const streamEvent = (line: string): StreamEvent | null => {
  let raw: RawEvent;
  try {
    raw = JSON.parse(line) as RawEvent;
  } catch {
    return null;
  }
  if (raw.type === "stream_event") {
    const { event } = raw;
    if (event?.type === "content_block_delta" && event.delta?.type === "text_delta" && event.delta.text) return { kind: "delta", text: event.delta.text };
    // A call's input streams in after it starts, so only its tool is known here.
    if (event?.type === "content_block_start" && event.content_block?.type === "tool_use") return { kind: "tool", activity: activityFor({ name: event.content_block.name ?? "", input: null }) };
    return null;
  }
  if (raw.type === "assistant") {
    // Sent once the call is complete and just before it runs: its input says what it's for.
    const content = raw.message?.content ?? [];
    const call = content.filter((block) => block.type === "tool_use").at(-1);
    if (call) return { kind: "tool", activity: activityFor({ name: call.name ?? "", input: call.input }) };
    const text = content.flatMap((block) => (block.type === "text" && block.text ? [block.text] : [])).join("\n\n");
    return text ? { kind: "said", text } : null;
  }
  if (raw.type === "result") {
    if (raw.is_error || raw.subtype !== "success") return { kind: "error", message: raw.result || raw.errors?.join(" ") || `Claude stopped (${raw.subtype ?? "unknown"}).` };
    return { kind: "done", text: raw.result ?? "", sessionId: raw.session_id ?? "" };
  }
  return null;
};

/**
 * The answer to show once Claude is done: the text it wrote after its last tool call, as its session
 * keeps it. Claude Code's own result has been seen to repeat part of the answer, so it's only the
 * fallback, for when no text block came.
 */
export const createAnswerTracker = () => {
  let said = "";
  return {
    see(event: StreamEvent) {
      if (event.kind === "tool") said = "";
      if (event.kind === "said") said = said ? `${said}\n\n${event.text}` : event.text;
    },
    answer: (result: string): string => (said.trim() ? said : result),
  };
};

/** Claude's answer to a session it no longer has; asking again in a new session is the way on. */
export const isLostSession = (message: string): boolean => /no conversation found/i.test(message);

const RECAP_TURNS = 12;
const RECAP_ANSWER_CHARS = 1500;

/**
 * The conversation so far, for a new Claude session when the old one is gone.
 * The latest turns, with long answers cut short. Empty when there's nothing to carry over.
 */
export const sessionRecap = (turns: { question: string; answer: string; quotes: { text: string }[] }[]): string => {
  const carried = turns.filter((t) => t.answer.trim()).slice(-RECAP_TURNS);
  if (carried.length === 0) return "";
  const cut = (text: string) => (text.length > RECAP_ANSWER_CHARS ? `${text.slice(0, RECAP_ANSWER_CHARS)}…` : text);
  return [
    "<earlier-conversation>",
    "Your earlier session with this reader is no longer available. This is what was said so far, for context; don't repeat it.",
    ...carried.flatMap((t) => [
      `Reader: ${t.question || (t.quotes.length ? "" : "Explain this passage.")}${t.quotes.length ? ` (quoting: ${t.quotes.map((q) => q.text).join(" / ")})` : ""}`,
      `You: ${cut(t.answer.trim())}`,
    ]),
    "</earlier-conversation>",
  ].join("\n");
};

/**
 * The questions since the last finished answer whose answers were stopped or failed. Claude's
 * session only holds exchanges that finished, so the next question carries these along.
 * Empty when the last answer finished.
 */
export const cutOffRecap = (turns: { question: string; answer: string; status: string; quotes: { text: string }[] }[]): string => {
  const since = turns.findLastIndex((t) => t.status === "done");
  // An earlier answer still streaming is one being stopped for this question.
  const cut = turns.slice(since + 1);
  if (cut.length === 0) return "";
  const clip = (text: string) => (text.length > RECAP_ANSWER_CHARS ? `${text.slice(0, RECAP_ANSWER_CHARS)}…` : text);
  return [
    "<cut-off-messages>",
    "The reader stopped your answer to the message(s) below, then sent the message after this block. They may be missing from your history. Read the new message as following on from them: it may add to, correct or replace what they asked, so answer what the reader wants now, taking them together.",
    ...cut.flatMap((t) => [
      `Reader: ${t.question || (t.quotes.length ? "" : "Explain this passage.")}${t.quotes.length ? ` (quoting: ${t.quotes.map((q) => q.text).join(" / ")})` : ""}`,
      t.answer.trim() ? `You (stopped): ${clip(t.answer.trim())}` : "You: (stopped before answering)",
    ]),
    "</cut-off-messages>",
  ].join("\n");
};

export const CORPUS_TOOLS = ["corpus_book", "corpus_set_instructions", "corpus_text", "corpus_scan", "corpus_edit", "corpus_history", "corpus_restore"].map((name) => `mcp__corpus__${name}`);
/** A video's transcript segments have no scan and no OCR settings: only reading, fixing, history and restore apply. */
export const SEGMENT_TOOLS = ["corpus_segment_text", "corpus_segment_edit", "corpus_segment_history", "corpus_segment_restore"].map((name) => `mcp__corpus__${name}`);

/**
 * Midad's own executable, run as plain Node (ELECTRON_RUN_AS_NODE), so the CLI and the corpus
 * server need no Node on the reader's PATH. In development it is the Electron binary.
 */
export interface Runtime {
  execPath: string;
}

/**
 * Claude Code starts the corpus server itself on Midad's runtime; it inherits the corpus
 * credentials from Claude's environment, so they never appear here.
 */
export const corpusMcpConfig = ({ serverPath, runtime, kind = "book" }: CorpusServer): string =>
  JSON.stringify({
    mcpServers: {
      corpus: {
        type: "stdio",
        command: runtime.execPath,
        args: ["--no-warnings", serverPath],
        env: { ELECTRON_RUN_AS_NODE: "1", ...(kind === "video" ? { MIDAD_CORPUS_KIND: "video" } : {}) },
      },
    },
  });

export interface CorpusServer {
  serverPath: string;
  runtime: Runtime;
  /** Which tools the server offers: a book's page tools, or a video's segment tools. */
  kind?: BookKind;
}

const shQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** The `midad` command on Claude's PATH: a shim that runs the bundled CLI on Midad's runtime. */
export const cliShim = ({ platform, runtime, cliPath }: { platform: NodeJS.Platform; runtime: Runtime; cliPath: string }): { name: string; content: string } =>
  platform === "win32"
    ? {
        name: "midad.cmd",
        content: ["@echo off", "setlocal", "set ELECTRON_RUN_AS_NODE=1", `"${runtime.execPath}" --no-warnings "${cliPath}" %*`, ""].join("\r\n"),
      }
    : {
        name: "midad",
        content: `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${shQuote(runtime.execPath)} --no-warnings ${shQuote(cliPath)} "$@"\n`,
      };

/** The models the reader can pick in Ask AI; the first is the default. */
export const ASK_MODELS = [
  { id: "claude-opus-5-5", label: "Opus 5.5", hint: "Most careful" },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5", hint: "Faster" },
] as const;

export type AskModel = (typeof ASK_MODELS)[number]["id"];

export const DEFAULT_ASK_MODEL: AskModel = ASK_MODELS[0].id;

/** A stored or requested model, or the default when it isn't one Ask AI offers. */
export const askModel = (value: unknown): AskModel => ASK_MODELS.find((m) => m.id === value)?.id ?? DEFAULT_ASK_MODEL;

export const claudeArgs = ({
  prompt,
  systemPrompt,
  sessionId,
  model = DEFAULT_ASK_MODEL,
  corpusServer = null,
}: {
  prompt: string;
  systemPrompt: string;
  sessionId: string | null;
  model?: AskModel;
  /** The corpus MCP server and what runs it, when Ask AI may fix the corpus text. */
  corpusServer?: CorpusServer | null;
}): string[] => [
  "-p",
  prompt,
  "--output-format",
  "stream-json",
  "--model",
  model,
  "--verbose",
  "--include-partial-messages",
  // The reader's own Claude settings (hooks, plugins, output styles) stay out of the reader.
  "--setting-sources",
  "project",
  "--strict-mcp-config",
  ...(corpusServer ? ["--mcp-config", corpusMcpConfig(corpusServer)] : []),
  "--tools",
  "Bash",
  "--allowedTools",
  "Bash(midad:*)",
  ...(corpusServer ? (corpusServer.kind === "video" ? SEGMENT_TOOLS : CORPUS_TOOLS) : []),
  "--append-system-prompt",
  systemPrompt,
  ...(sessionId ? ["--resume", sessionId] : []),
];

const TITLE_TURNS = 4;
const TITLE_ANSWER_CHARS = 400;

/** What a quick model is asked to name a conversation by. */
export const titlePrompt = ({ bookTitle, turns }: { bookTitle: string; turns: { question: string; answer: string }[] }): string =>
  [
    `A student reading ${bookTitle} had this conversation about the book. Name it in 2 to 6 words, the way a chat app names a conversation: what it was about, not how it went.`,
    "Use the language the student wrote in. Keep Arabic terms in Arabic script. Reply with the name only: no quotes, no full stop.",
    "",
    ...turns.slice(0, TITLE_TURNS).flatMap((t) => [
      `Student: ${t.question || "Explain this passage."}`,
      `Answer: ${t.answer.length > TITLE_ANSWER_CHARS ? `${t.answer.slice(0, TITLE_ANSWER_CHARS)}…` : t.answer}`,
    ]),
  ].join("\n");

/** A one-off Claude Code run on the quick model, with no tools, settings or saved session. */
export const titleArgs = (prompt: string): string[] => [
  "-p",
  prompt,
  "--model",
  "haiku",
  "--output-format",
  "json",
  "--setting-sources",
  "project",
  "--strict-mcp-config",
  "--tools",
  "",
  "--no-session-persistence",
];

/** The name as shown: one line, without the quotes or full stop a model sometimes adds. */
export const cleanTitle = (raw: string): string =>
  raw
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean)
    ?.replace(/^["'«“”]+|["'»“”]+$/g, "")
    .replace(/[.。]+$/, "")
    .trim()
    .slice(0, 80) ?? "";


import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { createCorpusClient } from "../main/corpus";
import { keyringFor, readCorpusCredentials } from "../main/corpus-credentials";
import { createPageFinder } from "../main/find-page";
import { createLibrary } from "../main/library";
import { createScans } from "../main/scans";
import { openUserStore } from "../main/user-store";
import { createCorpusTools, ToolError } from "./corpus-tools";

/**
 * MCP stdio server with the corpus tools, started by Claude Code for Ask AI turns only.
 * The Midad app passes the library path and corpus credentials in the environment.
 */

const dbPath = process.env.MIDAD_DB;
const scansDir = process.env.MIDAD_SCANS;
/** Ask AI about a video gets the transcript segment tools; about a book, the page tools. */
const kind = process.env.MIDAD_CORPUS_KIND === "video" ? "video" : "book";

const client = () => {
  const credentials = readCorpusCredentials({ env: process.env, keyring: keyringFor(process.env) });
  if (!credentials) throw new ToolError("The corpus isn't set up in Midad's settings, so the text can't be changed from here.");
  return createCorpusClient(credentials);
};

if (!dbPath || !existsSync(dbPath)) {
  process.stderr.write(`There is no Midad library at ${dbPath ?? "(MIDAD_DB isn't set)"}.\n`);
  process.exit(1);
}
const db = new DatabaseSync(dbPath);
db.exec("PRAGMA busy_timeout = 5000;");
openUserStore({ db, clientId: "corpus" });
const library = createLibrary({
  db,
  corpus: { getBook: (id) => client().getBook(id), exportBook: (id) => client().exportBook(id), exportVideo: (id) => client().exportVideo(id) },
});

const scans = scansDir ? createScans({ dir: scansDir, fetchScan: (input) => client().fetchScan(input) }) : null;

const finder = createPageFinder({ library });
const tools = createCorpusTools({
  findBook: finder.findBook,
  findPage: finder.findPage,
  bookOf: async (bookId) => {
    const book = await library.getBook(bookId);
    return { title: book?.title ?? bookId, kind: book?.kind ?? "book" };
  },
  corpus: {
    bookDetails: (bookId) => client().bookDetails(bookId),
    ocrPrompt: () => client().ocrPrompt(),
    setInstructions: (input) => client().setInstructions(input),
    getText: (input) => client().getText(input),
    editText: (input) => client().editText(input),
    textHistory: (input) => client().textHistory(input),
    getSegment: (input) => client().getSegment(input),
    editSegment: (input) => client().editSegment(input),
    segmentHistory: (input) => client().segmentHistory(input),
  },
  syncPage: async ({ bookId, fileId, edits }) => {
    await library.syncBook({ bookId, mode: "overwrite", fileIds: [fileId], ...(edits ? { edits: { [fileId]: edits } } : {}) });
  },
  syncSegment: (input) => library.applySegment(input),
  scan: (input) => (scans ? scans.get(input) : client().fetchScan(input)),
});

const run = async (work: () => Promise<string>) => {
  try {
    return { content: [{ type: "text" as const, text: await work() }] };
  } catch (err) {
    return { isError: true, content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }] };
  }
};

const pageArgs = {
  book: z.string().min(1).describe("Book id, the start of one, or part of its title, as for `midad page`."),
  page: z.number().int().min(1).describe("Page position in the book (1 = first page), as for `midad page`."),
};
const rev = z.union([z.string().min(1), z.number().int()]).transform(String);

const server = new McpServer({ name: "corpus", version: "1.0.0" });

if (kind === "video") {
  const segmentArgs = {
    video: z.string().min(1).describe("Video id, the start of one, or part of its title, as for `midad page`."),
    segment: z.number().int().min(1).describe("The segment's page position in the video (1 = first segment), as for `midad page`."),
  };

  server.registerTool(
    "corpus_segment_text",
    {
      description:
        "A transcript segment as stored in the corpus: a heading line saying when it's spoken, then its words exactly as corpus_segment_edit matches against them, then any words the speech model was unsure of. With rev, the words just before that change.",
      inputSchema: { ...segmentArgs, rev: rev.optional().describe("A rev from corpus_segment_history.") },
      annotations: { readOnlyHint: true },
    },
    (args) => run(() => tools.segmentText(args)),
  );

  server.registerTool(
    "corpus_segment_edit",
    {
      description:
        "Fix misheard words in one transcript segment with exact find-and-replace edits, applied in order, all or nothing. Each old must occur exactly once in the segment's words (not its heading line). The corpus carries the word timings over to the new words, the reader sees the change at once, and it can be undone with corpus_segment_restore.",
      inputSchema: {
        ...segmentArgs,
        edits: z.array(z.object({ old: z.string().describe("Exact words to replace, with enough around them to be unique."), new: z.string() })).min(1),
        note: z.string().describe("Why, in a few words, e.g. \"misheard name\"."),
      },
      annotations: { destructiveHint: false },
    },
    (args) => run(() => tools.segmentEdit(args)),
  );

  server.registerTool(
    "corpus_segment_history",
    {
      description: "Every change to the segment's words (hand edits and the corpus's review of misheard words), newest first, with the rev that names the words before each.",
      inputSchema: segmentArgs,
      annotations: { readOnlyHint: true },
    },
    (args) => run(() => tools.segmentHistory(args)),
  );

  server.registerTool(
    "corpus_segment_restore",
    {
      description: "Put the segment's words back to how they were just before the change rev (from corpus_segment_history). The restore is itself recorded, so it can be undone too.",
      inputSchema: { ...segmentArgs, rev },
    },
    (args) => run(() => tools.segmentRestore(args)),
  );
} else {
  server.registerTool(
    "corpus_book",
    {
      description:
        "The book's corpus settings: its book-specific OCR instructions (what the OCR model was told beyond the corpus's global rules), the OCR engine, whether review against the scan is on, and its pages by state.",
      inputSchema: { book: pageArgs.book },
      annotations: { readOnlyHint: true },
    },
    (args) => run(() => tools.book(args)),
  );

  server.registerTool(
    "corpus_set_instructions",
    {
      description:
        "Replace the book's OCR instructions with the whole new text (empty clears them). They're added to the global rules for pages OCR'd from now on; text already transcribed doesn't change. Only after the reader confirmed the exact new text.",
      inputSchema: { book: pageArgs.book, instructions: z.string().describe("The complete new instructions, not just the part to add.") },
      annotations: { destructiveHint: false },
    },
    (args) => run(() => tools.setInstructions(args)),
  );

  server.registerTool(
    "corpus_text",
    {
      description:
        "The page's transcription as stored in the corpus (Markdown): the text corpus_edit matches against. Interlinear glosses are <ruby>words<rt>gloss</rt></ruby>. With rev, the text just before that change.",
      inputSchema: { ...pageArgs, rev: rev.optional().describe("A rev from corpus_history.") },
      annotations: { readOnlyHint: true },
    },
    (args) => run(() => tools.text(args)),
  );

  server.registerTool(
    "corpus_edit",
    {
      description:
        "Fix transcription errors on one page with exact find-and-replace edits, applied in order, all or nothing. Each old must occur exactly once in corpus_text's text. The reader sees the change at once, and it can be undone with corpus_restore.",
      inputSchema: {
        ...pageArgs,
        edits: z.array(z.object({ old: z.string().describe("Exact text to replace, with enough around it to be unique."), new: z.string() })).min(1),
        note: z.string().describe("Why, in a few words, e.g. \"gloss belongs on الماء\"."),
      },
      annotations: { destructiveHint: false },
    },
    (args) => run(() => tools.edit(args)),
  );

  server.registerTool(
    "corpus_scan",
    {
      description:
        "The page's scan: the photo of the printed page the transcription was made from. Look at it to check what the page really says, such as a gloss's wording or which words it sits over. The whole page is shown scaled down, too small for fine detail (a final ة against اً, a joined lām, dots, harakat, footnote numbers). Pass region to see part of it at full detail: its edges as fractions of the page from the top and from the left, e.g. a line about a third of the way down is { top: 0.3, bottom: 0.36, left: 0, right: 1 }. A region is cropped from the original and enlarged, so a narrow strip shows more detail.",
      inputSchema: {
        ...pageArgs,
        region: z
          .object({
            top: z.number().min(0).max(1),
            bottom: z.number().min(0).max(1),
            left: z.number().min(0).max(1),
            right: z.number().min(0).max(1),
          })
          .optional()
          .describe("The part of the page to look at closely, each edge a fraction of the page (0 to 1) from its top or left edge. Leave out for the whole page."),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        const { where, data, mimeType } = await tools.scan(args);
        return { content: [{ type: "text" as const, text: `The scan of ${where}:` }, { type: "image" as const, data, mimeType }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }] };
      }
    },
  );

  server.registerTool(
    "corpus_history",
    {
      description: "Every change to the page's transcription (hand edits and re-OCRs), newest first, with the rev that names the text before each.",
      inputSchema: pageArgs,
      annotations: { readOnlyHint: true },
    },
    (args) => run(() => tools.history(args)),
  );

  server.registerTool(
    "corpus_restore",
    {
      description: "Put the page's transcription back to how it was just before the change rev (from corpus_history). The restore is itself recorded, so it can be undone too.",
      inputSchema: { ...pageArgs, rev },
    },
    (args) => run(() => tools.restore(args)),
  );
}

await server.connect(new StdioServerTransport());

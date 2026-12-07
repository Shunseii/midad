/**
 * The short status Ask AI shows while Claude works ("Searching your Bahar dictionary…"), from the
 * tool call Claude is about to run. Claude may only run `midad` commands and the corpus tools, so
 * the command's first words, or the tool's name, say what it's doing. Anything else is "Working…",
 * vague rather than wrong.
 */

export const WORKING = "Working…";

/** `midad` subcommands by their first one or two words. Two-word entries are checked first. */
const MIDAD_COMMANDS: Record<string, string> = {
  books: "Looking at your library…",
  page: "Reading the page…",
  lines: "Reading the page…",
  annotations: "Reading your highlights and notes…",
  changed: "Checking which pages changed…",
  "highlight add": "Highlighting…",
  "highlight remove": "Removing a highlight…",
  "highlight move": "Moving a highlight…",
  "note add": "Adding a note…",
  "note update": "Editing a note…",
  "note delete": "Deleting a note…",
  "note move": "Moving a note…",
  "harakat set": "Adding harakat…",
  "harakat remove": "Removing harakat…",
  "harakat clear": "Removing harakat…",
  "harakat move": "Moving harakat…",
  "memory list": "Recalling what it knows about you…",
  "memory search": "Recalling what it knows about you…",
  "memory get": "Recalling what it knows about you…",
  "memory add": "Remembering this for later…",
  "memory update": "Updating a memory…",
  "memory delete": "Forgetting a memory…",
  "memory seen": "Noting an OCR mistake…",
  "bahar search": "Searching your Bahar dictionary…",
  "bahar show": "Reading a word in Bahar…",
  "bahar add": "Adding a word to Bahar…",
  "bahar edit": "Editing a word in Bahar…",
};

/** The corpus MCP server's tools, by name without the mcp__corpus__ prefix. */
const CORPUS_TOOLS: Record<string, string> = {
  corpus_book: "Checking the book's OCR settings…",
  corpus_set_instructions: "Updating the book's OCR instructions…",
  corpus_text: "Checking the corpus text…",
  corpus_scan: "Looking at the page's scan…",
  corpus_edit: "Fixing the transcription…",
  corpus_history: "Checking the corpus edit history…",
  corpus_restore: "Undoing a corpus edit…",
  corpus_segment_text: "Checking the transcript…",
  corpus_segment_edit: "Fixing the transcript…",
  corpus_segment_history: "Checking the transcript's edit history…",
  corpus_segment_restore: "Undoing a transcript edit…",
};

/** The words of the first `midad` command in a shell command line, without its options. */
const midadWords = (command: string): string[] => {
  const words = command.trim().split(/\s+/);
  const at = words.findIndex((w) => /(^|[/\\])midad(\.cmd|\.mjs)?$/.test(w));
  if (at < 0) return [];
  const rest: string[] = [];
  for (const word of words.slice(at + 1)) {
    if (word.startsWith("-") || /^[;&|]/.test(word)) break;
    const bare = word.replace(/[;&|]+$/, "");
    rest.push(bare);
    if (bare !== word || rest.length === 2) break;
  }
  return rest;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** What Ask AI shows for a tool call: the tool's name and its input as Claude sent it. */
export const activityFor = ({ name, input }: { name: string; input: unknown }): string => {
  const corpus = CORPUS_TOOLS[name.replace(/^mcp__corpus__/, "")];
  if (corpus) return corpus;
  if (name !== "Bash" || !isRecord(input) || typeof input.command !== "string") return WORKING;
  const [first, second] = midadWords(input.command);
  if (!first) return WORKING;
  return (second && MIDAD_COMMANDS[`${first} ${second}`]) || MIDAD_COMMANDS[first] || WORKING;
};

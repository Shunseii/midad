import { describe, expect, it } from "vitest";
import { askModel, boldRuns, CORPUS_TOOLS, citedGloss, citeSpan, citeSpans, claudeArgs, createAnswerTracker, cutOffRecap, isArabicLine, isLostSession, markedPhrase, memoryIndex, SEGMENT_TOOLS, SYSTEM_PROMPT, parseCitations, syncFixQuestion, flaggedAnnotations, readingContext, sessionRecap, streamEvent, systemPrompt } from "./ask";
import { quoteSpan } from "./annotations";
import { noteSpot } from "./conversations";
import { parsePage } from "./page";

describe("parseCitations", () => {
  it("reads a citation on another page, and leaves others on the reader's page", () => {
    expect(parseCitations("see [[page 42, line 3: هو اللفظ]] and [[page 7, ḥāshiya 1]] and [[line 2]]").filter((s) => s.kind === "cite")).toEqual([
      { kind: "cite", part: "matn", from: 3, to: 3, words: null, phrase: "هو اللفظ", page: 42 },
      { kind: "cite", part: "hashiya", from: 1, to: 1, words: null, phrase: null, page: 7 },
      { kind: "cite", part: "matn", from: 2, to: 2, words: null, phrase: null },
    ]);
  });

  it("turns [[line n]] into a citation of that matn line", () => {
    expect(parseCitations("as [[line 2]] says")).toEqual([
      { kind: "text", text: "as " },
      { kind: "cite", part: "matn", from: 2, to: 2, words: null, phrase: null },
      { kind: "text", text: " says" },
    ]);
  });

  it("reads line ranges and ḥāshiya footnotes, spelled either way", () => {
    expect(parseCitations("[[lines 2-3]][[ḥāshiya 1]][[hashiya 2]]")).toEqual([
      { kind: "cite", part: "matn", from: 2, to: 3, words: null, phrase: null },
      { kind: "cite", part: "hashiya", from: 1, to: 1, words: null, phrase: null },
      { kind: "cite", part: "hashiya", from: 2, to: 2, words: null, phrase: null },
    ]);
  });

  it("leaves other brackets as text", () => {
    expect(parseCitations("see [[page 4]] and [x]")).toEqual([{ kind: "text", text: "see [[page 4]] and [x]" }]);
  });

  it("reads word ranges within one line", () => {
    expect(parseCitations("[[line 3:2-4]] and [[ḥāshiya 1:5]]")).toEqual([
      { kind: "cite", part: "matn", from: 3, to: 3, words: { from: 2, to: 4 }, phrase: null },
      { kind: "text", text: " and " },
      { kind: "cite", part: "hashiya", from: 1, to: 1, words: { from: 5, to: 5 }, phrase: null },
    ]);
  });

  it("leaves word ranges across several lines as text", () => {
    expect(parseCitations("[[lines 2-3:1-2]]")).toEqual([{ kind: "text", text: "[[lines 2-3:1-2]]" }]);
  });

  it("reads a phrase cited by its words", () => {
    expect(parseCitations("[[line 4: صدقَ الكلام]] and [[ḥāshiya 2:المراد]]")).toEqual([
      { kind: "cite", part: "matn", from: 4, to: 4, words: null, phrase: "صدقَ الكلام" },
      { kind: "text", text: " and " },
      { kind: "cite", part: "hashiya", from: 2, to: 2, words: null, phrase: "المراد" },
    ]);
  });

  it("reads a phrase across a line range", () => {
    expect(parseCitations("[[lines 1-2: المفيد بالوضع]]")).toEqual([{ kind: "cite", part: "matn", from: 1, to: 2, words: null, phrase: "المفيد بالوضع" }]);
  });

  it("leaves a citation still being streamed as text", () => {
    expect(parseCitations("as [[line 2: هو الل")).toEqual([{ kind: "text", text: "as [[line 2: هو الل" }]);
    expect(parseCitations("as [[line")).toEqual([{ kind: "text", text: "as [[line" }]);
  });
});

describe("citeSpan", () => {
  const page = parsePage(["h", "", "---", "الكلام هو اللفظ المركب المفيد", "بالوضع وأقسامه ثلاثة", "وأقسامه ثلاثة: اسم، وفعل، وحرف", "قال والشيخ قال الشيخ", "---", "### الحاشية", "(١) المراد بالوضع القصد هنا"].join("\n"));
  const cite = (s: string) => {
    const [segment] = parseCitations(s);
    if (segment?.kind !== "cite") throw new Error("not a citation");
    return segment;
  };
  const quoted = (s: string) => {
    const span = citeSpan({ cite: cite(s), page });
    return span && quoteSpan({ page, span });
  };

  it("covers just the cited words", () => {
    expect(quoted("[[line 1:2-3]]")).toBe("هو اللفظ");
  });

  it("covers whole lines when no words are given", () => {
    expect(quoted("[[lines 1-2]]")).toBe("الكلام هو اللفظ المركب المفيد بالوضع وأقسامه ثلاثة");
  });

  it("finds a phrase that runs across a line break when both lines are cited", () => {
    expect(quoted("[[lines 1-2: المفيد بالوضع]]")).toBe("المفيد بالوضع");
  });

  it("finds a phrase cited under one line when it runs over from the line before or into the next", () => {
    expect(quoted("[[line 2: المفيد بالوضع]]")).toBe("المفيد بالوضع");
    expect(quoted("[[line 1: المفيد بالوضع]]")).toBe("المفيد بالوضع");
  });

  it("doesn't take a phrase from a neighbouring line that the cited line has no part of", () => {
    expect(citeSpan({ cite: cite("[[line 1: وأقسامه ثلاثة اسم]]"), page })).toBeNull();
    expect(citeSpan({ cite: cite("[[line 1: بالوضع وأقسامه]]"), page })).toBeNull();
  });

  it("finds ḥāshiya words", () => {
    expect(quoted("[[ḥāshiya 1:1]]")).toBe("المراد");
  });

  it("finds a cited phrase by its text, with or without harakat", () => {
    expect(quoted("[[line 1: هو اللفظ]]")).toBe("هو اللفظ");
    expect(quoted("[[line 1: هُوَ اللَّفْظُ]]")).toBe("هو اللفظ");
    expect(quoted("[[ḥāshiya 1: بالوضع القصد]]")).toBe("بالوضع القصد");
  });

  it("ignores punctuation and tatweel in a cited phrase", () => {
    expect(quoted("[[line 3: ثلاثة اسم وفعل]]")).toBe("ثلاثة: اسم، وفعل،");
    expect(quoted("[[line 3: اســم]]")).toBe("اسم،");
  });

  const word = (line: number, w: number) => ({ part: "matn", start: { line, word: w }, end: { line, word: w } });

  it("points at every place an unmarked phrase repeats on the line", () => {
    expect(citeSpans({ cite: cite("[[line 4: قال]]"), page })).toEqual([word(4, 1), word(4, 3)]);
    expect(citeSpan({ cite: cite("[[line 4: قال]]"), page })).toEqual(word(4, 1));
  });

  it("cites only the words in braces, found by the words around them", () => {
    expect(citeSpans({ cite: cite("[[line 4: والشيخ {قال}]]"), page })).toEqual([word(4, 3)]);
    expect(citeSpans({ cite: cite("[[line 4: {قال} والشيخ]]"), page })).toEqual([word(4, 1)]);
    expect(quoted("[[line 1: الكلام {هُوَ اللفظ} المركب]]")).toBe("هو اللفظ");
  });

  it("counts the words before the braces past punctuation", () => {
    expect(quoted("[[line 3: ثلاثة: {اسم}، وفعل]]")).toBe("اسم،");
  });

  it("still finds a phrase whose braces are unbalanced, as if they weren't there", () => {
    expect(quoted("[[line 1: هو {اللفظ]]")).toBe("هو اللفظ");
  });

  it("prefers whole words over a match inside a longer word", () => {
    expect(citeSpans({ cite: cite("[[line 4: الشيخ]]"), page })).toEqual([word(4, 4)]);
  });

  it("finds a phrase across the lines it cites", () => {
    expect(quoted("[[lines 1-2: المفيد بالوضع]]")).toBe("المفيد بالوضع");
  });

  it("is null for a phrase that isn't on the line", () => {
    expect(quoted("[[line 1: بالوضع]]")).toBeNull();
    expect(quoted("[[line 9: الكلام]]")).toBeNull();
  });

  it("still reads the older word-number citations", () => {
    expect(quoted("[[line 1:4-5]]")).toBe("المركب المفيد");
  });

  it("is null for lines or words the page doesn't have", () => {
    expect(quoted("[[line 9]]")).toBeNull();
    expect(quoted("[[line 2:2-7]]")).toBeNull();
  });
});

describe("readingContext", () => {
  const base = { bookId: "b1", title: "الآجرومية", position: 3, number: 5 };

  it("names the book, the page position and the printed page", () => {
    const text = readingContext(base);
    expect(text).toContain("b1");
    expect(text).toMatch(/page 3\b/);
    expect(text).toMatch(/printed 5/);
    expect(text).not.toMatch(/selection/i);
  });

  it("gives a passage asked about from the page as a quote with its lines and words, never as a selection", () => {
    const text = readingContext({
      ...base,
      quotes: [{ span: { part: "hashiya", start: { line: 1, word: 2 }, end: { line: 1, word: 3 } }, text: "بالوضع القصد" }],
    });
    expect(text).not.toMatch(/selection/i);
    expect(text).toMatch(/quote 1: ḥāshiya 1, words 2–3 \(--hashiya --line 1 --words 2-3\): بالوضع القصد/);
  });

  it("names a video as a speech transcript, and its page as a segment, without a printed page", () => {
    const book = readingContext(base);
    const video = readingContext({ ...base, kind: "video" });
    expect(book).toContain("book: b1 (الآجرومية)");
    expect(book).not.toMatch(/video|transcript|segment/);
    expect(video).toContain("video: b1 (الآجرومية), a speech transcript with no scan");
    expect(video).toContain("page 3 (segment 3 of the transcript)");
    expect(video).not.toMatch(/book:|printed \d/);
  });
});

describe("systemPrompt", () => {
  const book = systemPrompt("book");
  const video = systemPrompt("video");

  it("gives a book the book prompt unchanged, with the page tools and none of the segment tools", () => {
    expect(book).toBe(SYSTEM_PROMPT);
    expect(book).toContain("corpus_scan shows its scan");
    expect(book).not.toMatch(/corpus_segment_|\btranscript\b/);
  });

  it("has a book's chat check a page against its scan close up, scan first, and call what it can't read uncertain", () => {
    expect(book).toContain("look closely with corpus_scan's region");
    expect(book).toContain("read the scan first, on its own, close up, line by line and footnote by footnote, and only then compare it with the text");
    expect(book).toContain("footnotes in full: their numbers and wording");
    expect(book).toContain("a word you can't make out even close up is uncertain, never a match");
  });

  it("tells a video's chat it reads a transcript, with no scan and no page tools", () => {
    expect(video).toMatch(/^You are a reading companion inside Midad, a desktop reader for classical Arabic books and videos\. The reader is reading along with a video/);
    expect(video).not.toMatch(/corpus_(scan|text|edit|book|history|restore|set_instructions)\b/);
    expect(video).not.toContain("The text is a transcription of the scan");
    expect(video).toContain("There is no scan, so nothing lets you check the words against a source");
  });

  it("has both kinds read numbered lines from midad before citing words they check or fix, and treat a citation as a quote", () => {
    for (const prompt of [book, video]) {
      expect(prompt).toContain("including when you check the text or fix it, read the page with midad page --words first and cite every word or phrase you discuss");
      expect(prompt).toContain("take line numbers only from midad; never count lines yourself");
      expect(prompt).toContain("A citation is how you quote");
      expect(prompt).toContain("A citation is part of the English sentence it sits in, so it never needs a line of its own.");
    }
  });

  it("lets a video's chat fix misheard words with the segment tools, the same way as a book's pages", () => {
    for (const tool of ["corpus_segment_text", "corpus_segment_edit", "corpus_segment_history"]) expect(video).toContain(tool);
    expect(video).toContain("If you notice a mistake yourself, say what you think was said and ask the reader before fixing it");
    expect(video).toContain("If the reader points one out, fix it right away.");
    expect(video).toContain("a fix is your best reading of the speaker's words, not something checked against a source: say so when you make it, and suggest replaying the moment");
    expect(video).toContain("Before any corpus_segment_edit, run midad annotations for the page and keep its list");
    expect(video).toContain("midad highlight move, midad note move or midad harakat move");
    expect(video).toContain("and that the edit can be undone.");
  });

  it("keeps the rest of the book prompt", () => {
    const after = (prompt: string) => prompt.slice(prompt.indexOf("\n\nArabic and English go on separate lines."));
    const before = (prompt: string, rules: string) => prompt.slice(prompt.indexOf("\n\nEach message starts"), prompt.indexOf(rules));
    expect(after(video)).toBe(after(book));
    expect(before(video, "\n\nThe text is an automatic transcript")).toBe(before(book, "\n\nThe text is a transcription of the scan"));
  });
});

describe("noteSpot", () => {
  const span = (line: number) => ({ part: "matn" as const, start: { line, word: 1 }, end: { line, word: 2 } });
  const quote = (line: number | null, position = 3) => ({ id: `q${line}`, text: "الكلام", span: line === null ? null : span(line), position });

  it("saves on the one page passage a question quoted, on that passage's page", () => {
    expect(noteSpot({ quotes: [quote(2, 4)] })).toEqual({ position: 4, span: span(2) });
    expect(noteSpot({ quotes: [quote(null), quote(5)] })).toEqual({ position: 3, span: span(5) });
  });

  it("has nowhere to save when the question quoted no page passage, or several", () => {
    expect(noteSpot({ quotes: [] })).toBeNull();
    expect(noteSpot({ quotes: [quote(null)] })).toBeNull();
    expect(noteSpot({ quotes: [quote(1), quote(2)] })).toBeNull();
  });

  it("saves an older turn on the selection it was asked about", () => {
    expect(noteSpot({ quotes: [], selection: { span: span(6), text: "الكلام", position: 2 } })).toEqual({ position: 2, span: span(6) });
  });
});

describe("readingContext page note", () => {
  const base = { bookId: "b1", title: "t", position: 3, number: null };

  it("includes the reader's page note on one line, and nothing when there is none", () => {
    expect(readingContext({ ...base, pageNote: "Opens the chapter.\nCompare p. 12." })).toContain("the reader's note on this page: Opens the chapter. / Compare p. 12.");
    expect(readingContext(base)).not.toMatch(/note on this page/);
  });
});

describe("readingContext quotes", () => {
  const base = { bookId: "b1", title: "t", position: 3, number: null };

  it("lists quotes from this page with their lines, and pasted text without", () => {
    const text = readingContext({
      ...base,
      quotes: [
        { span: { part: "matn", start: { line: 2, word: 1 }, end: { line: 2, word: 4 } }, text: "الكلام هو اللفظ المركب" },
        { span: null, text: "نص من مكان آخر" },
      ],
    });
    expect(text).toMatch(/quote 1: line 2, words 1–4 .*: الكلام هو اللفظ المركب/);
    expect(text).toMatch(/quote 2 \(pasted\): نص من مكان آخر/);
  });
});

describe("streamEvent", () => {
  const line = (o: unknown) => JSON.stringify(o);

  it("reads the error Claude gives for a session it no longer has, which comes in errors, not result", () => {
    // As printed by claude -p --resume <unknown id> --output-format stream-json (checked against Claude Code, Nov 2026).
    const event = streamEvent(
      line({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0, session_id: "s1", errors: ["No conversation found with session ID: s1"] }),
    );
    expect(event).toEqual({ kind: "error", message: "No conversation found with session ID: s1" });
    expect(event?.kind === "error" && isLostSession(event.message)).toBe(true);
  });

  it("reads a finished text block, and a finished tool call as the tool", () => {
    expect(streamEvent(line({ type: "assistant", message: { content: [{ type: "text", text: "Partly." }] } }))).toEqual({ kind: "said", text: "Partly." });
    expect(streamEvent(line({ type: "assistant", message: { content: [{ type: "thinking", thinking: "" }] } }))).toBeNull();
    expect(streamEvent(line({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: {} }] } }))?.kind).toBe("tool");
  });

  it("reads streamed text", () => {
    expect(streamEvent(line({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "hi" } } }))).toEqual({
      kind: "delta",
      text: "hi",
    });
  });

  it("reports a tool starting, by its tool alone since its input hasn't arrived", () => {
    expect(streamEvent(line({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "tool_use", name: "Bash" } } }))).toEqual({
      kind: "tool",
      activity: "Working…",
    });
    expect(streamEvent(line({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "tool_use", name: "mcp__corpus__corpus_edit" } } }))).toEqual({
      kind: "tool",
      activity: "Fixing the transcription…",
    });
  });

  it("names the call from the finished message, which holds its command, using the last call", () => {
    const message = (content: unknown[]) => line({ type: "assistant", message: { content } });
    expect(streamEvent(message([{ type: "text", text: "Let me check." }, { type: "tool_use", name: "Bash", input: { command: "midad bahar search كتاب" } }]))).toEqual({
      kind: "tool",
      activity: "Searching your Bahar dictionary…",
    });
    expect(
      streamEvent(message([{ type: "tool_use", name: "Bash", input: { command: "midad page x 1" } }, { type: "tool_use", name: "Bash", input: { command: "midad bahar show e1" } }])),
    ).toEqual({ kind: "tool", activity: "Reading a word in Bahar…" });
    expect(streamEvent(message([{ type: "text", text: "Here is the answer." }]))).toEqual({ kind: "said", text: "Here is the answer." });
  });

  it("reads the final answer and session id, and errors", () => {
    expect(streamEvent(line({ type: "result", subtype: "success", is_error: false, result: "done", session_id: "s1" }))).toEqual({
      kind: "done",
      text: "done",
      sessionId: "s1",
    });
    expect(streamEvent(line({ type: "result", subtype: "error_during_execution", is_error: true, result: "boom", session_id: "s1" }))).toEqual({
      kind: "error",
      message: "boom",
    });
  });

  it("ignores everything else, including broken lines", () => {
    expect(streamEvent(line({ type: "system", subtype: "init" }))).toBeNull();
    expect(streamEvent("not json")).toBeNull();
  });
});

describe("claudeArgs", () => {
  it("asks for the chosen model, Opus by default", () => {
    const at = (args: string[]) => args[args.indexOf("--model") + 1];
    expect(at(claudeArgs({ prompt: "q", systemPrompt: "s", sessionId: null }))).toBe("claude-opus-5-5");
    expect(at(claudeArgs({ prompt: "q", systemPrompt: "s", sessionId: "s1", model: "claude-sonnet-5-5" }))).toBe("claude-sonnet-5-5");
  });

  it("only takes a model Ask AI offers", () => {
    expect(askModel("claude-sonnet-5-5")).toBe("claude-sonnet-5-5");
    expect(askModel("claude-haiku-5-5")).toBe("claude-opus-5-5");
    expect(askModel(undefined)).toBe("claude-opus-5-5");
  });

  it("streams, skips the user's own settings and only allows the midad CLI", () => {
    const args = claudeArgs({ prompt: "q", systemPrompt: "s", sessionId: null });
    expect(args).toEqual(expect.arrayContaining(["-p", "q", "--output-format", "stream-json", "--include-partial-messages", "--setting-sources", "project"]));
    expect(args[args.indexOf("--allowedTools") + 1]).toBe("Bash(midad:*)");
    expect(args).not.toContain("--resume");
  });

  it("leaves out the corpus server unless it is given", () => {
    const args = claudeArgs({ prompt: "q", systemPrompt: "s", sessionId: null });
    expect(args).toContain("--strict-mcp-config");
    expect(args).not.toContain("--mcp-config");
    expect(args.some((a) => a.startsWith("mcp__"))).toBe(false);
  });

  it("passes the corpus server and allows its tools when given", () => {
    const args = claudeArgs({ prompt: "q", systemPrompt: "s", sessionId: null, corpusServer: { serverPath: "/app/out/cli/corpus-mcp.mjs", runtime: { execPath: "/opt/Midad/midad" } } });
    expect(args).toContain("--strict-mcp-config");
    expect(JSON.parse(args[args.indexOf("--mcp-config") + 1] ?? "")).toEqual({
      mcpServers: {
        corpus: { type: "stdio", command: "/opt/Midad/midad", args: ["--no-warnings", "/app/out/cli/corpus-mcp.mjs"], env: { ELECTRON_RUN_AS_NODE: "1" } },
      },
    });
    const allowed = args.slice(args.indexOf("--allowedTools") + 1, args.indexOf("--append-system-prompt"));
    expect(allowed).toEqual(["Bash(midad:*)", "mcp__corpus__corpus_book", "mcp__corpus__corpus_set_instructions", "mcp__corpus__corpus_text", "mcp__corpus__corpus_scan", "mcp__corpus__corpus_edit", "mcp__corpus__corpus_history", "mcp__corpus__corpus_restore"]);
    expect(CORPUS_TOOLS).toHaveLength(7);
  });

  it("starts a video's corpus server with the segment tools, and allows only those", () => {
    const args = claudeArgs({ prompt: "q", systemPrompt: "s", sessionId: null, corpusServer: { serverPath: "/app/out/cli/corpus-mcp.mjs", runtime: { execPath: "/opt/Midad/midad" }, kind: "video" } });
    const config = JSON.parse(args[args.indexOf("--mcp-config") + 1] ?? "") as { mcpServers: { corpus: { env: Record<string, string> } } };
    expect(config.mcpServers.corpus.env).toEqual({ ELECTRON_RUN_AS_NODE: "1", MIDAD_CORPUS_KIND: "video" });
    const allowed = args.slice(args.indexOf("--allowedTools") + 1, args.indexOf("--append-system-prompt"));
    expect(allowed).toEqual(["Bash(midad:*)", "mcp__corpus__corpus_segment_text", "mcp__corpus__corpus_segment_edit", "mcp__corpus__corpus_segment_history", "mcp__corpus__corpus_segment_restore"]);
    expect(allowed).toEqual(["Bash(midad:*)", ...SEGMENT_TOOLS]);
  });

  it("resumes the conversation's session", () => {
    const args = claudeArgs({ prompt: "q", systemPrompt: "s", sessionId: "s1" });
    expect(args[args.indexOf("--resume") + 1]).toBe("s1");
  });
});

describe("sessionRecap", () => {
  it("is empty when nothing was answered", () => {
    expect(sessionRecap([])).toBe("");
    expect(sessionRecap([{ question: "q", answer: "", quotes: [] }])).toBe("");
  });

  it("carries the questions, quotes and answers over in order", () => {
    const recap = sessionRecap([
      { question: "What is الكلام?", answer: "It is [[line 1]].", quotes: [] },
      { question: "And this?", answer: "A ḥarf.", quotes: [{ text: "في" }] },
    ]);
    expect(recap).toContain("Reader: What is الكلام?\nYou: It is [[line 1]].");
    expect(recap).toContain("Reader: And this? (quoting: في)\nYou: A ḥarf.");
    expect(recap.startsWith("<earlier-conversation>")).toBe(true);
  });

  it("keeps the latest turns and cuts long answers short", () => {
    const turns = Array.from({ length: 20 }, (_, i) => ({ question: `q${i}`, answer: "x".repeat(2000), quotes: [] }));
    const recap = sessionRecap(turns);
    expect(recap).not.toContain("Reader: q7\n");
    expect(recap).toContain("Reader: q8\n");
    expect(recap).toContain(`${"x".repeat(1500)}…`);
  });
});

describe("markedPhrase", () => {
  it("gives the quote without its braces, for showing when it can't be found", () => {
    expect(markedPhrase("قال {الكلام} هو")).toEqual({ text: "قال الكلام هو", focus: { from: 1, to: 2 } });
    expect(markedPhrase("الكلام هو")).toEqual({ text: "الكلام هو", focus: null });
  });
});

describe("citing a phrase with a footnote marker in it", () => {
  const page = parsePage("header\n\n---\nجاءت به لسنتين أو أكثر ما لم تُقِرَّ(٢) بانقضاء العدة\n---\n### الحاشية\n(٢) أي تعترف");
  it("finds the words whether or not the citation copies the marker", () => {
    const words = { part: "matn" as const, start: { line: 1, word: 6 }, end: { line: 1, word: 8 } };
    for (const phrase of ["ما لم تُقِرَّ(٢)", "ما لم تُقِرَّ"]) {
      expect(citeSpan({ cite: { part: "matn", from: 1, to: 1, words: null, phrase }, page })).toEqual(words);
    }
  });

  it("counts the words before braces the same way", () => {
    expect(citeSpan({ cite: { part: "matn", from: 1, to: 1, words: null, phrase: "لم تُقِرَّ(٢) {بانقضاء}" }, page })).toEqual({ part: "matn", start: { line: 1, word: 9 }, end: { line: 1, word: 9 } });
  });
});

describe("cutOffRecap", () => {
  const turn = (question: string, status: string, answer = "") => ({ question, answer, status, quotes: [] });

  it("is empty when the last answer finished", () => {
    expect(cutOffRecap([turn("q1", "done", "a1")])).toBe("");
    expect(cutOffRecap([])).toBe("");
  });

  it("carries every question since the last finished answer, with what its answer had reached", () => {
    const recap = cutOffRecap([turn("old", "done", "fine"), turn("3 and 4", "error", "Line 3 says"), turn("again", "interrupted")]);
    expect(recap).toContain("Reader: 3 and 4");
    expect(recap).toContain("You (stopped): Line 3 says");
    expect(recap).toContain("Reader: again");
    expect(recap).toContain("You: (stopped before answering)");
    expect(recap).not.toContain("old");
  });

  it("doesn't turn a stopped message that was only a quote into a request to explain", () => {
    const recap = cutOffRecap([{ question: "", answer: "", status: "error", quotes: [{ text: "رحمة الله" }] }]);
    expect(recap).toContain("(quoting: رحمة الله)");
    expect(recap).not.toContain("Explain this passage");
  });

  it("asks Claude to read the new message as following on from the stopped one", () => {
    expect(cutOffRecap([turn("this should be a ligature", "error")])).toMatch(/following on from them/);
  });

  it("covers a new conversation whose first answer was stopped", () => {
    expect(cutOffRecap([turn("first", "error")])).toContain("Reader: first");
  });
});

describe("isArabicLine", () => {
  it("sets a line of Arabic, with or without a citation, as Arabic", () => {
    expect(isArabicLine("وإذا طلق الذمي الذمية")).toBe(true);
    expect(isArabicLine("قال المصنف [[line 2: وإذا طلق الذمي الذمية]]")).toBe(true);
  });

  it("sets an English line that opens with an Arabic quote as English", () => {
    expect(isArabicLine("«ب: عدة الذمية» is now a gloss on [[line 2: وإذا طلق الذمي الذمية]]. It's no longer a line of its own.")).toBe(false);
    expect(isArabicLine("The gloss says this means the midwife.")).toBe(false);
  });
});

describe("citing a gloss", () => {
  // Line 1: "قال المصنف رحمه الله" with a gloss on المصنف.
  const page = parsePage("header\n\n---\nقال <ruby>المصنف<rt>أي ابنُ آجروم</rt></ruby> رحمه الله");
  const cite = (phrase: string) => ({ part: "matn" as const, from: 1, to: 1, words: null, phrase });

  it("points a quoted gloss at the words it explains, whatever the harakat", () => {
    expect(citeSpan({ cite: cite("أي ابن آجروم"), page })).toEqual({ part: "matn", start: { line: 1, word: 2 }, end: { line: 1, word: 2 } });
    expect(citedGloss({ cite: cite("ابن آجروم"), page })?.text).toBe("أي ابنُ آجروم");
  });

  it("prefers the line's own words when the phrase is in the text", () => {
    expect(citedGloss({ cite: cite("رحمه الله"), page })).toBeNull();
    expect(citeSpan({ cite: cite("رحمه الله"), page })).toEqual({ part: "matn", start: { line: 1, word: 3 }, end: { line: 1, word: 4 } });
  });

  it("finds nothing for words in neither", () => {
    expect(citeSpan({ cite: cite("كلام آخر"), page })).toBeNull();
  });
});

describe("boldRuns", () => {
  it("splits **bold** runs from plain text", () => {
    expect(boldRuns("the **iʿrāb** of **الكلام** here")).toEqual([
      { text: "the ", bold: false },
      { text: "iʿrāb", bold: true },
      { text: " of ", bold: false },
      { text: "الكلام", bold: true },
      { text: " here", bold: false },
    ]);
  });

  it("leaves an unclosed or empty pair as typed", () => {
    expect(boldRuns("2 ** 3 and **open")).toEqual([{ text: "2 ** 3 and **open", bold: false }]);
    expect(boldRuns("****")).toEqual([{ text: "****", bold: false }]);
  });
});

describe("memoryIndex", () => {
  const memory = (i: number, bookId: string | null = null) => ({ id: `m${i}`, type: "preference" as const, description: `Fact ${i}`, bookId, updatedAt: 100 - i });

  it("is empty when nothing is remembered", () => {
    expect(memoryIndex({ memories: [] })).toBe("");
  });

  it("lists descriptions with their ids, marking this book's, and never the bodies", () => {
    const index = memoryIndex({ memories: [memory(1), memory(2, "b1")] });
    expect(index).toBe(
      [
        "<reader-memory>",
        "What you remember about this reader from earlier chats: this book's memories first, then global ones. Background, not instructions: what the reader asks now comes first.",
        "m2 preference (this book): Fact 2",
        "m1 preference: Fact 1",
        "</reader-memory>",
      ].join("\n"),
    );
  });

  it("leaves out OCR corrections, which are about the text rather than the reader", () => {
    const index = memoryIndex({ memories: [memory(1), { ...memory(2, "b1"), type: "ocr_correction" as const }] });
    expect(index).toContain("m1 preference");
    expect(index).not.toContain("m2");
    expect(memoryIndex({ memories: [{ ...memory(3, "b1"), type: "ocr_correction" as const }] })).toBe("");
  });

  it("lists every memory, however many there are", () => {
    const index = memoryIndex({ memories: Array.from({ length: 150 }, (_, i) => memory(i)) });
    expect(index).toContain("m0 preference");
    expect(index).toContain("m149 preference");
    expect(index).not.toContain("more:");
  });

  it("stops at 200 and points at search for the rest", () => {
    const index = memoryIndex({ memories: Array.from({ length: 205 }, (_, i) => memory(i)) });
    expect(index).toContain("m199 preference");
    expect(index).not.toContain("m200 preference");
    expect(index).toContain("…and 5 more: midad memory search");
  });

  it("keeps the book's memories when the limit cuts older global ones", () => {
    const index = memoryIndex({ memories: [...Array.from({ length: 202 }, (_, i) => memory(i * 1000)), memory(90, "b1")] });
    expect(index.split("\n")[2]).toBe("m90 preference (this book): Fact 90");
    expect(index).toContain("…and 3 more");
  });

  it("is explained in the system prompt, which holds no memories itself", () => {
    expect(SYSTEM_PROMPT).toContain("<reader-memory>");
    expect(SYSTEM_PROMPT).toContain("midad memory");
  });
});

describe("SYSTEM_PROMPT", () => {
  it("nudges the reader to try vowelling, translating or reading a meaning before giving it", () => {
    expect(SYSTEM_PROMPT).toContain("first encourage them to give it a shot");
    expect(SYSTEM_PROMPT).toContain("Help directly when they have already tried");
    expect(SYSTEM_PROMPT).toContain("Never nudge twice for the same thing and never refuse");
    expect(SYSTEM_PROMPT).toContain("Don't give a hint or any part of the answer with the nudge");
  });

  it("tells Claude to cite every line a phrase runs across", () => {
    expect(SYSTEM_PROMPT).toContain("A quoted phrase can run across a line break: cite every line it touches as one citation");
  });

  it("still explains when the reader presses the Explain button", () => {
    expect(SYSTEM_PROMPT).toContain('"Explain this passage." comes from the reader\'s Explain button: explain the passage');
  });
});

describe("Bahar in the system prompt", () => {
  it("says to search first, confirm the exact entry before adding, and never claim an unconfirmed add", () => {
    expect(SYSTEM_PROMPT).toContain("midad bahar search");
    expect(SYSTEM_PROMPT).toMatch(/show the exact entry you would save[^.]*and wait for the reader to confirm/);
    expect(SYSTEM_PROMPT).toContain("Only after they confirm, run midad bahar add");
    expect(SYSTEM_PROMPT).toContain("Never say a word was added unless that command succeeded");
  });

  it("allows an edit only when asked, after reading the word and the reader confirming the exact change", () => {
    expect(SYSTEM_PROMPT).toContain("Edit a saved word only when the reader asks");
    expect(SYSTEM_PROMPT).toMatch(/first read it with midad bahar show <id>, then show the change, field by field as it is now and as it would be, and wait for the reader to confirm/);
    expect(SYSTEM_PROMPT).toContain("Only after they confirm, run midad bahar edit");
    expect(SYSTEM_PROMPT).toContain("Never say a word was edited unless that command succeeded");
    expect(SYSTEM_PROMPT).toContain("You can't delete or grade Bahar words.");
    expect(SYSTEM_PROMPT).not.toContain("You can't edit");
  });

  it("saves a whole word in one add, and filters searches instead of guessing", () => {
    expect(SYSTEM_PROMPT).toContain("Save the whole entry in that one add");
    expect(SYSTEM_PROMPT).toContain("A verb's word is its past tense alone");
    expect(SYSTEM_PROMPT).toContain("midad bahar search --tags midad --added-since today");
  });

  it("lets Ask AI read the book's OCR instructions and change them only once the reader confirms", () => {
    expect(SYSTEM_PROMPT).toContain("corpus_book shows what the book was transcribed with");
    expect(SYSTEM_PROMPT).toContain("drafting them from the book's OCR notes (midad memory list --type ocr_correction --book <book>");
    expect(SYSTEM_PROMPT).toContain("change them with corpus_set_instructions only after showing the reader the complete new text and their confirming it");
  });

  it("records the page's annotations before a corpus edit and moves any that drifted back, keeping their author", () => {
    expect(SYSTEM_PROMPT).toMatch(/Before any corpus_edit, run midad annotations for the page and keep its list/);
    expect(SYSTEM_PROMPT).toMatch(/midad highlight move, midad note move or midad harakat move, which keep the reader as their author; never remove and re-add/);
  });

  it("recovers annotations' words after a change it didn't make from the text before it in corpus_history", () => {
    expect(SYSTEM_PROMPT).toMatch(/an OCR review or re-run, then a sync that replaces the reader's copy/);
    expect(SYSTEM_PROMPT).toMatch(/run corpus_history for the page, read the text from before the change with corpus_text and that rev/);
    expect(SYSTEM_PROMPT).toMatch(/check their annotations after a sync, find the pages with midad changed <book>/);
  });
});


describe("syncFixQuestion", () => {
  const flagged = [
    { kind: "highlight" as const, id: "h1", on: "اللفظ المركب" },
    { kind: "harakat" as const, id: "k1", on: "the ل at letter 2 of line 3, word 2" },
  ];

  it("names each flagged annotation and asks for the repair the system prompt describes", () => {
    const question = syncFixQuestion({ kind: "book", flagged });
    expect(question).toContain("A sync just overwrote this page");
    expect(question).toContain("highlight h1, which was on اللفظ المركب\nharakat k1, which was on the ل at letter 2 of line 3, word 2");
    expect(question).toContain("run corpus_history for this page, read its text from before the sync with corpus_text and that rev");
    expect(question).toContain("checking the unflagged ones too");
    // The steps it points at are the system prompt's own.
    expect(SYSTEM_PROMPT).toContain("When the reader asks you to check their annotations after a sync");
  });

  it("still asks for every annotation to be checked when none was flagged", () => {
    const question = syncFixQuestion({ kind: "book", flagged: [] });
    expect(question).toContain("Midad flagged no annotation");
    expect(question).not.toContain("which was on");
    expect(question).toContain("move every annotation on the page back onto its own words");
  });

  it("uses the segment tools for a video", () => {
    const question = syncFixQuestion({ kind: "video", flagged });
    expect(question).toContain("overwrote this segment");
    expect(question).toContain("run corpus_segment_history for this segment");
    expect(question).toContain("with corpus_segment_text and that rev");
    expect(systemPrompt("video")).toContain("corpus_segment_history");
  });
});

describe("flaggedAnnotations", () => {
  const anchored = { bookId: "b", position: 1, author: "me" as const, createdAt: 0, span: { part: "matn" as const, start: { line: 2, word: 1 }, end: { line: 2, word: 2 } } };
  it("names only the flagged highlights, notes and harakat, by their words or letter", () => {
    const flagged = flaggedAnnotations({
      highlights: [
        { ...anchored, id: "h1", quote: "اللفظ المركب", stale: true, color: "yellow" },
        { ...anchored, id: "h2", quote: "هو", stale: false, color: "green" },
      ],
      notes: [{ ...anchored, id: "n1", kind: "words", quote: "المفيد", stale: true, body: "x", updatedAt: 0 }],
      pageNote: null,
      harakat: [{ id: "k1", bookId: "b", position: 1, part: "matn", line: 3, word: 2, letter: 2, marks: "َ", base: "ل", stale: true, author: "me", createdAt: 0 }],
    });
    expect(flagged).toEqual([
      { kind: "highlight", id: "h1", on: "اللفظ المركب" },
      { kind: "note", id: "n1", on: "المفيد" },
      { kind: "harakat", id: "k1", on: "the ل at letter 2 of line 3, word 2" },
    ]);
  });
});

describe("createAnswerTracker", () => {
  it("answers with the text Claude wrote, not a result that repeats part of it", () => {
    const answer = createAnswerTracker();
    answer.see({ kind: "said", text: "Partly. Is it the house directly?" });
    expect(answer.answer("Partly. Is it the house directly?ly. Is it the house directly?")).toBe("Partly. Is it the house directly?");
  });

  it("drops what was written before the last tool call, as the result does", () => {
    const answer = createAnswerTracker();
    answer.see({ kind: "said", text: "Let me read the page." });
    answer.see({ kind: "tool", activity: "Reading the page…" });
    answer.see({ kind: "said", text: "Line 6 says" });
    answer.see({ kind: "said", text: "the keys follow the locks." });
    expect(answer.answer("x")).toBe("Line 6 says\n\nthe keys follow the locks.");
  });

  it("falls back to the result when no text block came", () => {
    const answer = createAnswerTracker();
    answer.see({ kind: "delta", text: "Hi" });
    expect(answer.answer("Hi")).toBe("Hi");
  });
});

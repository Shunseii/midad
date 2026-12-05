import { describe, expect, it } from "vitest";
import { activityFor, WORKING } from "./activity";

const bash = (command: string) => activityFor({ name: "Bash", input: { command } });

describe("activityFor", () => {
  it("names a midad command by its first words", () => {
    expect(bash("midad page abc 12 --words")).toBe("Reading the page…");
    expect(bash("midad lines abc 12 --line 3")).toBe("Reading the page…");
    expect(bash("midad annotations abc 12")).toBe("Reading your highlights and notes…");
    expect(bash("midad changed abc --since 3d")).toBe("Checking which pages changed…");
    expect(bash('midad note add abc 12 --line 2 --body "x"')).toBe("Adding a note…");
    expect(bash("midad harakat set abc 12 --line 1 --word 2 --letter 1 --marks fatha")).toBe("Adding harakat…");
    expect(bash("midad memory search grammar")).toBe("Recalling what it knows about you…");
    expect(bash("midad memory add --type reader --name x")).toBe("Remembering this for later…");
  });

  it("names each Bahar command", () => {
    expect(bash("midad bahar search كتاب")).toBe("Searching your Bahar dictionary…");
    expect(bash("midad bahar show e1")).toBe("Reading a word in Bahar…");
    expect(bash("midad bahar add --word نور --translation light --type ism")).toBe("Adding a word to Bahar…");
    expect(bash(`midad bahar edit e1 --add '{"tags":["x"]}'`)).toBe("Editing a word in Bahar…");
  });

  it("names each corpus tool", () => {
    expect(activityFor({ name: "mcp__corpus__corpus_edit", input: { fileId: "f" } })).toBe("Fixing the transcription…");
    expect(activityFor({ name: "mcp__corpus__corpus_scan", input: null })).toBe("Looking at the page's scan…");
    expect(activityFor({ name: "mcp__corpus__corpus_text", input: null })).toBe("Checking the corpus text…");
    expect(activityFor({ name: "mcp__corpus__corpus_history", input: null })).toBe("Checking the corpus edit history…");
    expect(activityFor({ name: "mcp__corpus__corpus_restore", input: null })).toBe("Undoing a corpus edit…");
  });

  it("finds midad behind a path, an env assignment or a cd, and stops at the first operator", () => {
    expect(bash("/tmp/x/bin/midad bahar search x")).toBe("Searching your Bahar dictionary…");
    expect(bash("MIDAD_DB=/x midad page abc 1")).toBe("Reading the page…");
    expect(bash("cd /tmp && midad bahar show e1")).toBe("Reading a word in Bahar…");
    expect(bash("midad page abc 1 | head")).toBe("Reading the page…");
    expect(bash("midad page; midad bahar add")).toBe("Reading the page…");
  });

  it("falls back to Working… for a call it can't name, never guessing", () => {
    expect(activityFor({ name: "Bash", input: null })).toBe(WORKING);
    expect(bash("ls -la")).toBe(WORKING);
    expect(bash("midad")).toBe(WORKING);
    expect(bash("midad --help")).toBe(WORKING);
    expect(bash("midad frobnicate x")).toBe(WORKING);
    expect(activityFor({ name: "Read", input: { file_path: "/x" } })).toBe(WORKING);
    expect(activityFor({ name: "mcp__corpus__corpus_unknown", input: null })).toBe(WORKING);
  });
});

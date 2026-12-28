import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { pageSource, SHORT_BOOK, SHORT_PAGES } from "../lib/fixture.mjs";
import { buttonByText } from "../lib/reader.mjs";

export const name = "Sync review";

/** Matn line `line`'s word `word` on a short-book page, replaced. */
const replaceWord = ({ source, line, word, by }) => {
  const lines = source.split("\n");
  const words = lines[line - 1].split(" ");
  const old = words[word - 1];
  words[word - 1] = by;
  lines[line - 1] = words.join(" ");
  return { text: lines.join("\n"), old };
};

// Page 3 loses the word under a highlight; page 4 changes a word away from its annotations.
const PAGE_3 = replaceWord({ source: pageSource({ position: 3, heading: null }), line: 2, word: 2, by: "مستبدلة" });
const PAGE_4 = replaceWord({ source: pageSource({ position: 4, heading: null }), line: 10, word: 1, by: "مصححة" });
const corpusText = (n) => (n === 3 ? PAGE_3.text : n === 4 ? PAGE_4.text : pageSource({ position: n, heading: null }));

const reply = (res, body) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

/** Stands in for the corpus Worker's export of the short book. */
const corpus = createServer((req, res) => {
  const url = new URL(req.url, "http://corpus");
  if (url.pathname !== `/api/books/${SHORT_BOOK}/export`) {
    res.writeHead(404);
    return res.end();
  }
  const files = Array.from({ length: SHORT_PAGES }, (_, i) => ({ file_id: `${SHORT_BOOK}-f${i + 1}`, page_number: i + 3, role: null, order_hint: i + 1, state: "done", text: corpusText(i + 1) }));
  reply(res, { success: true, book_id: SHORT_BOOK, files, files_total: files.length, next_cursor: null });
});

const shot = async (page, file) => {
  const dir = process.env.E2E_SHOTS;
  if (!dir) return;
  const { data } = await page.call("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(dir, file), Buffer.from(data, "base64"));
};

const row = (n) => `[data-review-row="${SHORT_BOOK}-f${n}"]`;
const side = (s) => `[data-sync-review] [data-side=${s}]`;
const word = ({ s, line, w }) => `${side(s)} [data-part=matn][data-line="${line}"][data-w="${w}"]`;
const editor = '[role=dialog][aria-label=Note]';
const notesOn = (position) => `window.midad["annotations.list"]({ bookId: "${SHORT_BOOK}", position: ${position} })`;

const openReview = async (page) => {
  const actions = `[data-shelf-card][data-book="${SHORT_BOOK}"] [data-book-actions]`;
  await page.go("#/", `!!document.querySelector('${actions}')`);
  await page.click(actions);
  await page.waitFor(`[...document.querySelectorAll("[role=menuitem]")].some((m) => m.textContent.includes("Sync with corpus"))`, { message: "the book's menu didn't open" });
  await page.click(`js:[...document.querySelectorAll("[role=menuitem]")].find((m) => m.textContent.includes("Sync with corpus"))`);
  await page.waitFor(`[...document.querySelectorAll("button")].some((b) => /Review changes|Continue review/.test(b.textContent))`, { timeout: 8000, message: "the sync dialog didn't offer a review" });
  await page.click(`js:[...document.querySelectorAll("button")].find((b) => /Review changes|Continue review/.test(b.textContent))`);
  await page.waitFor(`!!document.querySelector("${side("after")} article")`, { timeout: 8000, message: "the review didn't open" });
};

/** Clicks a word on screen, as a hand does. */
const clickWord = async (page, selector) => {
  await page.ev(`document.querySelector('${selector}').scrollIntoView({ block: "center" })`);
  await page.waitStill(selector);
  const r = await page.rectOf(selector);
  await page.clickAt(r.cx, r.cy);
};

const replaceNoteText = async (page, text) => {
  await page.waitFor(`document.activeElement?.closest('${editor}') != null`, { message: "the note editor didn't take focus" });
  await page.press("a", { code: "KeyA", ctrl: true, commands: ["selectAll"] });
  await page.type(text);
  await page.waitFor(`document.querySelector('${editor}')?.textContent.includes("Saved")`, { message: "the edit wasn't saved" });
};

let highlight3;
let wordNote3;
let wordNote4;
let lineNote4;

export const checks = [
  [
    "the review draws both sides as the reader's page: the removed word struck on Before, the new one marked on After, annotations on both",
    async (page) => {
      await new Promise((ready) => corpus.listen(0, "127.0.0.1", ready));
      await page.ev(`window.midad["settings.save"]({ endpoint: "http://127.0.0.1:${corpus.address().port}", key: "e2e-key" })`);
      highlight3 = await page.ev(`window.midad["highlights.add"]({ bookId: "${SHORT_BOOK}", position: 3, span: { part: "matn", start: { line: 2, word: 2 }, end: { line: 2, word: 2 } }, color: "pink" }).then((h) => h.id)`);
      wordNote3 = await page.ev(`window.midad["notes.add"]({ bookId: "${SHORT_BOOK}", position: 3, span: { part: "matn", start: { line: 4, word: 1 }, end: { line: 4, word: 2 } }, body: "A note on unchanged words." }).then((n) => n.id)`);
      wordNote4 = await page.ev(`window.midad["notes.add"]({ bookId: "${SHORT_BOOK}", position: 4, span: { part: "matn", start: { line: 1, word: 1 }, end: { line: 1, word: 2 } }, body: "Page four's word note." }).then((n) => n.id)`);
      lineNote4 = await page.ev(`window.midad["notes.add"]({ bookId: "${SHORT_BOOK}", position: 4, line: { part: "matn", line: 3 }, body: "The whole of line three." }).then((n) => n.id)`);
      await openReview(page);

      assert.deepEqual(await page.ev(`[...document.querySelectorAll("[data-review-row]")].map((r) => r.dataset.status)`), ["differs", "differs"]);
      assert.equal(await page.ev(`document.querySelector("[data-review-indicator]").textContent`), "Page 5 · 1 of 2");
      assert.equal(await page.ev(`[...document.querySelectorAll("[data-sync-review] button")].filter((b) => /Previous page|Next page/.test(b.getAttribute("aria-label") ?? "")).length`), 0, "the header still has page buttons");
      const sides = await page.ev(`({
        removed: [...document.querySelectorAll('${side("before")} [data-mark~=removed]')].map((w) => [w.textContent, w.classList.contains("mark-pink")]),
        added: [...document.querySelectorAll('${side("after")} [data-mark~=added]')].map((w) => w.textContent),
        flaggedAhead: [...document.querySelectorAll('${side("after")} [data-mark~=flagged]')].map((w) => w.textContent),
        notes: [...document.querySelectorAll('${side("before")} .note-span[data-line="4"], ${side("after")} .note-span[data-line="4"]')].length,
        hashiya: !!document.querySelector('${side("after")} [data-part=hashiya]'),
        numbers: [...document.querySelectorAll('${side("after")} [data-line-block^=matn] [data-overlay]')].filter((n) => n.textContent).length,
      })`);
      assert.deepEqual(sides.removed, [[PAGE_3.old, true]], "the removed word isn't struck with its highlight on Before");
      assert.deepEqual(sides.added, ["مستبدلة"]);
      assert.deepEqual(sides.flaggedAhead, ["مستبدلة"], "the highlight that would land on a changed word isn't outlined");
      assert.equal(sides.notes, 4, "the note isn't on both sides");
      assert.ok(sides.hashiya && sides.numbers === 16, `the After side isn't laid out as a page: ${JSON.stringify(sides)}`);
      await page.sleep(400);
      await shot(page, "sync-review.png");
    },
  ],
  [
    "the Before side is read-only: clicking its note opens nothing",
    async (page) => {
      assert.ok(await page.ev(`document.querySelector('${side("before")} article').closest("[inert]") !== null`), "the Before side isn't inert");
      await clickWord(page, word({ s: "before", line: 4, w: 1 }));
      await page.sleep(400);
      assert.equal(await page.ev(`!!document.querySelector('${editor}')`), false, "a Before note opened");
      assert.ok(await page.ev(`!!document.querySelector("[data-sync-review]")`), "the click closed the review");
    },
  ],
  [
    "a word note on the After side edits and deletes the real note before the page is overwritten",
    async (page) => {
      await clickWord(page, word({ s: "after", line: 4, w: 1 }));
      await page.waitFor(`!!document.querySelector('${editor}')`, { message: "the After note didn't open" });
      await replaceNoteText(page, "Edited in the review.");
      await page.sleep(300);
      await shot(page, "sync-review-note.png");
      const saved = await page.ev(`${notesOn(3)}.then((a) => a.notes.find((n) => n.id === "${wordNote3}")?.body)`);
      assert.equal(saved, "Edited in the review.");
      await page.press("Escape");
      await page.waitFor(`!document.querySelector('${editor}')`, { message: "Esc didn't close the note" });
      assert.ok(await page.ev(`!!document.querySelector("[data-sync-review]")`), "Esc on the note closed the review");

      await clickWord(page, word({ s: "after", line: 4, w: 1 }));
      await page.waitFor(`!!document.querySelector('${editor} [aria-label="Delete note"]')`, { message: "the note didn't open again" });
      await page.click(`${editor} [aria-label="Delete note"]`);
      await page.waitFor(`document.querySelectorAll('${side("before")} .note-span[data-line="4"], ${side("after")} .note-span[data-line="4"]').length === 0`, { message: "the deleted note stayed on a side" });
      assert.equal(await page.ev(`${notesOn(3)}.then((a) => a.notes.some((n) => n.id === "${wordNote3}"))`), false, "the note wasn't deleted");
    },
  ],
  [
    "a line note on the After side opens from its number and edits; no new line note before overwriting",
    async (page) => {
      await page.click(row(4));
      await page.waitFor(`document.querySelector("[data-review-indicator]").textContent === "Page 6 · 2 of 2" && !!document.querySelector('${side("after")} [data-line-chip="3"]')`, { message: "choosing the page in the list didn't show it" });
      assert.equal(await page.ev(`document.querySelector('${side("after")} [data-line-chip="3"]').getAttribute("aria-label")`), "Line 3 note");
      assert.equal(await page.ev(`document.querySelectorAll('${side("after")} [aria-label^="Add a note to line"]').length`), 0, "a new line note is offered before overwriting");
      const chip = `${side("after")} [data-line-chip="3"]`;
      await page.ev(`document.querySelector('${chip}').scrollIntoView({ block: "center" })`);
      await page.waitStill(chip);
      assert.equal(
        await page.ev(`(() => { const h = document.querySelector('${side("after")} [data-side-heading]').getBoundingClientRect(); const box = document.querySelector('${side("after")}').parentElement.getBoundingClientRect(); return h.top >= box.top - 1 && h.bottom <= box.bottom; })()`),
        true,
        "the After heading scrolled out of view with the page",
      );
      await page.click(chip);
      await page.waitFor(`document.querySelector('${editor}')?.textContent.includes("line 3")`, { message: "the line note didn't open" });
      await replaceNoteText(page, "Line three, edited.");
      await page.sleep(300);
      await shot(page, "sync-review-line-note.png");
      assert.equal(await page.ev(`${notesOn(4)}.then((a) => a.notes.find((n) => n.id === "${lineNote4}")?.body)`), "Line three, edited.");
      await page.press("Escape");
      await page.waitFor(`!document.querySelector('${editor}')`, { message: "Esc didn't close the line note" });
    },
  ],
  [
    "Fix with AI before overwriting overwrites the page, then opens the Ask AI chat",
    async (page) => {
      // Row 4 was clicked earlier, so focus given back to it without Tab is dropped a frame later (pointer-focus.ts).
      await page.press("Tab");
      await page.ev(`document.querySelector('${row(4)}').focus()`);
      await page.press("ArrowUp");
      await page.waitFor(`document.querySelector("[data-review-indicator]").textContent === "Page 5 · 1 of 2"`, { message: "↑ in the list didn't go to the first page" }).catch(async (e) => {
        throw new Error(`${e.message}: ${await page.ev(`document.activeElement?.outerHTML.slice(0, 200) + " | " + document.querySelector("[data-review-indicator]").textContent`)}`);
      });
      await page.click(buttonByText("Fix with AI"));
      await page.waitFor(`location.hash.startsWith("#/read/${SHORT_BOOK}?p=3")`, { timeout: 8000, message: "didn't open the page" });
      await page.waitFor(`document.body.textContent.includes("A sync just overwrote this page")`, { timeout: 8000, message: "Ask AI didn't get the question" });
      const question = await page.ev(`[...document.querySelectorAll("p, div")].map((e) => e.textContent).find((t) => t.startsWith("A sync just overwrote this page"))`);
      assert.ok(question.includes(`highlight ${highlight3}, which was on ${PAGE_3.old}`), `the question doesn't name the flagged highlight: ${question}`);
      await page.waitFor(`document.body.textContent.includes("word0")`, { timeout: 8000, message: "no answer streamed" });
      assert.equal(await page.ev(`history.state?.usr?.ask ?? null`), null, "the question stayed in the history entry");
      await shot(page, "sync-fix-ask.png");
    },
  ],
  [
    "back in the review, the fixed page is overwritten and flagged; overwriting the other lets a line note be added, and resolving both finishes",
    async (page) => {
      await openReview(page);
      await page.waitFor(`document.querySelector('${row(3)}')?.dataset.status === "flagged"`, { message: "the fixed page isn't flagged" });
      assert.match(await page.ev(`document.querySelector('${row(3)}').textContent`), /1 flagged/);
      assert.ok(await page.ev(`[...document.querySelectorAll('${side("after")} [data-w]')].some((w) => w.textContent.includes("مستبدلة"))`), "the page wasn't overwritten");
      await page.click(buttonByText("Mark as resolved"));
      await page.waitFor(`document.querySelector('${row(3)}').dataset.status === "resolved"`, { message: "the page didn't resolve" });
      await page.click(buttonByText("Next page"));
      await page.waitFor(`document.querySelector("[data-review-indicator]").textContent === "Page 6 · 2 of 2"`, { message: "Next page didn't move on" });
      await page.click(buttonByText("Overwrite page"));
      await page.waitFor(`document.querySelector('${row(4)}').dataset.status === "clean"`, { timeout: 8000, message: "the overwritten page isn't clean" });
      assert.ok(await page.ev(`!!document.querySelector('${side("after")} [aria-label="Add a note to line 5"]')`), "no line note can be added after overwriting");
      assert.equal(await page.ev(`${notesOn(4)}.then((a) => a.notes.find((n) => n.id === "${wordNote4}")?.stale)`), false, "the untouched note was flagged");
      // As in the reader, the "+" shows once the pointer is on the line.
      const w = await page.rectOf(word({ s: "after", line: 5, w: 1 }));
      await page.move(w.cx, w.cy);
      await page.sleep(250);
      await page.click(`${side("after")} [aria-label="Add a note to line 5"]`);
      await page.waitFor(`document.activeElement?.closest('${editor}') != null`, { message: "the new line note didn't open" }).catch(async (e) => {
        throw new Error(`${e.message}: ${await page.ev(`[!!document.querySelector('${editor}'), document.activeElement?.outerHTML.slice(0, 150), document.querySelector('${side("after")} [aria-label="Add a note to line 5"]')?.getBoundingClientRect().toJSON()]`).then(JSON.stringify)}`);
      });
      await page.type("Added after the sync.");
      await page.waitFor(`${notesOn(4)}.then((a) => a.notes.some((n) => n.kind === "line" && n.span.start.line === 5 && n.body === "Added after the sync."))`, { message: "the new line note wasn't saved" });
      await page.press("Escape");
      await page.waitFor(`document.querySelector('${side("after")} [data-line-chip="5"]')?.getAttribute("aria-label") === "Line 5 note"`, { message: "the new line note isn't by its number" });
      await page.click(buttonByText("Mark as resolved"));
      await page.waitFor(`document.querySelector("[data-review-progress]").textContent === "2 of 2 resolved"`, { message: "not everything resolved" });
      await page.sleep(400);
      await shot(page, "sync-review-done.png");
      await page.click(buttonByText("Done"));
      await page.waitFor(`!document.querySelector("[data-sync-review]")`, { message: "Done didn't close the review" });
      corpus.close();
    },
  ],
];

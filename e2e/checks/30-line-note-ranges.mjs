import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { LONG_BOOK } from "../lib/fixture.mjs";
import { openReader } from "../lib/reader.mjs";

export const name = "Line note ranges";

// Page 90 has a word note on line 5 (seeded), so the word-note mark's slot can be checked against the lanes.
const PAGE = 90;
const SHIFT = 8;
const chip = (line) => `[data-line-chip="${line}"]`;
const lineWord = (line, w) => `[data-part=matn][data-line="${line}"][data-w="${w}"]`;
const editor = "[role=dialog][aria-label=Note]";

/** Saves a screenshot when RANGE_SHOTS names a folder, to compare with the design by eye. */
const shot = async (page, label) => {
  const dir = process.env.RANGE_SHOTS;
  if (!dir) return;
  const { data } = await page.call("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(dir, `${label}.png`), Buffer.from(data, "base64"));
};

const pointAtChip = async (page, line) => {
  const w = await page.rectOf(lineWord(line, 1));
  await page.move(w.cx, w.cy);
  await page.sleep(200);
  const r = await page.rectOf(chip(line));
  await page.move(r.cx, r.cy);
  await page.sleep(150);
  return r;
};

/** Presses a line's "+", drags down to another line's number, and lets go. */
const dragLines = async (page, { from, to, check }) => {
  const start = await pointAtChip(page, from);
  const end = await page.rectOf(`[data-line-block="matn-${to}"]`);
  await page.mouse("mousePressed", start.cx, start.cy, { clickCount: 1, buttons: 1 });
  const steps = 8;
  for (let i = 1; i <= steps; i++) {
    await page.mouse("mouseMoved", start.cx, start.cy + ((end.y + 6 - start.cy) * i) / steps, { buttons: 1 });
    await page.sleep(30);
  }
  await page.sleep(250);
  await check?.();
  await page.mouse("mouseReleased", start.cx, end.y + 6, { clickCount: 1 });
};

/** Writes the open note editor's text and closes it once it has saved. */
const writeNote = async (page, text) => {
  await page.waitFor(`document.activeElement?.matches("${editor} textarea")`, { message: "the note editor didn't open focused" });
  await page.type(text);
  await page.waitFor(`document.querySelector("${editor}")?.textContent.includes("Saved")`, { message: "the note didn't save" });
  await page.press("Escape");
  await page.waitFor(`!document.querySelector("${editor}")`, { message: "Esc didn't close the editor" });
};

const editorHeading = (page) => page.ev(`document.querySelector("${editor}")?.textContent ?? ""`);

const bracketOf = (page, label) =>
  page.ev(`(() => { const b = document.querySelector('[data-range-bracket][aria-label="${label} note"]'); if (!b) return null; const r = b.getBoundingClientRect(); return { id: b.dataset.rangeBracket, lane: b.dataset.lane, x: r.x, cx: r.x + r.width / 2, cy: r.y + r.height / 2, top: r.top, bottom: r.bottom, width: r.width }; })()`);

const away = async (page) => {
  const r = await page.rectOf("[data-page-area]");
  await page.move(r.x + r.width - 20, r.y + 20);
  await page.sleep(300);
};

/** What's on top at a point: the bracket, rail, chip or word under it, by its data attribute. */
const hitAt = (page, x, y) =>
  page.ev(`(() => { const el = document.elementFromPoint(${x}, ${y}); const m = el?.closest("[data-range-bracket], [data-range-merged], [data-range-count], [data-range-rail], [data-line-chip], [data-note-ids], [data-w]"); if (!m) return null; for (const a of ["rangeBracket", "rangeMerged", "rangeCount", "rangeRail", "lineChip", "noteIds", "w"]) if (a in m.dataset) return a; return null; })()`);

export const checks = [
  [
    "dragging from a line's + over other lines picks them and opens a note on the range",
    async (page) => {
      // Word notes marked in the margin too, to check their mark's slot against the lanes.
      await page.ev(`localStorage.setItem("midad.reader.noteIcons", JSON.stringify("both")); location.reload()`);
      await page.sleep(1500);
      await openReader(page, { bookId: LONG_BOOK, position: PAGE });
      await page.ev(`document.querySelector('${lineWord(4, 1)}').scrollIntoView({ block: "center" })`);
      await page.waitStill(lineWord(4, 1));
      await dragLines(page, {
        from: 3,
        to: 5,
        check: async () => {
          assert.equal(await page.ev(`document.querySelector("[data-range-label]")?.textContent`), "Lines 3–5", "the drag's label doesn't follow it");
          assert.deepEqual(await page.ev(`[3, 4, 5, 6].map((l) => document.querySelector('[data-line-block="matn-' + l + '"] [data-line-picked]') !== null)`), [true, true, true, false], "the picked lines' chips don't tint");
          assert.ok(await page.ev(`!!document.querySelector('[data-range-draft="picking"]')`), "no bracket while picking");
          assert.equal(await page.ev(`window.getSelection().isCollapsed`), true, "the drag selected text");
          await shot(page, "1-dragging");
        },
      });
      await page.waitFor(`!!document.querySelector("${editor}")`, { message: "letting go didn't open the note editor" });
      assert.match(await editorHeading(page), /New note · lines 3–5/, "the editor isn't for lines 3–5");
      assert.ok(await page.ev(`!!document.querySelector('[data-range-draft="writing"]')`), "the range isn't drawn while its note is written");
      await shot(page, "2-editor-open");
      await writeNote(page, "One argument across three lines.");
      const bracket = await bracketOf(page, "Lines 3–5");
      assert.ok(bracket, "no bracket for the saved range");
      assert.equal(await page.ev(`document.querySelector('${chip(3)}').getAttribute("aria-label")`), "Lines 3–5 note", "the first line's chip doesn't show the range's icon");
      assert.equal(await page.ev(`document.querySelectorAll('[data-line-block="matn-4"] [data-w].note-span, [data-line-block="matn-4"] [data-note-corner]').length`), 0, "the range is drawn on its words");
      const [first, last] = [await page.rectOf(chip(3)), await page.rectOf(chip(5))];
      assert.ok(bracket.top <= first.cy && bracket.bottom >= last.cy, "the bracket doesn't run from the first line's number to the last");
      await away(page);
      await shot(page, "3-on-page");
    },
  ],
  [
    "a click on the + without a drag still starts a one-line note",
    async (page) => {
      await pointAtChip(page, 7);
      await page.click(chip(7));
      await page.waitFor(`!!document.querySelector("${editor}")`, { message: "the + didn't open the note editor" });
      const heading = await editorHeading(page);
      assert.match(heading, /New note · line 7(?![0-9–])/, `the click opened something other than a line 7 note: ${heading}`);
      await writeNote(page, "Only this line.");
      assert.equal(await page.ev(`document.querySelector('${chip(7)}').getAttribute("aria-label")`), "Line 7 note");
      assert.equal(await page.ev(`document.querySelectorAll("[data-range-bracket]").length`), 1, "a one-line note drew a bracket");
    },
  ],
  [
    "pointing at the bracket washes only its lines and peeks the note above them",
    async (page) => {
      const bracket = await bracketOf(page, "Lines 3–5");
      await page.move(bracket.cx, bracket.cy);
      await page.waitFor(`document.querySelector('[data-range-wash="${bracket.id}"]')?.hasAttribute("data-shown")`, { message: "the range didn't wash" });
      await page.waitFor(`!!document.querySelector("[data-note-peek]")`, { message: "the bracket didn't peek its note", timeout: 3000 });
      assert.match(await page.ev(`document.querySelector("[data-note-peek]").textContent`), /Lines 3–5 · /, "the peek doesn't say which lines");
      await page.sleep(300);
      await shot(page, "4-peek");
      const peek = await page.rectOf("[data-note-peek]");
      const firstLine = await page.rectOf('[data-line-block="matn-3"]');
      assert.ok(peek.y + peek.height <= firstLine.y + 2, `the peek covers the range instead of opening above it (peek ${JSON.stringify(peek)}, line 3 at ${firstLine.y})`);
      assert.ok(await page.ev(`!document.querySelector('[data-line-block="matn-7"]').hasAttribute("data-line-washed")`), "another note's line washed");
      await away(page);
      await page.waitFor(`!document.querySelector('[data-range-wash="${bracket.id}"]')?.hasAttribute("data-shown") && !document.querySelector("[data-note-peek]")`, { message: "the wash or peek stayed after the pointer left" });
    },
  ],
  [
    "shift-clicking another line's + turns a one-line pick into a range",
    async (page) => {
      await page.ev(`document.querySelector('${lineWord(11, 1)}').scrollIntoView({ block: "center" })`);
      await page.waitStill(lineWord(11, 1));
      await pointAtChip(page, 10);
      await page.click(chip(10));
      await page.waitFor(`!!document.querySelector("${editor}")`, { message: "the + didn't open the note editor" });
      const w = await page.rectOf(lineWord(12, 1));
      await page.mouse("mouseMoved", w.cx, w.cy, { button: "none", modifiers: SHIFT });
      await page.sleep(150);
      const r = await page.rectOf(chip(12));
      await page.mouse("mouseMoved", r.cx, r.cy, { button: "none", modifiers: SHIFT });
      await page.waitFor(`!!document.querySelector('[data-range-draft="preview"]')`, { message: "shift-hovering didn't preview the range" });
      await shot(page, "5-shift-preview");
      await page.mouse("mousePressed", r.cx, r.cy, { clickCount: 1, buttons: 1, modifiers: SHIFT });
      await page.sleep(80);
      await page.mouse("mouseReleased", r.cx, r.cy, { clickCount: 1, modifiers: SHIFT });
      await page.waitFor(`document.querySelector("${editor}")?.textContent.includes("lines 10–12")`, { message: "shift-click didn't extend the pick to lines 10–12" });
      await writeNote(page, "The second argument.");
      assert.ok(await bracketOf(page, "Lines 10–12"), "no bracket for lines 10–12");
      assert.equal(await page.ev(`document.querySelector('${chip(10)}').getAttribute("aria-label")`), "Lines 10–12 note");
    },
  ],
  [
    "two overlapping ranges take two lanes, the shorter inside, and their icons leave the chips",
    async (page) => {
      await page.ev(`document.querySelector('${lineWord(4, 1)}').scrollIntoView({ block: "center" })`);
      await page.waitStill(lineWord(4, 1));
      const markBefore = await page.rectOf(`js:[...document.querySelectorAll("[data-note-ids][aria-label=Note]")].find((b) => b.offsetParent)`);
      await dragLines(page, { from: 4, to: 5 });
      await writeNote(page, "The signs.");
      const [outer, inner] = [await bracketOf(page, "Lines 3–5"), await bracketOf(page, "Lines 4–5")];
      assert.equal(outer.lane, "2", "the longer range isn't in the outer lane");
      assert.equal(inner.lane, "1", "the shorter range isn't beside the numbers");
      assert.ok(outer.x < inner.x, "the outer lane isn't further from the text");
      assert.equal(await page.ev(`document.querySelector('${chip(3)}').getAttribute("aria-label")`), "Add a note to line 3", "an overlapping range kept its icon in a chip");
      assert.equal(await page.ev(`document.querySelector('${chip(4)}').getAttribute("aria-label")`), "Add a note to line 4");
      const markAfter = await page.rectOf(`js:[...document.querySelectorAll("[data-note-ids][aria-label=Note]")].find((b) => b.offsetParent)`);
      assert.ok(markAfter.x + markAfter.width <= outer.x, "the word-note mark overlaps the outer lane");
      assert.ok(markAfter.x < markBefore.x - 30, "the word-note mark didn't move out for the outer lane");
      // Nothing in the margin covers anything else.
      for (const b of [outer, inner]) assert.equal(await hitAt(page, b.cx, b.cy), "rangeBracket", "a bracket's middle is covered");
      for (const line of [3, 4, 5]) {
        await pointAtChip(page, line);
        const r = await page.rectOf(chip(line));
        assert.equal(await hitAt(page, r.cx, r.cy), "lineChip", `line ${line}'s chip is covered`);
      }
      assert.equal(await hitAt(page, markAfter.cx, markAfter.cy), "noteIds", `the word-note mark is covered by ${await page.ev(`document.elementFromPoint(${markAfter.cx}, ${markAfter.cy})?.outerHTML.slice(0, 200)`)} at ${JSON.stringify(markAfter)}`);
      const w = await page.rectOf(lineWord(4, 1));
      assert.equal(await hitAt(page, w.cx, w.cy), "w", "a word is covered");
      await page.move(inner.cx, inner.cy);
      await page.waitFor(`document.querySelector('[data-range-wash="${inner.id}"]')?.hasAttribute("data-shown") && !document.querySelector('[data-range-wash="${outer.id}"]').hasAttribute("data-shown")`, { message: "hovering the inner bracket didn't wash only its lines" });
      await page.waitFor(`getComputedStyle(document.querySelector('[data-range-bracket="${outer.id}"]')).opacity === "0.35"`, { message: "the other bracket didn't fade" });
      await page.sleep(300);
      await shot(page, "6-two-lanes-hover");
      await away(page);
    },
  ],
  [
    "a third overlapping range merges the cluster into one rail with a count that lists them",
    async (page) => {
      await dragLines(page, { from: 3, to: 4 });
      await writeNote(page, "The three kinds.");
      await page.waitFor(`!!document.querySelector("[data-range-merged]")`, { message: "the cluster didn't merge" });
      assert.equal(await page.ev(`document.querySelectorAll("[data-range-bracket]").length`), 1, "the merged ranges still draw brackets (only lines 10–12 should)");
      assert.equal(await page.ev(`document.querySelector("[data-range-count]:not(.hidden)")?.textContent ?? [...document.querySelectorAll("[data-range-count]")].find((b) => b.offsetParent)?.textContent`), "3");
      await away(page);
      await shot(page, "7-merged");
      const badge = await page.rectOf(`js:[...document.querySelectorAll("[data-range-count]")].find((b) => b.offsetParent)`);
      assert.equal(await hitAt(page, badge.cx, badge.cy), "rangeCount", "the count badge is covered");
      await page.move(badge.cx, badge.cy);
      await page.waitFor(`document.querySelectorAll("[role=list] [role=listitem]").length === 3`, { message: "the count didn't list the three ranges", timeout: 3000 });
      const labels = await page.ev(`[...document.querySelectorAll("[role=list] [data-note-lines]")].map((l) => l.textContent.split(" · ")[0])`);
      assert.deepEqual(labels, ["Lines 3–5", "Lines 3–4", "Lines 4–5"], "the list isn't first line first, longer first");
      const row = await page.rectOf(`js:document.querySelectorAll("[role=list] [role=listitem]")[2]`);
      await page.move(row.cx, row.cy);
      const id = await page.ev(`document.querySelector("[data-range-merged]").dataset.rangeMerged.split(" ")[2]`);
      await page.waitFor(`document.querySelector('[data-range-wash="${id}"]')?.hasAttribute("data-shown") && document.querySelectorAll("[data-range-wash][data-shown]").length === 1`, { message: "hovering a row didn't wash only its range" });
      await shot(page, "8-merged-list");
      await away(page);
    },
  ],
  [
    "the panel lists the page note, then line and range notes by first line, then word notes",
    async (page) => {
      await page.click('[aria-label^="Show highlights and notes"]');
      await page.waitFor(`!!document.querySelector('[aria-label="Close panel"]')`, { message: "the panel didn't open" });
      const tab = `js:[...document.querySelectorAll("[role=tab]")].find((t) => t.textContent.trim() === "Notes")`;
      await page.waitStill(tab);
      await page.click(tab);
      await page.waitFor(`[...document.querySelectorAll("[role=button]")].some((c) => c.textContent.includes("Lines 10–12"))`, { message: "no range cards" });
      const labels = await page.ev(`[...document.querySelectorAll("[role=button]")].map((c) => (c.textContent.match(/^(?:Claude)?(Lines? [0-9–]+) · /) ?? [])[1]).filter(Boolean)`);
      assert.deepEqual(labels, ["Lines 3–5", "Lines 3–4", "Lines 4–5", "Line 7", "Lines 10–12", "Line 5"], "the panel's order is off");
      await shot(page, "9-panel");
      await page.click('[aria-label="Close panel"]');
    },
  ],
  [
    "on a narrow page the ranges are one soft rail behind the numbers, with a count",
    async (page) => {
      await page.viewport(700, 820);
      await page.sleep(600);
      await page.ev(`document.querySelector('${lineWord(4, 1)}').scrollIntoView({ block: "center" })`);
      await page.waitStill(lineWord(4, 1));
      assert.equal(await page.ev(`[...document.querySelectorAll("[data-range-bracket], [data-range-merged]")].filter((b) => b.offsetParent).length`), 0, "brackets show on a narrow page");
      const rail = await page.rectOf(`js:[...document.querySelectorAll("[data-range-rail]")].find((r) => r.offsetParent && r.dataset.rangeRail.split(" ").length === 3)`);
      const number = await page.rectOf(chip(4));
      assert.ok(rail.x <= number.x && rail.x + rail.width >= number.x + number.width - 1, "the rail isn't behind the numbers");
      assert.equal(await page.ev(`[...document.querySelectorAll("[data-range-count]")].find((b) => b.offsetParent)?.textContent`), "3", "no count on the narrow rail");
      await away(page);
      await shot(page, "10-narrow");
      // Below the first row of a line, where no number covers it, the rail peeks.
      const wrapped = await page.rectOf('[data-line-block="matn-4"]');
      const below = { x: rail.cx, y: wrapped.y + wrapped.height - 6 };
      assert.equal(await hitAt(page, below.x, below.y), "rangeRail", "the rail can't be pointed at below the numbers");
      for (const line of [2, 3, 4, 5, 6]) {
        const r = await page.rectOf(chip(line));
        assert.equal(await hitAt(page, r.cx, r.cy), "lineChip", `line ${line}'s number is covered on a narrow page`);
      }
      await page.move(below.x, below.y);
      await page.waitFor(`document.querySelectorAll("[role=list] [role=listitem]").length === 3`, { message: "the narrow rail didn't list its ranges", timeout: 3000 });
      await shot(page, "11-narrow-list");
      await away(page);
      await page.viewport(1280, 820);
      await page.sleep(400);
    },
  ],
  [
    "clicking a bracket opens its note, and deleting it can be undone as a range",
    async (page) => {
      await page.ev(`document.querySelector('${lineWord(11, 1)}').scrollIntoView({ block: "center" })`);
      await page.waitStill(lineWord(11, 1));
      const bracket = await bracketOf(page, "Lines 10–12");
      await page.click(`[data-range-bracket="${bracket.id}"]`);
      await page.waitFor(`document.querySelector("${editor}")?.textContent.includes("lines 10–12")`, { message: "clicking the bracket didn't open its note" });
      await page.click(`${editor} [aria-label="Delete note"]`);
      await page.waitFor(`!document.querySelector('[data-range-bracket="${bracket.id}"]')`, { message: "the range note wasn't deleted" });
      await page.press("z", { code: "KeyZ", ctrl: true });
      await page.waitFor(`!!document.querySelector('[data-range-bracket][aria-label="Lines 10–12 note"]')`, { message: "undo didn't bring the range note back as a range" });
    },
  ],
];

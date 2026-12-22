import assert from "node:assert/strict";
import { GLOSS_PAGE, LONG_BOOK } from "../lib/fixture.mjs";
import { openReader } from "../lib/reader.mjs";

export const name = "Gloss hover";

const LINE_WORDS = `[data-part=matn][data-line="2"][data-w]`;
/** The gloss over "ذلك الكتاب لا ريب ۛ فيه": the pause mark ۛ after a space is what reshapes. */
const GLOSSED_LABEL = '[data-gloss-label="matn:2:11-16"]';

/** Every word of the glossed line: its box, and whether the gloss tint is painted on it. */
const lineWords = (page) =>
  page.ev(`[...document.querySelectorAll('${LINE_WORDS}')].map((el) => {
    const r = el.getBoundingClientRect();
    const band = getComputedStyle(el, "::after");
    return { word: Number(el.dataset.w), x: Math.round(r.x), y: Math.round(r.y), tinted: band.content !== "none" && Number(band.opacity) > 0.9 };
  })`);

const rowsOf = (words) => [...new Set(words.map((w) => w.y))];

export const checks = [
  [
    "hovering a gloss over a wrapped line tints its words where they sit, moving none",
    async (page) => {
      await page.ev(`localStorage.setItem("midad.reader.pageWidth", '"wide"'); location.reload()`);
      await page.waitFor(`document.readyState === "complete" && !!document.querySelector("#root")?.children.length`, { timeout: 8000 });
      await openReader(page, { bookId: LONG_BOOK, position: GLOSS_PAGE });
      await page.waitFor(`!!document.querySelector('${GLOSSED_LABEL}')`, { message: "the gloss label didn't show" });
      const [from, to] = (await page.ev(`document.querySelector('${GLOSSED_LABEL}').dataset.glossWords`)).split("-").map(Number);
      const glossed = (words) => words.filter((w) => w.word >= from && w.word <= to);
      // The tightest wrap: the widest page that puts only the gloss's last word on the next row, so any change in width shows.
      const wrapsAt = async (width) => {
        await page.viewport(width, 820);
        await page.sleep(60);
        const words = glossed(await lineWords(page));
        const last = words.at(-1);
        return words.slice(0, -1).every((w) => w.y < last.y && w.y === words[0].y);
      };
      let width = 1200;
      while (width > 900 && !(await wrapsAt(width))) width -= 10;
      for (let wider = width + 9; wider > width; wider -= 1) {
        if (await wrapsAt(wider)) {
          width = wider;
          break;
        }
      }
      assert.ok(await wrapsAt(width), "no page width wraps the gloss before its last word");
      await page.sleep(300);
      const before = await lineWords(page);
      assert.ok(before.every((w) => !w.tinted), "words are tinted before hover");

      const label = await page.rectOf(GLOSSED_LABEL);
      await page.move(label.cx, label.cy);
      await page.waitFor(`!!document.querySelector('${LINE_WORDS}.gloss-tint')`, { message: "hovering the gloss didn't tint its words" });
      await page.sleep(400);
      const after = await lineWords(page);

      const moved = after
        .map((w, i) => ({ ...w, from: before[i] }))
        .filter((w) => w.x !== w.from.x || w.y !== w.from.y)
        .map((w) => `word ${w.word} (${w.from.x},${w.from.y}) -> (${w.x},${w.y})`);
      assert.deepEqual(moved, [], "words moved when the gloss was hovered");
      assert.ok(glossed(after).every((w) => w.tinted), "not every glossed word is tinted");
      assert.ok(after.filter((w) => w.tinted).every((w) => w.word >= from && w.word <= to), "words outside the gloss are tinted");
      assert.deepEqual(rowsOf(glossed(after).filter((w) => w.tinted)), rowsOf(glossed(before)), "the tint doesn't cover the gloss's words on every row");

      await page.move(label.x - 200, label.y - 200);
      await page.viewport(1280, 820);
    },
  ],
];

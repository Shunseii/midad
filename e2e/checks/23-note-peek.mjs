import assert from "node:assert/strict";
import { LONG_BOOK } from "../lib/fixture.mjs";
import { openReader } from "../lib/reader.mjs";

export const name = "Note peek";

const PEEK = "[data-slot=popover-content] [data-note-peek]";
const ARROW = "[data-slot=popover-arrow]";
const WORD = `[data-part=matn][data-line="3"][data-w="2"]`;

const arrowLook = (page) =>
  page.ev(`(() => {
    const arrow = document.querySelector("${ARROW}");
    const edge = getComputedStyle(arrow.querySelector("path")).stroke;
    const shadows = getComputedStyle(document.querySelector("${PEEK}")).boxShadow.split(/,(?![^(]*\\))/).map((s) => s.trim());
    const r = arrow.getBoundingClientRect();
    // Just inside the arrow's base, where it overlaps the ring.
    const y = arrow.dataset.side === "top" ? r.top + 1.5 : r.bottom - 1.5;
    const onTop = arrow.contains(document.elementFromPoint(r.left + r.width / 2, y));
    return { edge, shadows, onTop };
  })()`);

/** Picks the note peek delay in Settings, as the reader would. */
const chooseDelay = async (page, label) => {
  await page.go("#/settings", `!!document.querySelector('[aria-label="Note peek delay"]')`);
  const option = `[...document.querySelectorAll('[aria-label="Note peek delay"] [role=tab]')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
  await page.ev(`${option}.scrollIntoView({ block: "center" })`);
  await page.sleep(200);
  await page.click(`js:${option}`);
  await page.waitFor(`localStorage.getItem("midad.reader.notePeekDelay") === ${JSON.stringify(JSON.stringify(label.toLowerCase()))}`, { message: `Settings didn't save ${label}` });
};

export const checks = [
  [
    "a hovered peek's ring runs round its arrow, which sits in front; unhovered the arrow has no ring",
    async (page) => {
      await page.ev(`window.midad["notes.add"](${JSON.stringify({ bookId: LONG_BOOK, position: 40, span: { part: "matn", start: { line: 3, word: 2 }, end: { line: 3, word: 3 } }, body: "ملاحظة" })})`);
      await openReader(page, { bookId: LONG_BOOK, position: 40 });
      await page.ev(`document.querySelector('${WORD}').scrollIntoView({ block: "start" })`);
      await page.sleep(300);
      const word = await page.rectOf(WORD);
      await page.move(word.cx, word.cy);
      await page.waitFor(`!!document.querySelector("${PEEK}")`, { message: "hovering the noted words didn't show the peek" });
      await page.sleep(500);

      const plain = await arrowLook(page);
      assert.equal(plain.edge, "rgba(0, 0, 0, 0)", "the arrow has a coloured edge before the peek is hovered");

      const peek = await page.rectOf(PEEK);
      await page.move(peek.cx, peek.cy);
      await page.sleep(300);
      const hovered = await arrowLook(page);
      // The ring is the shadow that hovering added.
      const ring = hovered.shadows.find((s) => !plain.shadows.includes(s))?.match(/^rgba?\([^)]*\)/)?.[0];
      assert.ok(ring, `hovering the peek didn't ring it: ${hovered.shadows.join(", ")}`);
      assert.equal(hovered.edge, ring, "the arrow's edge isn't the peek's ring colour");
      assert.ok(hovered.onTop, "the arrow is behind the peek");
    },
  ],
  [
    "a noted word waits before showing its peek, as long as Settings says, and passing over it shows nothing",
    async (page) => {
      await chooseDelay(page, "Long");
      await openReader(page, { bookId: LONG_BOOK, position: 40 });
      await page.ev(`document.querySelector('${WORD}').scrollIntoView({ block: "start" })`);
      await page.sleep(300);
      const word = await page.rectOf(WORD);
      const peekShown = () => page.ev(`!!document.querySelector("${PEEK}")`);

      await page.move(word.cx, word.cy);
      await page.sleep(250);
      await page.move(word.cx, word.cy - 200);
      await page.sleep(900);
      assert.equal(await peekShown(), false, "passing over the noted word showed its peek");

      await page.move(word.cx, word.cy);
      await page.sleep(350);
      assert.equal(await peekShown(), false, "the peek showed before the long wait was up");
      await page.waitFor(`!!document.querySelector("${PEEK}")`, { timeout: 1500, message: "the peek never showed after the wait" });

      await page.move(word.cx, word.cy - 200);
      await page.waitFor(`!document.querySelector("${PEEK}")`, { message: "the peek didn't close" });
      await chooseDelay(page, "None");
      await openReader(page, { bookId: LONG_BOOK, position: 40 });
      await page.ev(`document.querySelector('${WORD}').scrollIntoView({ block: "start" })`);
      await page.sleep(300);
      const again = await page.rectOf(WORD);
      await page.move(again.cx, again.cy);
      await page.sleep(120);
      assert.equal(await peekShown(), true, "with no wait the peek didn't show at once");
      await chooseDelay(page, "Short");
    },
  ],
];

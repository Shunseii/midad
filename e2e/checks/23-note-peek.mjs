import assert from "node:assert/strict";
import { LONG_BOOK } from "../lib/fixture.mjs";
import { openReader } from "../lib/reader.mjs";

export const name = "Note peek";

const PEEK = "[data-slot=popover-content] [data-note-peek]";
const ARROW = "[data-slot=popover-arrow]";
const WORD = `[data-part=matn][data-line="3"][data-w="2"]`;
const LINED = `[data-part=matn][data-line="4"][data-w="1"]`;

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
const choose = async (page, { setting, label, key, value }) => {
  await page.go("#/settings", `!!document.querySelector('[aria-label="${setting}"]')`);
  const option = `[...document.querySelectorAll('[aria-label="${setting}"] [role=tab]')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
  await page.ev(`${option}.scrollIntoView({ block: "center" })`);
  await page.sleep(200);
  await page.click(`js:${option}`);
  await page.waitFor(`localStorage.getItem("midad.reader.${key}") === ${JSON.stringify(JSON.stringify(value))}`, { message: `Settings didn't save ${label}` });
};

const chooseDelay = (page, label) => choose(page, { setting: "Note peek delay", label, key: "notePeekDelay", value: label.toLowerCase() });

export const checks = [
  [
    "a hovered peek's ring runs round its arrow, which sits in front; unhovered the arrow has no ring",
    async (page) => {
      await page.ev(`window.midad["notes.add"](${JSON.stringify({ bookId: LONG_BOOK, position: 40, span: { part: "matn", start: { line: 3, word: 2 }, end: { line: 3, word: 3 } }, body: "ملاحظة" })})`);
      await page.ev(`window.midad["notes.add"](${JSON.stringify({ bookId: LONG_BOOK, position: 40, span: { part: "matn", start: { line: 4, word: 1 }, end: { line: 4, word: 1 } }, body: "سطر أول\nسطر ثان" })}).then(() => "ok", (e) => String(e))`).then((r) => assert.equal(r, "ok", "couldn't add the two-line note"));
      assert.ok(await page.ev(`window.midad["annotations.list"]({ bookId: ${JSON.stringify(LONG_BOOK)}, position: 40 }).then((a) => a.notes.some((n) => n.body.includes("\\n")))`), "the two-line note isn't saved with its line break");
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
    "a noted word waits before showing its peek, as long as Settings says, passing over it shows nothing, and leaving closes it at once",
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

      await page.sleep(400);
      // The wait is only for opening: leaving closes the peek promptly, even with the long wait set.
      const leftAt = Date.now();
      await page.move(word.cx, word.cy - 200);
      await page.waitFor(`!document.querySelector("${PEEK}")`, { message: "the peek didn't close" });
      const closedIn = Date.now() - leftAt;
      assert.ok(closedIn < 400, `the peek took ${closedIn}ms to close after the pointer left`);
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
  [
    "with notes opened on click, hovering shows nothing and a click shows the peek, its lines kept",
    async (page) => {
      await choose(page, { setting: "Open notes", label: "On click", key: "noteOpen", value: "click" });
      assert.equal(await page.ev(`!!document.querySelector('[aria-label="Note peek delay"]')`), false, "the delay still shows with notes opened on click");
      await openReader(page, { bookId: LONG_BOOK, position: 40 });
      await page.ev(`document.querySelector('${LINED}').scrollIntoView({ block: "start" })`);
      await page.sleep(800);
      const word = await page.rectOf(LINED);
      await page.move(word.cx, word.cy);
      await page.sleep(1000);
      assert.equal(await page.ev(`document.querySelector('${LINED}').matches(":hover")`), true, "the pointer isn't on the noted word");
      assert.equal(await page.ev(`!!document.querySelector("${PEEK}")`), false, "hovering showed the peek with notes opened on click");

      await page.ev(`document.querySelector('${LINED}').scrollIntoView({ block: "center" })`);
      await page.sleep(300);
      await page.click(LINED);
      await page.waitFor(`!!document.querySelector("${PEEK}")`, { message: "clicking the noted words didn't show the peek" });
      const lines = await page.ev(`(() => { const s = document.querySelector("${PEEK} span"); return { text: s.innerText, white: getComputedStyle(s).whiteSpace }; })()`);
      assert.equal(lines.white, "pre-wrap", "the peek doesn't keep the note's line breaks");
      assert.match(lines.text, /سطر أول\n سطر ثان|سطر أول\nسطر ثان/, `the note's two lines ran together in the peek: ${JSON.stringify(lines.text)}`);
      await choose(page, { setting: "Open notes", label: "On hover", key: "noteOpen", value: "hover" });
    },
  ],
];

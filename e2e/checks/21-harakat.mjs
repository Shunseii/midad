import assert from "node:assert/strict";
import { LONG_BOOK } from "../lib/fixture.mjs";
import { openReader } from "../lib/reader.mjs";

export const name = "Harakat editor";

const FATHA = "َ";
const KASRA = "ِ";
const SHADDA = "ّ";

// Page 60 has a highlight over line 2's first three words.
const HIGHLIGHTED_WORD = `[data-part=matn][data-line="2"][data-w="2"]`;
const targetText = `(document.querySelector('${HIGHLIGHTED_WORD} .isolate')?.textContent ?? null)`;

/** The word as painted, so a mark left on screen after it left the DOM shows. */
const wordPixels = async (page) => {
  const r = await page.rectOf(HIGHLIGHTED_WORD);
  const { data } = await page.call("Page.captureScreenshot", { format: "png", clip: { x: r.x, y: r.y, width: r.width, height: r.height, scale: 1 } });
  return data;
};

/** Where the targeted letter is: "part:line:word", and whether it's the word's first or last letter. */
const targeted = `(() => {
  const letter = document.querySelector("[data-w] .isolate.text-accent");
  const word = letter?.closest("[data-w]");
  if (!word) return null;
  const range = document.createRange();
  range.selectNodeContents(word);
  range.setEndBefore(letter);
  const before = range.toString().length;
  range.selectNodeContents(word);
  range.setStartAfter(letter);
  const after = range.toString().length;
  return { at: word.dataset.part + ":" + word.dataset.line + ":" + word.dataset.w, first: before === 0, last: after === 0 };
})()`;

const targetLetter = async (page, { word = HIGHLIGHTED_WORD, end = "first" } = {}) => {
  await openReader(page, { bookId: LONG_BOOK, position: 60 });
  for (let i = 0; i < 3 && (await page.ev(`${targeted} !== null || !!document.querySelector("[data-slot=popover-content], [role=toolbar]")`)); i++) {
    await page.press("Escape");
    await page.sleep(200);
  }
  const r = await page.rectOf(word);
  await page.clickAt(end === "first" ? r.x + r.width - 3 : r.x + 3, r.cy);
  await page.waitFor(`${targeted} !== null`, { message: "no letter was targeted" });
  await page.sleep(400);
};

const removesFromScreen = async (page, { marks, key }) => {
  await targetLetter(page);
  const before = await wordPixels(page);
  const letter = await page.ev(targetText);
  for (const mark of marks) {
    await page.press(mark);
    await page.sleep(150);
  }
  await page.waitFor(`${targetText} === ${JSON.stringify(letter + marks.join(""))}`, { message: "the typed marks didn't show" });
  await page.sleep(300);
  assert.ok((await wordPixels(page)) !== before, "the typed marks aren't painted");
  await page.press(key);
  await page.waitFor(`${targetText} === ${JSON.stringify(letter)}`, { message: `${key} didn't remove the marks` });
  await page.sleep(300);
  assert.ok((await wordPixels(page)) === before, `the marks are still painted after ${key}, with the letter still targeted`);
};


const lastWordOfLine1 = `Math.max(0, ...[...document.querySelectorAll('[data-part=matn][data-line="1"][data-w]')].map((w) => Number(w.dataset.w)))`;

const LINE_2_FIRST_WORD = `[data-part=matn][data-line="2"][data-w="1"]`;

const wrapsBack = async (page) => {
  await targetLetter(page, { word: LINE_2_FIRST_WORD });
  assert.deepEqual(await page.ev(targeted), { at: "matn:2:1", first: true, last: false }, "the click didn't target line 2's first letter");
  await page.press("ArrowRight");
  await page.sleep(150);
  const lastWord = await page.ev(lastWordOfLine1);
  assert.deepEqual(await page.ev(targeted), { at: `matn:1:${lastWord}`, first: false, last: true }, "→ on a line's first letter didn't go back to the previous line's last letter");
  await page.press("Escape");
};

const wrapsForward = async (page) => {
  const lastWord = await page.ev(lastWordOfLine1);
  await targetLetter(page, { word: `[data-part=matn][data-line="1"][data-w="${lastWord}"]`, end: "last" });
  assert.deepEqual(await page.ev(targeted), { at: `matn:1:${lastWord}`, first: false, last: true }, "the click didn't target line 1's last letter");
  await page.press("ArrowLeft");
  await page.sleep(150);
  assert.deepEqual(await page.ev(targeted), { at: "matn:2:1", first: true, last: false }, "← on a line's last letter didn't go on to the next line's first letter");
  await page.press("Escape");
};

export const checks = [
  ["→ on a line's first letter moves the target to the previous line's last letter", wrapsBack],
  ["← on a line's last letter moves the target to the next line's first letter", wrapsForward],
  [
    "Backspace takes a mark off the screen at once on a highlighted word",
    (page) => removesFromScreen(page, { marks: [FATHA], key: "Backspace" }),
  ],
  [
    "Delete takes a shadda and vowel off the screen at once",
    (page) => removesFromScreen(page, { marks: [SHADDA, KASRA], key: "Delete" }),
  ],
];

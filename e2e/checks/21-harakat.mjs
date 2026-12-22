import assert from "node:assert/strict";
import { LONG_BOOK } from "../lib/fixture.mjs";
import { near, openReader } from "../lib/reader.mjs";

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
const wordWithText = (text) => `js:[...document.querySelectorAll("[data-part=matn][data-w]")].find((w) => w.textContent === ${JSON.stringify(text)})`;

/** Where each character of the word is drawn: Chromium gives each letter of a ligature its share of the glyph. */
const characterBoxes = (word) =>
  `(() => {
    const word = ${word.slice(3)};
    const walker = document.createTreeWalker(word, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement.closest("[data-overlay]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
    const boxes = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (let i = 0; i < node.length; i++) {
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const r = range.getBoundingClientRect();
        boxes.push({ ch: node.data[i], left: r.left, right: r.right, cx: r.left + r.width / 2, cy: r.top + r.height / 2 });
      }
    }
    return { width: word.getBoundingClientRect().width, boxes };
  })()`;

/** How many pixels in the clip are drawn in the targeted letter's accent colour. */
const accentPixels = async (page, clip) => {
  const { data } = await page.call("Page.captureScreenshot", { format: "png", clip: { ...clip, scale: 1 } });
  return page.ev(`(async () => {
    const [r, g, b] = getComputedStyle(document.querySelector(".target-letter")).color.match(/\\d+/g).map(Number);
    const image = new Image();
    image.src = "data:image/png;base64,${data}";
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const px = context.getImageData(0, 0, image.width, image.height).data;
    let count = 0;
    for (let i = 0; i < px.length; i += 4) if (Math.abs(px[i] - r) + Math.abs(px[i + 1] - g) + Math.abs(px[i + 2] - b) < 40) count++;
    return count;
  })()`);
};

/** Targets one letter of a word and checks the word is drawn exactly as before, with the letter marked. */
const targetingKeepsShape = async (page, { word: text, letter }) => {
  await openReader(page, { bookId: LONG_BOOK, position: 61 });
  for (let i = 0; i < 3 && (await page.ev(`!!document.querySelector(".target-letter")`)); i++) {
    await page.press("Escape");
    await page.sleep(200);
  }
  const word = wordWithText(text);
  const before = await page.ev(characterBoxes(word));
  const box = before.boxes[letter];
  await page.clickAt(box.cx, box.cy);
  await page.waitFor(`document.querySelector(".target-letter")?.textContent === ${JSON.stringify(box.ch)}`, { message: `clicking ${box.ch} didn't target it` });
  await page.sleep(300);
  const after = await page.ev(characterBoxes(word));
  near(after.width, before.width, 0.5, `targeting ${box.ch} in ${text} changed the word's width`);
  after.boxes.forEach((b, i) => {
    near(b.left, before.boxes[i].left, 0.5, `targeting ${box.ch} in ${text} moved ${b.ch} (character ${i + 1})`);
    near(b.right, before.boxes[i].right, 0.5, `targeting ${box.ch} in ${text} moved ${b.ch} (character ${i + 1})`);
  });
  const span = await page.rectOf(".target-letter");
  assert.ok(span.x >= box.left - 1 && span.x + span.width <= box.right + 1, `the mark on ${box.ch} spreads beyond it`);
  const tick = { x: span.x, y: span.y + span.height - 8, width: span.width, height: 8 };
  assert.ok((await accentPixels(page, tick)) >= 4, `no tick is drawn under ${box.ch}`);
  await page.press("Escape");
};

export const checks = [
  ["→ on a line's first letter moves the target to the previous line's last letter", wrapsBack],
  ["← on a line's last letter moves the target to the next line's first letter", wrapsForward],
  ["Targeting the ل of لا keeps the ligature, with the tick under the ل's half", (page) => targetingKeepsShape(page, { word: "والكلام", letter: 4 })],
  ["Targeting the ا of لا keeps the ligature", (page) => targetingKeepsShape(page, { word: "والكلام", letter: 5 })],
  ["Targeting the letter before a lone final ه keeps the ه's shape", (page) => targetingKeepsShape(page, { word: "عباده", letter: 3 })],
  ["Targeting a lone final ه keeps its shape", (page) => targetingKeepsShape(page, { word: "عباده", letter: 4 })],
  [
    "Backspace takes a mark off the screen at once on a highlighted word",
    (page) => removesFromScreen(page, { marks: [FATHA], key: "Backspace" }),
  ],
  [
    "Delete takes a shadda and vowel off the screen at once",
    (page) => removesFromScreen(page, { marks: [SHADDA, KASRA], key: "Delete" }),
  ],
];

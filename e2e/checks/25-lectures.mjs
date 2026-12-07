import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import { buttonByText } from "../lib/reader.mjs";

export const name = "Videos";
export const env = { MIDAD_TEST_YOUTUBE_PLAYER: join(import.meta.dirname, "../lib/fake-youtube.html") };

const VIDEO_ID = "e2e-lecture";
const YOUTUBE_ID = "ti0Ovt6M0-k";
/** More segments than one request returns, so the import pages through them. */
const SEGMENTS = 120;
const SEGMENT_MS = 10_000;
/** Each segment speaks its words one second apart from its start. */
const WORDS = "الحمد لله رب العالمين والصلاة والسلام على رسوله".split(" ");
const CHAPTERS = [
  { start_ms: 0, title: "المقدمة" },
  { start_ms: 60 * SEGMENT_MS, title: "باب الكلام" },
];

const segment = (idx) => {
  const start = idx * SEGMENT_MS;
  return {
    id: `seg-${String(idx).padStart(3, "0")}`,
    idx,
    start_ms: start,
    end_ms: start + SEGMENT_MS - 500,
    chapter_idx: idx < 60 ? 0 : 1,
    speaker: null,
    text: WORDS.join(" "),
    text_edited_at: null,
    review_status: null,
    reviewed_at: null,
    review_words_added: null,
    review_words_removed: null,
    review_cost_usd: null,
    updated_at: 1,
    word_times: WORDS.flatMap((_, i) => [start + i * 1000, start + i * 1000 + 800]),
    uncertain: [],
  };
};

const video = (over) => ({
  id: VIDEO_ID,
  youtube_id: YOUTUBE_ID,
  url: `https://www.youtube.com/watch?v=${YOUTUBE_ID}`,
  title: "شرح الآجرومية الدرس الأول",
  channel: "قناة الدروس",
  duration_ms: SEGMENTS * SEGMENT_MS,
  published_at: null,
  status: "done",
  error: null,
  work_id: null,
  segment_count: SEGMENTS,
  word_count: SEGMENTS * WORDS.length,
  review_enabled: true,
  transcribe_cost_usd: 0.1,
  created_at: 1,
  updated_at: 1,
  ...over,
});
const VIDEOS = [video({}), video({ id: "e2e-waiting", youtube_id: "aaaaaaaaaaa", title: "درس لم يكتمل", status: "transcribing", segment_count: 0 })];

const requests = [];
const reply = (res, body) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

/** Stands in for the corpus Worker's video endpoints, as documented in its llms.txt. */
const corpus = createServer((req, res) => {
  const url = new URL(req.url, "http://corpus");
  requests.push(url.pathname + url.search);
  if (url.pathname === "/api/books") return reply(res, { success: true, books: [] });
  if (url.pathname === "/api/works") return reply(res, { success: true, works: [] });
  if (url.pathname === "/api/videos") return reply(res, { success: true, videos: VIDEOS });
  if (url.pathname === `/api/videos/${VIDEO_ID}`) return reply(res, { success: true, video: { ...VIDEOS[0], chapters: CHAPTERS }, segments: [], review_queue: [] });
  if (url.pathname === `/api/videos/${VIDEO_ID}/segments`) {
    const from = Number(url.searchParams.get("from") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? 50);
    const last = Math.min(from + limit, SEGMENTS);
    return reply(res, { success: true, segments: Array.from({ length: last - from }, (_, i) => segment(from + i)), next_from: last < SEGMENTS ? last : null });
  }
  res.writeHead(404);
  res.end();
});

const PLAYER = "iframe[data-player]";
const playing = (page) => page.ev(`(() => { const el = document.querySelector("[data-playing]"); return el ? { line: Number(el.dataset.line), word: Number(el.dataset.w) } : null; })()`);
/** Sends the player a command as YouTube's own controls would act on it. */
const playerCommand = (page, func, args = []) =>
  page.ev(`document.querySelector("${PLAYER}").contentWindow.postMessage(JSON.stringify({ event: "command", func: ${JSON.stringify(func)}, args: ${JSON.stringify(args)} }), "*")`);
const word = (line, w) => `[data-page-area] [data-part=matn][data-line="${line}"][data-w="${w}"]`;
const MENU = "[data-page-menu]";
const menuItems = (page) => page.ev(`[...document.querySelectorAll("${MENU} [role=menuitem]")].map((i) => i.textContent.trim())`);
const rightClick = async (page, selector) => {
  const r = await page.rectOf(selector);
  await page.move(r.cx, r.cy);
  await page.mouse("mousePressed", r.cx, r.cy, { button: "right", buttons: 2, clickCount: 1 });
  await page.sleep(60);
  await page.mouse("mouseReleased", r.cx, r.cy, { button: "right", clickCount: 1 });
  await page.waitFor(`!!document.querySelector("${MENU}[data-open]")`, { message: `right-clicking ${selector} opened no menu` });
};
const pick = async (page, label) => {
  await page.click(`js:[...document.querySelectorAll("${MENU} [role=menuitem]")].find((i) => i.textContent.trim() === ${JSON.stringify(label)})`);
  await page.waitFor(`!document.querySelector("${MENU}")`, { message: `picking "${label}" didn't close the menu` });
};

export const checks = [
  [
    "the import dialog's Videos tab lists the corpus's videos and imports one, paging through its segments",
    async (page) => {
      await new Promise((done) => corpus.listen(0, "127.0.0.1", done));
      await page.ev(`window.midad["settings.save"]({ endpoint: "http://127.0.0.1:${corpus.address().port}", key: "e2e-key" })`);
      await page.go("#/", `!!document.querySelector("[data-book]")`);
      await page.click(buttonByText("Import"));
      await page.waitStill(buttonByText("Videos"));
      await page.click(buttonByText("Videos"));
      await page.waitFor(`document.querySelectorAll("[data-lecture]").length === 2`, { message: "the lectures didn't list" });
      const waiting = await page.ev(`(() => { const li = document.querySelector('[data-lecture="e2e-waiting"]'); return { text: li.textContent, button: !!li.querySelector("button") }; })()`);
      assert.ok(waiting.text.includes("Transcribing"), "an unfinished lecture doesn't say it's transcribing");
      assert.equal(waiting.button, false, "an unfinished lecture can be imported");
      requests.length = 0;
      await page.click(`js:document.querySelector('[data-lecture="${VIDEO_ID}"] button')`);
      await page.waitFor(`document.body.textContent.includes("Imported 120 segments")`, { timeout: 8000, message: "the lecture never reached the library" });
      assert.deepEqual(
        requests.filter((r) => r.includes("/segments")),
        [`/api/videos/${VIDEO_ID}/segments?from=0&limit=100`, `/api/videos/${VIDEO_ID}/segments?from=100&limit=100`],
      );
      const book = await page.ev(`window.midad["library.get"](${JSON.stringify(VIDEO_ID)})`);
      assert.equal(book.kind, "video");
      assert.equal(book.pageCount, SEGMENTS);
      assert.deepEqual(book.pages[60].headings.map((h) => h.text), ["باب الكلام"]);
    },
  ],
  [
    "the library keeps books and videos on separate tabs, and Import opens on the tab you're on",
    async (page) => {
      await page.go("#/", `!!document.querySelector("[data-library-tab=video]")`);
      const shelf = `[...document.querySelectorAll("[data-shelf-card]")].map((c) => c.dataset.book)`;
      await page.waitFor(`document.querySelector("[data-library-tab=video]").hasAttribute("data-active")`, { message: "importing a video didn't switch the library to Videos" });
      await page.waitFor(`${shelf}.join() === ${JSON.stringify(VIDEO_ID)}`, { message: "the Videos tab doesn't show only the video" });
      assert.equal(await page.ev(`document.querySelector("h1").nextElementSibling.textContent`), `1 video · ${SEGMENTS} segments`);
      await page.click(buttonByText("Import"));
      await page.waitFor(`!!document.querySelector("[data-lecture]")`, { message: "Import from the Videos tab didn't open on videos" });
      await page.press("Escape");
      await page.waitFor(`!document.querySelector("[data-lecture]")`);
      await page.click("[data-library-tab=book]");
      await page.waitFor(`document.querySelector("[data-library-tab=book]").hasAttribute("data-active")`);
      await page.waitFor(`${shelf}.length > 0 && !${shelf}.includes(${JSON.stringify(VIDEO_ID)})`, { message: "the Books tab shows the video or lost the books" });
    },
  ],
  [
    "a lecture shows YouTube's player beside its transcript, with controls, at least 200 by 200",
    async (page) => {
      await page.go(`#/read/${VIDEO_ID}?p=1`, `!!document.querySelector("${PLAYER}") && !!document.querySelector("[data-page-area] [data-w]")`);
      const src = new URL(await page.ev(`document.querySelector("${PLAYER}").src`));
      assert.equal(src.origin, "https://www.youtube-nocookie.com");
      assert.equal(src.pathname, `/embed/${YOUTUBE_ID}`);
      assert.equal(src.searchParams.get("controls"), "1");
      const r = await page.waitStill(PLAYER);
      assert.ok(r.width >= 200 && r.height >= 200, `the player is ${r.width}×${r.height}`);
      assert.equal(await playing(page), null, "a word is marked before anything has played");
    },
  ],
  [
    "playing marks the word being spoken and moves it on with the video's time",
    async (page) => {
      const r = await page.rectOf(PLAYER);
      await page.clickAt(r.cx, r.cy);
      await page.waitFor(`!!document.querySelector("[data-playing]")`, { message: "playing marked no word" });
      assert.deepEqual(await playing(page), { line: 2, word: 1 }, "the first word isn't marked (line 1 is the chapter heading)");
      await page.sleep(2300);
      const later = await playing(page);
      assert.ok(later.word === 3 || later.word === 4, `after about 2.3s the mark is on word ${later.word}`);
    },
  ],
  [
    "at double speed the mark keeps pace",
    async (page) => {
      await playerCommand(page, "seekTo", [0, true]);
      await playerCommand(page, "setPlaybackRate", [2]);
      await page.waitFor(`document.querySelector("[data-playing]")?.dataset.w === "1"`, { message: "the seek back to the start didn't move the mark" });
      await page.sleep(1600);
      const at = await playing(page);
      assert.ok(at.word >= 3 && at.word <= 5, `after 1.6s at 2x the mark is on word ${at.word}, not about word 4`);
      await playerCommand(page, "setPlaybackRate", [1]);
    },
  ],
  [
    "when the video reaches the next segment the page turns to it",
    async (page) => {
      await playerCommand(page, "seekTo", [(SEGMENT_MS * 3 + 2100) / 1000, true]);
      await page.waitFor(`new URLSearchParams(location.hash.split("?")[1]).get("p") === "4"`, { timeout: 3000, message: "seeking into segment 4 didn't turn to page 4" });
      await page.waitFor(`document.querySelector("[data-playing]")?.dataset.w === "3"`, { message: "the mark isn't on the third word of the new page" });
      assert.equal(await page.ev(`document.querySelector("[data-segment-time]").textContent`), "0:30 – 0:39");
    },
  ],
  [
    "right-clicking a word offers Play from here, which plays from that word",
    async (page) => {
      await playerCommand(page, "pauseVideo");
      await page.sleep(300);
      await rightClick(page, word(1, 7));
      assert.deepEqual(await menuItems(page), ["Play from here", "Open on YouTube here"]);
      await pick(page, "Play from here");
      await page.waitFor(`document.querySelector("[data-playing]")?.dataset.w === "7"`, { message: "Play from here didn't move the mark to that word" });
      await page.sleep(1200);
      assert.ok((await playing(page)).word >= 8, "the video didn't play on from the word");
    },
  ],
  [
    "Open on YouTube here opens the video at the word's second",
    async (page) => {
      await page.ev(`window.__opened = []; window.open = (url) => { window.__opened.push(url); return null; }`);
      await playerCommand(page, "pauseVideo");
      await rightClick(page, word(1, 5));
      await pick(page, "Open on YouTube here");
      assert.deepEqual(await page.ev("window.__opened"), [`https://youtu.be/${YOUTUBE_ID}?t=34`]);
    },
  ],
  [
    "on a highlighted word the video's items join the highlight's menu, which still works",
    async (page) => {
      // A page neither opened nor loaded ahead yet, so it loads with the highlight.
      const position = 50;
      await page.ev(`window.midad["highlights.add"]({ bookId: ${JSON.stringify(VIDEO_ID)}, position: ${position}, span: { part: "matn", start: { line: 1, word: 2 }, end: { line: 1, word: 3 } }, color: "green" })`);
      await page.go(`#/read/${VIDEO_ID}?p=${position}`, `!!document.querySelector('${word(1, 2)}.mark-band')`);
      await page.sleep(400);
      await rightClick(page, word(1, 2));
      const groups = await page.ev(`[...document.querySelectorAll("${MENU} [role=group]")].map((g) => g.querySelector("[data-group-label]")?.textContent.trim() ?? null)`);
      assert.deepEqual(groups, ["Highlight", "Video"]);
      await pick(page, "Remove highlight");
      await page.waitFor(`!document.querySelector('${word(1, 2)}.mark-band')`, { message: "Remove highlight didn't remove it" });
    },
  ],
  [
    "hiding the video removes the player, so nothing plays unseen, and clears the mark",
    async (page) => {
      await playerCommand(page, "playVideo");
      await page.waitFor(`!!document.querySelector("[data-playing]")`);
      await page.click(`[aria-label^="Hide video"]`);
      await page.waitFor(`!document.querySelector("${PLAYER}")`, { message: "the player stayed after hiding the video" });
      assert.equal(await playing(page), null, "a word stays marked with the video hidden");
      await page.click(`[aria-label^="Show video"]`);
      await page.waitFor(`!!document.querySelector("${PLAYER}")`, { message: "Show video didn't bring the player back" });
    },
  ],
];

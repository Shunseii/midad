import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import { SHORT_BOOK } from "../lib/fixture.mjs";
import { buttonByText, currentPage, openReader, pageChangedFrom } from "../lib/reader.mjs";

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
const SCROLLER = "[data-region=page]";
const SEGMENT_SLIDER = "[role=slider][aria-label=Segment]";
const PILL = "[data-back-to-playback]";
/** The word marked as spoken, with the segment it's in. */
const playing = (page) =>
  page.ev(
    `(() => { const el = document.querySelector("[data-playing]"); return el ? { segment: Number(el.closest("[data-segment]").dataset.segment), line: Number(el.dataset.line), word: Number(el.dataset.w) } : null; })()`,
  );
const playingIs = (page, { segment, word }, message) =>
  page.waitFor(`(() => { const el = document.querySelector("[data-playing]"); return !!el && el.closest("[data-segment]").dataset.segment === "${segment}" && el.dataset.w === "${word}"; })()`, {
    timeout: 3000,
    message,
  });
/** Sends the player a command as YouTube's own controls would act on it. */
const playerCommand = (page, func, args = []) =>
  page.ev(`document.querySelector("${PLAYER}").contentWindow.postMessage(JSON.stringify({ event: "command", func: ${JSON.stringify(func)}, args: ${JSON.stringify(args)} }), "*")`);
/** A word of a segment; segments past the first and the chapter's start have no heading, so their text is line 1. */
const word = (segment, line, w) => `[data-segment="${segment}"] [data-part=matn][data-line="${line}"][data-w="${w}"]`;
const inView = (selector) =>
  `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; const r = el.getBoundingClientRect(), v = document.querySelector("${SCROLLER}").getBoundingClientRect(); return r.top >= v.top && r.bottom <= v.bottom; })()`;
const renderedSegments = (page) => page.ev(`[...document.querySelectorAll("[data-transcript] > [data-segment]")].map((s) => Number(s.dataset.segment))`);
/** Whether the video is playing: the marked word moves on within a second and a half. */
const isPlaying = async (page) => {
  const before = await playing(page);
  await page.sleep(1500);
  const after = await playing(page);
  return JSON.stringify(before) !== JSON.stringify(after);
};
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
/** Drags across words of one line, right to left, as a hand selects Arabic. */
const selectWords = async (page, from, to) => {
  const a = await page.rectOf(from);
  const b = await page.rectOf(to);
  await page.drag({ from: { x: a.x + a.width - 2, y: a.cy }, to: { x: b.x + 2, y: b.cy } });
  await page.sleep(300);
};
const toolbarButton = (label) => `js:[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
const hasToolbarButton = (page, label) => page.ev(`[...document.querySelectorAll("button")].some((b) => b.textContent.trim() === ${JSON.stringify(label)})`);
/** Puts the video at a time, paused, and waits for the mark to settle there. */
const pausedAt = async (page, { ms, segment, word: w }) => {
  await playerCommand(page, "pauseVideo");
  await playerCommand(page, "seekTo", [ms / 1000, true]);
  await page.sleep(400);
  await page.waitFor(`document.querySelector("${PILL}").dataset.state === "open" || !!document.querySelector("[data-playing]")`, { message: "seeking showed neither the mark nor Back to playback" });
  if (await page.ev(`document.querySelector("${PILL}").dataset.state === "open"`)) await page.click(PILL);
  await playingIs(page, { segment, word: w }, `seeking to ${ms}ms didn't mark segment ${segment}'s word ${w}`);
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
      assert.equal(src.searchParams.get("disablekb"), "1", "YouTube's own keys would fight Midad's for Space and the arrows");
      const r = await page.waitStill(PLAYER);
      assert.ok(r.width >= 200 && r.height >= 200, `the player is ${r.width}×${r.height}`);
      assert.equal(await playing(page), null, "a word is marked before anything has played");
    },
  ],
  [
    "the transcript is one column of segments, each under its start time, with no line numbers, and only those near the view are drawn",
    async (page) => {
      await page.waitFor(`document.querySelectorAll("[data-transcript] > [data-segment]").length >= 3`, { message: "the transcript drew fewer than three segments" });
      const shown = await renderedSegments(page);
      assert.equal(shown[0], 1, "the transcript doesn't open at the first segment");
      assert.ok(shown.length < 30, `all ${shown.length} segments are drawn, not just those near the view`);
      const layout = await page.ev(`(() => {
        const [a, b] = [...document.querySelectorAll("[data-transcript] > [data-segment]")].map((s) => s.getBoundingClientRect());
        return { stacked: b.top >= a.bottom - 1, sameColumn: Math.abs(a.left - b.left) < 1 };
      })()`);
      assert.deepEqual(layout, { stacked: true, sameColumn: true }, "segments aren't stacked in one column");
      assert.deepEqual(
        await page.ev(`[...document.querySelectorAll("[data-segment-divider]")].slice(0, 3).map((d) => d.querySelector("[data-page-number]").textContent.trim())`),
        ["0:00", "0:10", "0:20"],
      );
      assert.equal(await page.ev(`document.querySelectorAll("[data-segment] [data-overlay][dir=ltr]").length`), 0, "a video's segments show line numbers");
      assert.equal(await page.ev(`document.querySelectorAll("[data-segment='2'] [data-part=matn][data-line]:not([data-line='1'])").length`), 0, "a segment's words were split over lines");
      assert.equal(await page.ev(`document.querySelector("${SEGMENT_SLIDER}")?.dataset.orientation`), "vertical", "there's no vertical scrubber");
      assert.equal(await page.ev(`!!document.querySelector("[role=slider][aria-label=Page]")`), false, "the horizontal page scrubber shows on a video");
    },
  ],
  [
    "playing marks the word being spoken and moves it on with the video's time",
    async (page) => {
      const r = await page.rectOf(PLAYER);
      await page.clickAt(r.cx, r.cy);
      await page.waitFor(`!!document.querySelector("[data-playing]")`, { message: "playing marked no word" });
      assert.deepEqual(await playing(page), { segment: 1, line: 2, word: 1 }, "the first word isn't marked (line 1 is the chapter heading)");
      await page.sleep(2300);
      const later = await playing(page);
      assert.ok(later.word === 3 || later.word === 4, `after about 2.3s the mark is on word ${later.word}`);
    },
  ],
  [
    "clicking the player hands the keys back to the reader, so Space pauses and plays",
    async (page) => {
      await page.waitFor(`!(document.activeElement instanceof HTMLIFrameElement)`, { message: "focus stayed in the player after clicking it" });
      await page.press(" ", { code: "Space" });
      assert.equal(await isPlaying(page), false, "Space after clicking the player didn't pause");
      await page.press(" ", { code: "Space" });
      assert.equal(await isPlaying(page), true, "Space didn't play again");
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
    "the playing word is accent ink with a bar under it, unlike the selection or a highlight",
    async (page) => {
      const style = await page.ev(`(() => {
        const el = document.querySelector("[data-playing]");
        const probe = document.createElement("span");
        probe.style.color = "var(--color-accent)";
        document.body.append(probe);
        const accent = getComputedStyle(probe).color;
        probe.remove();
        const c = getComputedStyle(el);
        const bar = getComputedStyle(el.closest("[data-word-box]"), "::after");
        return { accent, color: c.color, fill: c.backgroundColor, bar: bar.backgroundColor, barHeight: bar.height, shadow: c.boxShadow };
      })()`);
      assert.equal(style.color, style.accent, "the playing word isn't in the accent colour");
      assert.equal(style.fill, "rgba(0, 0, 0, 0)", "the playing word has a fill, like the selection or a highlight");
      assert.equal(style.barHeight, "3px", "the playing word has no bar under it");
      assert.equal(style.shadow, "none", "the playing word is painted like the selection (an accent inset shadow)");
      await page.waitFor(
        `(() => { const box = document.querySelector("[data-playing]")?.closest("[data-word-box]"); return !!box && new DOMMatrix(getComputedStyle(box, "::after").transform).a > 0.99; })()`,
        { message: "the playing word's bar didn't draw in" },
      );
    },
  ],
  [
    "the transcript glides along with the video into the next segment, keeping the spoken word in view",
    async (page) => {
      await playerCommand(page, "seekTo", [(SEGMENT_MS * 3 + 2100) / 1000, true]);
      await playingIs(page, { segment: 4, word: 3 }, "the mark isn't on the third word of segment 4");
      await page.waitFor(`new URLSearchParams(location.hash.split("?")[1]).get("p") === "4"`, { timeout: 3000, message: "following the video into segment 4 didn't make it the current segment" });
      await page.waitFor(inView("[data-playing]"), { timeout: 3000, message: "the spoken word isn't in view" });
      assert.equal(await page.ev(`document.querySelector("[data-segment-time]").textContent`), "0:30 – 0:39");
      await playerCommand(page, "seekTo", [(SEGMENT_MS * 40) / 1000, true]);
      await playingIs(page, { segment: 41, word: 1 }, "a far seek didn't mark segment 41");
      await page.waitFor(inView("[data-playing]"), { timeout: 3000, message: "after a far seek the spoken word isn't in view" });
      const shown = await renderedSegments(page);
      assert.ok(!shown.includes(1) && shown.length < 30, `segments ${shown[0]}–${shown.at(-1)} are drawn, not just those near segment 41`);
    },
  ],
  [
    "scrolling by hand stops following; Back to playback points at the word and brings it back",
    async (page) => {
      const v = await page.rectOf(SCROLLER);
      for (let i = 0; i < 4; i++) {
        await page.wheel(v.cx, v.cy, 900);
        await page.sleep(80);
      }
      await page.waitFor(`document.querySelector("${PILL}")?.dataset.state === "open"`, { message: "scrolling away from the spoken word showed no Back to playback" });
      assert.equal(await page.ev(inView("[data-playing]")), false, "the transcript scrolled back to the word while following was off");
      const at = await page.ev(`Number(new URLSearchParams(location.hash.split("?")[1]).get("p"))`);
      assert.ok(at > 42, `scrolling down left the current segment at ${at}`);
      await page.click(PILL);
      await page.waitFor(inView("[data-playing]"), { timeout: 3000, message: "Back to playback didn't bring the spoken word back" });
      await page.waitFor(`document.querySelector("${PILL}").dataset.state === "closed"`, { message: "Back to playback stayed" });
    },
  ],
  [
    "the vertical scrubber goes to a segment on a click or a drag, and its playhead shows the video's time apart from the thumb",
    async (page) => {
      await playerCommand(page, "pauseVideo");
      const bar = await page.rectOf(SEGMENT_SLIDER);
      assert.ok(bar.height > bar.width * 4, `the scrubber is ${bar.width}×${bar.height}, not upright`);
      const p = () => page.ev(`Number(new URLSearchParams(location.hash.split("?")[1]).get("p"))`);
      await page.clickAt(bar.cx, bar.y + bar.height * 0.75);
      await page.waitFor(`Math.abs(Number(new URLSearchParams(location.hash.split("?")[1]).get("p")) - 90) <= 2`, { message: "clicking three quarters down the scrubber didn't go near segment 90" });
      const clicked = await p();
      await page.waitFor(`!!document.querySelector('[data-segment="${clicked}"]')`, { message: "the transcript didn't draw the segment clicked" });
      await page.drag({ from: { x: bar.cx, y: bar.y + bar.height * 0.75 }, to: { x: bar.cx, y: bar.y + bar.height * 0.25 } });
      await page.waitFor(`Math.abs(Number(new URLSearchParams(location.hash.split("?")[1]).get("p")) - 30) <= 2`, { message: "dragging up the scrubber didn't go near segment 30" });
      const marks = await page.ev(`(() => {
        const s = document.querySelector("${SEGMENT_SLIDER}").getBoundingClientRect();
        const head = document.querySelector("[data-playhead]")?.getBoundingClientRect();
        return { head: head ? (head.top + head.height / 2 - s.top) / s.height : null, value: Number(document.querySelector("${SEGMENT_SLIDER}").getAttribute("aria-valuenow")) };
      })()`);
      assert.ok(marks.head !== null && Math.abs(marks.head - 40 / SEGMENTS) < 0.03, `the playhead sits at ${marks.head}, not at segment 41's place`);
      assert.ok(Math.abs(marks.value - 30) <= 2, `the thumb is at ${marks.value}, not where the reader is`);
    },
  ],
  [
    "the skip buttons and ← → jump by the step chosen, from wherever focus is",
    async (page) => {
      await pausedAt(page, { ms: 50_000, segment: 6, word: 1 });
      await page.click("[data-skip=back]");
      await playingIs(page, { segment: 5, word: 1 }, "back 10 seconds didn't go from 0:50 to 0:40");
      await page.click("[data-skip-picker]");
      await page.click(`js:[...document.querySelectorAll("[role=tab]")].find((r) => r.textContent.trim() === "30 s")`);
      await page.press("Escape");
      await page.waitFor(`document.querySelector("[data-skip=forward]").textContent.trim() === "30"`, { message: "the skip buttons didn't take the new step" });
      await page.click("[data-skip=forward]");
      await playingIs(page, { segment: 8, word: 1 }, "forward 30 seconds didn't go from 0:40 to 1:10");
      // Focus is on the button just clicked: the arrows still drive the video.
      await page.press("ArrowLeft");
      await playingIs(page, { segment: 5, word: 1 }, "← didn't skip back 30 seconds");
      await page.press("ArrowRight");
      await playingIs(page, { segment: 8, word: 1 }, "→ didn't skip forward 30 seconds");
      const r = await page.rectOf(PLAYER);
      await page.clickAt(r.cx, r.cy);
      await page.waitFor(`!(document.activeElement instanceof HTMLIFrameElement)`, { message: "focus stayed in the player after clicking it" });
      await playerCommand(page, "pauseVideo");
      await page.sleep(300);
      const from = await playing(page);
      await page.press("ArrowLeft");
      await page.waitFor(`(() => { const el = document.querySelector("[data-playing]"); return !!el && Number(el.closest("[data-segment]").dataset.segment) === ${from.segment - 3}; })()`, {
        message: "← after clicking the player didn't skip back",
      });
      assert.equal(await page.ev(`JSON.parse(localStorage.getItem("midad.reader.videoSkip"))`), 30, "the step chosen wasn't kept");
    },
  ],
  [
    "the word keys and buttons step to the word before or after, across segments",
    async (page) => {
      await pausedAt(page, { ms: 70_000, segment: 8, word: 1 });
      await page.press(",", { code: "Comma" });
      await playingIs(page, { segment: 7, word: 8 }, ", on a segment's first word didn't go to the last word of the one before");
      await page.press(".", { code: "Period" });
      await playingIs(page, { segment: 8, word: 1 }, ". didn't go to the next word");
      await page.click(`[aria-label^="Next word"]`);
      await playingIs(page, { segment: 8, word: 2 }, "the Next word button didn't step on");
      await page.click(`[aria-label^="Previous word"]`);
      await playingIs(page, { segment: 8, word: 1 }, "the Previous word button didn't step back");
    },
  ],
  [
    "↑ ↓ scroll the transcript, and the next and previous page keys go a segment at a time",
    async (page) => {
      await page.ev(`document.querySelector("${SCROLLER}").focus()`);
      const top = () => page.ev(`document.querySelector("${SCROLLER}").scrollTop`);
      const before = await top();
      await page.press("ArrowDown");
      await page.waitFor(`document.querySelector("${SCROLLER}").scrollTop > ${before + 20}`, { message: "↓ didn't scroll the transcript" });
      const down = await top();
      await page.press("ArrowUp");
      await page.waitFor(`document.querySelector("${SCROLLER}").scrollTop < ${down - 20}`, { message: "↑ didn't scroll the transcript" });
      const at = await page.ev(`Number(new URLSearchParams(location.hash.split("?")[1]).get("p"))`);
      await page.press("PageDown");
      await page.waitFor(`Number(new URLSearchParams(location.hash.split("?")[1]).get("p")) === ${at + 1}`, { message: "PageDown didn't go to the next segment" });
      await page.press("PageUp");
      await page.waitFor(`Number(new URLSearchParams(location.hash.split("?")[1]).get("p")) === ${at}`, { message: "PageUp didn't go to the previous segment" });
    },
  ],
  [
    "selecting words on a video offers Play from here, which plays from the first word picked",
    async (page) => {
      await playerCommand(page, "pauseVideo");
      await page.go(`#/read/${VIDEO_ID}?p=20`, `!!document.querySelector('${word(20, 1, 3)}')`);
      await page.waitFor(`new URLSearchParams(location.hash.split("?")[1]).get("p") === "20"`);
      await page.sleep(500);
      await selectWords(page, word(20, 1, 3), word(20, 1, 5));
      await page.waitFor(`[...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Play from here")`, { message: "the selection toolbar on a video has no Play from here" });
      await page.click(toolbarButton("Play from here"));
      await playingIs(page, { segment: 20, word: 3 }, "Play from here didn't play from the first selected word");
      assert.equal(await isPlaying(page), true, "Play from here didn't play on");
    },
  ],
  [
    "right-clicking a word offers Play from here, which plays from that word",
    async (page) => {
      await playerCommand(page, "pauseVideo");
      await page.sleep(300);
      await rightClick(page, word(20, 1, 7));
      assert.deepEqual(await menuItems(page), ["Play from here", "Open on YouTube here"]);
      await pick(page, "Play from here");
      await playingIs(page, { segment: 20, word: 7 }, "Play from here didn't move the mark to that word");
      await page.sleep(1200);
      assert.ok((await playing(page)).word >= 8, "the video didn't play on from the word");
    },
  ],
  [
    "Open on YouTube here opens the video at the word's second",
    async (page) => {
      await page.ev(`window.__opened = []; window.open = (url) => { window.__opened.push(url); return null; }`);
      await playerCommand(page, "pauseVideo");
      await rightClick(page, word(20, 1, 5));
      await pick(page, "Open on YouTube here");
      assert.deepEqual(await page.ev("window.__opened"), [`https://youtu.be/${YOUTUBE_ID}?t=194`]);
    },
  ],
  [
    "on a highlighted word the video's items join the highlight's menu, which still works",
    async (page) => {
      // A segment neither opened nor loaded ahead yet, so it loads with the highlight.
      const position = 110;
      await page.ev(`window.midad["highlights.add"]({ bookId: ${JSON.stringify(VIDEO_ID)}, position: ${position}, span: { part: "matn", start: { line: 1, word: 2 }, end: { line: 1, word: 3 } }, color: "green" })`);
      await page.go(`#/read/${VIDEO_ID}?p=${position}`, `!!document.querySelector('${word(position, 1, 2)}.mark-band')`);
      await page.sleep(400);
      await rightClick(page, word(position, 1, 2));
      const groups = await page.ev(`[...document.querySelectorAll("${MENU} [role=group]")].map((g) => g.querySelector("[data-group-label]")?.textContent.trim() ?? null)`);
      assert.deepEqual(groups, ["Highlight", "Video"]);
      await pick(page, "Remove highlight");
      await page.waitFor(`!document.querySelector('${word(position, 1, 2)}.mark-band')`, { message: "Remove highlight didn't remove it" });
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
  [
    "on a book, Space does nothing, ← → still turn pages right to left, and the toolbar has no Play from here",
    async (page) => {
      await openReader(page, { bookId: SHORT_BOOK, position: 5 });
      await page.ev(`document.querySelector("${SCROLLER}").focus(); document.querySelector("${SCROLLER}").scrollTop = 0`);
      await page.sleep(200);
      await page.press(" ", { code: "Space" });
      await page.sleep(300);
      assert.equal(await page.ev(`document.querySelector("${SCROLLER}").scrollTop`), 0, "Space scrolled the book's page");
      assert.equal(await currentPage(page), 5, "Space turned the book's page");
      await page.press("ArrowLeft");
      assert.equal(await pageChangedFrom(page, 5, "← didn't turn the page"), 6, "← on a right-to-left book didn't go to the next page");
      await page.press("ArrowRight");
      assert.equal(await pageChangedFrom(page, 6, "→ didn't turn the page"), 5, "→ didn't go back a page");
      await page.sleep(400);
      await selectWords(page, `[data-part=matn][data-line="2"][data-w="2"]`, `[data-part=matn][data-line="2"][data-w="4"]`);
      await page.waitFor(`[...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Note")`, { message: "selecting on a book showed no toolbar" });
      assert.equal(await hasToolbarButton(page, "Play from here"), false, "a book's selection toolbar offers Play from here");
    },
  ],
];

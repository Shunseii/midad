import assert from "node:assert/strict";
import { LONG_BOOK } from "../lib/fixture.mjs";
import { near, openReader } from "../lib/reader.mjs";

export const name = "Page right-click menu";

const POSITION = 30;
const MENU = "[data-page-menu]";
const SUBMENU = "[data-page-submenu]";
const word = (line, w) => `[data-part=matn][data-line="${line}"][data-w="${w}"]`;
const span = (line, from, to) => ({ part: "matn", start: { line, word: from }, end: { line, word: to } });
const HIGHLIGHT = span(2, 2, 3);
const NOTE = span(4, 5, 6);
const BOTH = span(6, 1, 2);
const NOTE_BODY = "ملاحظة على الكلمتين";

const add = (page, { kind, input }) => page.ev(`window.midad[${JSON.stringify(kind)}](${JSON.stringify({ bookId: LONG_BOOK, position: POSITION, ...input })})`);
const annotations = (page) => page.ev(`window.midad["annotations.list"]({ bookId: ${JSON.stringify(LONG_BOOK)}, position: ${POSITION} })`);

/** A right-click as a hand makes it: the right button pressed and let go where the pointer is. */
const rightClick = async (page, { x, y }) => {
  await page.move(x, y);
  await page.mouse("mousePressed", x, y, { button: "right", buttons: 2, clickCount: 1 });
  await page.sleep(60);
  await page.mouse("mouseReleased", x, y, { button: "right", clickCount: 1 });
  await page.sleep(250);
};
const rightClickOn = async (page, selector) => {
  const r = await page.rectOf(selector);
  const at = { x: r.cx, y: r.cy };
  await rightClick(page, at);
  return at;
};

const menuShown = (page) => page.ev(`!!document.querySelector("${MENU}[data-open]")`);
const waitClosed = (page, message) => page.waitFor(`!document.querySelector("${MENU}")`, { message });
/** The menu's groups as their labels and item texts, in order. */
const menuGroups = (page) =>
  page.ev(`[...document.querySelectorAll("${MENU} [role=group]")].map((g) => ({
    label: g.querySelector("[data-group-label]")?.textContent.trim() ?? null,
    items: [...g.querySelectorAll("[role=menuitem]")].map((i) => i.getAttribute("aria-label") ?? i.textContent.trim()),
  }))`);
const item = (label) => `js:[...document.querySelectorAll("${MENU} [role=menuitem]")].find((i) => (i.getAttribute("aria-label") ?? i.textContent.trim()) === ${JSON.stringify(label)})`;
const pick = async (page, label) => {
  await page.waitFor(`!!(${item(label).slice(3)})`, { message: `the menu has no "${label}"` });
  await page.click(item(label));
  await waitClosed(page, `picking "${label}" didn't close the menu`);
};
const clipboard = (page) => page.ev(`navigator.clipboard.readText()`);
const resetClipboard = (page) => page.ev(`navigator.clipboard.writeText("")`);
/** The words of a span as the page shows them, which is what a copy should hold. */
const shownWords = (page, { start, end }) =>
  page.ev(`(() => { const out = []; for (let w = ${start.word}; w <= ${end.word}; w++) out.push(document.querySelector('[data-part=matn][data-line="${start.line}"][data-w="' + w + '"]').textContent); return out.join(" "); })()`);
const noteEditorOpen = (page) => page.ev(`!!document.querySelector('[role=dialog][aria-label=Note] textarea')`);

const freshPage = async (page) => {
  await openReader(page, { bookId: LONG_BOOK, position: POSITION });
  await page.ev(`document.querySelector("[data-region=page]").scrollTop = 0; window.getSelection().removeAllRanges()`);
  await page.move(5, 5);
  await page.sleep(300);
};

export const checks = [
  [
    "right-clicking a plain word offers only a note on its line, which opens the note editor by the line",
    async (page) => {
      await add(page, { kind: "highlights.add", input: { span: HIGHLIGHT, color: "yellow" } });
      await add(page, { kind: "notes.add", input: { span: NOTE, body: NOTE_BODY } });
      await add(page, { kind: "highlights.add", input: { span: BOTH, color: "green" } });
      await add(page, { kind: "notes.add", input: { span: BOTH, body: "على المظلل" } });
      await add(page, { kind: "notes.add", input: { line: { part: "matn", line: 8 }, body: "ملاحظة السطر" } });
      await freshPage(page);
      await rightClickOn(page, word(5, 2));
      await page.waitFor(`!!document.querySelector("${MENU}[data-open]")`, { message: "right-clicking a plain word opened no menu" });
      assert.deepEqual(await menuGroups(page), [{ label: "Line 5", items: ["Add line note"] }]);
      await pick(page, "Add line note");
      await page.waitFor(`document.activeElement?.matches('[role=dialog][aria-label=Note] textarea')`, { message: "Add line note didn't open the note editor with focus" });
      await page.type("ملاحظة على السطر الخامس");
      await page.press("Escape");
      await page.waitFor(`document.querySelector('[data-line-chip="5"]')?.getAttribute("aria-label") === "Line 5 note"`, { message: "the new line note isn't by line 5's number" });
      const saved = (await annotations(page)).notes.find((n) => n.body === "ملاحظة على السطر الخامس");
      assert.equal(saved?.kind, "line", "Add line note saved a note on the words, not the line");
      await page.move(5, 5);
      await page.sleep(300);
      await rightClickOn(page, word(5, 2));
      await page.waitFor(`!!document.querySelector("${MENU}[data-open]")`);
      assert.deepEqual(await menuGroups(page), [{ label: "Line 5", items: ["Edit line note"] }]);
      await page.press("Escape");
      await waitClosed(page, "Esc didn't close the menu");
    },
  ],
  [
    "a highlight's menu opens at the pointer with copy, add note and remove",
    async (page) => {
      const at = await rightClickOn(page, word(2, 2));
      await page.waitFor(`!!document.querySelector("${MENU}[data-open]")`, { message: "right-clicking the highlight opened no menu" });
      assert.deepEqual(await menuGroups(page), [
        { label: "Highlight", items: ["Copy passage", "Add note", "Remove highlight"] },
        { label: "Line 2", items: ["Add line note"] },
      ]);
      await page.waitStill(MENU);
      const menu = await page.rectOf(MENU);
      // Near the window's right edge it opens leftwards from the pointer instead.
      const edge = Math.abs(menu.x - at.x) < Math.abs(menu.x + menu.width - at.x) ? menu.x : menu.x + menu.width;
      near(edge, at.x, 12, "neither of the menu's side edges is at the pointer");
      near(menu.y, at.y, 12, "the menu's top isn't at the pointer");
    },
  ],
  [
    "Esc closes the menu and gives focus back to the page",
    async (page) => {
      await page.press("Escape");
      await waitClosed(page, "Esc didn't close the menu");
      await page.waitFor(`document.activeElement?.dataset.region === "page"`, { message: "focus didn't come back to the page" });
      assert.equal(await page.ev(`!!document.querySelector("[data-slot=popover-content]")`), false, "something else opened");
    },
  ],
  [
    "Copy passage puts the highlighted words on the clipboard",
    async (page) => {
      await resetClipboard(page);
      await rightClickOn(page, word(2, 3));
      await pick(page, "Copy passage");
      await page.waitFor(`navigator.clipboard.readText().then((t) => t.length > 0)`, { message: "nothing was copied" });
      assert.equal(await clipboard(page), await shownWords(page, HIGHLIGHT));
    },
  ],
  [
    "Add note opens the note editor on the highlight, and the note then shows in its own group",
    async (page) => {
      await rightClickOn(page, word(2, 2));
      await pick(page, "Add note");
      await page.waitFor(`!!document.querySelector('[role=dialog][aria-label=Note] textarea')`, { message: "Add note didn't open the note editor" });
      await page.waitFor(`document.activeElement?.matches('[role=dialog][aria-label=Note] textarea')`, { message: "the note editor's text box doesn't have focus" });
      await page.type("ملاحظة جديدة");
      await page.waitFor(`window.midad["annotations.list"]({ bookId: ${JSON.stringify(LONG_BOOK)}, position: ${POSITION} }).then((a) => a.notes.some((n) => n.body === "ملاحظة جديدة"))`, {
        message: "the note wasn't saved",
      });
      const saved = (await annotations(page)).notes.find((n) => n.body === "ملاحظة جديدة");
      assert.deepEqual(saved.span, HIGHLIGHT, "the note isn't on the highlighted words");
      await page.press("Escape");
      await page.waitFor(`!document.querySelector('[role=dialog][aria-label=Note]')`, { message: "Esc didn't close the note editor" });
      await page.move(5, 5);
      await page.sleep(500);

      await rightClickOn(page, word(2, 2));
      await page.waitFor(`!!document.querySelector("${MENU}[data-open]")`);
      assert.deepEqual(await menuGroups(page), [
        { label: "Highlight", items: ["Copy passage", "Remove highlight"] },
        { label: "Note", items: ["Edit note", "Copy note text", "Copy passage", "Delete note"] },
        { label: "Line 2", items: ["Add line note"] },
      ]);
      assert.equal(await page.ev(`document.querySelectorAll("${MENU} [role=separator]").length`), 2, "the groups aren't separated");
      await page.press("Escape");
      await waitClosed(page, "Esc didn't close the menu");
    },
  ],
  [
    "Remove highlight, picked with the keyboard, removes it with an undo",
    async (page) => {
      await rightClickOn(page, word(2, 3));
      await page.waitFor(`!!document.querySelector("${MENU}[data-open]")`);
      for (let i = 0; i < 8; i++) {
        if (await page.ev(`document.querySelector("${MENU} [role=menuitem][data-highlighted]")?.textContent.trim() === "Remove highlight"`)) break;
        await page.press("ArrowDown");
      }
      await page.press("Enter");
      await waitClosed(page, "Enter didn't close the menu");
      await page.waitFor(`window.midad["annotations.list"]({ bookId: ${JSON.stringify(LONG_BOOK)}, position: ${POSITION} }).then((a) => !a.highlights.some((h) => h.span.start.line === 2))`, {
        message: "the highlight wasn't removed",
      });
      await page.waitFor(`[...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Undo")`, { message: "no undo was offered" });
      assert.match(await page.ev(`document.body.textContent`), /Highlight removed/);
      await page.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Undo").click()`);
      await page.waitFor(`window.midad["annotations.list"]({ bookId: ${JSON.stringify(LONG_BOOK)}, position: ${POSITION} }).then((a) => a.highlights.some((h) => h.span.start.line === 2))`, {
        message: "undo didn't bring the highlight back",
      });
    },
  ],
  [
    "a note's menu copies its text and passage, and edits it",
    async (page) => {
      await freshPage(page);
      await resetClipboard(page);
      await rightClickOn(page, word(4, 5));
      await page.waitFor(`!!document.querySelector("${MENU}[data-open]")`, { message: "right-clicking the noted words opened no menu" });
      assert.deepEqual(await menuGroups(page), [
        { label: "Note", items: ["Edit note", "Copy note text", "Copy passage", "Delete note"] },
        { label: "Line 4", items: ["Add line note"] },
      ]);
      await pick(page, "Copy note text");
      await page.waitFor(`navigator.clipboard.readText().then((t) => t.length > 0)`, { message: "the note's text wasn't copied" });
      assert.equal(await clipboard(page), NOTE_BODY);

      await rightClickOn(page, word(4, 6));
      await pick(page, "Copy passage");
      await page.waitFor(`navigator.clipboard.readText().then((t) => t !== ${JSON.stringify(NOTE_BODY)})`, { message: "the passage wasn't copied" });
      assert.equal(await clipboard(page), await shownWords(page, NOTE));

      await rightClickOn(page, word(4, 5));
      await pick(page, "Edit note");
      await page.waitFor(`document.activeElement?.matches('[role=dialog][aria-label=Note] textarea')`, { message: "Edit note didn't open the editor with focus" });
      assert.equal(await page.ev(`document.querySelector('[role=dialog][aria-label=Note] textarea').value`), NOTE_BODY);
      await page.press("Escape");
      await page.waitFor(`!document.querySelector('[role=dialog][aria-label=Note]')`, { message: "Esc didn't close the note editor" });
    },
  ],
  [
    "Delete note deletes it with an undo",
    async (page) => {
      await page.move(5, 5);
      await page.sleep(400);
      await rightClickOn(page, word(4, 5));
      await pick(page, "Delete note");
      await page.waitFor(`window.midad["annotations.list"]({ bookId: ${JSON.stringify(LONG_BOOK)}, position: ${POSITION} }).then((a) => !a.notes.some((n) => n.body === ${JSON.stringify(NOTE_BODY)}))`, {
        message: "the note wasn't deleted",
      });
      await page.waitFor(`document.body.textContent.includes("Note deleted")`, { message: "the deletion wasn't announced with an undo" });
      assert.equal(await noteEditorOpen(page), false);
    },
  ],
  [
    "a line note's number chip has the note's menu",
    async (page) => {
      const block = await page.rectOf(`[data-line-block="matn-8"]`);
      await page.move(block.x + 40, block.cy);
      await page.sleep(200);
      await rightClickOn(page, `[data-line-chip="8"]`);
      await page.waitFor(`!!document.querySelector("${MENU}[data-open]")`, { message: "right-clicking the line note's chip opened no menu" });
      assert.deepEqual(await menuGroups(page), [{ label: "Line note", items: ["Edit note", "Copy note text", "Copy passage", "Delete note"] }]);
      await pick(page, "Edit note");
      await page.waitFor(`document.querySelector('[role=dialog][aria-label=Note] textarea')?.value === "ملاحظة السطر"`, { message: "Edit note didn't open the line note" });
      await page.press("Escape");
    },
  ],
  [
    "right-clicking a selection offers the toolbar's actions, and its colours highlight it",
    async (page) => {
      await freshPage(page);
      const from = await page.rectOf(word(7, 3));
      const to = await page.rectOf(word(7, 5));
      await page.drag({ from: { x: from.x + from.width - 2, y: from.cy }, to: { x: to.x + 2, y: to.cy } });
      await page.sleep(300);
      await rightClickOn(page, word(7, 4));
      await page.waitFor(`!!document.querySelector("${MENU}[data-open]")`, { message: "right-clicking the selection opened no menu" });
      assert.deepEqual(await menuGroups(page), [{ label: null, items: ["Highlight", "Note", "Ask", "Copy"] }]);
      assert.equal(await page.ev(`!!document.querySelector("[role=toolbar][aria-label=Annotate][data-open]")`), false, "the selection toolbar stayed open under the menu");
      const colours = `[...document.querySelectorAll("${SUBMENU} [role=menuitem]")].map((i) => i.textContent.trim())`;
      // Keyboard: → opens the colours with the first one focused, ← goes back to Highlight.
      await page.ev(`(${item("Highlight").slice(3)}).focus()`);
      await page.press("ArrowRight");
      await page.waitFor(`!!document.querySelector("${SUBMENU}[data-open]")`, { message: "→ on Highlight didn't open its colours" });
      assert.deepEqual(await page.ev(colours), ["Yellow", "Green", "Pink", "Blue"]);
      await page.waitFor(`document.activeElement?.textContent.trim() === "Yellow"`, { message: "the colours opened without focusing Yellow" });
      await page.press("ArrowLeft");
      await page.waitFor(`!document.querySelector("${SUBMENU}")`, { message: "← didn't close the colours" });
      assert.equal(await menuShown(page), true, "← closed the whole menu, not just the colours");
      // Pointer: hovering Highlight opens the colours; a colour highlights the selection and closes both menus.
      const trigger = await page.rectOf(item("Highlight"));
      await page.move(trigger.cx, trigger.cy);
      await page.waitFor(`!!document.querySelector("${SUBMENU}[data-open]")`, { message: "hovering Highlight didn't open its colours" });
      const green = `js:[...document.querySelectorAll("${SUBMENU} [role=menuitem]")].find((i) => i.textContent.trim() === "Green")`;
      await page.waitStill(green);
      const g = await page.rectOf(green);
      await page.move(g.cx, trigger.cy);
      await page.move(g.cx, g.cy);
      assert.notEqual(await page.ev(`getComputedStyle(${item("Highlight").slice(3)}).backgroundColor`), "rgba(0, 0, 0, 0)", "Highlight lost its tint while its colours are open");
      await page.click(green);
      await waitClosed(page, "picking a colour didn't close the menu");
      await page.waitFor(`window.midad["annotations.list"]({ bookId: ${JSON.stringify(LONG_BOOK)}, position: ${POSITION} }).then((a) => a.highlights.some((h) => h.span.start.line === 7 && h.color === "green"))`, {
        message: "picking green didn't highlight the selection",
      });
      const made = (await annotations(page)).highlights.find((h) => h.span.start.line === 7);
      assert.deepEqual(made.span, span(7, 3, 5));
      assert.equal(await page.ev(`window.getSelection().isCollapsed`), true, "the selection stayed after highlighting");
    },
  ],
  [
    "right-clicking in the note editor leaves the text box alone",
    async (page) => {
      await rightClickOn(page, word(6, 1));
      await pick(page, "Edit note");
      await page.waitFor(`!!document.querySelector('[role=dialog][aria-label=Note] textarea')`);
      await rightClickOn(page, `[role=dialog][aria-label=Note] textarea`);
      assert.equal(await menuShown(page), false, "the page menu opened over the note editor");
      assert.equal(await noteEditorOpen(page), true, "the right-click closed the note editor");
    },
  ],
];

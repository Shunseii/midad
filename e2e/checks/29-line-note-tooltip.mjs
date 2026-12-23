import assert from "node:assert/strict";
import { LONG_BOOK } from "../lib/fixture.mjs";
import { openReader } from "../lib/reader.mjs";

export const name = "Line note tooltip";

const tooltips = (page) => page.ev(`document.querySelectorAll("[data-slot=tooltip-content]").length`);

export const checks = [
  [
    "turning the page and back leaves no Add line note tooltip behind",
    async (page) => {
      await openReader(page, { bookId: LONG_BOOK, position: 20 });
      // Both pages loaded, as when reading back and forth: the page view stays mounted across turns.
      await page.sleep(500);
      await page.press("ArrowLeft");
      await page.sleep(700);
      await page.press("ArrowRight");
      await page.sleep(700);
      for (const still of [false, true]) {
        await page.move(5, 5);
        await page.sleep(600);
        // The last line, lower down a scrolled page.
        const line = await page.ev(`Math.max(...[...document.querySelectorAll("[data-line-chip]")].map((c) => +c.dataset.lineChip))`);
        const chip = `[data-line-chip="${line}"]`;
        await page.ev(`document.querySelector('${chip}').scrollIntoView({ block: "center" })`);
        await page.sleep(500);
        const w = await page.rectOf(`[data-part=matn][data-line="${line}"][data-w="1"]`);
        await page.move(w.cx, w.cy);
        await page.sleep(250);
        const r = await page.rectOf(chip);
        await page.move(r.cx, r.cy);
        await page.waitFor(`!!document.querySelector("[data-slot=tooltip-content]")`, { message: "the Add line note tooltip didn't show" });
        await page.sleep(400);
        await page.press("ArrowLeft");
        await page.sleep(500);
        if (!still) await page.move(w.cx + 200, w.cy + 120);
        await page.sleep(400);
        await page.press("ArrowRight");
        await page.sleep(300);
        if (still) await page.move(w.cx + 200, w.cy + 120);
        await page.sleep(900);
        assert.equal(await page.ev(`new URLSearchParams(location.hash.split("?")[1]).get("p")`), "20", "the arrows didn't come back to the page");
        assert.equal(await tooltips(page), 0, `the tooltip stayed after going back and moving away${still ? ", with the pointer still during the turns" : ""}`);
      }
    },
  ],
];

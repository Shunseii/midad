import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { ROOT } from "../lib/app.mjs";
import { LONG_BOOK } from "../lib/fixture.mjs";
import { openReader } from "../lib/reader.mjs";

export const name = "CLI bookmarks";

const CLI = join(ROOT, "out/cli/midad.mjs");
const cli = (userData, ...argv) =>
  execFileSync(process.execPath, ["--no-warnings", CLI, ...argv], { env: { ...process.env, MIDAD_DB: join(userData, "midad.db") }, stdio: "pipe" }).toString();

const POSITION = 120;
const ribbonOn = `document.querySelector("[data-bookmark-ribbon]")?.dataset.state === "on"`;
const tick = `!!document.querySelector('[data-bookmark-tick="${POSITION}"]')`;

export const checks = [
  [
    "a bookmark added with the CLI shows in the open reader, named, and goes when the CLI removes it",
    async (page, app) => {
      await openReader(page, { bookId: LONG_BOOK, position: POSITION });
      assert.equal(await page.ev(ribbonOn), false, "the page was already bookmarked");
      cli(app.userData, "bookmark", "add", LONG_BOOK, String(POSITION), "--name", "today: start");
      await page.waitFor(`${ribbonOn} && ${tick}`, { timeout: 8000, message: "the CLI's bookmark didn't show without a reload" });
      const listed = JSON.parse(cli(app.userData, "bookmark", "list", LONG_BOOK, "--json"));
      assert.deepEqual(
        listed.filter((b) => b.position === POSITION).map((b) => b.name),
        ["today: start"],
      );
      cli(app.userData, "bookmark", "remove", LONG_BOOK, String(POSITION));
      await page.waitFor(`!(${ribbonOn}) && !(${tick})`, { timeout: 8000, message: "the CLI's removal didn't show without a reload" });
    },
  ],
];

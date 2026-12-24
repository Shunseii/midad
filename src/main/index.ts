import { appendFileSync, existsSync, mkdirSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { app, BrowserWindow, ipcMain, nativeTheme, protocol, session, shell } from "electron";
import { askModel, cutOffRecap, isLostSession, memoryIndex, readingContext, sessionRecap, titlePrompt } from "../shared/ask";
import { ASK_EVENT, IMPORT_PROGRESS, type MidadApi, LIBRARY_CHANGED, REMOTE_CHANGES, SYNC_STATUS, type Theme, UPDATE_STATUS } from "../shared/ipc";
import { createAsk } from "./ask";
import { createScans } from "./scans";
import { createAnnotations } from "./annotations";
import { createBookmarks } from "./bookmarks";
import { createMarkers } from "./markers";
import { createConversations } from "./conversations";
import { type CorpusSource, createCorpusClient } from "./corpus";
import { createDeviceSync } from "./device-sync";
import { createBookRemoval } from "./book-removal";
import { createLibrary } from "./library";
import { createMemories } from "./memories";
import { keyringFor } from "./corpus-credentials";
import { createSettings } from "./settings";
import { startSync } from "./sync-client";
import { openUserStore } from "./user-store";
import { electronUpdateSource } from "./update-source";
import { installDesktopEntry } from "./desktop-entry";
import { createUpdater, updaterMode } from "./updater";
import { allowYoutubeEmbeds, serveTestPlayer } from "./youtube-embed";

app.setName("midad");
// A separate profile (settings + library) for development and testing.
if (process.env.MIDAD_USER_DATA) app.setPath("userData", process.env.MIDAD_USER_DATA);

const userData = app.getPath("userData");

/**
 * The app was called Hamish. Electron creates the new profile folder before this
 * runs, so carry over the app's own data (library, settings, scans) item by item.
 */
const moveLegacyData = () => {
  const legacyDir = join(app.getPath("appData"), "hamish");
  if (!existsSync(legacyDir) || existsSync(join(userData, "midad.db"))) return;
  mkdirSync(userData, { recursive: true });
  const moves: [string, string][] = [
    ["hamish.db", "midad.db"],
    ["hamish.db-wal", "midad.db-wal"],
    ["hamish.db-shm", "midad.db-shm"],
    ["settings.json", "settings.json"],
    ["scans", "scans"],
  ];
  for (const [from, to] of moves) {
    if (existsSync(join(legacyDir, from)) && !existsSync(join(userData, to))) renameSync(join(legacyDir, from), join(userData, to));
  }
};
if (!process.env.MIDAD_USER_DATA) moveLegacyData();
const settings = createSettings({ dir: userData, keyring: keyringFor(process.env), env: process.env });
const moved = settings.migrateToKeyring();
if (moved === "unavailable") console.error("The OS keyring can't be reached: the corpus URL and key stay in settings.json for now.");

const corpusClient = () => {
  const credentials = settings.credentials();
  if (!credentials) throw new Error("The corpus isn't set up yet. Add its API URL and key in Settings.");
  return createCorpusClient(credentials);
};

// Resolved per call so a settings change takes effect without a restart.
const corpus: CorpusSource = {
  getBook: (id) => corpusClient().getBook(id),
  exportBook: (id, options) => corpusClient().exportBook(id, options),
  exportVideo: (id, options) => corpusClient().exportVideo(id, options),
};

const dbPath = join(userData, "midad.db");
const db = new DatabaseSync(dbPath);
// The midad CLI (and Ask AI through it) writes to the same file.
db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
const user = openUserStore({ db, clientId: "app" });
const scansDir = join(userData, "scans");
const notifyLibraryChanged = () => {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(LIBRARY_CHANGED);
};
// A book removed on another device loses its pages after the merge has been announced: say so again.
const library = createLibrary({ db, corpus, scansDir, onBookDropped: notifyLibraryChanged });
const removal = createBookRemoval({ db, scansDir });
const annotations = createAnnotations({ db });
const markers = createMarkers({ db });
const bookmarks = createBookmarks({ db });
const conversations = createConversations({ db });
const memories = createMemories({ db });
const scans = createScans({ dir: scansDir, fetchScan: (input) => corpusClient().fetchScan(input) });

const updaterOn = updaterMode({ isPackaged: app.isPackaged, platform: process.platform, env: process.env }) === "on";
const updater = createUpdater({
  mode: updaterOn ? "on" : "managed",
  currentVersion: app.getVersion(),
  source: updaterOn ? await electronUpdateSource() : null,
  onStatus: (status) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(UPDATE_STATUS, status);
  },
});

/** Answers streaming now; Restart to update waits while there are any. */
let answering = 0;
const setAnswering = (by: number) => {
  answering += by;
  updater.setBusy(answering > 0);
};

/** Each running answer so far, so an error or stop still saves what Claude wrote. */
const streamed = new Map<string, string>();

// Page scans load as <img src="midad-scan://scan/<bookId>/<fileId>">.
protocol.registerSchemesAsPrivileged([{ scheme: "midad-scan", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const ask = createAsk({
  cliPath: join(app.getAppPath(), "out", "cli", "midad.mjs"),
  corpusServerPath: join(app.getAppPath(), "out", "cli", "corpus-mcp.mjs"),
  corpusCredentials: () => {
    try {
      return settings.credentials();
    } catch {
      return null;
    }
  },
  dbPath,
  scansDir: join(userData, "scans"),
  workDir: join(userData, "ask"),
  // Kept to find out when and how Claude Code's result goes wrong.
  onMismatch: (texts) => appendFileSync(join(userData, "ask", "answer-mismatch.log"), `${JSON.stringify({ at: new Date().toISOString(), ...texts })}\n`),
  onEvent: (requestId, event) => {
    if (event.kind === "delta") streamed.set(requestId, (streamed.get(requestId) ?? "") + event.text);
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(ASK_EVENT, requestId, event);
  },
});

const handlers: MidadApi = {
  "settings.get": async () => settings.get(),
  "settings.save": async (input) => settings.save(input),
  "settings.test": async ({ endpoint, key }) => {
    const stored = settings.credentials();
    const resolvedKey = key?.trim() || stored?.key;
    if (!endpoint.trim() || !resolvedKey) return { ok: false, message: "Enter the API URL and key." };
    try {
      await createCorpusClient({ endpoint, key: resolvedKey }).ping();
      return { ok: true };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  },
  "corpus.listBooks": async () => corpusClient().listBooks(),
  "corpus.listVideos": async () => corpusClient().listVideos(),
  "library.list": () => library.listBooks(),
  "library.elsewhere": () => library.waitingBooks(),
  "library.get": (bookId) => library.getBook(bookId),
  "library.page": (input) => library.getPage(input),
  "library.import": (input) =>
    library.importBook({
      ...input,
      onProgress: (progress) => {
        for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IMPORT_PROGRESS, input.corpusBookId, progress);
      },
    }),
  "library.previewSync": (input) => library.previewSync(input),
  "library.sync": (input) => library.syncBook(input),
  "library.setProgress": (input) => library.setProgress(input),
  "library.firstLine": (input) => library.getFirstLine(input),
  "library.removalPreview": (input) => removal.preview(input),
  "library.remove": (input) => removal.remove(input),
  "library.setPinned": (input) => library.setPinned(input),
  "annotations.list": (input) => annotations.listForPage(input),
  "annotations.bookMarks": (input) => annotations.bookMarks(input),
  "highlights.add": (input) => annotations.addHighlight(input),
  "highlights.remove": (input) => annotations.removeHighlight(input),
  "notes.add": (input) => annotations.addNote(input),
  "notes.update": (input) => annotations.updateNote(input),
  "notes.delete": (input) => annotations.deleteNote(input),
  "harakat.set": (input) => annotations.setHarakat(input),
  "harakat.remove": (input) => annotations.removeHarakat(input),
  "harakat.clear": (input) => annotations.clearHarakat(input),
  "marker.get": (input) => markers.get(input),
  "marker.set": (input) => markers.set(input),
  "marker.clear": (input) => markers.clear(input),
  "bookmarks.list": (input) => bookmarks.list(input),
  "bookmarks.set": (input) => bookmarks.set(input),
  "bookmarks.remove": (input) => bookmarks.remove(input),
  "ai.ask": async ({ requestId, bookId, position, question, quotes, sessionId, model: requested, cutOff: stoppedTurns = [] }) => {
    const model = askModel(requested);
    const book = await library.getBook(bookId);
    const page = await library.getPage({ bookId, position });
    if (!book || !page) throw new Error("That page isn't in the library.");
    const { pageNote } = await annotations.listForPage({ bookId, position });
    const context = readingContext({ bookId, title: book.title, position, number: page.number, quotes, pageNote: pageNote?.body ?? null, kind: book.kind });
    const cutOff = cutOffRecap(stoppedTurns);
    const prompt = [context, cutOff, question].filter(Boolean).join("\n\n");
    // A new Claude session starts knowing what Ask AI remembers about the reader.
    const opening = async (before: string) => [before, memoryIndex({ memories: await memories.list({ filter: { global: true, bookId } }) }), prompt].filter(Boolean).join("\n\n");
    setAnswering(1);
    try {
      const result = await ask.ask({ requestId, bookId, prompt: sessionId ? prompt : await opening(""), sessionId, model, kind: book.kind }).then(
        (answer) => ({ ...answer, restarted: false }),
        async (err: unknown) => {
          // A session Claude no longer has (cleared or from another machine): carry on in a new one, told what was said so far.
          if (!sessionId || !(err instanceof Error) || !isLostSession(err.message)) throw err;
          streamed.delete(requestId);
          const recap = sessionRecap(await conversations.earlierTurns({ turnId: requestId }));
          const answer = await ask.ask({ requestId, bookId, prompt: await opening(recap), sessionId: null, model, kind: book.kind });
          return { ...answer, restarted: true };
        },
      );
      await conversations.finishTurn({ id: requestId, answer: result.text, sessionId: result.sessionId });
      return result;
    } catch (err) {
      await conversations.finishTurn({ id: requestId, answer: streamed.get(requestId) ?? "", error: err instanceof Error ? err.message : String(err) });
      throw err;
    } finally {
      streamed.delete(requestId);
      setAnswering(-1);
    }
  },
  "ai.cancel": async (input) => ask.cancel(input),
  "conversations.list": (input) => conversations.list(input),
  "conversations.latest": (input) => conversations.latest(input),
  "conversations.get": (input) => conversations.get(input),
  "conversations.addTurn": (input) => conversations.addTurn(input),
  "conversations.remove": (input) => conversations.remove(input),
  "conversations.save": (input) => conversations.save(input),
  "conversations.rename": (input) => conversations.rename(input),
  "conversations.nameWithClaude": async ({ id }) => {
    const conversation = await conversations.get({ id });
    if (!conversation) throw new Error("That conversation isn't saved.");
    const book = await library.getBook(conversation.bookId);
    const title = await ask.nameConversation({ prompt: titlePrompt({ bookTitle: book?.title ?? "a classical Arabic book", turns: conversation.turns }) });
    await conversations.rename({ id, title });
    return title;
  },
  "memories.list": () => memories.list(),
  "memories.update": (input) => memories.update(input),
  "memories.remove": (input) => memories.remove(input),
  "memories.restore": (input) => memories.restore(input),
  "app.setTheme": async ({ theme }) => {
    settings.saveTheme(theme);
    applyTheme(theme);
  },
  "sync.settings": async () => deviceSync.settings(),
  "sync.status": async () => deviceSync.status(),
  "sync.connect": (input) => deviceSync.connect(input),
  "sync.disconnect": () => deviceSync.disconnect(),
  "sync.dismissClockWarning": async () => deviceSync.dismissClockWarning(),
  "update.status": async () => updater.status(),
  "update.check": () => updater.check(),
  "update.restart": async () => updater.restart(),
};

/** Tells the windows a merge changed the library: first what it changed, so undo forgets it, then to refetch. */
const announceMerge = () => {
  const changes = user.takeRemoteChanges();
  const any = Object.values(changes).some((list) => list.length > 0);
  for (const win of BrowserWindow.getAllWindows()) {
    if (any) win.webContents.send(REMOTE_CHANGES, changes);
    win.webContents.send(LIBRARY_CHANGED);
  }
};

const deviceSync = createDeviceSync({
  settings,
  env: process.env,
  start: ({ url, token, onStatus }) => startSync({ user, url, token, onRemoteChange: announceMerge, onStatus }),
  onStatus: (status) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(SYNC_STATUS, status);
  },
});

// data_version changes only when another connection (the midad CLI) commits.
const dataVersion = () => (db.prepare("PRAGMA data_version").get() as { data_version: number }).data_version;
let seenVersion = dataVersion();
setInterval(() => {
  let version: number;
  try {
    version = dataVersion();
  } catch {
    return;
  }
  if (version === seenVersion) return;
  seenVersion = version;
  // The CLI or the corpus MCP server saved its copy of the user store: merge it in.
  try {
    user.mergeOthers();
  } catch (err) {
    console.error("Couldn't merge another process's changes:", err);
  }
  announceMerge();
}, 1000);

for (const [channel, handler] of Object.entries(handlers)) {
  ipcMain.handle(channel, (_event, arg) => (handler as (a: unknown) => unknown)(arg));
}

/** The page background from src/styles/tokens.css, so the window never flashes white before the page paints. */
const windowBackground = () => (nativeTheme.shouldUseDarkColors ? "#13120F" : "#F6F3EC");

const applyTheme = (theme: Theme) => {
  nativeTheme.themeSource = theme;
  for (const win of BrowserWindow.getAllWindows()) win.setBackgroundColor(windowBackground());
};

const createWindow = () => {
  nativeTheme.themeSource = settings.theme();
  const win = new BrowserWindow({
    show: false,
    backgroundColor: windowBackground(),
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    title: "Midad",
    icon: join(app.getAppPath(), "resources", "icon.png"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  win.once("ready-to-show", () => win.show());

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http")) void shell.openExternal(url);
    return { action: "deny" };
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void win.loadFile(join(import.meta.dirname, "../renderer/index.html"));
  }
};

void app.whenReady().then(() => {
  // After ready: safeStorage can't decrypt the token before.
  void deviceSync.apply();
  updater.start();
  if (process.platform === "linux" && app.isPackaged && process.env.APPIMAGE) {
    try {
      installDesktopEntry({ appImage: process.env.APPIMAGE, iconsDir: join(app.getAppPath(), "resources"), dataHome: process.env.XDG_DATA_HOME || join(homedir(), ".local", "share") });
    } catch (err) {
      console.error("Couldn't add Midad to the app menu:", err);
    }
  }
  allowYoutubeEmbeds(session.defaultSession);
  if (process.env.MIDAD_TEST_YOUTUBE_PLAYER) serveTestPlayer({ session: session.defaultSession, page: process.env.MIDAD_TEST_YOUTUBE_PLAYER });
  protocol.handle("midad-scan", async (request) => {
    const [bookId = "", fileId = ""] = new URL(request.url).pathname.split("/").filter(Boolean).map(decodeURIComponent);
    try {
      const scan = await scans.get({ bookId, fileId });
      return new Response(Buffer.from(scan.bytes), { headers: { "content-type": scan.contentType, "cache-control": "max-age=31536000" } });
    } catch (err) {
      return new Response(err instanceof Error ? err.message : String(err), { status: 502 });
    }
  });
  nativeTheme.on("updated", () => {
    for (const win of BrowserWindow.getAllWindows()) win.setBackgroundColor(windowBackground());
  });
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

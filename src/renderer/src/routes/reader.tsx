import { DevicesIndicator } from "../components/devices";
import { ArrowDown, ArrowLeft, ArrowUp, Bookmark, ChevronLeft, ChevronRight, Copy, ExternalLink, FileImage, List, MonitorPlay, NotebookPen, PanelLeftClose, PanelLeftOpen, Play, Search, Sparkles, TextQuote, Trash2, X } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { type CSSProperties, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { existingNoteFor, type Highlight, type HighlightColor, type LetterRef, type LineRef, lineRefOf, linesLabel, lineSpan, type Note, type NoteTarget, type PageAnnotations, type Part, quoteSpan, type Span, spanContains, spansOverlap } from "../../../shared/annotations";
import { markFromKey, mergeMarks } from "../../../shared/harakat";
import { moveTarget, takesHarakat } from "../lib/letter-target";
import type { BookDetail, Bookmark as SavedBookmark, ScrollAnchor, StoredPage } from "../../../shared/library";
import { DisplayMenu, stepScale, WHEEL_STEP, ZOOM_SHOWN_MS, ZoomLevel } from "../components/display-menu";
import { InlinePanel, SideSheet } from "../components/side-sheet";
import { SidePanel, SidePanelBody } from "../components/side-panel";
import { withoutNoteMarkers } from "../lib/footnotes";
import { useMediaQuery } from "../lib/media";
import { NoteEditor, NoteLayer, NotePeek, NoteRowPeek, SelectionToolbar } from "../components/annotation-popovers";
import { AnnotationsPanel, type NoteDraft, noteWhere, type PanelTab, spanLabel } from "../components/annotations-panel";
import { rangeRect } from "../components/line-range-layer";
import { AskHeader, AskPanel, type Quote, useAskConversation } from "../components/ask-panel";
import { PageScrubber } from "../components/page-scrubber";
import { CLOSED_FIND, FindBar, type FindState, revealMatch, useFindHighlights } from "../components/find-bar";
import { findOnPage } from "../../../shared/find";
import { citeSpans } from "../../../shared/ask";
import { ScanPane, ScanSlot } from "../components/scan-pane";
import { VideoPane } from "../components/video-pane";
import { VideoTranscript } from "../components/video-transcript";
import { type PlaybackAway, useReadAlong } from "../lib/read-along";
import type { VirtualSegments } from "../lib/virtual-segments";
import { PLAYING, type PlayerControls, type PlayerReport } from "../lib/youtube-player";
import { mediaTimeAt, neighbourWordMs, playheadFraction, wordStart } from "../../../shared/video";
import { watchUrl } from "../../../shared/youtube";
import {
  caretNear,
  letterAtSelectionStart,
  type NoteMarkTarget,
  PageView,
  type PointerSelection,
  rectWithGlosses,
  rowOfWord,
  screenRows,
  type SelectionAnchor,
  selectByPointer,
  selectionCoversWord,
  selectSpan,
  spanFromSelection,
  toWordPoint,
  wordElement,
  type WordTarget,
} from "../components/page-view";
import { HighlighterOff } from "../components/icons";
import { PageContextMenu, type PageMenuGroup } from "../components/page-context-menu";
import { hasPageMenu, pageMenuHit, type PageMenuTargets, pageMenuTargets } from "../lib/page-menu";
import { autoScrollStep, granularityFor } from "../lib/pointer-selection";
import { IconButton, Segmented, Skeleton, Toast, ToastAction, cx } from "../components/ui";
import { rememberCopy } from "../lib/copied";
import { tintWords } from "../lib/reveal";
import { entryIndexFor, visibleEntries } from "../lib/contents";
import { arabicNumber, clockTime } from "../lib/format";
import { type BookmarkState, createUndoStack, type MarkerAt, type UndoStack } from "../lib/undo";
import { midad, keys, useAnnotationActions, useAnnotations, useBook, useBookmarks, useBookMarks, useMarker, usePage, useSetBookmark, useSetMarker, useWaitingBooks } from "../lib/midad";
import { BookmarkList, BookmarkRibbon } from "../components/bookmarks";
import { COVER_TRANSITION_MS, markClosingBook } from "../components/book-cover";
import { bookmarkFolio } from "../lib/bookmarks";
import { usePref } from "../lib/prefs";
import { NOTE_PEEK_DELAY_MS, useFocusMode, useGlossMode, useHighlightStyle, useNoteIcons, useNoteOpen, useNotePeekDelay, usePageWidth } from "../lib/appearance";
import { pageBalance } from "../lib/focus";
import { useChromeHover } from "../lib/use-chrome-hover";
import { useFocusChrome, useSteadyWhileHidden } from "../lib/use-focus-chrome";
import { switchListInTransition } from "../lib/view-transition";
import { scrollByStep } from "../lib/scroll-step";
import { useKeybindings } from "../lib/use-keybindings";
import { shortcutKeys, shortcutLabel, withShortcut } from "../lib/keymap";
import { neighbourPages } from "../lib/neighbours";
import { continuesBurst, firstFullyVisible, nearestWord, restoredScrollTop, wordSelector } from "../lib/zoom-anchor";
import { arrival, pageMemory, type PagePlace, type PageRef } from "../lib/page-memory";

interface TocEntry {
  /** The page number printed in the book, when the page has one. */
  number: number | null;
  /** When the segment starts, for a video. */
  startMs: number | null;
  text: string;
  level: number;
  position: number;
}

/** How long the selection toolbar stays after Copy, so its check can be seen. */
const COPIED_HOLD_MS = 600;

/** Deeper headings are left out until the contents can fold them under their chapter. */
const TOP_LEVEL = 2;

/**
 * The book's own index of topics when it has one Midad can read; otherwise its top-level headings,
 * then its running headers for books without headings.
 */
const tableOfContents = (book: BookDetail): TocEntry[] => contentsEntries(book).map((entry) => ({ ...entry, text: withoutNoteMarkers(entry.text) }));

const contentsEntries = (book: BookDetail): TocEntry[] => {
  if (book.index) return book.index.map((e) => ({ text: e.text, level: TOP_LEVEL, position: e.position, number: e.number, startMs: book.pages[e.position - 1]?.startMs ?? null }));
  const headings = book.pages.flatMap((p) =>
    p.headings.filter((h) => h.level <= TOP_LEVEL).map((h) => ({ text: h.text, level: h.level, position: p.position, number: p.number, startMs: p.startMs })),
  );
  if (headings.length > 0) return headings;
  return book.pages
    .filter((p, i) => p.header && p.header !== book.pages[i - 1]?.header)
    .map((p) => ({ text: p.header ?? "", level: 2, position: p.position, number: p.number, startMs: p.startMs }));
};

const CONTENTS_WIDTH = 264;
/** Room for the Contents | Bookmarks tabs and the close button. */
const CONTENTS_MIN = 256;
const CONTENTS_MAX = 420;
const PANEL_WIDTH = 400;
/** Room for the side panel's tabs or Ask AI's buttons, and the close button. */
const PANEL_MIN = 320;
/** Ask AI opens wider than highlights and notes, until the reader sizes it themselves. */
const ASK_WIDTH = 560;
const ASK_EXTRA = 120;

type Toolbar =
  | { mode: "selection"; span: Span; rect: DOMRect; text: string }
  | { mode: "highlight"; highlight: Highlight; rect: DOMRect };

/** The page's right-click menu: the selection it was opened on, or the highlight and note under the pointer. */
interface PageMenuState {
  point: { x: number; y: number };
  selection: { span: Span; rect: DOMRect; text: string } | null;
  targets: PageMenuTargets | null;
  /** On a lecture video, when the word under the pointer (or the selection's first word) is spoken, in ms. */
  spokenAt: number | null;
}

interface NoteState {
  note: Note | null;
  span: Span;
  rect: DOMRect;
  /** Hovering shows a read-only peek; clicking it (or adding a note) edits. A row lists every note ending on one row. */
  mode: "peek" | "edit" | "row";
  /** In row mode, the notes on the row. */
  row?: Note[];
  /** A new line note: saved on the whole line (or lines) rather than on its words. */
  line?: LineRef;
  /** Which side of its anchor the layer opens on: a range note peeks above its lines so they stay in view. */
  side?: "top" | "bottom";
}

interface Point {
  x: number;
  y: number;
}

/** What a link into the reader can ask for: where to scroll the page once it has loaded, by offset or by a word. */
/** `launched`: Midad reopened straight into the book, so the layout comes back exactly as it was left. */
/** `ask`: a question to open Ask AI with, in a new conversation, once the page is showing. */
export type ReaderState = ({ scrollTop: number } | { anchor: ScrollAnchor } | { scrollTop?: never; anchor?: never }) & { launched?: boolean; ask?: string };

/** How long scrolling has to settle before the place on the page is saved. */
const SAVE_PLACE_MS = 400;

/** Where a selection's fixed end was: its node and offset, and, inside a word, that word point as a key. */
interface SelectionMark {
  node: Node | null;
  offset: number;
  word: string | null;
}

/** A word held in place while the text size changes, and how far below the top of the page's view it was. */
interface ZoomAnchor {
  selector: string;
  offset: number;
  at: number;
}

const sameLines = (a: number[], b: number[]) => a.length === b.length && a.every((line, i) => line === b[i]);

/** Longer than the column's width transition, in case its transitionend never comes. */
const WIDTH_FOLLOW_MAX_MS = 600;

/** The first whole word of `root` at the top of the view, and how far below the view's top it sits. */
const topWordAnchor = ({ root, view }: { root: HTMLElement; view: DOMRect }): ScrollAnchor | null => {
  const words = [...root.querySelectorAll<HTMLElement>("[data-w]")];
  const word = words[firstFullyVisible({ words: words.map((w) => w.getBoundingClientRect()), view })];
  const { part, line, w } = word?.dataset ?? {};
  if (!word || (part !== "matn" && part !== "hashiya")) return null;
  return { part, line: Number(line), word: Number(w), offset: word.getBoundingClientRect().top - view.top };
};

const focusInNoteEditor =() => document.activeElement?.closest('[role="dialog"][aria-label="Note"]') != null;

/** Scrolls to the first of some spans and tints the words of all of them for a moment. */
const revealSpans = ({ root, spans }: { root: HTMLElement | null; spans: Span[] }) => {
  if (!root) return;
  const words = [...root.querySelectorAll<HTMLElement>("[data-part][data-w]")].filter((el) => {
    const line = Number(el.dataset.line);
    const word = Number(el.dataset.w);
    return spans.some((span) => {
      if (el.dataset.part !== span.part) return false;
      const afterStart = line > span.start.line || (line === span.start.line && word >= span.start.word);
      const beforeEnd = line < span.end.line || (line === span.end.line && word <= span.end.word);
      return afterStart && beforeEnd;
    });
  });
  words[0]?.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  tintWords(words);
};

interface LineRange {
  part: Part;
  from: number;
  to: number;
}

/** An Ask AI citation or pasted quote: whole lines, or with `phrase` or `words`, part of them. */
type Citation = LineRange & { words: { from: number; to: number } | null; phrase: string | null };

const revealCitation = ({ root, cite, page }: { root: HTMLElement | null; cite: Citation; page: StoredPage["page"] | undefined }) => {
  const spans = page ? citeSpans({ cite, page }) : [];
  if (spans.length) revealSpans({ root, spans });
  else if (!cite.phrase && !cite.words) revealLines({ root, ...cite });
};

/** Scrolls to some lines and tints their words for a moment, the same band a cited phrase gets. */
const revealLines = ({ root, part, from, to }: LineRange & { root: HTMLElement | null }) => {
  const words = [...(root?.querySelectorAll<HTMLElement>(`[data-part="${part}"][data-w]`) ?? [])].filter((el) => {
    const line = Number(el.dataset.line);
    return line >= from && line <= to;
  });
  words[0]?.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  tintWords(words);
};

/** Scrolls to the screen row a word is on and tints that row for a moment. */
const revealRow = ({ root, part, line, word }: { root: HTMLElement | null; part: Part; line: number; word: number }) => {
  const block = root?.querySelector<HTMLElement>(`[data-line-block="${part}-${line}"]`);
  if (!block) return;
  const rows = screenRows(block);
  const row = rowOfWord(rows, word);
  const next = row && rows[rows.indexOf(row) + 1];
  const onRow = [...block.querySelectorAll<HTMLElement>("[data-w]")].filter((el) => {
    const w = Number(el.dataset.w);
    return row !== null && w >= row.word && (!next || w < next.word);
  });
  onRow[0]?.scrollIntoView({ block: "center" });
  tintWords(onRow);
};

/** How much of a line must show before it counts as on screen. */
const SEEN_PX = 24;

/** The matn lines of `root` at least partly on screen in the view. */
const linesOnScreen = ({ root, view }: { root: HTMLElement; view: DOMRect }): number[] => {
  return [...root.querySelectorAll<HTMLElement>('[data-line-block^="matn-"]')].flatMap((el) => {
    const r = el.getBoundingClientRect();
    const seen = Math.min(r.bottom, view.bottom) - Math.max(r.top, view.top);
    return seen >= Math.min(SEEN_PX, r.height) ? [Number(el.dataset.lineBlock?.slice("matn-".length))] : [];
  });
};

/**
 * The block behind the contents entries on screen. It slides between entries
 * as the reader moves through the book instead of jumping.
 */
const useActiveIndicator = (active: number[]) => {
  const list = useRef<HTMLDivElement>(null);
  const followed = useRef(false);
  const [box, setBox] = useState<{ top: number; height: number; animate: boolean } | null>(null);
  const first = active.length ? Math.min(...active) : -1;
  const last = active.length ? Math.max(...active) : -1;
  // Resizing the panel rewraps the titles: measure again, in place.
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    // It also fires once when it starts watching; the chapter change above already measured, and may be sliding.
    let started = false;
    const observer = new ResizeObserver(() => {
      if (!started) {
        started = true;
        return;
      }
      const items = el.querySelectorAll<HTMLElement>("[data-entry]");
      const top = items[first];
      const bottom = items[last];
      if (top && bottom) setBox({ top: top.offsetTop, height: bottom.offsetTop + bottom.offsetHeight - top.offsetTop, animate: false });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [first, last]);
  useLayoutEffect(() => {
    const items = list.current?.querySelectorAll<HTMLElement>("[data-entry]");
    const top = items?.[first];
    const bottom = items?.[last];
    if (!top || !bottom) {
      setBox(null);
      // Before the first heading nothing is current: go back to the start of the list.
      const scroller = list.current?.closest<HTMLElement>(".overflow-y-auto");
      const smooth = followed.current && !matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (scroller && scroller.scrollTop > 0) scroller.scrollTo({ top: 0, behavior: smooth ? "smooth" : "instant" });
      return;
    }
    setBox((prev) => ({ top: top.offsetTop, height: bottom.offsetTop + bottom.offsetHeight - top.offsetTop, animate: prev !== null }));
    // Follow the reader: bring the current chapter into view when it's scrolled out, at once when the list opens.
    const scroller = top.closest<HTMLElement>(".overflow-y-auto");
    if (!scroller) return;
    const view = scroller.getBoundingClientRect();
    const at = top.getBoundingClientRect();
    if (at.top >= view.top && at.bottom <= view.bottom) return;
    const smooth = followed.current && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    scroller.scrollTo({ top: scroller.scrollTop + at.top - view.top - (view.height - at.height) / 2, behavior: smooth ? "smooth" : "instant" });
  }, [first, last]);
  useEffect(() => {
    followed.current = true;
  }, []);
  return { list, box };
};

export type SidebarTab = "contents" | "bookmarks";

const SIDEBAR_TABS: { value: SidebarTab; label: string }[] = [
  { value: "contents", label: "Contents" },
  { value: "bookmarks", label: "Bookmarks" },
];

/** The left sidebar: the book's contents, or its bookmarks. */
const ContentsRail = ({
  entries,
  active,
  onGo,
  tab,
  onTab,
  bookmarks,
  width,
  onResize,
  onResetSize,
  onClose,
}: {
  entries: TocEntry[];
  /** The entries whose text is on screen. */
  active: number[];
  onGo: (position: number) => void;
  tab: SidebarTab;
  onTab: (tab: SidebarTab) => void;
  bookmarks: ReactNode;
  width: number;
  onResize: (width: number) => void;
  onResetSize: () => void;
  onClose: () => void;
}) => (
  <SidePanel
    side="left"
    as="nav"
    label={tab === "contents" ? "Contents" : "Bookmarks"}
    width={width}
    onResize={onResize}
    onResetSize={onResetSize}
    header={
      <>
        <Segmented<SidebarTab>
          label="Sidebar"
          value={tab}
          onChange={(next) => switchListInTransition({ list: "sidebar", order: SIDEBAR_TABS.map((t) => t.value), from: tab, to: next, apply: onTab })}
          options={SIDEBAR_TABS}
          fullWidth
          className="min-w-0 flex-1"
        />
        <IconButton icon={X} label="Hide contents" onClick={onClose} />
      </>
    }
  >
    {/* Keyed by tab, so each list starts at its top. */}
    <SidePanelBody key={tab} switchList="sidebar" className="gap-0.5 px-4 py-4">
      {tab === "contents" ? <ContentsList entries={entries} active={active} onGo={onGo} /> : bookmarks}
    </SidePanelBody>
  </SidePanel>
);

const ContentsList = ({ entries, active, onGo }: { entries: TocEntry[]; active: number[]; onGo: (position: number) => void }) => {
  const { list, box } = useActiveIndicator(active);
  return (
    <>
      {entries.length === 0 && <p className="px-2.5 text-xs text-ink-3">This book has no chapter headings.</p>}
      <div ref={list} className="relative flex flex-col gap-0.5">
        {box && (
          <span
            aria-hidden
            style={{ translate: `0 ${box.top}px`, height: box.height }}
            className={cx(
              "pointer-events-none absolute inset-x-0 top-0 rounded-lg bg-accent-soft",
              box.animate && "transition-[translate,height] duration-slide ease-move motion-reduce:transition-none",
            )}
          />
        )}
        {entries.map((e, i) => (
          <button
            key={`${e.position}-${i}`}
            type="button"
            data-entry
            aria-current={active.includes(i) ? "location" : undefined}
            onClick={() => onGo(e.position)}
            className={cx(
              "relative flex items-center gap-2 rounded-lg px-2.5 py-1 text-left transition-colors",
              active.includes(i) ? "text-accent" : "text-ink-2 hover:bg-ink/5 hover:text-ink",
              e.level > 2 && "pl-5",
            )}
          >
            <span className="ar text-ar-small text-ink-3">{e.startMs !== null ? clockTime(e.startMs) : arabicNumber(e.number ?? e.position)}</span>
            <span className="ar flex-1 text-right text-ar-small">{e.text}</span>
          </button>
        ))}
      </div>
    </>
  );
};

/**
 * What focus mode leaves of the chrome: a thin line along the top that shows
 * how far through the book the reader is (filling right to left). It fades in
 * as the bars step aside.
 */
const FocusTrace = ({ shown, progress }: { shown: boolean; progress: number }) => (
  <div aria-hidden data-state={shown ? "shown" : "hidden"} className="group/trace pointer-events-none absolute inset-0 z-30">
    <div className="absolute inset-x-0 top-0 h-0.5 bg-line opacity-0 transition-opacity duration-panel ease-sheet group-data-[state=shown]/trace:opacity-100">
      <div style={{ transform: `scaleX(${progress})` }} className="h-full origin-right bg-accent" />
    </div>
  </div>
);

export const ReaderRoute = () => {
  const { bookId = "" } = useParams();
  const [search, setSearch] = useSearchParams();
  const book = useBook(bookId);
  const waiting = useWaitingBooks();
  const navigate = useNavigate();
  // A book removed while open (from the midad CLI, or on another device) goes back to the library.
  const hadBook = useRef(false);
  useEffect(() => {
    hadBook.current = false;
  }, [bookId]);
  useEffect(() => {
    if (book.data) hadBook.current = true;
    else if (book.data === null && hadBook.current) void navigate("/", { replace: true, viewTransition: true });
  }, [book.data, navigate]);
  // Wide windows show contents and the side panel beside the text (remembered);
  // narrower ones slide them over the page, closed until asked for.
  const wide = useMediaQuery("(min-width: 80rem)");
  const [contentsPref, setContentsPref] = usePref({ key: "reader.contentsOpen", fallback: true });
  const [contentsSheet, setContentsSheet] = useState(false);
  const contentsOpen = wide ? contentsPref : contentsSheet;
  const setContentsOpen = wide ? setContentsPref : setContentsSheet;
  const [showHarakat, setShowHarakat] = usePref({ key: "reader.showHarakat", fallback: true });
  const [showMine] = usePref({ key: "reader.showMine", fallback: true });
  const [lineNumbers] = usePref({ key: "reader.lineNumbers", fallback: true });
  const [glosses] = useGlossMode();
  const [hashiyaMarkers] = usePref({ key: "reader.hashiyaMarkers", fallback: true });
  const [noteIcons] = useNoteIcons();
  const [textScale, setTextScale] = usePref({ key: "reader.textScale", fallback: 1 });
  const [showScan, setShowScan] = usePref({ key: "reader.showScan", fallback: false });
  const [showVideo, setShowVideo] = usePref({ key: "reader.showVideo", fallback: true });
  const [skipSeconds, setSkipSeconds] = usePref({ key: "reader.videoSkip", fallback: 10 });
  /** Whether the transcript follows the spoken word; scrolling by hand turns it off for the session. */
  const [follow, setFollow] = useState(true);
  const [playbackAway, setPlaybackAway] = useState<PlaybackAway>(null);
  const [playMs, setPlayMs] = useState<number | null>(null);
  /** On a video, the segment under the reading point, which is the reader's position. */
  const [viewSegment, setViewSegment] = useState<{ bookId: string; position: number } | null>(null);
  const [, setTranscriptRange] = useState<{ first: number; last: number } | null>(null);
  const transcript = useRef<VirtualSegments | null>(null);
  const pinned = useRef(false);
  /** Scrolling the transcript by hand: it stops following the video, and the segment under the reading point is the reader's. */
  const scrollByHand = () => {
    pinned.current = false;
    setFollow(false);
    setToolbar(null);
    setPageMenu(null);
  };
  const latestReport = useRef<PlayerReport | null>(null);
  const player = useRef<PlayerControls | null>(null);
  /** A word to play from once the player has loaded, when it was hidden as "Play from here" was picked. */
  const pendingPlay = useRef<number | null>(null);
  const [target, setTarget] = useState<LetterRef | null>(null);
  useEffect(() => {
    if (!showHarakat || !showMine) setTarget(null);
  }, [showHarakat, showMine]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [panelPref, setPanelPref] = usePref({ key: "reader.panelOpen", fallback: false });
  const [panelSheet, setPanelSheet] = useState(false);
  const panelOpen = wide ? panelPref : panelSheet;
  const setPanelOpen = wide ? setPanelPref : setPanelSheet;
  const [panelWidth, setPanelWidth] = usePref({ key: "reader.panelWidth", fallback: PANEL_WIDTH });
  const [savedContentsWidth, setContentsWidth] = usePref({ key: "reader.contentsWidth", fallback: CONTENTS_WIDTH });
  // Widths saved before the minimums grew still open wide enough for the panels' headers.
  const contentsWidth = Math.max(savedContentsWidth, CONTENTS_MIN);
  const [panelTab, setPanelTab] = usePref<PanelTab>({ key: "reader.panelTab", fallback: "highlights" });
  const [annotationsTab, setAnnotationsTab] = usePref<Exclude<PanelTab, "ask">>({ key: "reader.annotationsTab", fallback: "highlights" });
  const [askWidth, setAskWidth] = usePref<number | null>({ key: "reader.askWidth", fallback: null });
  const asking = panelTab === "ask";
  // Ask AI only opens when asked for: a book opens with it closed, even if it was open last time.
  // Reopening Midad into the book it was left on keeps it as it was.
  const launched = (useLocation().state as ReaderState | null)?.launched === true;
  const askOpenAtLoad = useRef({ asking, panelPref, setPanelPref, launched });
  askOpenAtLoad.current = { asking, panelPref, setPanelPref, launched };
  useEffect(() => {
    const { asking: wasAsking, panelPref: wasOpen, setPanelPref: close, launched: keep } = askOpenAtLoad.current;
    if (wasAsking && wasOpen && !keep) close(false);
  }, [bookId]);
  const sideWidth = Math.max(asking ? (askWidth ?? Math.max(ASK_WIDTH, panelWidth + ASK_EXTRA)) : panelWidth, PANEL_MIN);
  const setSideWidth = asking ? setAskWidth : setPanelWidth;
  const [toolbar, setToolbar] = useState<Toolbar | null>(null);
  const openTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(openTimer.current), []);
  const [notePeekDelay] = useNotePeekDelay();
  const [noteOpen] = useNoteOpen();
  const toolbarNow = useRef(toolbar);
  toolbarNow.current = toolbar;
  const [removal, setRemoval] = useState<{ id: number; message: string } | null>(null);
  // A highlight just made is drawn in like a marker; this clears once that has played.
  const [freshHighlight, setFreshHighlight] = useState<string | null>(null);
  const freshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const drawIn = (id: string) => {
    setFreshHighlight(id);
    clearTimeout(freshTimer.current);
    freshTimer.current = setTimeout(() => setFreshHighlight(null), 1000);
  };
  // Kept after closing so the toolbar can animate out with its content.
  const lastToolbar = useRef<Toolbar | null>(null);
  if (toolbar) lastToolbar.current = toolbar;
  const [noteEditor, setNoteEditor] = useState<NoteState | null>(null);
  const [pageMenu, setPageMenu] = useState<PageMenuState | null>(null);
  // Kept after closing so the menu can animate out with its items.
  const lastPageMenu = useRef<PageMenuState | null>(null);
  if (pageMenu) lastPageMenu.current = pageMenu;
  // Kept after closing so the popover can animate out with its content.
  const lastNote = useRef<NoteState | null>(null);
  if (noteEditor) lastNote.current = noteEditor;
  const [entryTint, setEntryTint] = useState<string | null>(null);
  const [markTint, setMarkTint] = useState<readonly string[]>([]);
  const [panelEditTint, setPanelEditTint] = useState<string | null>(null);
  /** A page or line note being written in the Notes tab; dropped when the page turns. */
  const [noteDraft, setNoteDraft] = useState<{ position: number; draft: NoteDraft } | null>(null);
  const tinted = useMemo<ReadonlySet<string>>(() => {
    const fromLayer = !noteEditor
      ? []
      : noteEditor.mode === "row"
        ? entryTint
          ? [entryTint]
          : (noteEditor.row ?? []).map((n) => n.id)
        : noteEditor.note
          ? [noteEditor.note.id]
          : [];
    return new Set([...fromLayer, ...markTint, ...(panelEditTint ? [panelEditTint] : [])]);
  }, [noteEditor, entryTint, markTint, panelEditTint]);
  /** The page's scroll area: a book's page, or a video's whole transcript. */
  const scroller = useRef<HTMLDivElement>(null);
  const positionNow = useRef(0);
  const videoNow = useRef(false);
  /** Where the current page's words are: the scroll area for a book, the current segment's wrapper for a video. */
  const pageRoot = useMemo<{ current: HTMLDivElement | null }>(
    () => ({
      get current() {
        const s = scroller.current;
        return videoNow.current ? (s?.querySelector<HTMLDivElement>(`[data-segment="${positionNow.current}"]`) ?? null) : s;
      },
      set current(_: HTMLDivElement | null) {},
    }),
    [],
  );
  const scrubberBar = useRef<HTMLDivElement>(null);
  const pointerInNote = useRef(false);
  const leftNote = useRef(false);
  // A popover that closes under the pointer never sees it leave.
  if (!noteEditor) {
    pointerInNote.current = false;
    leftNote.current = false;
  }
  const reselect = useRef<Span | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const marker = useMarker(bookId);
  const setMarker = useSetMarker(bookId);
  const bookmarks = useBookmarks(bookId);
  const setBookmark = useSetBookmark(bookId);
  const [sidebarTab, setSidebarTab] = usePref<SidebarTab>({ key: "reader.sidebarTab", fallback: "contents" });
  const pendingReveal = useRef<(Citation & { position: number }) | null>(null);
  const pendingRow = useRef<{ position: number; part: Part; line: number; word: number } | null>(null);
  const arrivedWith = useLocation().state as ReaderState | null;
  const pendingScroll = useRef(arrivedWith && "scrollTop" in arrivedWith ? arrivedWith.scrollTop : null);
  const pendingPlace = useRef(arrivedWith && "anchor" in arrivedWith ? arrivedWith.anchor : null);
  const conversation = useAskConversation({ bookId });
  const client = useQueryClient();
  const [find, setFind] = useState<FindState>(CLOSED_FIND);
  const [findFocus, setFindFocus] = useState(0);

  const total = book.data?.pageCount ?? 0;
  const fromUrl = Number(search.get("p"));
  const isVideo = book.data?.kind === "video";
  // Opening a book returns to its last-read marker; without one, to the last page viewed.
  const opened = fromUrl >= 1 ? fromUrl : (marker.data?.position ?? book.data?.progress?.position ?? 1);
  const position = isVideo && viewSegment?.bookId === bookId ? viewSegment.position : opened;
  positionNow.current = position;
  videoNow.current = isVideo;
  const page = usePage({ bookId, position });
  const annotations = useAnnotations({ bookId, position });
  const actions = useAnnotationActions({ bookId, position });
  const bookMarks = useBookMarks(bookId);
  const toc = useMemo(() => (book.data ? tableOfContents(book.data) : []), [book.data]);
  const youtubeId = book.data?.kind === "video" ? book.data.youtubeId : null;
  const videoShown = youtubeId !== null && showVideo;
  const scanShown = youtubeId === null && showScan && !!page.data;
  const segment = book.data?.pages[position - 1];
  // Load the pages either side ahead of time, so a page turn's snapshot never catches a loading page.
  useEffect(() => {
    for (const p of neighbourPages({ position, total: book.data?.pageCount ?? 0 })) {
      void client.prefetchQuery({ queryKey: keys.page(bookId, p), queryFn: () => midad["library.page"]({ bookId, position: p }) });
      void client.prefetchQuery({ queryKey: keys.annotations(bookId, p), queryFn: () => midad["annotations.list"]({ bookId, position: p }) });
    }
  }, [client, bookId, position, book.data?.pageCount]);
  const findMatches = useMemo(
    () => (find.open && page.data ? findOnPage({ page: page.data.page, query: find.query, options: find.options }) : []),
    [find.open, find.query, find.options, page.data],
  );
  const activeMatch = findMatches.length ? Math.min(find.active, findMatches.length - 1) : 0;
  useFindHighlights({ root: pageRoot, matches: findMatches, active: activeMatch, open: find.open });
  const latestMatches = useRef(findMatches);
  latestMatches.current = findMatches;
  useEffect(() => {
    if (find.open) revealMatch({ root: pageRoot.current, span: latestMatches.current[activeMatch] });
  }, [find.open, find.query, find.options, activeMatch, page.data]);
  const stepMatch = (by: 1 | -1) => {
    const count = findMatches.length;
    if (count) setFind((f) => ({ ...f, active: (activeMatch + by + count) % count }));
  };
  const openFind = () => {
    setFind((f) => ({ ...f, open: true }));
    setFindFocus((n) => n + 1);
  };
  const closeFind = () => {
    setFind((f) => ({ ...f, open: false }));
    if (document.activeElement instanceof HTMLElement && document.activeElement.closest('[role="search"]')) document.activeElement.blur();
  };
  const chapterTitle = toc[entryIndexFor(toc, position)]?.text ?? null;
  const [chosenWidth] = usePageWidth();
  // Lags the choice by a render, so the reading place is picked in the old column before it changes.
  const [pageWidth, setPageWidth] = useState(chosenWidth);
  const [highlightStyle] = useHighlightStyle();
  const [onScreen, setOnScreen] = useState<{ position: number; lines: number[] }>({ position, lines: [] });
  const measureFrame = useRef(0);
  const measureOnScreen = useCallback(() => {
    cancelAnimationFrame(measureFrame.current);
    measureFrame.current = requestAnimationFrame(() => {
      const root = pageRoot.current;
      const view = scroller.current?.getBoundingClientRect();
      if (!root || !view) return;
      const lines = linesOnScreen({ root, view });
      // A resize (the side panel sliding, say) fires every frame; only a change in what's on screen needs a render.
      setOnScreen((current) => (current.position === position && sameLines(current.lines, lines) ? current : { position, lines }));
    });
  }, [position]);
  useLayoutEffect(() => {
    measureOnScreen();
    const root = scroller.current;
    if (!root) return;
    const resized = new ResizeObserver(measureOnScreen);
    resized.observe(root);
    return () => resized.disconnect();
  }, [measureOnScreen, page.data, textScale, showHarakat]);
  const activeEntries = useMemo(
    () =>
      visibleEntries({
        entries: toc,
        position,
        headingLines: page.data?.position === position ? page.data.page.matn.flatMap((b) => (b.kind === "heading" ? [b.line] : [])) : [],
        visibleLines: onScreen.position === position ? onScreen.lines : [],
      }),
    [toc, position, page.data, onScreen],
  );

  const go = useCallback(
    (next: number) => {
      if (next < 1 || next > total) return;
      if (isVideo) {
        // A video's transcript scrolls to the segment; going somewhere by hand stops following the video.
        // Until the reader scrolls, they stay on the segment gone to, whatever its neighbours' heights turn out to be.
        setFollow(false);
        pinned.current = true;
        transcript.current?.scrollToIndex({ index: next - 1 });
        setViewSegment({ bookId, position: next });
        return;
      }
      if (next === position) return;
      // The book reads right to left: the next page comes in from the left.
      document.documentElement.dataset.turn = next > position ? "forward" : "back";
      setSearch({ p: String(next) }, { replace: true, viewTransition: true });
    },
    [total, position, setSearch, isVideo, bookId],
  );

  // A video keeps its segment in the address, as a book keeps its page, without a page turn's transition.
  // An address changed from outside (a link, the CLI) goes to its segment instead.
  const addressed = useRef<number | null>(null);
  useEffect(() => {
    const asked = Number(search.get("p"));
    if (!isVideo || viewSegment?.bookId !== bookId) {
      addressed.current = asked;
      return;
    }
    if (asked === viewSegment.position) return;
    if (asked >= 1 && asked <= total && asked !== addressed.current) {
      addressed.current = asked;
      transcript.current?.scrollToIndex({ index: asked - 1 });
      setFollow(false);
      pinned.current = true;
      setViewSegment({ bookId, position: asked });
      return;
    }
    addressed.current = viewSegment.position;
    setSearch({ p: String(viewSegment.position) }, { replace: true });
  }, [isVideo, viewSegment, bookId, search, setSearch, total]);

  const pageOf = useCallback((at: number) => client.getQueryData<StoredPage | null>(keys.page(bookId, at)) ?? undefined, [client, bookId]);
  const heldNow = useRef<() => boolean>(() => false);
  useReadAlong({
    active: videoShown,
    latest: latestReport,
    pages: book.data?.pages ?? [],
    pageOf,
    scroller,
    transcript,
    follow,
    held: () => heldNow.current(),
    onTime: setPlayMs,
    onAway: setPlaybackAway,
  });

  // While the transcript follows the video, the reader is on the segment being spoken.
  const spoken = isVideo && playMs !== null ? (book.data?.pages.findLast((p) => p.startMs !== null && p.startMs <= playMs)?.position ?? null) : null;
  const followingSpoken = follow && spoken !== null;
  useEffect(() => {
    if (followingSpoken && spoken !== positionNow.current && !heldNow.current()) setViewSegment({ bookId, position: spoken });
  }, [followingSpoken, spoken, bookId]);

  /** The video's time now, from the player's last report. */
  const videoTime = () => {
    const r = latestReport.current;
    return r ? mediaTimeAt({ sample: { time: r.time, playing: r.state === PLAYING, rate: r.rate, at: r.at }, now: performance.now() }) : 0;
  };

  /** Seeks the video, and brings the transcript back to the spoken word. */
  const seekTo = (ms: number) => {
    if (!player.current || !videoShown) return playFrom(ms);
    setFollow(true);
    player.current.seekTo(Math.max(ms, 0) / 1000);
  };

  const skipBy = (direction: -1 | 1) => seekTo(videoTime() + direction * skipSeconds * 1000);

  /** Jumps to the start of the word before (or after) the one being spoken, into the next segment when it's the last. */
  const stepWord = (direction: -1 | 1) => {
    const ms = videoTime();
    const segments = book.data?.pages ?? [];
    const here = segments.findLast((p) => p.startMs !== null && p.startMs <= ms) ?? segments[0];
    if (!here) return;
    const timing = pageOf(here.position)?.timing;
    const within = timing ? neighbourWordMs({ wordTimes: timing.wordTimes, ms, direction }) : null;
    if (within !== null) return seekTo(within);
    const next = segments[here.position - 1 + direction];
    if (!next || next.startMs === null) return;
    const times = pageOf(next.position)?.timing?.wordTimes;
    seekTo(direction < 0 && times && times.length >= 2 ? (times[times.length - 2] ?? next.startMs) : next.startMs);
  };

  const togglePlay = () => {
    const controls = player.current;
    if (!controls || !videoShown) return setShowVideo(true);
    if (latestReport.current?.state === PLAYING) controls.pause();
    else {
      setFollow(true);
      controls.play();
    }
  };

  const onPlayerReport = (report: PlayerReport) => {
    // Playing, from YouTube's own controls too, brings the transcript back to the spoken word.
    if (report.state === PLAYING && latestReport.current?.state !== PLAYING) {
      setFollow(true);
      pinned.current = false;
    }
    latestReport.current = report;
    const at = pendingPlay.current;
    if (at === null || !player.current) return;
    pendingPlay.current = null;
    player.current.seekTo(at / 1000);
    player.current.play();
  };

  const playFrom = (ms: number) => {
    setFollow(true);
    if (player.current && videoShown) {
      player.current.seekTo(ms / 1000);
      player.current.play();
    } else {
      pendingPlay.current = ms;
      setShowVideo(true);
    }
  };

  /** When a word on this page is spoken, for a lecture video's page. */
  const spokenAt = ({ part, line, word }: { part: Part; line: number; word: number }) =>
    part === "matn" && page.data?.timing ? wordStart({ page: page.data.page, timing: page.data.timing, line, word }) : null;

  const dismiss = useCallback(() => {
    setToolbar(null);
    setNoteEditor(null);
    setPageMenu(null);
    setTarget(null);
    setRemoval(null);
  }, []);

  useEffect(dismiss, [position, dismiss]);
  useEffect(() => setFind((f) => ({ ...f, active: 0 })), [position]);
  // The library names its cover and marks the opening; once the transition has played, page turns use their own name again.
  useEffect(() => {
    const timer = setTimeout(() => delete document.documentElement.dataset.opening, COVER_TRANSITION_MS);
    return () => clearTimeout(timer);
  }, []);

  // Leaving the reader is a screen change, not a page turn.
  useEffect(
    () => () => {
      delete document.documentElement.dataset.turn;
    },
    [],
  );

  const resumed = useRef(false);
  useEffect(() => {
    if (resumed.current || !marker.isSuccess) return;
    resumed.current = true;
    if (!fromUrl && marker.data) pendingRow.current = marker.data;
  }, [marker.isSuccess, marker.data, fromUrl]);

  // A page comes back where it was left this session, or else starts at its top. A navigation with its own
  // target (a citation, the marker's row, a launch or Settings place) goes there instead, as does opening the book.
  const shownPage = page.data?.position;
  const shownBook = page.data?.bookId;
  const lastShownPage = useRef<PageRef | null>(null);
  useLayoutEffect(() => {
    // A video's transcript is one scroll: its segments don't come back to places of their own.
    if (shownPage === undefined || shownBook === undefined || videoNow.current) return;
    const last = lastShownPage.current;
    if (last?.bookId === shownBook && last.position === shownPage) return;
    lastShownPage.current = { bookId: shownBook, position: shownPage };
    const hasTarget =
      pendingReveal.current?.position === shownPage || pendingRow.current?.position === shownPage || pendingScroll.current !== null || pendingPlace.current !== null;
    const next = arrival({ page: { bookId: shownBook, position: shownPage }, opening: last === null, hasTarget, memory: pageMemory });
    if (next.kind === "restore") restorePlace(next.place);
    else if (next.kind === "top") scroller.current?.scrollTo({ top: 0 });
  }, [shownPage, shownBook]);

  useEffect(() => {
    // A video's segment can only be reached once the transcript has rendered it.
    if (isVideo && !pageRoot.current) return;
    const reveal = pendingReveal.current;
    if (reveal && page.data?.position === reveal.position) {
      pendingReveal.current = null;
      requestAnimationFrame(() => revealCitation({ root: pageRoot.current, cite: reveal, page: page.data?.page }));
    }
    const scrollTop = pendingScroll.current;
    if (scrollTop !== null && page.data?.position === position) {
      pendingScroll.current = null;
      if (!isVideo) requestAnimationFrame(() => scroller.current?.scrollTo({ top: scrollTop }));
    }
    const place = pendingPlace.current;
    if (place && page.data?.position === position) {
      pendingPlace.current = null;
      // The saved word only lands in the right spot once the page's fonts have laid it out.
      void document.fonts.ready.then(() => requestAnimationFrame(() => holdAnchor({ selector: wordSelector(place), offset: place.offset })));
    }
    const row = pendingRow.current;
    if (row && page.data?.position === row.position) {
      pendingRow.current = null;
      requestAnimationFrame(() => revealRow({ root: pageRoot.current, ...row }));
    }
  });

  const citeLines = ({ position: at, ...cite }: Citation & { position: number }) => {
    // A sheet covers the page, so step out of the way to show where the citation points.
    if (!wide) setPanelOpen(false);
    if (at === position) revealCitation({ root: pageRoot.current, cite, page: page.data?.page });
    else {
      pendingReveal.current = { position: at, ...cite };
      go(at);
    }
  };

  /**
   * Switches the side panel between the annotations and Ask AI. While it's on
   * screen the whole panel slides across, like a list switch: Ask AI's button
   * sits right of the annotations', so it comes in from the right.
   */
  const switchPanelTab = (next: PanelTab) => {
    const group = (tab: PanelTab) => (tab === "ask" ? "ask" : "annotations");
    const onScreen = panelOpen && (!wide || (panelShown && !focused));
    if (!onScreen || group(next) === group(panelTab)) {
      setPanelTab(next);
      return;
    }
    switchListInTransition({ list: "panel", order: ["annotations", "ask"], from: group(panelTab), to: group(next), apply: () => setPanelTab(next) });
  };

  /** Opens Ask AI; a passage asked about goes into the composer as a quote. */
  const openAsk = (quote: Quote | null) => {
    if (quote) conversation.quoteInComposer(quote);
    switchPanelTab("ask");
    setPanelOpen(true);
    setAskShown(true);
  };

  // Arriving with a question (Fix with Ask AI after a sync) asks it in a new conversation the reader watches.
  // The question is taken out of the history entry, so coming back to it doesn't ask again.
  const location = useLocation();
  const arrivedAsk = useRef(arrivedWith?.ask ?? null);
  useEffect(() => {
    const question = arrivedAsk.current;
    if (!question || !book.data) return;
    arrivedAsk.current = null;
    conversation.startNew();
    openAsk(null);
    void conversation.ask({ question, position, quotes: [] });
    const { ask: _, ...rest } = arrivedWith ?? {};
    void navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: rest });
  });

  const markerAt = (): MarkerAt => {
    const m = marker.data;
    return m ? { position: m.position, part: m.part, line: m.line, word: m.word } : null;
  };

  const markRow = (at: { part: Part; line: number; word: number }) => void edits().setMarker({ before: markerAt(), after: { position, ...at } });

  /** Closes the note shortly, unless the pointer comes back. Leaving the popover itself closes even the editor. */
  const scheduleNoteClose = ({ left = false }: { left?: boolean } = {}) => {
    // Words the pointer crosses on its way out reschedule the close; they mustn't drop the "left the popover" reason.
    leftNote.current ||= left;
    clearTimeout(closeTimer.current);
    // The peek sits right under the word, so leaving it needs only a moment's grace: enough to cross
    // the gap to the next word of the same note, never as long as the wait to open one.
    closeTimer.current = setTimeout(
      () => {
        if (pointerInNote.current) return;
        if (leftNote.current || !focusInNoteEditor()) setNoteEditor(null);
      },
      leftNote.current ? 120 : 150,
    );
  };

  const onWordHover = (target: WordTarget, note: Note | null) => {
    clearTimeout(openTimer.current);
    if (!note) {
      if (noteEditor && noteEditor.mode !== "edit") scheduleNoteClose();
      return;
    }
    clearTimeout(closeTimer.current);
    if (toolbar || pageMenu || focusInNoteEditor() || noteEditor?.note?.id === note.id) return;
    // With notes opened by a click, hovering only switches a peek that's already showing.
    if (noteOpen === "click" && noteEditor?.mode !== "peek") return;
    if (noteEditor?.mode === "edit" && pointerInNote.current) return;
    // Right under the word, over any glosses there, so the pointer has no gap to cross into it.
    const open = () => setNoteEditor({ note, span: note.span, rect: target.element.getBoundingClientRect(), mode: "peek" });
    // The wait only guards against passing over a word; once a peek is showing, the next note follows at once.
    const wait = noteEditor ? 0 : NOTE_PEEK_DELAY_MS[notePeekDelay];
    if (wait === 0) open();
    else openTimer.current = setTimeout(open, wait);
  };

  /** A margin mark's notes as the note layer shows them: one note's peek or editor, or the row's list. */
  const noteMarkState = ({ notes, anchor }: NoteMarkTarget, single: "peek" | "edit"): NoteState | null => {
    const [first] = notes;
    if (!first) return null;
    return notes.length === 1 ? { note: first, span: first.span, rect: anchor, mode: single } : { note: null, span: first.span, rect: anchor, mode: "row", row: notes };
  };
  const sameNotes = (a: NoteState | null, b: NoteState) =>
    a?.mode === b.mode && a.note?.id === b.note?.id && (a.row ?? []).map((n) => n.id).join() === (b.row ?? []).map((n) => n.id).join();

  const noteMarkHandlers = {
    /** Hovering a margin mark only tints its notes' words; clicking opens them. */
    onHover: (target: NoteMarkTarget | null) => setMarkTint(target ? target.notes.map((n) => n.id) : []),
    /** Hovering a range's bracket, rail or icon washes its lines and peeks it (several overlapping: lists them). */
    onPeek: (target: NoteMarkTarget | null) => {
      clearTimeout(openTimer.current);
      setMarkTint(target ? target.notes.map((n) => n.id) : []);
      if (!target) {
        if (noteEditor && noteEditor.mode !== "edit") scheduleNoteClose();
        return;
      }
      clearTimeout(closeTimer.current);
      const next = noteMarkState(target, "peek");
      if (!next || toolbar || pageMenu || focusInNoteEditor() || sameNotes(noteEditor, next)) return;
      if (noteOpen === "click" && noteEditor?.mode !== "peek") return;
      if (noteEditor?.mode === "edit" && pointerInNote.current) return;
      const open = () => setNoteEditor({ ...next, side: next.mode === "peek" ? "top" : "bottom" });
      const wait = noteEditor ? 0 : NOTE_PEEK_DELAY_MS[notePeekDelay];
      if (wait === 0) open();
      else openTimer.current = setTimeout(open, wait);
    },
    onOpen: (target: NoteMarkTarget) => {
      clearTimeout(closeTimer.current);
      clearTimeout(openTimer.current);
      setToolbar(null);
      const next = noteMarkState(target, "edit");
      if (next && !sameNotes(noteEditor, next)) setNoteEditor(next);
    },
  };

  const onWordClick = ({ target: word, highlight, note }: { target: WordTarget; highlight: Highlight | null; note: Note | null }) => {
    if (!window.getSelection()?.isCollapsed) return;
    if (word.letter !== null) {
      const ref = { part: word.part, line: word.ref.line, word: word.ref.word, letter: word.letter };
      // Marks the reader can't see can't be edited: with harakat (or their own) hidden, a click picks no letter.
      const takes = showHarakat && showMine && page.data && takesHarakat({ page: page.data.page, ref });
      // Words aren't focusable, so a text field (the Ask AI composer) would keep the keys meant for the letter.
      if (takes && document.activeElement instanceof HTMLElement && (document.activeElement.isContentEditable || document.activeElement.matches("input, textarea"))) {
        document.activeElement.blur();
      }
      setTarget(takes ? ref : null);
    }
    if (noteOpen === "click" && note) {
      if (noteEditor?.note?.id === note.id) return;
      clearTimeout(closeTimer.current);
      setToolbar(null);
      setNoteEditor({ note, span: note.span, rect: word.element.getBoundingClientRect(), mode: "peek" });
      return;
    }
    if (!highlight) return;
    setNoteEditor(null);
    setToolbar({ mode: "highlight", highlight, rect: rectWithGlosses(word.element) });
  };

  /**
   * The page runs mouse selection itself, as the browser does on plain text: a press selects from
   * its point, a double-click by words and a triple-click by lines, a drag carries on at that size,
   * the view scrolls when a drag nears its edge, and Shift+press extends from where the selection
   * started. The browser can't be left to it: a press can redraw the word under it (the letter
   * cursor comes and goes), which drops its selection, and a press off the text selects nothing.
   * The pointer is always taken to the nearest word, so a drag never runs out into the panels.
   */
  const pointerSelection = useRef<PointerSelection | null>(null);
  // Where the selection's fixed end was left after the last press, to tell whether anything has moved it since.
  const selectionMark = useRef<SelectionMark | null>(null);
  const dragging = useRef(false);
  const endDrag = useRef<() => void>(() => {});
  const selectionEnd = useRef(() => {});

  const anchorOf = (point: { node: Node; offset: number }): SelectionAnchor => {
    const word = toWordPoint(point);
    return word ? { word } : { raw: point };
  };
  // Also held by word and characters, so a redrawn word (the letter cursor) still counts as the same place.
  const markOf = (selection: Selection): SelectionMark => {
    const point = selection.anchorNode && toWordPoint({ node: selection.anchorNode, offset: selection.anchorOffset });
    return { node: selection.anchorNode, offset: selection.anchorOffset, word: point ? JSON.stringify(point) : null };
  };

  /** What a Shift+press extends from: the last press's start and size while the selection is still the one it made. */
  const shiftAnchor = (selection: Selection): PointerSelection => {
    const last = pointerSelection.current;
    const was = selectionMark.current;
    const now = markOf(selection);
    const kept = was && ((was.node === now.node && was.offset === now.offset) || (was.word !== null && was.word === now.word));
    if (last && kept) return last;
    return { granularity: "char", anchor: anchorOf({ node: selection.anchorNode as Node, offset: selection.anchorOffset }) };
  };

  const startPointerSelection = ({ e, root, extend }: { e: React.MouseEvent<HTMLElement>; root: HTMLElement; extend: PointerSelection | null }) => {
    const press = caretNear({ root, x: e.clientX, y: e.clientY });
    const selection = window.getSelection();
    const pressedWord = press && (press.node instanceof Element ? press.node : press.node.parentElement)?.closest<HTMLElement>("[data-w]");
    if (!press || !selection || !pressedWord) return;
    e.preventDefault();
    endDrag.current();
    const focusable = scroller.current ?? root;
    if (document.activeElement !== focusable) focusable.focus({ preventScroll: true });
    const pressed = e.target as Element;
    const gesture: PointerSelection = extend ?? {
      granularity: granularityFor({ clicks: e.detail, onWord: !!pressed.closest("[data-w]"), onLine: !!pressed.closest("[data-line-block]") }),
      anchor: anchorOf(press),
      word: { part: pressedWord.dataset.part as Part, ref: { line: Number(pressedWord.dataset.line), word: Number(pressedWord.dataset.w) } },
    };
    pointerSelection.current = gesture;
    const select = (x: number, y: number) => {
      const focus = caretNear({ root, x, y });
      if (focus) selectByPointer({ root, selection, gesture, focus });
    };
    select(e.clientX, e.clientY);
    // Dropping the letter cursor redraws its word and loses what was just selected; put a word or line back afterwards.
    if (target && gesture.granularity !== "char") reselect.current = spanFromSelection(root)?.span ?? null;

    let pointer = { x: e.clientX, y: e.clientY };
    let frame = 0;
    let scrolled = false;
    const area = scroller.current ?? root;
    const scroll = () => {
      const view = area.getBoundingClientRect();
      // The scrubber covers the foot of the page while it shows; the text ends above it.
      const bottom = Math.min(view.bottom, scrubberBar.current?.getBoundingClientRect().top ?? view.bottom);
      const step = autoScrollStep({ y: pointer.y, top: view.top, bottom });
      if (step !== 0) {
        area.scrollTop += step;
        scrolled = true;
      }
      frame = requestAnimationFrame(scroll);
    };
    const onScroll = () => select(pointer.x, pointer.y);
    const move = (ev: MouseEvent) => {
      // The release can be missed (outside the window, say): a move with the button up ends the drag.
      if (ev.buttons % 2 === 0) return end();
      pointer = { x: ev.clientX, y: ev.clientY };
      select(pointer.x, pointer.y);
    };
    const end = () => {
      if (!dragging.current) return;
      dragging.current = false;
      cancelAnimationFrame(frame);
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", end);
      window.removeEventListener("blur", end);
      area.removeEventListener("scroll", onScroll);
      const finish = () => {
        selectionEnd.current();
        selectionMark.current = markOf(selection);
      };
      // The last scroll step's event is still to come, and a scroll puts the toolbar away; open it after.
      if (scrolled) requestAnimationFrame(finish);
      else finish();
    };
    dragging.current = true;
    endDrag.current = end;
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", end);
    window.addEventListener("blur", end);
    area.addEventListener("scroll", onScroll);
    frame = requestAnimationFrame(scroll);
  };

  /**
   * While the button is down, the margin controls inside each line stop taking
   * the pointer. Otherwise a drag that runs into the margin past a line's start
   * lands on them, and the browser reads that as the end of the line, so the
   * selection flips to the other way.
   */
  const markDragging = (root: HTMLElement) => {
    root.dataset.dragging = "";
    window.addEventListener("mouseup", () => delete root.dataset.dragging, { once: true, capture: true });
  };

  const onMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    goalX.current = null;
    setMenuOpen(false);
    const root = pageRoot.current;
    const selection = window.getSelection();
    // A plain click leaves a caret, which Shift+press extends from too.
    const extend = e.shiftKey && selection?.anchorNode && root?.contains(selection.anchorNode) ? shiftAnchor(selection) : null;
    dismiss();
    if (e.button !== 0 || !root || !(e.target instanceof Element)) return;
    markDragging(root);
    if (e.target.closest("[data-gloss-label], [role=link], button, a, input, textarea")) return;
    // As in the browser, a press on the selection keeps it until the release, so it can be dragged out as text.
    if (!extend && e.detail === 1 && e.target.closest("[data-w][data-in-selection], [data-space][data-in-selection]")) return;
    startPointerSelection({ e, root, extend });
  };

  /**
   * The browser only moves a selection with the keyboard in editable text, so the page does it
   * for its own selection. Words are the smallest step, since a selection snaps to whole words.
   */
  // The column Shift+↑/↓ keep to across rows, as a text field does; any other move forgets it.
  const goalX = useRef<number | null>(null);

  const extendSelection = (step: { direction: "left" | "right" | "backward" | "forward"; granularity: "word" | "lineboundary" } | { lines: 1 | -1 }) => {
    const root = pageRoot.current;
    const selection = window.getSelection();
    // A selection shrunk back to nothing keeps its place, so it can grow again past where it started, as in a text field.
    if (!root || !selection || selection.rangeCount === 0 || !selection.focusNode || !root.contains(selection.focusNode)) return false;
    if ("lines" in step) extendByLine({ root, selection, lines: step.lines });
    else {
      goalX.current = null;
      const before = JSON.stringify(spanFromSelection(root)?.span ?? null);
      // A step can land on a line break or the selection's start without changing the words; take another.
      for (let tries = 0; tries < 3; tries++) {
        selection.modify("extend", step.direction, step.granularity);
        if (!selection.isCollapsed && JSON.stringify(spanFromSelection(root)?.span ?? null) !== before) break;
      }
    }
    onSelectionEnd();
  };

  /** Moves the selection's moving end to the word in the row above or below, at the same column. */
  const extendByLine = ({ root, selection, lines }: { root: HTMLElement; selection: Selection; lines: 1 | -1 }) => {
    const range = selection.getRangeAt(0);
    const backward = !range.collapsed && range.startContainer === selection.focusNode && range.startOffset === selection.focusOffset;
    const picked = spanFromSelection(root);
    const at = (part: string, ref: { line: number; word: number }) => root.querySelector<HTMLElement>(`[data-part="${part}"][data-line="${ref.line}"][data-w="${ref.word}"]`);
    const focusNode = selection.focusNode as Node;
    const from = picked
      ? at(picked.span.part, backward ? picked.span.start : picked.span.end)
      : (focusNode instanceof Element ? focusNode : focusNode.parentElement)?.closest<HTMLElement>("[data-w]");
    if (!from) return;
    const here = from.getBoundingClientRect();
    const x = goalX.current ?? (here.left + here.right) / 2;
    const words = [...root.querySelectorAll<HTMLElement>("[data-w]")].map((el) => ({ el, r: el.getBoundingClientRect() }));
    const beyond = words.filter(({ r }) => (lines > 0 ? r.top >= here.bottom - here.height / 3 : r.bottom <= here.top + here.height / 3));
    if (beyond.length === 0) return;
    const rowEdge = lines > 0 ? Math.min(...beyond.map(({ r }) => r.top)) : Math.max(...beyond.map(({ r }) => r.bottom));
    const row = beyond.filter(({ r }) => (lines > 0 ? Math.abs(r.top - rowEdge) : Math.abs(r.bottom - rowEdge)) < here.height / 2);
    const gap = ({ r }: { r: DOMRect }) => (x < r.left ? r.left - x : x > r.right ? x - r.right : 0);
    const target = row.reduce((best, w) => (gap(w) < gap(best) ? w : best)).el;
    const parent = target.parentNode;
    if (!parent || !selection.anchorNode) return;
    const index = [...parent.childNodes].indexOf(target);
    // The moving end takes in the target word: after it when it lies past the fixed end, before it when it comes first.
    const anchor = document.createRange();
    anchor.setStart(selection.anchorNode, selection.anchorOffset);
    const targetFirst = anchor.comparePoint(parent, index) < 0;
    selection.extend(parent, targetFirst ? index : index + 1);
    goalX.current = x;
  };

  /**
   * Moves focus to the region beside the one it's in: contents, page, side panel, left to right.
   * Closed or hidden panels are skipped; at either end it stays put.
   */
  const moveRegion = (step: -1 | 1) => {
    const order = ["contents", "page", "side"] as const;
    const open = order.filter((name) => {
      const el = document.querySelector<HTMLElement>(`[data-region="${name}"]`);
      return el && el.offsetWidth > 0 && !el.closest("[inert], [data-focus=hidden]");
    });
    const here = (document.activeElement?.closest<HTMLElement>("[data-region]")?.dataset.region ?? "page") as (typeof order)[number];
    const next = open[open.indexOf(here) + step];
    if (!next) return;
    const region = document.querySelector<HTMLElement>(`[data-region="${next}"]`);
    if (!region) return;
    const target =
      next === "page"
        ? region
        : (region.querySelector<HTMLElement>("[role=textbox][aria-multiline]") ??
          region.querySelector<HTMLElement>("[aria-current]:is(button, a, [tabindex])") ??
          region.querySelector<HTMLElement>("button:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])"));
    target?.focus();
  };

  /** Selects every word of the page, main text and ḥāshiya, and nothing around it. */
  const selectPage = () => {
    const root = pageRoot.current;
    const words = root?.querySelectorAll<HTMLElement>("[data-w]");
    const first = words?.[0];
    const last = words?.[words.length - 1];
    if (!root || !first || !last) return false;
    const range = document.createRange();
    range.setStartBefore(first);
    range.setEndAfter(last);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    onSelectionEnd();
  };

  /**
   * The page paints any word a selection touches as wholly selected; the selection itself, which is
   * what gets copied, is fitted to match, so a copy never stops partway through a word or carries
   * a stray space at either end.
   */
  const snapToWords = ({ root, span, range }: { root: HTMLElement; span: Span; range: Range }) => {
    const at = (ref: { line: number; word: number }) => root.querySelector<HTMLElement>(`[data-part="${span.part}"][data-line="${ref.line}"][data-w="${ref.word}"]`);
    const first = at(span.start);
    const last = at(span.end);
    const selection = window.getSelection();
    if (!first?.parentNode || !last?.parentNode || !selection) return;
    const whole = document.createRange();
    whole.setStartBefore(first);
    whole.setEndAfter(last);
    // A selection reaching on into the ḥāshiya keeps its end there.
    const reachesOn = [...root.querySelectorAll(`[data-w]:not([data-part="${span.part}"])`)].some((w) => range.intersectsNode(w) && whole.comparePoint(w, 0) > 0);
    if (reachesOn && range.compareBoundaryPoints(Range.END_TO_END, whole) > 0) whole.setEnd(range.endContainer, range.endOffset);
    if (range.compareBoundaryPoints(Range.START_TO_START, whole) === 0 && range.compareBoundaryPoints(Range.END_TO_END, whole) === 0) return;
    // Keeps which end moves, so Shift+arrows carry on from the same side.
    const backward = selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset && !range.collapsed;
    if (backward) selection.setBaseAndExtent(whole.endContainer, whole.endOffset, whole.startContainer, whole.startOffset);
    else selection.setBaseAndExtent(whole.startContainer, whole.startOffset, whole.endContainer, whole.endOffset);
  };

  const onSelectionEnd = () => {
    const root = pageRoot.current;
    const picked = root && spanFromSelection(root);
    if (!picked) {
      if (toolbar?.mode === "selection") setToolbar(null);
      return;
    }
    setNoteEditor(null);
    const { start, end, part } = picked.span;
    const range = window.getSelection()?.getRangeAt(0);
    const word = root.querySelector<HTMLElement>(`[data-part="${part}"][data-line="${start.line}"][data-w="${start.word}"]`);
    const insideOneWord = start.line === end.line && start.word === end.word && range && word && !selectionCoversWord({ range, word });
    if (!insideOneWord && range) snapToWords({ root, span: picked.span, range });
    setToolbar({ mode: "selection", ...picked, text: window.getSelection()?.toString() ?? "" });
    if (insideOneWord) {
      const letter = letterAtSelectionStart(root);
      if (letter !== null) setTarget({ part, line: start.line, word: start.word, letter });
    } else if (target) {
      // Dropping the letter cursor re-renders the word and loses the selection, so put it back afterwards.
      reselect.current = picked.span;
      setTarget(null);
    }
  };
  selectionEnd.current = onSelectionEnd;

  useLayoutEffect(() => {
    const span = reselect.current;
    reselect.current = null;
    if (span && pageRoot.current) selectSpan({ root: pageRoot.current, span });
  });

  const mineAt = (ref: LetterRef) =>
    annotations.data?.harakat.find(
      (h) => !h.stale && h.part === ref.part && h.line === ref.line && h.word === ref.word && h.letter === ref.letter,
    )?.marks ?? "";

  // Undo and redo cover every edit on the current page; the stack starts over on a new page.
  const latestActions = useRef(actions);
  latestActions.current = actions;
  const latestSetMarker = useRef(setMarker);
  latestSetMarker.current = setMarker;
  const latestSetBookmark = useRef(setBookmark);
  latestSetBookmark.current = setBookmark;
  const undoStack = useRef<{ position: number; stack: UndoStack } | null>(null);
  const edits = (): UndoStack => {
    if (undoStack.current?.position !== position) {
      const a = () => latestActions.current;
      undoStack.current = {
        position,
        stack: createUndoStack({
          addHighlight: async (input) => (await a().addHighlight(input)).id,
          removeHighlight: (id) => a().removeHighlight(id),
          addNote: async (input) => (await a().addNote(input)).id,
          updateNote: (input) => a().updateNote(input),
          deleteNote: (id) => a().deleteNote(id),
          setMarks: ({ ref, marks }) => (marks ? a().setHarakat({ ...ref, marks }) : a().removeHarakat(ref)),
          clearMarks: (span) => a().clearHarakat(span),
          setMarker: (at) => latestSetMarker.current(at),
          setBookmark: (input) => latestSetBookmark.current(input),
        }),
      };
    }
    return undoStack.current.stack;
  };

  // A merge from the CLI or another device changed something: undo forgets entries naming it.
  useEffect(
    () =>
      window.midadEvents.onRemoteChanges((changes) => {
        const open = undoStack.current;
        if (!open) return;
        void open.stack.forget({
          highlights: new Set(changes.highlights),
          notes: new Set(changes.notes),
          letters: changes.harakat.filter((l) => l.bookId === bookId && l.position === open.position),
          marker: changes.markers.includes(bookId),
          bookmarkPositions: new Set(changes.bookmarks.filter((b) => b.bookId === bookId).map((b) => b.position)),
        });
      }),
    [bookId],
  );

  const editMarks = (ref: LetterRef, after: string) => void edits().setMarks({ ref, before: mineAt(ref), after });

  const typeMark = (ref: LetterRef, typed: string) => editMarks(ref, mergeMarks({ existing: mineAt(ref), typed }));

  const announceRemoval = (message: string) => setRemoval({ id: Date.now(), message });

  const pageBookmark = bookmarks.data?.find((b) => b.position === position) ?? null;
  const savedState = (b: SavedBookmark): BookmarkState => ({ name: b.name, createdAt: b.createdAt });
  const removeBookmark = (b: SavedBookmark) => {
    void edits().setBookmark({ position: b.position, before: savedState(b), after: null });
    announceRemoval("Bookmark removed");
  };
  const renameBookmark = ({ bookmark, name }: { bookmark: SavedBookmark; name: string }) =>
    void edits().setBookmark({ position: bookmark.position, before: savedState(bookmark), after: { name, createdAt: bookmark.createdAt } });
  const toggleBookmark = () => {
    if (!book.data || position < 1 || position > total) return;
    if (pageBookmark) removeBookmark(pageBookmark);
    else void edits().setBookmark({ position, before: null, after: { name: null } });
  };

  const removeHighlight = (id: string) => {
    const h = annotations.data?.highlights.find((x) => x.id === id);
    if (!h) return;
    void edits().removeHighlight({ id, span: h.span, color: h.color });
    announceRemoval("Highlight removed");
  };

  const noteWrites = {
    create: async ({ body, ...target }: NoteTarget & { body: string }) => {
      return { id: await edits().addNote({ target, body }) };
    },
    update: async ({ id, body }: { id: string; body: string }) => {
      const page = annotations.data;
      const before = (page?.pageNote?.id === id ? page.pageNote.body : page?.notes.find((n) => n.id === id)?.body) ?? "";
      await edits().updateNote({ id, before, after: body });
    },
    remove: async (id: string) => {
      const page = annotations.data;
      if (page?.pageNote?.id === id) {
        await edits().deleteNote({ id, target: { page: true }, body: page.pageNote.body });
        announceRemoval("Page note deleted");
        return;
      }
      const n = page?.notes.find((x) => x.id === id);
      if (!n) return;
      const target: NoteTarget = n.kind === "line" ? { line: lineRefOf(n.span) } : { span: n.span };
      await edits().deleteNote({ id, target, body: n.body });
      announceRemoval("Note deleted");
    },
  };

  const openNotes = (draft: NoteDraft | null) => {
    setPanelTab("notes");
    setAnnotationsTab("notes");
    setPanelOpen(true);
    if (draft) setNoteDraft({ position, draft });
  };
  const startLineNote = ({ line, to }: { line: number; to?: number }) => {
    const lines: LineRef = to && to > line ? { part: "matn", line, to } : { part: "matn", line };
    const span = page.data && lineSpan({ page: page.data.page, ...lines });
    if (span) setNoteEditor({ note: null, span, line: lines, rect: anchorFor({ span, line: true }), mode: "edit" });
  };
  const openPageNote = () => openNotes(annotations.data?.pageNote ? null : { kind: "page" });

  const step = (direction: "undo" | "redo") => {
    setRemoval(null);
    void edits()
      [direction]()
      .then((change) => {
        if (change?.kind === "harakat") setTarget(change.ref);
      })
      .catch((err: unknown) => console.error(`Couldn't ${direction}:`, err));
  };

  const finishToolbar = () => {
    setToolbar(null);
    window.getSelection()?.removeAllRanges();
  };

  /** Opens the note on these words, or starts one: the same note a selection's Note button opens. */
  const openNoteOn = ({ span, rect }: { span: Span; rect: DOMRect }) => {
    const existing = existingNoteFor({ notes: annotations.data?.notes ?? [], span });
    setNoteEditor({ note: existing, span: existing?.span ?? span, rect, mode: "edit" });
  };

  const openNoteFromToolbar = () => {
    if (!toolbar) return;
    openNoteOn({ span: toolbar.mode === "selection" ? toolbar.span : toolbar.highlight.span, rect: toolbar.rect });
    finishToolbar();
  };

  const highlightSpan = ({ span, color }: { span: Span; color: HighlightColor }) => void edits().addHighlight({ span, color }).then(drawIn);

  const copyPassage = ({ span, text }: { span: Span; text: string }) => {
    void navigator.clipboard.writeText(text);
    rememberCopy({ text, span, position });
  };

  const askAbout = ({ span, text }: { span: Span; text: string }) =>
    openAsk({ id: crypto.randomUUID(), span, text: page.data ? quoteSpan({ page: page.data.page, span }) : text, position });

  /** The words a span covers on this page, or what they were when a sync has since moved them. */
  const passageOf = ({ span, quote }: { span: Span; quote: string }) => {
    if (!page.data) return quote;
    try {
      return quoteSpan({ page: page.data.page, span });
    } catch {
      return quote;
    }
  };

  /** Where a note's popover opens for a span: under its last word, or on its line for a line note. */
  const anchorFor = ({ span, line }: { span: Span; line: boolean }) => {
    const root = pageRoot.current;
    const block = line ? root?.querySelector(`[data-line-block="${span.part}-${span.start.line}"]`) : null;
    if (root && block && span.end.line > span.start.line) return rangeRect({ root, from: span.start.line, to: span.end.line });
    if (block) return block.getBoundingClientRect();
    const word = root && wordElement({ root, part: span.part, ref: span.end });
    if (word) return rectWithGlosses(word);
    const point = lastPageMenu.current?.point ?? { x: 0, y: 0 };
    return new DOMRect(point.x, point.y, 0, 0);
  };

  const editNote = (note: Note) => setNoteEditor({ note, span: note.span, rect: anchorFor({ span: note.span, line: note.kind === "line" }), mode: "edit" });

  /** Where the last right-button press was, for the context menu it brings. */
  const rightPress = useRef<{ x: number; y: number; at: number } | null>(null);

  /**
   * Listened for on the document: a right-click on a selection is aimed at the document, not at the
   * words under the pointer, so what was clicked is read from the point.
   */
  const onPageContextMenu = (e: MouseEvent) => {
    const root = pageRoot.current;
    // On a selection the event's own point can be the selection's, not the pointer's.
    const pressed = rightPress.current;
    rightPress.current = null;
    const point = pressed && e.timeStamp - pressed.at < 1000 ? { x: pressed.x, y: pressed.y } : { x: e.clientX, y: e.clientY };
    const at = document.elementFromPoint(point.x, point.y);
    if (!root || !at || !root.contains(at)) return;
    if (e.target instanceof Element && e.target.closest("input, textarea, [contenteditable=true]")) return;
    const selection = window.getSelection();
    const picked = selection && !selection.isCollapsed && at.closest("[data-in-selection]") ? spanFromSelection(root) : null;
    if (picked) {
      e.preventDefault();
      setToolbar(null);
      const start = picked.span.start;
      setPageMenu({ point, selection: { ...picked, text: selection?.toString() ?? "" }, targets: null, spokenAt: spokenAt({ part: picked.span.part, ...start }) });
      return;
    }
    const hit = pageMenuHit(at);
    const found = hit && annotations.data ? pageMenuTargets({ annotations: annotations.data, hit }) : null;
    // Line notes sit by the line numbers, so without them there's nowhere to show one.
    const targets = found && !(lineNumbers && !isVideo) ? { ...found, line: null } : found;
    const spoken = hit?.kind === "word" ? spokenAt({ part: hit.part, ...hit.ref }) : null;
    if ((!targets || !hasPageMenu(targets)) && spoken === null) return;
    e.preventDefault();
    clearTimeout(openTimer.current);
    window.getSelection()?.removeAllRanges();
    setPageMenu({ point, selection: null, targets, spokenAt: spoken });
  };

  const latestContextMenu = useRef(onPageContextMenu);
  latestContextMenu.current = onPageContextMenu;
  useEffect(() => {
    const press = (e: MouseEvent) => {
      rightPress.current = e.button === 2 ? { x: e.clientX, y: e.clientY, at: e.timeStamp } : null;
    };
    const open = (e: MouseEvent) => latestContextMenu.current(e);
    document.addEventListener("mousedown", press, true);
    document.addEventListener("contextmenu", open);
    return () => {
      document.removeEventListener("mousedown", press, true);
      document.removeEventListener("contextmenu", open);
    };
  }, []);

  /** A lecture video's items: play from the word, or open it on YouTube there. */
  const videoGroup = ({ ms, named }: { ms: number; named: boolean }): PageMenuGroup => ({
    ...(named ? { label: "Video" } : {}),
    items: [
      { label: "Play from here", icon: Play, onSelect: () => playFrom(ms) },
      { label: "Open on YouTube here", icon: ExternalLink, onSelect: () => youtubeId && window.open(watchUrl({ youtubeId, ms })) },
    ],
  });

  const pageMenuGroups = (state: PageMenuState): PageMenuGroup[] => {
    const groups = annotationMenuGroups(state);
    return state.spokenAt === null ? groups : [...groups, videoGroup({ ms: state.spokenAt, named: groups.length > 0 })];
  };

  const annotationMenuGroups = ({ selection, targets }: PageMenuState): PageMenuGroup[] => {
    if (selection) {
      // As from the selection toolbar, an action puts the selection away.
      const then = (action: () => void) => () => {
        action();
        window.getSelection()?.removeAllRanges();
      };
      return [
        {
          onHighlight: (color) => then(() => highlightSpan({ span: selection.span, color }))(),
          items: [
            { label: "Note", icon: NotebookPen, onSelect: then(() => openNoteOn({ span: selection.span, rect: selection.rect })) },
            { label: "Ask", icon: Sparkles, onSelect: then(() => askAbout(selection)) },
            { label: "Copy", icon: Copy, onSelect: then(() => copyPassage(selection)) },
          ],
        },
      ];
    }
    if (!targets) return [];
    const groups: PageMenuGroup[] = [];
    const { highlight, highlightNote, note, rowNotes } = targets;
    if (highlight) {
      const existing = highlightNote?.existing ?? null;
      const noteItem = {
        label: existing ? "Edit note" : "Add note",
        icon: NotebookPen,
        onSelect: () => (existing ? editNote(existing) : openNoteOn({ span: highlight.span, rect: anchorFor({ span: highlight.span, line: false }) })),
      };
      groups.push({
        label: "Highlight",
        mark: highlight.color,
        items: [
          { label: "Copy passage", icon: Copy, onSelect: () => copyPassage({ span: highlight.span, text: passageOf(highlight) }) },
          ...(highlightNote ? [noteItem] : []),
          { label: "Remove highlight", icon: HighlighterOff, danger: true, onSelect: () => removeHighlight(highlight.id) },
        ],
      });
    }
    if (note)
      groups.push({
        label: note.kind === "line" ? "Line note" : "Note",
        items: [
          { label: "Edit note", icon: NotebookPen, onSelect: () => editNote(note) },
          { label: "Copy note text", icon: Copy, onSelect: () => void navigator.clipboard.writeText(note.body) },
          { label: "Copy passage", icon: TextQuote, onSelect: () => copyPassage({ span: note.span, text: passageOf(note) }) },
          { label: "Delete note", icon: Trash2, danger: true, onSelect: () => void noteWrites.remove(note.id) },
        ],
      });
    const lastOfRow = rowNotes.at(-1);
    if (lastOfRow)
      groups.push({
        label: `${rowNotes.length} notes`,
        items: [
          {
            label: "Show notes",
            icon: List,
            onSelect: () => setNoteEditor({ note: null, span: lastOfRow.span, rect: anchorFor({ span: lastOfRow.span, line: false }), mode: "row", row: rowNotes }),
          },
        ],
      });
    const { line } = targets;
    if (line)
      groups.push({
        label: `Line ${line.line}`,
        items: [
          line.note
            ? { label: "Edit line note", icon: NotebookPen, onSelect: () => line.note && editNote(line.note) }
            : { label: "Add line note", icon: NotebookPen, onSelect: () => startLineNote({ line: line.line }) },
        ],
      });
    return groups;
  };

  // Saved when the book loads or the page changes, not on every refetch: a refetch after another
  // device's change would save this device's place again, and two open readers would bounce it forever.
  const bookLoaded = book.data !== undefined;
  useEffect(() => {
    if (bookLoaded && position >= 1 && position <= total) {
      void midad["library.setProgress"]({ bookId, position });
    }
  }, [bookLoaded, bookId, position, total]);

  const shownRef = useRef<PageRef | null>(null);
  shownRef.current = page.data ? { bookId: page.data.bookId, position: page.data.position } : null;
  const placeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const savePlace = useCallback(() => {
    clearTimeout(placeTimer.current);
    placeTimer.current = undefined;
    const root = pageRoot.current;
    const view = scroller.current?.getBoundingClientRect();
    const at = shownRef.current?.position;
    const anchor = root && view && topWordAnchor({ root, view });
    if (at === undefined || !anchor) return;
    void midad["library.setProgress"]({ bookId, position: at, anchor }).catch(() => undefined);
  }, [bookId]);
  const memoryFrame = useRef(0);
  const rememberPlace = () => {
    cancelAnimationFrame(memoryFrame.current);
    memoryFrame.current = requestAnimationFrame(() => {
      const root = scroller.current;
      const shown = shownRef.current;
      // Until a launch's or Settings' place is put back, the scroll isn't the reader's own.
      if (!root || !shown || videoNow.current || pendingScroll.current !== null || pendingPlace.current !== null) return;
      const anchor = topWordAnchor({ root, view: root.getBoundingClientRect() });
      pageMemory.remember({ page: shown, place: anchor ? { anchor } : { scrollTop: root.scrollTop } });
    });
  };
  const schedulePlaceSave = () => {
    clearTimeout(placeTimer.current);
    placeTimer.current = setTimeout(savePlace, SAVE_PLACE_MS);
  };
  // Quitting right after a scroll still keeps the place.
  useEffect(() => {
    const flush = () => placeTimer.current !== undefined && savePlace();
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("beforeunload", flush);
      flush();
    };
  }, [savePlace]);

  const latestScale = useRef(textScale);
  latestScale.current = textScale;
  const [zoomShown, setZoomShown] = useState(false);
  const zoomTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(zoomTimer.current), []);
  const zoomAnchor = useRef<ZoomAnchor | null>(null);
  const pendingAnchor = useRef<ZoomAnchor | null>(null);

  /**
   * The word to hold in place while the text size changes: the one under the
   * pointer, or the first whole one at the top of the page. A burst of steps
   * keeps the first step's word and height, so the page doesn't drift.
   */
  const pickAnchor = (pointer: Point | null): ZoomAnchor | null => {
    const root = pageRoot.current;
    const area = scroller.current;
    if (!root || !area) return null;
    const now = performance.now();
    const last = zoomAnchor.current;
    if (last && continuesBurst({ anchoredAt: last.at, now })) {
      last.at = now;
      return last;
    }
    const view = area.getBoundingClientRect();
    const words = [...root.querySelectorAll<HTMLElement>("[data-w]")];
    const boxes = words.map((w) => w.getBoundingClientRect());
    const overPage = pointer && pointer.x >= view.left && pointer.x <= view.right && pointer.y >= view.top && pointer.y <= view.bottom;
    const word = words[overPage ? nearestWord({ words: boxes, ...pointer }) : firstFullyVisible({ words: boxes, view })];
    if (!word) return null;
    const { part, line, w } = word.dataset;
    zoomAnchor.current = { selector: wordSelector({ part: part ?? "", line: line ?? "", word: w ?? "" }), offset: word.getBoundingClientRect().top - view.top, at: now };
    return zoomAnchor.current;
  };

  const holdAnchor = (anchor: Pick<ZoomAnchor, "selector" | "offset"> | null) => {
    const word = anchor && pageRoot.current?.querySelector(anchor.selector);
    const root = scroller.current;
    if (!anchor || !root || !word) return false;
    root.scrollTop = restoredScrollTop({
      scrollTop: root.scrollTop,
      anchorTop: word.getBoundingClientRect().top,
      viewTop: root.getBoundingClientRect().top,
      offset: anchor.offset,
      maxScrollTop: root.scrollHeight - root.clientHeight,
    });
    return true;
  };

  /** Puts a page back where it was left, at once; its word is held again once fonts that were still loading arrive. */
  const restorePlace = (place: PagePlace) => {
    const root = scroller.current;
    if (!root) return;
    if ("scrollTop" in place) {
      root.scrollTop = place.scrollTop;
      return;
    }
    const anchor = { selector: wordSelector(place.anchor), offset: place.anchor.offset };
    if (!holdAnchor(anchor)) {
      root.scrollTop = 0;
      return;
    }
    if (document.fonts.status !== "loaded") void document.fonts.ready.then(() => holdAnchor(anchor));
  };

  useLayoutEffect(() => {
    holdAnchor(pendingAnchor.current);
    pendingAnchor.current = null;
  }, [textScale]);

  /**
   * Narrow and Wide: the column eases to its new width (a max-width
   * transition in styles.css), reflowing as it goes, while the first whole word
   * at the top is held in place every frame until it settles.
   */
  const stopWidthFollow = useRef<(hold: boolean) => void>(() => {});
  useEffect(() => {
    if (chosenWidth === pageWidth) return;
    stopWidthFollow.current(false);
    const anchor = pickAnchor(null);
    flushSync(() => setPageWidth(chosenWidth));
    holdAnchor(anchor);
    const article = pageRoot.current?.querySelector<HTMLElement>(".reader-text");
    if (!article) return;
    let frame = requestAnimationFrame(function follow() {
      holdAnchor(anchor);
      frame = requestAnimationFrame(follow);
    });
    const settled = (e: TransitionEvent) => {
      if (e.target === article && e.propertyName === "max-width") stop(true);
    };
    const timer = setTimeout(() => stop(true), WIDTH_FOLLOW_MAX_MS);
    const stop = (hold: boolean) => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      article.removeEventListener("transitionend", settled);
      if (hold) holdAnchor(anchor);
      stopWidthFollow.current = () => {};
    };
    article.addEventListener("transitionend", settled);
    stopWidthFollow.current = stop;
  }, [chosenWidth, pageWidth]);
  // A page turn or leaving the reader ends the hold; the new page keeps its own scroll.
  useEffect(() => () => stopWidthFollow.current(false), [position]);

  /** Changes the text size, keeping the reader's place on the page. */
  const resize = ({ scale, pointer }: { scale: number; pointer: Point | null }) => {
    if (scale === latestScale.current) return;
    pendingAnchor.current = pickAnchor(pointer);
    latestScale.current = scale;
    setTextScale(scale);
  };

  /** Sets the text size from a shortcut and briefly shows the new size. */
  const zoomTo = ({ scale, pointer = null }: { scale: number; pointer?: Point | null }) => {
    resize({ scale, pointer });
    setZoomShown(true);
    clearTimeout(zoomTimer.current);
    zoomTimer.current = setTimeout(() => setZoomShown(false), ZOOM_SHOWN_MS);
  };
  const zoomBy = ({ by, pointer = null }: { by: 1 | -1; pointer?: Point | null }) => zoomTo({ scale: stepScale({ scale: latestScale.current, by }), pointer });

  // Ctrl+wheel (and trackpad pinch, which arrives as one) steps the text size too, holding the word under the pointer.
  const wheelZoom = useRef({ zoomBy, owed: 0 });
  wheelZoom.current.zoomBy = zoomBy;
  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || (e.target instanceof Element && e.target.closest("[data-scan]"))) return;
      e.preventDefault();
      const z = wheelZoom.current;
      z.owed += e.deltaY;
      if (Math.abs(z.owed) < WHEEL_STEP) return;
      z.zoomBy({ by: z.owed < 0 ? 1 : -1, pointer: { x: e.clientX, y: e.clientY } });
      z.owed = 0;
    };
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => window.removeEventListener("wheel", onWheel);
  }, []);

  // Focus mode: the top bar, rail and scrubber step aside while reading, unless something needs them.
  const focusMode = useFocusMode();
  const [selecting, setSelecting] = useState(false);
  useEffect(() => {
    const onChange = () => setSelecting(!(window.getSelection()?.isCollapsed ?? true));
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  }, []);
  const chrome = useChromeHover();
  const chromeHover = chrome.props;
  // Ask AI from a selection shows the panel even while the bars are away, until the pointer has been in it and left.
  const [askShown, setAskShown] = useState(false);
  if (askShown && !panelOpen) setAskShown(false);
  if (askShown && chrome.pointerIn) setAskShown(false);
  const focusOn = focusMode.choice !== "off";
  const focused = useFocusChrome({
    mode: focusMode.choice,
    held: menuOpen || chrome.pointerIn || chrome.keyboardIn || askShown || (!wide && (contentsOpen || panelOpen)),
    textHeld: toolbar !== null || noteEditor !== null || pageMenu !== null || selecting,
  });
  // A panel toggled while the bars are away waits for them to come back, so nothing moves on screen until then.
  const contentsShown = useSteadyWhileHidden({ value: contentsOpen, hidden: focused });
  const panelShown = useSteadyWhileHidden({ value: panelOpen, hidden: focused });
  // In focus mode the panels keep their space but step out of sight, so the page shifts to the middle of the window.
  const balance = pageBalance({
    focusOn,
    wide,
    scanBeside: scanShown || videoShown,
    contentsWidth: contentsShown ? contentsWidth : 0,
    sideWidth: panelShown ? sideWidth : 0,
  });
  const panelRoom = wide && focused && panelShown ? sideWidth : 0;

  const bookmarkList = (open: (position: number) => void) => (
    <BookmarkList
      bookId={bookId}
      bookmarks={bookmarks.data ?? []}
      pages={book.data?.pages ?? []}
      current={position}
      showHarakat={showHarakat}
      onOpen={open}
      onRename={renameBookmark}
      onDelete={removeBookmark}
    />
  );

  const togglePanels = () => {
    const open = !(contentsOpen || panelOpen);
    setContentsOpen(open);
    // A narrow window shows one sheet at a time.
    if (wide || !open) setPanelOpen(open);
  };

  const latestWordHover = useRef(onWordHover);
  latestWordHover.current = onWordHover;
  /**
   * A page drawn by PageView: the book's one page, or one segment of a video's transcript. Only the
   * current page carries the letter cursor, the fresh highlight and the tints; a note's peek over
   * another segment makes that segment current first.
   */
  const pageViewFor = ({ at, stored, annotations: shownAnnotations }: { at: number; stored: StoredPage; annotations: PageAnnotations }) => {
    const current = at === position;
    const bookmark = bookmarks.data?.find((b) => b.position === at) ?? null;
    return (
      <PageView
        stored={stored}
        variant={isVideo ? "segment" : "page"}
        chapter={current ? chapterTitle : null}
        width={pageWidth}
        highlightStyle={highlightStyle}
        freshHighlight={current ? freshHighlight : null}
        annotations={shownAnnotations}
        display={{ showHarakat, showMine, lineNumbers: lineNumbers && !isVideo, textScale, target: current ? target : null, glosses, hashiyaMarkers, noteIcons }}
        tinted={current ? tinted : NO_TINTS}
        dimNoteMarks={focusOn}
        noteMarkHandlers={noteMarkHandlers}
        onAddLineNote={startLineNote}
        lineDraft={noteEditor?.mode === "edit" && !noteEditor.note && noteEditor.line?.to ? { line: noteEditor.line.line, to: noteEditor.line.to } : null}
        onPageNote={openPageNote}
        marker={marker.data?.position === at ? marker.data : null}
        onMark={markRow}
        onClearMark={() => void edits().setMarker({ before: markerAt(), after: null })}
        onWordHover={
          current
            ? onWordHover
            : (word, note) => {
                if (!note) return;
                latestActivate.current(at);
                latestWordHover.current(word, note);
              }
        }
        onWordClick={onWordClick}
        ribbon={
          book.data && (
            <BookmarkRibbon
              key={at}
              bookmark={bookmark}
              folio={bookmarkFolio({ position: at, pages: book.data.pages })}
              onRename={(name) => bookmark && renameBookmark({ bookmark, name })}
              onRemove={() => bookmark && removeBookmark(bookmark)}
            />
          )
        }
      />
    );
  };

  /** At either end of the book a page key does nothing here, and keeps its own job of scrolling the page. */
  const turnTo = (next: number) => {
    if (next < 1 || next > total || next === position) return false;
    go(next);
  };

  // While the reader is busy with the text, the transcript holds still under them.
  heldNow.current = () => dragging.current || toolbar !== null || pageMenu !== null || noteEditor !== null || selecting;

  // Clicking YouTube's player puts focus in its frame, where Midad never hears a key; once the click
  // has landed, focus comes back to the transcript, so Space and the arrows keep driving the video.
  useEffect(() => {
    if (!youtubeId) return;
    const onBlur = () =>
      setTimeout(() => {
        if (document.activeElement instanceof HTMLIFrameElement && document.activeElement.matches("[data-player]")) scroller.current?.focus({ preventScroll: true });
      });
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, [youtubeId]);

  // On a video, a press on another segment's words makes it the current one first, so the page
  // the selection, menus and notes act on is the one under the pointer.
  const activate = (at: number) => {
    if (!isVideo || at === position || at < 1 || at > total) return;
    flushSync(() => setViewSegment({ bookId, position: at }));
  };
  const latestActivate = useRef(activate);
  latestActivate.current = activate;
  useEffect(() => {
    const onPress = (e: MouseEvent) => {
      const s = scroller.current;
      if (!s || !(e.target instanceof Element) || !s.contains(e.target)) return;
      // A press on the scrollbar is scrolling by hand.
      if (e.target === s && e.offsetX >= s.clientWidth) return scrollByHand();
      const at = e.target.closest<HTMLElement>("[data-segment]")?.dataset.segment;
      if (at) latestActivate.current(Number(at));
    };
    document.addEventListener("mousedown", onPress, true);
    return () => document.removeEventListener("mousedown", onPress, true);
  }, []);

  /** J and K are letters in the harakat editor and the note editor. */
  const scrollPage = (direction: 1 | -1) => {
    if (target !== null || focusInNoteEditor() || !scroller.current) return false;
    if (isVideo) scrollByHand();
    scrollByStep({ scroller: scroller.current, direction });
  };

  /** Esc has something else to close first. A menu or popover may already have closed itself on this Esc, before the reader sees it. */
  const escapeTaken = (e: KeyboardEvent) =>
    menuOpen ||
    pageMenu !== null ||
    toolbar !== null ||
    noteEditor !== null ||
    find.open ||
    focusInNoteEditor() ||
    (e.target instanceof Element && e.target.closest("[data-slot=popover-content], [role=dialog], [role=toolbar]") !== null);

  useKeybindings({
    scope: "route",
    handlers: {
      // Ctrl with =, - or 0 sizes the page's text instead of zooming the whole window.
      "text.bigger": () => zoomBy({ by: 1 }),
      "text.smaller": () => zoomBy({ by: -1 }),
      "text.reset": () => zoomTo({ scale: 1 }),
      "find.open": openFind,
      "bookmark.toggle": toggleBookmark,
      "contents.toggle": () => setContentsOpen(!contentsOpen),
      "panel.toggle": () => setPanelOpen(!panelOpen),
      "panels.toggle": togglePanels,
      "edit.undo": () => step("undo"),
      "edit.redo": () => step("redo"),
      // F is a letter in the harakat editor and the note editor.
      "focus.toggle": () => {
        if (target !== null || focusInNoteEditor()) return false;
        focusMode.toggle();
      },
      "focus.leave": (e) => {
        if (focusMode.choice !== "locked" || escapeTaken(e)) return false;
        focusMode.toggle();
      },
      // A video's own keys, wherever focus is but a text field. Space does nothing on a book's page.
      "video.playPause": (e) => {
        if (youtubeId) return togglePlay();
        return !(e.target instanceof Element && e.target.closest("button, a, summary, select, [role=button], [role=slider], [role=tab], [role=checkbox], [role=switch], [role=menuitem]"));
      },
      "video.seekBack": () => (youtubeId ? skipBy(-1) : false),
      "video.seekForward": () => (youtubeId ? skipBy(1) : false),
      "video.previousWord": () => (youtubeId ? stepWord(-1) : false),
      "video.nextWord": () => (youtubeId ? stepWord(1) : false),
      "video.scrollDown": () => (youtubeId ? scrollPage(1) : false),
      "video.scrollUp": () => (youtubeId ? scrollPage(-1) : false),
      // Right-to-left book: the next page is to the left. A video's next page is its next segment.
      "page.next": () => turnTo(position + 1),
      "page.previous": () => turnTo(position - 1),
      "page.scrollDown": () => scrollPage(1),
      "page.scrollUp": () => scrollPage(-1),
      "selection.all": () => selectPage(),
      "region.left": () => moveRegion(-1),
      "region.right": () => moveRegion(1),
      "selection.extendLeft": () => extendSelection({ direction: "left", granularity: "word" }),
      "selection.extendRight": () => extendSelection({ direction: "right", granularity: "word" }),
      "selection.extendUp": () => extendSelection({ lines: -1 }),
      "selection.extendDown": () => extendSelection({ lines: 1 }),
      "selection.extendStart": () => extendSelection({ direction: "backward", granularity: "lineboundary" }),
      "selection.extendEnd": () => extendSelection({ direction: "forward", granularity: "lineboundary" }),
      "harakat.toggle": () => setShowHarakat(!showHarakat),
      "scan.toggle": () => (youtubeId ? setShowVideo(!showVideo) : setShowScan(!showScan)),
      "reader.dismiss": () => {
        setMenuOpen(false);
        if (find.open && !toolbar && !noteEditor && !menuOpen) closeFind();
        dismiss();
      },
    },
  });

  /** Keys while a letter is targeted. Returns false for keys it leaves to the page. */
  const letterKeys = ({ e, target, page }: { e: KeyboardEvent; target: LetterRef; page: StoredPage["page"] }) => {
    const mark = markFromKey(e);
    if (mark) typeMark(target, mark);
    else if (e.key === "Backspace" || e.key === "Delete") {
      editMarks(target, "");
    }
    // Right to left: the next letter is to the left.
    else if (e.key === "ArrowLeft") setTarget(moveTarget({ page, target, delta: 1 }));
    else if (e.key === "ArrowRight") setTarget(moveTarget({ page, target, delta: -1 }));
    else if (e.key === "Escape") setTarget(null);
    else return false;
    return true;
  };

  // A targeted letter takes the keys it types or moves with before the page does.
  useKeybindings({
    scope: "popover",
    enabled: target !== null && !!page.data,
    handlers: {},
    fallback: (e) => !(e.metaKey || e.ctrlKey || e.altKey) && target !== null && !!page.data && letterKeys({ e, target, page: page.data.page }),
  });


  if (book.isSuccess && book.data === null) {
    const elsewhere = waiting.data?.some((b) => b.bookId === bookId);
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-ink-2">
        {elsewhere ? "This book is in your library on another device. Import it from the Library to read it here." : "This book isn't in your library."}
        <Link to="/" viewTransition className="text-accent">
          Back to Library
        </Link>
      </div>
    );
  }


  const contentsSize = {
    width: contentsWidth,
    // The minimum wins over the share of the window, so the header always fits.
    onResize: (w: number) => setContentsWidth(Math.round(Math.max(Math.min(w, CONTENTS_MAX, window.innerWidth * 0.4), CONTENTS_MIN))),
    onResetSize: () => setContentsWidth(CONTENTS_WIDTH),
    onClose: () => setContentsOpen(false),
  };

  const sidePanel = (
    <AnnotationsPanel
      tab={panelTab}
      onTab={(tab) => {
        setPanelTab(tab);
        if (tab !== "ask") setAnnotationsTab(tab);
      }}
      annotations={annotations.data}
      onClose={() => setPanelOpen(false)}
      onGoTo={(span) => {
        if (!wide) setPanelOpen(false);
        revealSpans({ root: pageRoot.current, spans: [span] });
      }}
      onRemoveHighlight={removeHighlight}
      onDeleteNote={(id) => void noteWrites.remove(id)}
      onUpdateNote={(input) => void noteWrites.update(input)}
      onEditingNote={setPanelEditTint}
      pageLabel={page.data?.timing ? `Segment at ${clockTime(page.data.timing.startMs)}` : `Page ${arabicNumber(page.data?.number ?? position)}`}
      draft={noteDraft?.position === position ? noteDraft.draft : null}
      onDraft={(draft) => setNoteDraft(draft && { position, draft })}
      onAddNote={(input) => void noteWrites.create(input)}
      width={sideWidth}
      onResize={(w) => setSideWidth(Math.round(Math.max(Math.min(w, window.innerWidth * 0.6), PANEL_MIN)))}
      onResetSize={() => (asking ? setAskWidth(null) : setPanelWidth(PANEL_WIDTH))}
      askHeader={<AskHeader conversation={conversation} />}
      askPanel={
        <AskPanel
          bookId={bookId}
          conversation={conversation}
          position={position}
          onCite={citeLines}
          onSaveNote={({ at, body }) => {
            void midad["notes.add"]({ bookId, position: at.position, span: at.span, body }).then(() =>
              Promise.all([
                client.invalidateQueries({ queryKey: keys.annotations(bookId, at.position) }),
                client.invalidateQueries({ queryKey: keys.bookMarks(bookId) }),
              ]),
            );
          }}
        />
      }
    />
  );

  return (
    // Clipped: the bars focus mode moves out of view would otherwise overflow the window and give the document a scrollbar of its own.
    <div className="relative flex h-full flex-col overflow-clip">
      <ZoomLevel scale={textScale} shown={zoomShown} />
      {focusOn && (
        <FocusTrace shown={focused} progress={total ? position / total : 0} />
      )}
      {removal && (
        <Toast key={removal.id} onDone={() => setRemoval(null)}>
          <span className="flex items-center gap-3">
            {removal.message}
            <ToastAction onClick={() => step("undo")}>Undo</ToastAction>
            <span className="text-xs opacity-60">{shortcutKeys("edit.undo")}</span>
          </span>
        </Toast>
      )}
      {/* z-20: the view-transition name makes the header its own stacking layer, and its display menu must sit above the page. */}
      <header
        {...chromeHover}
        data-focus={focused ? "hidden" : undefined}
        className="relative z-20 flex h-15 shrink-0 items-center gap-2 border-b border-line bg-bg px-4 transition-[translate,opacity] duration-panel ease-sheet [view-transition-name:reader-header] data-[focus=hidden]:pointer-events-none data-[focus=hidden]:-translate-y-full data-[focus=hidden]:opacity-0 motion-reduce:transition-opacity"
      >
        <Link to="/" viewTransition aria-label="Back to Library" onClick={() => markClosingBook(bookId)}>
          <IconButton icon={ArrowLeft} label="Back to Library" tabIndex={-1} />
        </Link>
        <IconButton
          icon={contentsOpen ? PanelLeftClose : PanelLeftOpen}
          label={withShortcut({ label: contentsOpen ? "Hide contents" : "Show contents", command: "contents.toggle" })}
          onClick={() => setContentsOpen(!contentsOpen)}
        />
        <div className="flex min-w-0 flex-col">
          {book.data ? (
            <>
              <span className="ar truncate text-ar-small font-bold leading-6">{book.data.title}</span>
              <span className="ar truncate text-xs text-ink-3">{[book.data.author, book.data.edition].filter(Boolean).join(" · ")}</span>
            </>
          ) : (
            <Skeleton className="h-4 w-48" />
          )}
        </div>
        <div className="absolute left-1/2 flex -translate-x-1/2 items-center gap-1">
          <IconButton icon={ChevronLeft} label="Next page" onClick={() => go(position + 1)} disabled={position >= total} />
          <span className="min-w-20 text-center text-sm font-medium tabular-nums [view-transition-name:page-counter]">
            {position} of {total || "–"}
          </span>
          <IconButton icon={ChevronRight} label="Previous page" onClick={() => go(position - 1)} disabled={position <= 1} />
        </div>
        <div className="flex-1" />
        <DevicesIndicator
          placement="toolbar"
          bookReturn={() => (book.data ? { bookId, title: book.data.title, position, scrollTop: scroller.current?.scrollTop ?? 0 } : undefined)}
        />
        <IconButton
          icon={Bookmark}
          label={withShortcut({ label: pageBookmark ? "Remove bookmark" : "Bookmark page", command: "bookmark.toggle" })}
          selected={pageBookmark !== null}
          onClick={toggleBookmark}
          className={cx("[&_svg]:transition-[fill,scale] [&_svg]:duration-pop [&_svg]:ease-out motion-reduce:[&_svg]:transition-none", pageBookmark && "[&_svg]:fill-current")}
        />
        <IconButton
          icon={Search}
          label={find.open ? "Close find" : shortcutLabel("find.open")}
          selected={find.open}
          onClick={() => (find.open ? closeFind() : openFind())}
        />
        <DisplayMenu
          open={menuOpen}
          onOpenChange={setMenuOpen}
          textScale={textScale}
          onTextScale={(scale) => resize({ scale, pointer: null })}
          bookReturn={() => (book.data ? { bookId, title: book.data.title, position, scrollTop: scroller.current?.scrollTop ?? 0 } : undefined)}
        />
        {youtubeId ? (
          <IconButton icon={MonitorPlay} label={withShortcut({ label: showVideo ? "Hide video" : "Show video", command: "scan.toggle" })} selected={showVideo} onClick={() => setShowVideo(!showVideo)} />
        ) : (
          <IconButton icon={FileImage} label={withShortcut({ label: showScan ? "Hide scan" : "Show scan", command: "scan.toggle" })} selected={showScan} onClick={() => setShowScan(!showScan)} />
        )}
        <div className="mx-2 h-6 w-px bg-line" />
        <IconButton
          icon={NotebookPen}
          label={withShortcut({ label: panelOpen && panelTab !== "ask" ? "Hide highlights and notes" : "Show highlights and notes", command: "panel.toggle" })}
          selected={panelOpen && panelTab !== "ask"}
          onClick={() => {
            if (panelOpen && panelTab !== "ask") setPanelOpen(false);
            else {
              if (panelTab === "ask") switchPanelTab(annotationsTab);
              setPanelOpen(true);
            }
          }}
        />
        <IconButton
          icon={Sparkles}
          label={panelOpen && panelTab === "ask" ? "Hide Ask AI" : "Ask AI"}
          selected={panelOpen && panelTab === "ask"}
          onClick={() => (panelOpen && panelTab === "ask" ? setPanelOpen(false) : openAsk(null))}
        />
      </header>

      <div className="flex min-h-0 flex-1">
        {wide ? (
          <InlinePanel side="left" open={contentsShown} width={contentsWidth}>
            <div
              {...chromeHover}
              data-region="contents"
              data-focus={focused ? "hidden" : undefined}
              className="flex transition-[translate,opacity] duration-panel ease-sheet data-[focus=hidden]:pointer-events-none data-[focus=hidden]:-translate-x-full data-[focus=hidden]:opacity-0 motion-reduce:transition-opacity"
            >
              <ContentsRail entries={toc} active={activeEntries} onGo={go} tab={sidebarTab} onTab={setSidebarTab} bookmarks={bookmarkList(go)} {...contentsSize} />
            </div>
          </InlinePanel>
        ) : (
          <SideSheet side="left" title="Contents" open={contentsOpen} onOpenChange={setContentsOpen}>
            <ContentsRail
              entries={toc}
              active={activeEntries}
              tab={sidebarTab}
              onTab={setSidebarTab}
              {...contentsSize}
              bookmarks={bookmarkList((at) => {
                setContentsOpen(false);
                go(at);
              })}
              onGo={(at) => {
                setContentsOpen(false);
                go(at);
              }}
            />
          </SideSheet>
        )}
        {/* The scan sits beside the text, or replaces it when there isn't room for both. */}
        <div className="@container flex min-w-0 flex-1">
        <div className={cx("relative flex min-w-0 flex-1 flex-col", scanShown && "@max-2xl:hidden")}>
        <FindBar
          state={find}
          count={findMatches.length}
          focusKey={findFocus}
          onChange={(next) => setFind((f) => ({ ...f, ...next }))}
          onStep={stepMatch}
          onClose={closeFind}
        />
        <div
          ref={scroller}
          data-region="page"
          data-read-along={isVideo ? "" : undefined}
          data-following={isVideo && follow ? "" : undefined}
          tabIndex={-1}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden outline-hidden [scrollbar-gutter:stable_both-edges] data-read-along:[overflow-anchor:none]"
          onWheel={() => isVideo && scrollByHand()}
          onMouseDown={onMouseDown}
          // A click on the selection clears it only after the mouseup handlers, so look once it has.
          onMouseUp={(e) => e.button === 0 && !dragging.current && setTimeout(() => selectionEnd.current())}
          onCopy={() => {
            const root = pageRoot.current;
            const picked = root && spanFromSelection(root);
            if (picked) rememberCopy({ text: window.getSelection()?.toString() ?? "", span: picked.span, position });
          }}
          onMouseLeave={() => noteEditor && scheduleNoteClose()}
          onScroll={() => {
            if (isVideo && !followingSpoken && !pinned.current && !dragging.current && noteEditor?.mode !== "edit") {
              const at = (transcript.current?.current() ?? position - 1) + 1;
              if (at !== position) setViewSegment({ bookId, position: at });
            }
            measureOnScreen();
            schedulePlaceSave();
            rememberPlace();
            // A video's transcript also moves under the reader as it follows the video; only their own scrolling closes these.
            if (isVideo) return;
            if (toolbar) setToolbar(null);
            if (pageMenu) setPageMenu(null);
          }}
        >
          {/* Even padding keeps the page centred; it leaves room for the last-read marker in the right margin. The bottom padding lets the last line scroll clear of the scrubber, which overlays the page and slides away in focus mode. */}
          {/* While the bars are away the side panel folds up so the scrollbar meets the window edge; this margin keeps its room, so the page doesn't move. */}
          <div style={{ marginRight: panelRoom }} className="@container transition-[margin-right] duration-panel ease-sheet motion-reduce:transition-none">
          <div
            data-page-area
            data-balance={balance === null ? undefined : ""}
            style={{ "--balance": `${balance ?? 0}px` } as CSSProperties}
            className={cx("pt-10 [view-transition-name:reader-page] @3xl:px-30", isVideo ? "pr-6 pb-16 pl-24" : "px-6 pb-34")}
          >
          {page.isPending && !isVideo && (
            <div className="mx-auto flex w-full max-w-160 flex-col gap-4">
              <Skeleton className="h-4 w-full" />
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-8 w-full" />
              ))}
            </div>
          )}
          {page.error && <p className="text-center text-sm text-danger">Couldn't open this page: {page.error.message}</p>}
          {page.data === null && book.data && <p className="text-center text-sm text-ink-3">This book has no pages yet. Sync it from the Library.</p>}
          {isVideo && book.data && total > 0 ? (
            <VideoTranscript
              bookId={bookId}
              count={total}
              initial={position}
              scroller={scroller}
              api={transcript}
              onRange={setTranscriptRange}
              render={({ position: at, stored, annotations: segmentAnnotations }) => pageViewFor({ at, stored, annotations: segmentAnnotations })}
            />
          ) : (
            page.data && pageViewFor({ at: position, stored: page.data, annotations: annotations.data ?? NO_ANNOTATIONS })
          )}
          </div>
          </div>
        </div>
        {isVideo && book.data && total > 0 && (
          <div
            {...chromeHover}
            data-focus={focused ? "hidden" : undefined}
            className="absolute inset-y-6 left-2 z-10 w-12 transition-[translate,opacity] duration-panel ease-sheet data-[focus=hidden]:pointer-events-none data-[focus=hidden]:-translate-x-full data-[focus=hidden]:opacity-0 motion-reduce:transition-opacity"
          >
            <PageScrubber
              orientation="vertical"
              bookId={bookId}
              pages={book.data.pages}
              entries={toc}
              marks={bookMarks.data}
              position={position}
              markerAt={marker.data?.position ?? null}
              bookmarks={bookmarks.data}
              playhead={playMs !== null && videoShown ? playheadFraction({ segments: book.data.pages, ms: playMs }) : null}
              onGo={go}
            />
          </div>
        )}
        {isVideo && (
          <BackToPlayback
            away={follow || !videoShown ? null : playbackAway}
            onReturn={() => {
              setFollow(true);
              pinned.current = false;
              scroller.current?.focus({ preventScroll: true });
            }}
          />
        )}
        {book.data && total > 0 && !isVideo && (
          <div
            ref={scrubberBar}
            {...chromeHover}
            data-focus={focused ? "hidden" : undefined}
            className="absolute inset-x-0 bottom-0 z-10 h-24 bg-bg px-6 transition-[translate,opacity] [view-transition-name:page-scrubber] duration-panel ease-sheet data-[focus=hidden]:pointer-events-none data-[focus=hidden]:translate-y-full data-[focus=hidden]:opacity-0 motion-reduce:transition-opacity"
          >
            <div className={cx("mx-auto h-full transition-[max-width] duration-slide ease-move motion-reduce:transition-none", pageWidth === "wide" ? "max-w-190" : "max-w-160")}>
              <PageScrubber
                bookId={bookId}
                pages={book.data.pages}
                entries={toc}
                marks={bookMarks.data}
                position={position}
                markerAt={marker.data?.position ?? null}
                bookmarks={bookmarks.data}
                onGo={go}
              />
            </div>
          </div>
        )}
        </div>
        {youtubeId ? (
          <ScanSlot open={videoShown} fillWhenNarrow={false}>
            <VideoPane
              youtubeId={youtubeId}
              segment={segment && segment.startMs !== null && segment.endMs !== null ? { startMs: segment.startMs, endMs: segment.endMs } : null}
              onClose={() => setShowVideo(false)}
              onReport={onPlayerReport}
              controls={player}
              skip={skipSeconds}
              onSkipChange={setSkipSeconds}
              onSkip={skipBy}
              onWord={stepWord}
            />
          </ScanSlot>
        ) : (
          <ScanSlot open={scanShown}>
            {page.data && <ScanPane bookId={bookId} fileId={page.data.fileId} onClose={() => setShowScan(false)} />}
          </ScanSlot>
        )}
        </div>
        {wide ? (
          <InlinePanel side="right" open={panelShown && !focused} width={sideWidth}>
            <div
              {...chromeHover}
              data-region="side"
              data-focus={focused ? "hidden" : undefined}
              className="flex transition-[translate,opacity] duration-panel ease-sheet data-[focus=hidden]:pointer-events-none data-[focus=hidden]:translate-x-full data-[focus=hidden]:opacity-0 motion-reduce:transition-opacity"
            >
              {sidePanel}
            </div>
          </InlinePanel>
        ) : (
          <SideSheet side="right" title={panelTab === "ask" ? "Ask AI" : "Highlights and notes"} open={panelOpen} onOpenChange={setPanelOpen}>
            {sidePanel}
          </SideSheet>
        )}
      </div>


      {lastToolbar.current &&
        (() => {
          const shown = lastToolbar.current;
          return (
            <SelectionToolbar
              open={toolbar !== null}
              rect={shown.rect}
              mode={shown.mode}
              onDismiss={() => setToolbar(null)}
              onHighlight={(color) => {
                if (shown.mode === "selection") highlightSpan({ span: shown.span, color });
                finishToolbar();
              }}
              onRemoveHighlight={() => {
                if (shown.mode === "highlight") removeHighlight(shown.highlight.id);
                finishToolbar();
              }}
              onNote={openNoteFromToolbar}
              onPlay={(() => {
                if (!youtubeId || shown.mode !== "selection") return undefined;
                const ms = spokenAt({ part: shown.span.part, ...shown.span.start });
                if (ms === null) return undefined;
                return () => {
                  playFrom(ms);
                  finishToolbar();
                };
              })()}
              onClearHighlights={(() => {
                if (shown.mode !== "selection") return undefined;
                const touched = (annotations.data?.highlights ?? []).filter((h) => !h.stale && spansOverlap(h.span, shown.span));
                if (touched.length === 0) return undefined;
                return () => {
                  void edits().clearHighlights(touched.map((h) => ({ id: h.id, span: h.span, color: h.color })));
                  announceRemoval(touched.length === 1 ? "Highlight removed" : `${touched.length} highlights removed`);
                  finishToolbar();
                };
              })()}
              onClearHarakat={
                shown.mode === "selection" && annotations.data?.harakat.some((h) => !h.stale && spanContains({ span: shown.span, part: h.part, ref: h }))
                  ? () => {
                      void edits().clearMarks(shown.span);
                      announceRemoval("Your harakat cleared");
                      finishToolbar();
                    }
                  : undefined
              }
              onCopy={() => {
                if (shown.mode === "selection") copyPassage(shown);
                // The toolbar stays a moment so its check shows, unless the reader has moved on.
                const copiedFrom = toolbar;
                setTimeout(() => {
                  if (toolbarNow.current === copiedFrom) finishToolbar();
                }, COPIED_HOLD_MS);
              }}
              onAsk={() => {
                if (shown.mode === "selection") askAbout(shown);
                finishToolbar();
              }}
            />
          );
        })()}
      {lastPageMenu.current && (
        <PageContextMenu
          open={pageMenu !== null}
          point={lastPageMenu.current.point}
          groups={pageMenuGroups(lastPageMenu.current)}
          onOpenChange={(open) => !open && setPageMenu(null)}
          returnFocus={() => pageRoot.current}
        />
      )}
      {lastNote.current && (
        <NoteLayer
          rect={lastNote.current.rect}
          side={lastNote.current.side}
          open={noteEditor !== null}
          onClose={() => setNoteEditor(null)}
          onPointerInside={(inside) => {
            pointerInNote.current = inside;
            if (inside) {
              clearTimeout(closeTimer.current);
              leftNote.current = false;
            }
            // A note being written stays until it's saved, dismissed or clicked away from.
            else if (noteEditor?.mode !== "edit") scheduleNoteClose({ left: true });
          }}
        >
          {(() => {
            const shown = lastNote.current;
            const lineLabel = (shown.line ? linesLabel(shown.line) : shown.note ? noteWhere(shown.note) : spanLabel(shown.span)).toLowerCase();
            if (shown.mode === "row" && shown.row)
              return (
                <NoteRowPeek
                  notes={shown.row}
                  onTint={setEntryTint}
                  onEdit={(note) => {
                    setEntryTint(null);
                    setNoteEditor({ note, span: note.span, rect: shown.rect, mode: "edit" });
                  }}
                />
              );
            return shown.mode === "peek" && shown.note ? (
              <NotePeek key={shown.note.id} note={shown.note} lineLabel={lineLabel} onEdit={() => setNoteEditor({ ...shown, mode: "edit", side: "bottom" })} />
            ) : (
              <NoteEditor
                key={shown.note?.id ?? `new-${shown.line?.line ?? ""}-${shown.line?.to ?? ""}`}
                note={shown.note}
                savedBody={shown.note ? annotations.data?.notes.find((n) => n.id === shown.note?.id)?.body : undefined}
                lineLabel={lineLabel}
                onCreate={(body) => noteWrites.create({ ...(shown.line ? { line: shown.line } : { span: shown.span }), body })}
                onUpdate={noteWrites.update}
                onDelete={noteWrites.remove}
                onClose={() => setNoteEditor(null)}
              />
            );
          })()}
        </NoteLayer>
      )}
    </div>
  );
};

const NO_ANNOTATIONS: PageAnnotations = { highlights: [], notes: [], pageNote: null, harakat: [] };
const NO_TINTS: ReadonlySet<string> = new Set();

/** Shown while the reader has scrolled away from the spoken word: it points toward the word, and brings the transcript back to it. */
const BackToPlayback = ({ away, onReturn }: { away: PlaybackAway; onReturn: () => void }) => {
  const lastAway = useRef<Exclude<PlaybackAway, null>>("down");
  if (away) lastAway.current = away;
  const Arrow = lastAway.current === "up" ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      data-back-to-playback
      data-state={away ? "open" : "closed"}
      aria-hidden={away ? undefined : true}
      tabIndex={away ? 0 : -1}
      onClick={onReturn}
      className="absolute bottom-7 left-1/2 z-10 flex h-9 -translate-x-1/2 items-center gap-2 rounded-full bg-surface-3 pr-3.5 pl-3 text-sm font-medium text-ink shadow-float outline-none transition-[opacity,translate] duration-pop ease-out hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent data-[state=closed]:pointer-events-none data-[state=closed]:translate-y-2 data-[state=closed]:opacity-0 data-[state=closed]:duration-pop-exit motion-reduce:transition-opacity"
    >
      <Arrow aria-hidden className="size-4 text-accent" />
      Back to playback
    </button>
  );
};

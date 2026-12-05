import { ArrowLeft, Brain, Check, ChevronRight, ChevronsUpDown, ExternalLink, KeyRound, Minus, Pencil, Plug, Plus, RotateCw, Search, Server, Trash2, TriangleAlert, X } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useId, useState } from "react";
import { foldArabic } from "../../../shared/arabic";
import type { Memory, MemoryType } from "../../../shared/memories";
import { useLocation, useNavigate } from "react-router";
import type { Theme } from "../../../shared/ipc";
import { LARGEST, SMALLEST, stepScale } from "../components/display-menu";
import { Textarea } from "@/components/ui/textarea";
import { Badge, Button, cx, IconButton, Segmented, Switch, TextField, Toast, ToastAction } from "../components/ui";
import { GLOSS_HINTS, GLOSS_MODES, NOTE_MARK_HINTS, NOTE_MARKS, NOTE_OPEN_HINTS, NOTE_OPENS, NOTE_PEEK_DELAY_HINTS, NOTE_PEEK_DELAYS, type NoteOpen, type GlossMode, type HighlightStyle, type NoteIcons, type NotePeekDelay, type PageWidth, useFocusMode, useGlossMode, useHighlightStyle, useNoteIcons, useNoteOpen, useNotePeekDelay, usePageWidth, useTheme } from "../lib/appearance";
import type { FocusChoice } from "../lib/focus";
import { ariaKeyShortcuts } from "../lib/keymap";
import { ON_LAUNCH_PREF, type OnLaunch } from "../lib/launch";
import type { SyncStatus } from "../../../shared/sync";
import { useNow } from "../components/devices";
import { plural, timeAgo } from "../lib/format";
import { midad, useCheckForUpdates, useConnectSync, useDisconnectSync, useLibrary, useMemories, useRemoveMemory, useRestoreMemory, useSaveSettings, useSettings, useSyncSettings, useSyncStatus, useUpdateMemory, useUpdateStatus } from "../lib/midad";
import { RESTART_BLOCKED, useRestart } from "../components/updates";
import { releaseNotesUrl } from "../../../shared/update";
import { updateBadge, updateDetail } from "../lib/updates";
import { Progress } from "../components/ui/progress";
import { usePref } from "../lib/prefs";
import { useKeybindings } from "../lib/use-keybindings";
import type { ReaderState } from "./reader";

type TestState = { kind: "idle" } | { kind: "testing" } | { kind: "ok" } | { kind: "error"; message: string };

/** The book Settings was opened from, and where in it the reader was. */
export interface BookReturn {
  bookId: string;
  title: string;
  position: number;
  scrollTop: number;
}

/** What a link into Settings can ask for: the section to land on, and the book to offer a way back to. */
export interface SettingsState {
  section?: "appearance" | "devices" | "memory";
  from?: BookReturn;
}

const Section = ({ title, description, children }: { title: string; description: string; children: ReactNode }) => (
  <section id={title.toLowerCase()} aria-labelledby={`${title.toLowerCase()}-title`} className="flex scroll-mt-10 flex-col gap-3">
    <div className="flex flex-col gap-0.5 px-1">
      <h2 id={`${title.toLowerCase()}-title`} tabIndex={-1} className="scroll-mt-20 text-heading font-semibold outline-none">
        {title}
      </h2>
      <p className="text-small text-ink-3">{description}</p>
    </div>
    <div className="flex flex-col divide-y divide-line rounded-2xl border border-line bg-surface">{children}</div>
  </section>
);

const Row = ({ title, hint, children }: { title: string; hint: string; children: ReactNode }) => (
  <div className="flex min-h-16 items-center gap-6 px-5 py-3">
    <div className="flex flex-1 flex-col gap-0.5">
      <span className="text-sm font-medium">{title}</span>
      <span className="text-xs text-ink-3">{hint}</span>
    </div>
    {children}
  </div>
);

const HIGHLIGHT_STYLES: { value: HighlightStyle; label: string }[] = [
  { value: "under", label: "Under text" },
  { value: "behind", label: "Behind text" },
];


const FOCUS_CHOICES: { value: FocusChoice; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "auto", label: "Auto" },
  { value: "locked", label: "Locked" },
];

const FOCUS_HINTS: Record<FocusChoice, string> = {
  off: "Toolbars are always visible.",
  auto: "Hides toolbars while you read. Move the pointer to show them.",
  locked: "Hides toolbars while you read. Point at any edge of the window to show them.",
};

const ON_LAUNCH_CHOICES: { value: OnLaunch; label: string }[] = [
  { value: "library", label: "Library" },
  { value: "continue", label: "Continue reading" },
];

const ON_LAUNCH_HINTS: Record<OnLaunch, string> = {
  library: "Midad opens to your library.",
  continue: "Midad opens where you left off: your book at the page you were on, or the library if you closed it there.",
};

const Appearance = () => {
  const [theme, setTheme] = useTheme();
  const [pageWidth, setPageWidth] = usePageWidth();
  const focusMode = useFocusMode();
  const [highlightStyle, setHighlightStyle] = useHighlightStyle();
  return (
    <Section title="Appearance" description="How Midad looks. Changes apply at once.">
      <Row title="Theme" hint="Follow the system, or always light or dark">
        <Segmented<Theme>
          label="Theme"
          value={theme}
          onChange={setTheme}
          options={[
            { value: "system", label: "System" },
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ]}
        />
      </Row>
      <Row title="Page width" hint="Narrow justifies a shorter line; Wide sets longer, ragged lines">
        <Segmented<PageWidth>
          label="Page width"
          value={pageWidth}
          onChange={setPageWidth}
          options={[
            { value: "narrow", label: "Narrow" },
            { value: "wide", label: "Wide" },
          ]}
        />
      </Row>
      <Row title="Highlight style" hint="Under keeps the harakat clear; Behind fills the whole word">
        <Segmented<HighlightStyle> label="Highlight style" value={highlightStyle} onChange={setHighlightStyle} options={HIGHLIGHT_STYLES} />
      </Row>
      <Row title="Focus mode" hint={FOCUS_HINTS[focusMode.choice]}>
        <Segmented<FocusChoice> label="Focus mode" value={focusMode.choice} onChange={focusMode.setChoice} options={FOCUS_CHOICES} />
      </Row>
    </Section>
  );
};

const Reading = () => {
  const [textScale, setTextScale] = usePref({ key: "reader.textScale", fallback: 1 });
  const [showHarakat, setShowHarakat] = usePref({ key: "reader.showHarakat", fallback: true });
  const [showMine, setShowMine] = usePref({ key: "reader.showMine", fallback: true });
  const [lineNumbers, setLineNumbers] = usePref({ key: "reader.lineNumbers", fallback: true });
  const [glosses, setGlosses] = useGlossMode();
  const [hashiyaMarkers, setHashiyaMarkers] = usePref({ key: "reader.hashiyaMarkers", fallback: true });
  const [noteIcons, setNoteIcons] = useNoteIcons();
  const [notePeekDelay, setNotePeekDelay] = useNotePeekDelay();
  const [noteOpen, setNoteOpen] = useNoteOpen();
  const [onLaunch, setOnLaunch] = usePref(ON_LAUNCH_PREF);
  return (
    <Section title="Reading" description="Where Midad opens, and the page's text. Text size and harakat are also in the reader's Display menu.">
      <Row title="On launch" hint={ON_LAUNCH_HINTS[onLaunch]}>
        <Segmented<OnLaunch> label="On launch" value={onLaunch} onChange={setOnLaunch} options={ON_LAUNCH_CHOICES} />
      </Row>
      <Row title="Text size" hint="The page's Arabic text">
        <div className="flex items-center gap-1">
          <IconButton icon={Minus} label="Smaller text" disabled={textScale <= SMALLEST} onClick={() => setTextScale(stepScale({ scale: textScale, by: -1 }))} />
          <span className="w-12 text-center text-sm tabular-nums text-ink-2">{Math.round(textScale * 100)}%</span>
          <IconButton icon={Plus} label="Larger text" disabled={textScale >= LARGEST} onClick={() => setTextScale(stepScale({ scale: textScale, by: 1 }))} />
        </div>
      </Row>
      <Row title="Harakat" hint="The corpus's marks and yours">
        <Switch label="Show harakat" checked={showHarakat} onChange={setShowHarakat} />
      </Row>
      <Row title="My harakat" hint="Marks you added, drawn in red">
        <Switch label="Show my harakat" checked={showMine} onChange={setShowMine} disabled={!showHarakat} />
      </Row>
      <Row title="Line numbers" hint="The numbers notes and Ask AI use">
        <Switch label="Show line numbers" checked={lineNumbers} onChange={setLineNumbers} />
      </Row>
      <Row title="Glosses" hint={GLOSS_HINTS[glosses]}>
        <Segmented<GlossMode> label="Glosses" value={glosses} onChange={setGlosses} options={GLOSS_MODES} />
      </Row>
      <Row title="Hashiya markers" hint="Footnote numbers in the main text; the hashiya below stays">
        <Switch label="Show hashiya markers" checked={hashiyaMarkers} onChange={setHashiyaMarkers} />
      </Row>
      <Row title="Note marks" hint={NOTE_MARK_HINTS[noteIcons]}>
        <Segmented<NoteIcons> label="Note marks" value={noteIcons} onChange={setNoteIcons} options={NOTE_MARKS} />
      </Row>
      <Row title="Open notes" hint={NOTE_OPEN_HINTS[noteOpen]}>
        <Segmented<NoteOpen> label="Open notes" value={noteOpen} onChange={setNoteOpen} options={NOTE_OPENS} />
      </Row>
      {noteOpen === "hover" && (
        <Row title="Note peek delay" hint={NOTE_PEEK_DELAY_HINTS[notePeekDelay]}>
          <Segmented<NotePeekDelay> label="Note peek delay" value={notePeekDelay} onChange={setNotePeekDelay} options={NOTE_PEEK_DELAYS} />
        </Row>
      )}
    </Section>
  );
};

const Corpus = () => {
  const settings = useSettings();
  const save = useSaveSettings();
  const [endpoint, setEndpoint] = useState("");
  const [key, setKey] = useState("");
  const [test, setTest] = useState<TestState>({ kind: "idle" });
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (settings.data) setEndpoint(settings.data.endpoint);
  }, [settings.data]);

  const dirty = endpoint.trim() !== (settings.data?.endpoint ?? "") || key.trim() !== "";

  const runTest = async () => {
    setTest({ kind: "testing" });
    try {
      const result = await midad["settings.test"]({ endpoint, key: key || undefined });
      setTest(result.ok ? { kind: "ok" } : { kind: "error", message: result.message });
    } catch (err) {
      setTest({ kind: "error", message: err instanceof Error ? err.message : String(err) });
    }
  };

  const onSave = () =>
    save.mutate(
      { endpoint, key: key || undefined },
      {
        onSuccess: () => {
          setKey("");
          setSaved(true);
          void runTest();
        },
      },
    );

  return (
    <Section title="Corpus" description="The arabic-digitization service your books come from. Used only when you import or sync.">
      <div className="flex flex-col gap-4 p-5">
        <TextField
          label="API URL"
          icon={Plug}
          placeholder="https://arabic-digitization.example.workers.dev"
          value={endpoint}
          onChange={(e) => {
            setEndpoint(e.target.value);
            setSaved(false);
          }}
        />
        <TextField
          label="API key"
          type="password"
          placeholder={settings.data?.hasKey ? "Saved. Enter a new key to replace it." : "Paste the API key"}
          helper="Stored encrypted with your OS keychain."
          value={key}
          onChange={(e) => {
            setKey(e.target.value);
            setSaved(false);
          }}
        />
        {save.error && <p className="text-sm text-danger">{save.error.message}</p>}
        <div className="flex items-center gap-3">
          {test.kind === "ok" && (
            <Badge tone="ok" dot>
              Connected
            </Badge>
          )}
          {test.kind === "error" && (
            <Badge tone="danger" dot>
              {test.message}
            </Badge>
          )}
          {test.kind === "testing" && <Badge>Testing…</Badge>}
          <div className="flex-1" />
          <Button variant="secondary" onClick={() => void runTest()} disabled={test.kind === "testing" || !endpoint.trim()}>
            Test connection
          </Button>
          <Button icon={saved && !dirty ? Check : undefined} onClick={onSave} disabled={save.isPending || !dirty || !endpoint.trim()}>
            {saved && !dirty ? "Saved" : "Save"}
          </Button>
        </div>
      </div>
    </Section>
  );
};

const ENTER = "animate-in fade-in-0 slide-in-from-top-1 duration-200 ease-out";

const DevicesBadge = ({ status, now }: { status: SyncStatus; now: number }) => {
  switch (status.state) {
    case "off":
      return <Badge>Off</Badge>;
    case "connecting":
      return (
        <Badge tone="accent">
          <span className="size-1.5 animate-pulse rounded-full bg-current" />
          Connecting…
        </Badge>
      );
    case "synced":
      return (
        <Badge tone="ok" dot>
          Up to date · {timeAgo(Math.min(status.lastSyncedAt ?? now, now), now)}
        </Badge>
      );
    case "offline":
      return (
        <Badge tone="warn" dot>
          Offline · retrying
        </Badge>
      );
    case "refused":
      return (
        <Badge tone="danger" dot>
          Sign-in refused
        </Badge>
      );
  }
};

const ClockBanner = () => (
  <div role="status" className={cx("flex items-start gap-3 rounded-lg bg-warn-soft px-4 py-3", ENTER)}>
    <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
    <div className="flex flex-1 flex-col gap-0.5">
      <span className="text-sm font-semibold">One of your devices has the wrong clock</span>
      <span className="text-small text-ink-2">Edits still arrive, but may land out of order until it's fixed. Check the date and time on each device.</span>
    </div>
    <IconButton icon={X} label="Dismiss" className="-my-1.5 -mr-2" onClick={() => void midad["sync.dismissClockWarning"]()} />
  </div>
);

/** Device sync, called Devices so it never reads like a book's corpus Sync. */
const Devices = () => {
  const settings = useSyncSettings();
  const status = useSyncStatus().data;
  const connect = useConnectSync();
  const disconnect = useDisconnectSync();
  const now = useNow();
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");

  useEffect(() => {
    if (settings.data) setUrl(settings.data.url);
  }, [settings.data]);

  if (!settings.data || !status) return null;
  const { hasToken, keychain, fromEnvironment } = settings.data;
  const on = status.state !== "off";
  const refused = status.state === "refused";
  const dirty = url.trim() !== settings.data.url || token.trim() !== "";
  const canConnect = url.trim() !== "" && (token.trim() !== "" || hasToken) && (!on || dirty) && (!refused || token.trim() !== "");
  const showConnect = !fromEnvironment && (!on || refused || dirty);
  const tokenError = refused && !token ? "The server refused this token. Paste a new one." : null;
  const keychainHelper = keychain ? "Stored encrypted with your OS keychain." : "Stored on this device. Your system has no keychain, so it isn't encrypted.";
  const error = connect.error ?? disconnect.error;

  const onConnect = () =>
    connect.mutate({ url, ...(token.trim() ? { token } : {}) }, { onSuccess: () => setToken("") });

  return (
    <Section title="Devices" description="Keep highlights, notes, bookmarks and places the same on all your devices.">
      <div className="flex flex-col gap-4 p-5">
        {status.clockAheadUntil !== null && status.state !== "offline" && status.state !== "refused" && <ClockBanner />}
        <TextField
          label="Server address"
          icon={Server}
          placeholder="https://midad-sync.example.workers.dev"
          value={url}
          disabled={fromEnvironment}
          helper={fromEnvironment ? "Set by MIDAD_SYNC_URL" : status.state === "offline" ? "Can't reach this address. Changes wait on this device." : undefined}
          onChange={(e) => setUrl(e.target.value)}
        />
        <TextField
          label="Token"
          type="password"
          icon={KeyRound}
          autoComplete="off"
          placeholder={hasToken ? "Saved. Enter a new token to replace it." : "Paste the token from your server"}
          value={token}
          disabled={fromEnvironment}
          error={tokenError}
          helper={fromEnvironment ? "Set by MIDAD_SYNC_TOKEN" : keychainHelper}
          onChange={(e) => setToken(e.target.value)}
        />
        {error && <p className={cx("text-sm text-danger", ENTER)}>{error.message}</p>}
        <div className="flex items-center gap-3">
          <DevicesBadge status={status} now={now} />
          <div className="flex-1" />
          {on && !fromEnvironment && (
            <Button variant="secondary" onClick={() => disconnect.mutate(undefined, { onSuccess: () => setToken("") })} disabled={disconnect.isPending}>
              Disconnect
            </Button>
          )}
          {showConnect && (
            <Button onClick={onConnect} disabled={!canConnect || connect.isPending}>
              Connect
            </Button>
          )}
        </div>
      </div>
    </Section>
  );
};

const MEMORY_TYPE_LABELS: Record<MemoryType, string> = { reader: "Reader", preference: "Preference", feedback: "Feedback", book: "Book", ocr_correction: "OCR correction" };

const DAY = new Intl.DateTimeFormat("en", { day: "numeric", month: "short" });

const memoryDate = (at: number) => (new Date(at).toDateString() === new Date().toDateString() ? "Today" : DAY.format(at));

const searchable = (text: string) => foldArabic(text).toLowerCase();

const matchesSearch = ({ memory, query }: { memory: Memory; query: string }) => {
  const words = searchable(query).split(/\s+/).filter(Boolean);
  const text = searchable([memory.description, memory.body, memory.name, MEMORY_TYPE_LABELS[memory.type], memory.bookTitle ?? ""].join(" "));
  return words.every((w) => text.includes(w));
};

/** How long a deleted row takes to fade before it leaves the list. */
const ROW_EXIT_MS = 200;

/** The value the "Applies to" picker uses for a memory every chat sees. */
const ALL_BOOKS = "";

interface MemoryGroup {
  bookId: string | null;
  title: string;
  memories: Memory[];
}

/** All books first, then each book's memories under its title, in title order. */
const groupMemories = (memories: Memory[]): MemoryGroup[] => {
  const books = new Map<string, MemoryGroup>();
  const global: MemoryGroup = { bookId: null, title: "All books", memories: [] };
  for (const memory of memories) {
    if (!memory.bookId) {
      global.memories.push(memory);
      continue;
    }
    const group = books.get(memory.bookId) ?? { bookId: memory.bookId, title: memory.bookTitle ?? memory.bookId, memories: [] };
    group.memories.push(memory);
    books.set(memory.bookId, group);
  }
  return [global, ...[...books.values()].sort((a, b) => a.title.localeCompare(b.title, "ar"))].filter((g) => g.memories.length > 0);
};

const MemoryMeta = ({ memory }: { memory: Memory }) => (
  <span className="flex items-center gap-1 text-xs text-ink-3">
    <span data-memory-author={memory.author}>{memory.author === "reader" ? "You" : "Ask AI"}</span>
    {memory.editedAt !== null && (
      <>
        <span aria-hidden>·</span>
        <span>edited</span>
      </>
    )}
    {memory.type === "ocr_correction" && memory.occurrences.length > 0 && (
      <>
        <span aria-hidden>·</span>
        <span data-memory-seen>{seenOn(memory)}</span>
      </>
    )}
    <span aria-hidden>·</span>
    <span>{memoryDate(memory.updatedAt)}</span>
  </span>
);

/** "Seen on 6 pages · last p. 30": how often Ask AI has corrected this mistake, and where last. */
const seenOn = (memory: Memory) => {
  const pages = plural({ count: memory.occurrences.length, one: "page", many: "pages" });
  const last = [...memory.occurrences].sort((a, b) => b.seenAt - a.seenAt)[0];
  if (last?.position == null) return `Seen on ${pages}`;
  return memory.occurrences.length === 1 ? `Seen on ${pages} · p. ${last.position}` : `Seen on ${pages} · last p. ${last.position}`;
};

const MemoryEditor = ({ memory, onDone }: { memory: Memory; onDone: () => void }) => {
  const update = useUpdateMemory();
  const library = useLibrary();
  const [description, setDescription] = useState(memory.description);
  const [body, setBody] = useState(memory.body);
  const [bookId, setBookId] = useState(memory.bookId ?? ALL_BOOKS);
  const pickerId = useId();
  const books = [
    ...(library.data ?? []).map((b) => ({ bookId: b.bookId, title: b.title })),
    // A book only another device has imported can't be picked anew, but stays where it is.
    ...(memory.bookId && !library.data?.some((b) => b.bookId === memory.bookId) ? [{ bookId: memory.bookId, title: memory.bookTitle ?? memory.bookId }] : []),
  ];
  const changed = description.trim() !== memory.description || body.trim() !== memory.body || bookId !== (memory.bookId ?? ALL_BOOKS);
  const save = () => update.mutate({ id: memory.id, description, body, bookId: bookId === ALL_BOOKS ? null : bookId }, { onSuccess: onDone });
  return (
    <form
      aria-label="Edit memory"
      className="flex flex-col gap-3 bg-bg px-5 py-4 last:rounded-b-2xl transition-colors duration-pop ease-out starting:bg-surface [&>*]:transition-[opacity,translate] [&>*]:duration-pop [&>*]:ease-out starting:[&>*]:-translate-y-1 starting:[&>*]:opacity-0 motion-reduce:[&>*]:transition-none"
      onSubmit={(e) => {
        e.preventDefault();
        if (changed) save();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onDone();
        }
      }}
    >
      <div className="flex items-center gap-2">
        <Badge>{MEMORY_TYPE_LABELS[memory.type]}</Badge>
        <MemoryMeta memory={memory} />
      </div>
      <TextField label="Description" value={description} onChange={(e) => setDescription(e.target.value)} autoFocus />
      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-ink-2">Memory</span>
        <Textarea value={body} onChange={(e) => setBody(e.target.value)} className="min-h-19" />
      </label>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={pickerId} className="text-sm font-medium text-ink-2">
          Applies to
        </label>
        <div className="relative w-72">
          <select
            id={pickerId}
            value={bookId}
            onChange={(e) => setBookId(e.target.value)}
            className="h-9 w-full appearance-none rounded-lg border border-input bg-surface py-0 pr-9 pl-3 text-sm text-ink outline-hidden transition-[border-color,box-shadow] focus-visible:border-accent focus-visible:ring-3 focus-visible:ring-accent-soft"
          >
            <option value={ALL_BOOKS}>All books</option>
            {books.map((b) => (
              <option key={b.bookId} value={b.bookId}>
                {b.title}
              </option>
            ))}
          </select>
          <ChevronsUpDown className="pointer-events-none absolute top-2.5 right-3 size-4 text-ink-3" aria-hidden />
        </div>
        <span className="text-xs text-ink-3">All books: every chat sees it. A book: only chats about that book.</span>
      </div>
      {update.error && <p className="text-sm text-danger">{update.error.message}</p>}
      <div className="flex items-center gap-2">
        <span className="flex-1 text-xs text-ink-3">Saving marks it as edited.</span>
        <Button variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={!changed || update.isPending}>
          Save
        </Button>
      </div>
    </form>
  );
};

const MemoryRow = ({ memory, leaving, onEdit, onDelete }: { memory: Memory; leaving: boolean; onEdit: () => void; onDelete: () => void }) => (
  <div
    data-memory={memory.id}
    data-state={leaving ? "deleting" : undefined}
    className="flex items-start gap-4 px-5 py-3 last:rounded-b-2xl transition-[background-color,opacity] duration-press ease-out hover:bg-bg data-[state=deleting]:opacity-0 data-[state=deleting]:duration-pop motion-reduce:transition-none"
  >
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <div className="flex items-center gap-2">
        <Badge>{MEMORY_TYPE_LABELS[memory.type]}</Badge>
        <span className="text-sm font-medium [unicode-bidi:plaintext]">{memory.description}</span>
      </div>
      <p className="text-small whitespace-pre-line text-ink-2 [unicode-bidi:plaintext]">{memory.body}</p>
      <MemoryMeta memory={memory} />
    </div>
    <div className="flex items-center gap-0.5">
      <IconButton icon={Pencil} label="Edit memory" onClick={onEdit} />
      <IconButton icon={Trash2} label="Delete memory" onClick={onDelete} />
    </div>
  </div>
);

const GroupHeader = ({ group }: { group: MemoryGroup }) => (
  <div data-memory-group={group.bookId ?? "global"} className="flex items-baseline gap-2 bg-surface-2 px-5 py-2 transition-opacity duration-pop ease-out starting:opacity-0">
    {group.bookId ? (
      <span dir="rtl" className="ar text-sm font-semibold text-ink-2">
        {group.title}
      </span>
    ) : (
      <span className="text-xs font-semibold tracking-wide text-ink-2 uppercase">{group.title}</span>
    )}
    <span className="text-xs text-ink-3">{group.memories.length}</span>
  </div>
);

type MemoryFilter = "reader" | "ocr";

const MEMORY_FILTERS: { value: MemoryFilter; label: string }[] = [
  { value: "reader", label: "About you" },
  { value: "ocr", label: "OCR corrections" },
];

const MemoryList = () => {
  const memories = useMemories();
  const [filter, setFilter] = useState<MemoryFilter>("reader");
  const remove = useRemoveMemory();
  const restore = useRestoreMemory();
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [removed, setRemoved] = useState<Memory | null>(null);

  const everything = memories.data ?? [];
  const hasOcr = everything.some((m) => m.type === "ocr_correction");
  const showingOcr = hasOcr && filter === "ocr";
  const all = everything.filter((m) => (m.type === "ocr_correction") === showingOcr);
  const shown = query.trim() ? all.filter((memory) => matchesSearch({ memory, query })) : all;
  const counted = showingOcr ? { one: "OCR correction", many: "OCR corrections" } : { one: "memory", many: "memories" };

  const onDelete = (memory: Memory) => {
    setLeaving(memory.id);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setTimeout(
      () =>
        remove.mutate(
          { id: memory.id },
          {
            onSuccess: () => setRemoved(memory),
            onSettled: () => setLeaving(null),
          },
        ),
      reduced ? 0 : ROW_EXIT_MS,
    );
  };

  return (
    <div className="flex flex-col divide-y divide-line rounded-2xl border border-line bg-surface">
      {all.length === 0 && !hasOcr ? (
        memories.isPending ? (
          <div className="h-24" />
        ) : (
          <div className="flex flex-col items-center gap-1 px-5 py-8 text-center transition-opacity duration-pop ease-out starting:opacity-0">
            <Brain className="mb-1 size-5 text-ink-3" aria-hidden />
            <span className="text-sm font-medium">Nothing remembered yet</span>
            <span className="max-w-105 text-xs text-ink-3">Tell Ask AI about yourself or how you like answers, or correct it, and it keeps that here for later chats.</span>
          </div>
        )
      ) : (
        <>
          <div className="flex items-center gap-3 px-5 py-3">
            <TextField icon={Search} aria-label="Search memories" placeholder="Search memories" value={query} onChange={(e) => setQuery(e.target.value)} className="w-72" />
            {hasOcr && <Segmented<MemoryFilter> label="Show" value={filter} onChange={setFilter} options={MEMORY_FILTERS} />}
            <span className="flex-1 text-right text-xs text-ink-3" aria-live="polite">
              {query.trim() && shown.length === 0 ? `No memories match “${query.trim()}”` : plural({ count: shown.length, ...counted })}
            </span>
          </div>
          {shown.length === 0 && (
            <div className="flex flex-col items-center gap-1 px-5 py-8 text-center transition-opacity duration-pop ease-out starting:opacity-0">
              <span className="text-sm font-medium">{query.trim() ? "No memories match" : showingOcr ? "No OCR corrections yet" : "Nothing remembered about you yet"}</span>
              <span className="text-xs text-ink-3">{query.trim() ? "Try other words, or clear the search." : "Ask AI adds them here as it learns."}</span>
            </div>
          )}
          {groupMemories(shown).map((group) => (
            <Fragment key={group.bookId ?? "global"}>
              <GroupHeader group={group} />
              {group.memories.map((memory) =>
                editing === memory.id ? (
                  <MemoryEditor key={memory.id} memory={memory} onDone={() => setEditing(null)} />
                ) : (
                  <MemoryRow key={memory.id} memory={memory} leaving={leaving === memory.id} onEdit={() => setEditing(memory.id)} onDelete={() => onDelete(memory)} />
                ),
              )}
            </Fragment>
          ))}
        </>
      )}
      {remove.error && <p className="px-5 py-3 text-sm text-danger">{remove.error.message}</p>}
      {removed && (
        <Toast key={removed.id} onDone={() => setRemoved(null)}>
          <span className="flex items-center gap-3">
            Memory deleted
            <ToastAction
              onClick={() => {
                restore.mutate({ memory: removed });
                setRemoved(null);
              }}
            >
              Undo
            </ToastAction>
          </span>
        </Toast>
      )}
    </div>
  );
};

const AskAi = ({ from }: { from: BookReturn | undefined }) => {
  const memories = useMemories();
  const navigate = useNavigate();
  const count = memories.data?.length;
  return (
    <Section title="Ask AI" description="What Ask AI keeps between chats.">
      <button
        type="button"
        onClick={() => openSettingsScreen({ navigate, to: "/settings/memory", from, direction: "forward" })}
        className="group flex min-h-16 items-center gap-6 rounded-2xl px-5 py-3 text-left transition-colors duration-press hover:bg-ink/4 focus-visible:outline-2 focus-visible:outline-accent"
      >
        <span className="flex flex-1 flex-col gap-0.5">
          <span className="text-sm font-medium">What Ask AI remembers</span>
          <span className="text-xs text-ink-3">Who you are, how you like answers, your corrections, and notes on each book</span>
        </span>
        {count !== undefined && <span className="text-small text-ink-3">{plural({ count, one: "memory", many: "memories" })}</span>}
        <ChevronRight aria-hidden className="size-4 text-ink-3 transition-[translate,color] duration-press ease-out group-hover:translate-x-0.5 group-hover:text-ink-2 motion-reduce:transition-none" />
      </button>
    </Section>
  );
};

/** Moves between Settings and its nested screens, keeping the book to go back to; the screen below the back bar slides the way it's going. */
const openSettingsScreen = ({ navigate, to, from, direction }: { navigate: ReturnType<typeof useNavigate>; to: string; from: BookReturn | undefined; direction: "forward" | "back" }) => {
  const root = document.documentElement;
  root.dataset.settingsNav = direction;
  void navigate(to, { state: (from ? { from } : {}) satisfies Partial<SettingsState>, viewTransition: true });
  setTimeout(() => {
    if (root.dataset.settingsNav === direction) delete root.dataset.settingsNav;
  }, 600);
};

const Updates = () => {
  const status = useUpdateStatus().data;
  const check = useCheckForUpdates();
  const restart = useRestart();
  const now = useNow();
  if (!status) return null;
  const { phase } = status;
  const badge = updateBadge({ status, now });
  const busy = phase.kind === "idle" || phase.kind === "checking" || phase.kind === "downloading" || check.isPending;

  return (
    <Section title="Updates" description="New versions download in the background and install when you restart.">
      <div className="flex flex-col gap-4 p-5" data-update-phase={phase.kind}>
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">Midad {status.currentVersion}</span>
          <span className="text-xs text-ink-3">{updateDetail({ status, now })}</span>
        </div>
        {phase.kind === "downloading" && (
          <Progress value={phase.percent} aria-label="Download progress" className={cx(ENTER, "[&_[data-slot=progress-indicator]]:motion-reduce:transition-none")} />
        )}
        <div className="flex items-center gap-3">
          <span key={badge.tone} className="animate-in fade-in-0 duration-pop ease-out" data-update-status>
            <Badge tone={badge.tone} dot={phase.kind !== "managed"}>
              {badge.label}
            </Badge>
          </span>
          <div className="flex-1" />
          <Button variant="ghost" icon={ExternalLink} onClick={() => window.open(releaseNotesUrl(status))}>
            Release notes
          </Button>
          {phase.kind === "ready" ? (
            <Button icon={RotateCw} disabled={status.restartBlocked} tooltip={status.restartBlocked ? RESTART_BLOCKED : undefined} onClick={restart} className={ENTER}>
              Restart
            </Button>
          ) : (
            phase.kind !== "managed" && (
              <Button variant="secondary" disabled={busy} onClick={() => check.mutate()}>
                {phase.kind === "error" ? "Try again" : "Check now"}
              </Button>
            )
          )}
        </div>
      </div>
    </Section>
  );
};

/** Back to the book Settings was opened from, at the same page and scroll. Alt+Left, or Esc outside a field, does the same. */
const BackToBook = ({ from }: { from: BookReturn }) => {
  const navigate = useNavigate();
  const back = () =>
    void navigate(`/read/${from.bookId}?p=${from.position}`, { replace: true, state: { scrollTop: from.scrollTop } satisfies ReaderState, viewTransition: true });

  useKeybindings({
    scope: "route",
    handlers: {
      "settings.back": back,
      // An open popover or dialog takes Esc first.
      "settings.close": () => {
        if (document.querySelector("[data-slot=popover-content], [role=dialog]")) return false;
        back();
      },
    },
  });

  return (
    <Button variant="ghost" icon={ArrowLeft} onClick={back} aria-keyshortcuts={ariaKeyShortcuts(["settings.back", "settings.close"])} className="-ml-3.5 w-fit max-w-full">
      <span className="shrink-0">Back to</span>
      <span className="ar truncate font-medium">{from.title}</span>
    </Button>
  );
};

/** Lands on the section a link asked for, with keyboard focus on its heading. */
const useLandOnSection = () => {
  const { state } = useLocation();
  const section = (state as SettingsState | null)?.section;
  useEffect(() => {
    if (!section) return;
    const heading = document.getElementById(`${section}-title`);
    heading?.scrollIntoView({ block: "start" });
    heading?.focus({ preventScroll: true });
  }, [section]);
};

/** The sticky bar back to the book Settings was opened from, on Settings and its nested screens. */
const BackBar = ({ from }: { from: BookReturn | undefined }) =>
  from ? (
    // Sticky, so it stays in reach after Settings lands on a section further down.
    <div className="sticky top-0 z-10 border-b border-line bg-bg/95 backdrop-blur-sm">
      <div className="mx-auto max-w-3xl px-12 py-2.5">
        <BackToBook from={from} />
      </div>
    </div>
  ) : null;

export const SettingsRoute = () => {
  useLandOnSection();
  const state = useLocation().state as SettingsState | null;
  const from = state?.from;
  const navigate = useNavigate();
  useEffect(() => {
    if (state?.section === "memory") void navigate("/settings/memory", { replace: true, state: from ? { from } : {} });
  }, [state?.section, from, navigate]);
  return (
    <>
      <BackBar from={from} />
      <div data-settings-screen className="mx-auto flex max-w-3xl flex-col gap-10 px-12 py-10">
        <header className="flex flex-col gap-1">
          <h1 className="font-display text-display font-semibold">Settings</h1>
          <p className="text-sm text-ink-2">Appearance, reading, what Ask AI remembers, books and devices.</p>
        </header>
        <Appearance />
        <Reading />
        <AskAi from={from} />
        <Corpus />
        <Devices />
        <Updates />
      </div>
    </>
  );
};

/** Settings › Memories: everything Ask AI remembers, searchable and editable, with the way back to the book kept. */
export const MemoriesRoute = () => {
  const from = (useLocation().state as SettingsState | null)?.from;
  const navigate = useNavigate();
  const toSettings = () => openSettingsScreen({ navigate, to: "/settings", from, direction: "back" });
  return (
    <>
      <BackBar from={from} />
      <div data-settings-screen className="mx-auto flex max-w-3xl flex-col gap-8 px-12 py-10">
        <header className="flex flex-col gap-1">
          <nav aria-label="Breadcrumb" className="-ml-1.5 flex items-center gap-0.5 text-small font-medium text-ink-3">
            <button
              type="button"
              onClick={toSettings}
              className="rounded-md px-1.5 py-0.5 transition-colors duration-press hover:bg-ink/4 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
            >
              Settings
            </button>
            <ChevronRight aria-hidden className="size-3.5 opacity-60" />
            <span aria-current="page" className="px-1.5 py-0.5 text-ink-2">
              Memories
            </span>
          </nav>
          <h1 className="font-display text-display font-semibold">Memories</h1>
          <p className="text-sm text-ink-2">What Ask AI remembers between chats: who you are, how you like answers, corrections you gave it, your goals for a book, and the OCR mistakes it has corrected.</p>
        </header>
        <MemoryList />
      </div>
    </>
  );
};

import { Check, Copy, Eraser, NotebookPen, Play, Sparkles, Text, Trash2 } from "lucide-react";
import { useDone } from "../lib/use-done";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { HIGHLIGHT_COLORS, type HighlightColor, lineRefOf, linesLabel, type Note } from "../../../shared/annotations";
import { timeAgo } from "../lib/format";
import { shortcutKeys } from "../lib/keymap";
import { refreshedDraft } from "../lib/note-edit";
import { MARK_BG } from "./page-view";
import { HighlighterOff } from "./icons";
import { Popover, PopoverArrow, PopoverContent } from "./ui/popover";
import { Button, IconButton, Kbd, WithTooltip, cx } from "./ui";
import { Textarea } from "./ui/textarea";

const COLOR_NAMES: Record<HighlightColor, string> = { yellow: "Yellow", green: "Green", pink: "Pink", blue: "Blue" };

const toAnchor = (rect: DOMRect) => ({ getBoundingClientRect: () => rect });

/** Shared by the note layer and the selection toolbar: no chrome of its own, grows from the anchor, and takes no focus. */
const FLOATING_LAYER = "w-auto gap-0 rounded-none bg-transparent p-0 shadow-none ring-0 duration-pop data-closed:duration-pop-exit data-closed:pointer-events-none";

export const SelectionToolbar = ({
  open,
  rect,
  mode,
  onDismiss,
  onHighlight,
  onRemoveHighlight,
  onNote,
  onClearHighlights,
  onClearHarakat,
  onCopy,
  onAsk,
  onPlay,
}: {
  open: boolean;
  rect: DOMRect;
  mode: "selection" | "highlight";
  onDismiss: () => void;
  onAsk: () => void;
  onHighlight: (color: HighlightColor) => void;
  onRemoveHighlight: () => void;
  /** Left out where a new note can't be made on these words yet. */
  onNote?: () => void;
  /** Only given when the selection touches a highlight. */
  onClearHighlights?: () => void;
  /** Only given when the selection has harakat the reader or the agent added. */
  onClearHarakat?: () => void;
  onCopy: () => void;
  /** On a video: plays from the selection's first word. */
  onPlay?: () => void;
}) => {
  const anchor = useMemo(() => toAnchor(rect), [rect]);
  const copy = useDone();
  const { reset } = copy;
  // A toolbar for a new selection starts with its plain Copy icon.
  useEffect(() => reset(), [rect, reset]);
  return (
    <Popover open={open} onOpenChange={(next) => !next && onDismiss()}>
      <PopoverContent
        anchor={anchor}
        side="top"
        sideOffset={10}
        // The top padding keeps it from sliding under the reader's header; it flips below instead.
        collisionPadding={{ top: 68, right: 12, bottom: 12, left: 12 }}
        initialFocus={false}
        finalFocus={false}
        role="toolbar"
        aria-label="Annotate"
        onMouseDown={(e) => e.preventDefault()}
        className={cn(FLOATING_LAYER, "flex-row items-center gap-1 rounded-xl bg-surface-3 p-1.5 shadow-float")}
      >
        {mode === "selection" ? (
          HIGHLIGHT_COLORS.map((color) => (
            <WithTooltip key={color} label={`Highlight ${COLOR_NAMES[color].toLowerCase()}`}>
              <button
                type="button"
                aria-label={`Highlight ${COLOR_NAMES[color].toLowerCase()}`}
                onClick={() => onHighlight(color)}
                className={cx("mx-0.5 size-5 rounded-full ring-1 ring-line ring-offset-surface-3 transition-[box-shadow] duration-pop ease-out hover:ring-2 hover:ring-ink-3 hover:ring-offset-2 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2", MARK_BG[color])}
              />
            </WithTooltip>
          ))
        ) : (
          <Button variant="ghost" size="sm" icon={Trash2} onClick={onRemoveHighlight}>
            Remove
          </Button>
        )}
        {onNote && (
          <>
            <div className="mx-1 h-5 w-px bg-line" />
            <Button variant="ghost" size="sm" icon={NotebookPen} onClick={onNote}>
              Note
            </Button>
          </>
        )}
        {mode === "selection" && onPlay && (
          <Button variant="ghost" size="sm" icon={Play} onClick={onPlay}>
            Play from here
          </Button>
        )}
        {mode === "selection" && (
          <Button variant="ghost" size="sm" icon={Sparkles} onClick={onAsk}>
            Ask
          </Button>
        )}
        {onClearHighlights && <IconButton icon={HighlighterOff} label="Remove highlights" onClick={onClearHighlights} />}
        {onClearHarakat && <IconButton icon={Eraser} label="Clear my harakat" onClick={onClearHarakat} />}
        {mode === "selection" && <IconButton icon={Copy} label="Copy" done={copy.done} doneLabel="Copied" onClick={() => {
          copy.flash();
          onCopy();
        }} />}
      </PopoverContent>
    </Popover>
  );
};

type SaveState = "idle" | "saving" | "saved" | "error";

const SaveStatus = ({ state }: { state: SaveState }) => {
  if (state === "saving") return <span>Saving…</span>;
  if (state === "error") return <span className="text-danger">Couldn't save. Keep typing to retry.</span>;
  if (state === "saved")
    return (
      <span className="flex items-center gap-1 text-ok">
        <Check className="size-3.5" /> Saved
      </span>
    );
  return null;
};

/**
 * The floating layer a note shows in, anchored to the noted words. Base UI
 * places it (flipping above when there's no room below), animates it in and
 * out, closes it on Esc or a click elsewhere, and unmounts the content once
 * it has animated out.
 */
export const NoteLayer = ({
  rect,
  side = "bottom",
  open,
  onClose,
  onPointerInside,
  children,
}: {
  rect: DOMRect;
  side?: "top" | "bottom";
  open: boolean;
  onClose: () => void;
  onPointerInside: (inside: boolean) => void;
  children: ReactNode;
}) => {
  const anchor = useMemo(() => toAnchor(rect), [rect]);
  return (
    <Popover open={open} onOpenChange={(next) => !next && onClose()}>
      <PopoverContent
        anchor={anchor}
        side={side}
        sideOffset={4}
        collisionPadding={12}
        // The editor focuses its own text field; a peek takes no focus at all.
        initialFocus={false}
        finalFocus={false}
        onMouseEnter={() => onPointerInside(true)}
        onMouseLeave={() => onPointerInside(false)}
        // The peek's hover ring carries on round its arrow.
        className={cx(FLOATING_LAYER, "has-[[data-note-peek]:hover]:[--arrow-ring:var(--color-accent)] has-[[data-note-peek]:hover]:[--arrow-shadow:transparent]")}
      >
        {children}
        <PopoverArrow />
      </PopoverContent>
    </Popover>
  );
};

/** A hovered note, read-only: a few lines and where it sits. Clicking it opens the editor. */
export const NotePeek = ({ note, lineLabel, onEdit }: { note: Note; lineLabel: string; onEdit: () => void }) => (
  <button
    type="button"
    aria-label={`Edit note on ${lineLabel}`}
    data-note-peek
    onClick={onEdit}
    className="group flex w-64 flex-col gap-1.5 rounded-xl bg-surface-3 px-3 py-2.5 text-left shadow-float hover:ring-1 hover:ring-accent"
  >
    <span dir="auto" className="line-clamp-6 text-body break-words whitespace-pre-wrap text-ink [unicode-bidi:plaintext]">
      {note.body}
    </span>
    <span className="flex items-center gap-2 text-xs text-ink-3">
      <NoteWhen note={note} className="flex-1" />
      <span className="group-hover:text-accent">Click to edit</span>
    </span>
  </button>
);

/** When a note was last edited, after its lines for a line note: "Lines 3–5 · yesterday". */
const NoteWhen = ({ note, className }: { note: Note; className?: string }) =>
  note.kind === "line" ? (
    <span data-note-lines className={cx("flex items-center gap-1.5", className)}>
      <Text aria-hidden className="size-3.5 shrink-0" />
      {linesLabel(lineRefOf(note.span))} · {timeAgo(note.updatedAt)}
    </span>
  ) : (
    <span className={cx("first-letter:uppercase", className)}>{timeAgo(note.updatedAt)}</span>
  );

/** Every note ending on one row, from the row's margin mark. Hovering an entry tints its words; clicking it edits. */
export const NoteRowPeek = ({ notes, onEdit, onTint }: { notes: Note[]; onEdit: (note: Note) => void; onTint: (id: string | null) => void }) => (
  <div role="list" aria-label={`${notes.length} notes`} className="flex w-72 flex-col gap-0.5 rounded-xl bg-surface-3 p-1.5 shadow-float" onMouseLeave={() => onTint(null)}>
    {notes.map((note) => (
      <button
        key={note.id}
        type="button"
        role="listitem"
        aria-label="Edit note"
        onClick={() => onEdit(note)}
        onMouseEnter={() => onTint(note.id)}
        onFocus={() => onTint(note.id)}
        className="group flex flex-col gap-1 rounded-lg px-2.5 py-2 text-left transition-colors duration-press ease-out hover:bg-ink/5 focus-visible:outline-2 focus-visible:outline-accent"
      >
        {note.kind === "line" && <NoteWhen note={note} className="text-xs text-ink-3 group-hover:text-accent" />}
        <span dir="auto" className={cx("text-body break-words whitespace-pre-wrap text-ink [unicode-bidi:plaintext]", note.kind === "line" ? "line-clamp-1" : "line-clamp-3")}>
          {note.body}
        </span>
        <span className={cx("flex items-center gap-2 text-xs text-ink-3", note.kind === "line" && "hidden")}>
          <span className="flex-1 first-letter:uppercase">{timeAgo(note.updatedAt)}</span>
          <span className="opacity-0 transition-opacity duration-press group-hover:text-accent group-hover:opacity-100">Click to edit</span>
        </span>
      </button>
    ))}
  </div>
);

/**
 * Edits a note in place. A new note (no `note` yet) is created on the first
 * non-empty text; after that every pause in typing saves.
 */
export const NoteEditor = ({
  note,
  savedBody,
  lineLabel,
  onCreate,
  onUpdate,
  onDelete,
  onClose,
}: {
  note: Pick<Note, "id" | "body" | "updatedAt"> | null;
  /** The note's text as saved now, which another device or the agent may have changed since the editor opened. */
  savedBody?: string;
  lineLabel: string;
  onCreate: (body: string) => Promise<{ id: string }>;
  onUpdate: (input: { id: string; body: string }) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onClose: () => void;
}) => {
  const [body, setBody] = useState(note?.body ?? "");
  const [save, setSave] = useState<SaveState>("idle");
  const id = useRef(note?.id ?? null);
  const pending = useRef<Promise<unknown>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The saved text the box last matched; typing that hasn't been saved yet differs from it.
  const base = useRef(note?.body ?? "");

  useEffect(() => {
    if (savedBody === undefined || savedBody === base.current || timer.current) return;
    const next = refreshedDraft({ draft: body, base: base.current, incoming: savedBody });
    base.current = next.base;
    if (next.draft !== body) setBody(next.draft);
    // Only a new saved text refreshes the box, not typing.
  }, [savedBody]);

  const persist = (text: string) => {
    if (!text.trim()) return;
    base.current = text;
    setSave("saving");
    pending.current = pending.current
      .then(async () => {
        if (id.current) await onUpdate({ id: id.current, body: text });
        else id.current = (await onCreate(text)).id;
        setSave("saved");
      })
      .catch(() => setSave("error"));
  };

  const change = (text: string) => {
    setBody(text);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      persist(text);
    }, 500);
  };

  const latest = useRef({ body, persist });
  latest.current = { body, persist };
  useEffect(
    () => () => {
      // Save what was typed in the last half second when the editor goes away.
      if (timer.current) {
        clearTimeout(timer.current);
        latest.current.persist(latest.current.body);
      }
    },
    [],
  );

  const remove = async () => {
    clearTimeout(timer.current);
    timer.current = undefined;
    await pending.current;
    if (id.current) await onDelete(id.current);
    onClose();
  };

  return (
    <div role="dialog" aria-label="Note" className="flex w-108 max-w-[calc(100vw-2rem)] flex-col gap-2.5 rounded-xl bg-surface-3 p-3 shadow-float">
      <div className="flex items-center gap-2 text-xs text-ink-3">
        <NotebookPen className="size-3.5" />
        <span className="flex-1">
          {note ? `Note · ${lineLabel} · edited ${timeAgo(note.updatedAt)}` : `New note · ${lineLabel}`}
        </span>
        <IconButton icon={Trash2} label="Delete note" onClick={() => void remove()} />
      </div>
      <Textarea autoFocus dir="auto" value={body} onChange={(e) => change(e.target.value)} placeholder="Write a note…" className="min-h-20 resize-none text-body" />
      <div className="flex items-center gap-2 text-xs text-ink-3">
        {!body.trim() && id.current ? (
          <span>Empty notes aren't saved. Delete it instead.</span>
        ) : (
          <SaveStatus state={save} />
        )}
        <span className="flex-1" />
        <Kbd>{shortcutKeys("reader.dismiss")}</Kbd> to close
      </div>
    </div>
  );
};

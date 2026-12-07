import { ChevronDown, ChevronFirst, ChevronLast, ExternalLink, RotateCcw, RotateCw, X } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { embedUrl, watchUrl } from "../../../shared/youtube";
import { clockTime } from "../lib/format";
import { shortcutKeys } from "../lib/keymap";
import { connectPlayer, type PlayerControls, type PlayerReport } from "../lib/youtube-player";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "./ui/popover";
import { Button, IconButton, Segmented, cx } from "./ui";

/** YouTube's errors for a video its owner won't let other sites play, or that's gone. */
const errorText = (code: number) =>
  code === 101 || code === 150 || code === 152
    ? "The video's owner doesn't allow it to play outside YouTube."
    : code === 100
      ? "This video isn't on YouTube any more, or it's private."
      : `YouTube couldn't play this video (error ${code}).`;

/** The steps the skip buttons and the ← → keys can jump by, in seconds. */
export const SKIP_STEPS = [5, 10, 15, 30, 60] as const;

/**
 * A video's player, where a book shows its scan: YouTube's own embedded player with its controls,
 * at least 200×200, and under it Midad's own: skip back and forward by the chosen step, and step a
 * word back or on. Nothing plays where it can't be seen: closing the pane unmounts the player, and
 * hiding the window pauses it.
 */
export const VideoPane = ({
  youtubeId,
  segment,
  onClose,
  onReport,
  controls,
  skip,
  onSkipChange,
  onSkip,
  onWord,
}: {
  youtubeId: string;
  segment: { startMs: number; endMs: number } | null;
  onClose: () => void;
  onReport: (report: PlayerReport) => void;
  controls: RefObject<PlayerControls | null>;
  /** Seconds the skip buttons jump by. */
  skip: number;
  onSkipChange: (seconds: number) => void;
  onSkip: (direction: -1 | 1) => void;
  onWord: (direction: -1 | 1) => void;
}) => {
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<number | null>(null);
  const report = useRef(onReport);
  report.current = onReport;

  useEffect(() => {
    const iframe = frame.current;
    if (!iframe) return;
    const player = connectPlayer({ iframe, onReport: (r) => report.current(r), onError: setError });
    controls.current = player;
    const pauseWhenHidden = () => {
      if (document.visibilityState === "hidden") player.pause();
    };
    document.addEventListener("visibilitychange", pauseWhenHidden);
    return () => {
      document.removeEventListener("visibilitychange", pauseWhenHidden);
      player.dispose();
      if (controls.current === player) controls.current = null;
    };
  }, [youtubeId, controls]);

  return (
    <section aria-label="Video" data-video-pane className="flex min-w-0 flex-1 flex-col border-l border-line bg-surface-2">
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-line px-4">
        <h2 className="text-overline font-semibold uppercase tracking-widest text-ink-3">Video</h2>
        <span className="flex-1" />
        <IconButton icon={ExternalLink} label="Open on YouTube" onClick={() => window.open(watchUrl({ youtubeId, ms: segment?.startMs ?? 0 }))} />
        <IconButton icon={X} label="Hide video" onClick={onClose} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        <iframe
          ref={frame}
          key={youtubeId}
          data-player
          title="Video"
          src={embedUrl(youtubeId)}
          allow="autoplay; encrypted-media; fullscreen"
          allowFullScreen
          onLoad={() => setLoaded(true)}
          className={cx(
            "aspect-video min-h-50 w-full min-w-50 shrink-0 rounded-md bg-black shadow-sm transition-opacity duration-pop ease-out motion-reduce:transition-none",
            loaded ? "opacity-100" : "opacity-0",
          )}
        />
        {error !== null && <p className="text-sm text-danger">{errorText(error)}</p>}
        <div data-player-controls className="flex items-center gap-1">
          <SkipButton direction={-1} seconds={skip} onSkip={onSkip} />
          <IconButton icon={ChevronFirst} label={`Previous word (${shortcutKeys("video.previousWord")})`} onClick={() => onWord(-1)} />
          <IconButton icon={ChevronLast} label={`Next word (${shortcutKeys("video.nextWord")})`} onClick={() => onWord(1)} />
          <SkipButton direction={1} seconds={skip} onSkip={onSkip} />
          <span className="flex-1" />
          <SkipPicker value={skip} onChange={onSkipChange} />
        </div>
        <span data-segment-time className="text-sm text-ink-2 tabular-nums">
          {segment ? `${clockTime(segment.startMs)} – ${clockTime(segment.endMs)}` : ""}
        </span>
        <p className="text-xs text-ink-3">
          Right-click a word to play from it or open it on YouTube. {shortcutKeys("video.previousWord")} and {shortcutKeys("video.nextWord")} step a word.
        </p>
      </div>
    </section>
  );
};

const SkipButton = ({ direction, seconds, onSkip }: { direction: -1 | 1; seconds: number; onSkip: (direction: -1 | 1) => void }) => {
  const label = `${direction < 0 ? "Back" : "Forward"} ${seconds} seconds (${shortcutKeys(direction < 0 ? "video.seekBack" : "video.seekForward")})`;
  const Icon = direction < 0 ? RotateCcw : RotateCw;
  return (
    <Button
      variant="ghost"
      size="sm"
      icon={Icon}
      tooltip={label}
      aria-label={label}
      data-skip={direction < 0 ? "back" : "forward"}
      onClick={() => onSkip(direction)}
      className="gap-0.5 px-2 text-xs font-semibold text-ink-2 tabular-nums hover:text-ink"
    >
      {seconds}
    </Button>
  );
};

const SkipPicker = ({ value, onChange }: { value: number; onChange: (seconds: number) => void }) => (
  <Popover>
    <PopoverTrigger
      data-skip-picker
      aria-label={`Skip by ${value} seconds`}
      className="flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-ink-2 outline-none transition-colors duration-press ease-out hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent data-popup-open:bg-surface-2"
    >
      <span className="text-xs text-ink-3">Skip</span>
      <span className="text-sm font-medium text-ink tabular-nums">{value} s</span>
      <ChevronDown aria-hidden className="size-3.5" />
    </PopoverTrigger>
    <PopoverContent align="end" className="w-auto">
      <PopoverTitle>Skip by</PopoverTitle>
      <Segmented<string>
        label="Skip by"
        value={String(value)}
        onChange={(next) => onChange(Number(next))}
        options={SKIP_STEPS.map((s) => ({ value: String(s), label: `${s} s` }))}
      />
      <p className="text-xs text-ink-3">
        {shortcutKeys("video.seekBack")} and {shortcutKeys("video.seekForward")} skip by the same step.
      </p>
    </PopoverContent>
  </Popover>
);

import { ExternalLink, X } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { embedUrl, watchUrl } from "../../../shared/youtube";
import { clockTime } from "../lib/format";
import { connectPlayer, type PlayerControls, type PlayerReport } from "../lib/youtube-player";
import { IconButton, Switch, cx } from "./ui";

/** YouTube's errors for a video its owner won't let other sites play, or that's gone. */
const errorText = (code: number) =>
  code === 101 || code === 150 || code === 152
    ? "The video's owner doesn't allow it to play outside YouTube."
    : code === 100
      ? "This video isn't on YouTube any more, or it's private."
      : `YouTube couldn't play this video (error ${code}).`;

/**
 * A lecture video's player, where a book shows its scan: YouTube's own embedded player with its
 * controls, at least 200×200. Nothing plays where it can't be seen: closing the pane unmounts the
 * player, and hiding the window pauses it.
 */
export const VideoPane = ({
  youtubeId,
  segment,
  follow,
  onFollowChange,
  onClose,
  onReport,
  controls,
}: {
  youtubeId: string;
  segment: { startMs: number; endMs: number } | null;
  follow: boolean;
  onFollowChange: (follow: boolean) => void;
  onClose: () => void;
  onReport: (report: PlayerReport) => void;
  controls: RefObject<PlayerControls | null>;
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
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        <iframe
          ref={frame}
          key={youtubeId}
          data-player
          title="Lecture video"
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
        <div className="flex items-center gap-3">
          <span data-segment-time className="text-sm text-ink-2 tabular-nums">
            {segment ? `${clockTime(segment.startMs)} – ${clockTime(segment.endMs)}` : ""}
          </span>
          <span className="flex-1" />
          <label className="flex items-center gap-3 text-sm text-ink-2">
            Turn pages with the video
            <Switch label="Turn pages with the video" checked={follow} onChange={onFollowChange} />
          </label>
        </div>
        <p className="text-xs text-ink-3">Right-click a word to play from it or open it on YouTube.</p>
      </div>
    </section>
  );
};

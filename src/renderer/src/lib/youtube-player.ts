import { EMBED_ORIGIN } from "../../../shared/youtube";

/**
 * Drives YouTube's embedded player through its postMessage API, the same messages YouTube's
 * iframe_api script sends, without loading that script (the page's CSP allows only its own).
 * The player pushes its time, state and rate as they change; each push is reported with when
 * it arrived, so the reader can move the time on between pushes.
 */

/** YouTube's player states. */
export const PLAYING = 1;
export const BUFFERING = 3;

export interface PlayerReport {
  /** Seconds into the video. */
  time: number;
  state: number;
  rate: number;
  /** performance.now() when the report arrived. */
  at: number;
}

export interface PlayerControls {
  play: () => void;
  pause: () => void;
  seekTo: (seconds: number) => void;
}

interface Info {
  currentTime?: number;
  playerState?: number;
  playbackRate?: number;
}

const parse = (data: unknown): { event?: string; info?: unknown } | null => {
  if (typeof data !== "string") return null;
  try {
    const value: unknown = JSON.parse(data);
    return typeof value === "object" && value !== null ? (value as { event?: string; info?: unknown }) : null;
  } catch {
    return null;
  }
};

/** How often to ask the player to start talking, until it does. */
const LISTEN_EVERY_MS = 250;

export const connectPlayer = ({
  iframe,
  onReport,
  onError,
}: {
  iframe: HTMLIFrameElement;
  onReport: (report: PlayerReport) => void;
  onError: (code: number) => void;
}): PlayerControls & { dispose: () => void } => {
  const current = { time: 0, state: -1, rate: 1 };
  let heard = false;
  const post = (message: Record<string, unknown>) => iframe.contentWindow?.postMessage(JSON.stringify({ ...message, id: 1, channel: "widget" }), EMBED_ORIGIN);
  const command = (func: string, args: unknown[] = []) => post({ event: "command", func, args });

  const listen = setInterval(() => {
    if (heard) clearInterval(listen);
    else post({ event: "listening" });
  }, LISTEN_EVERY_MS);

  const onMessage = (e: MessageEvent) => {
    if (e.source !== iframe.contentWindow || e.origin !== EMBED_ORIGIN) return;
    const message = parse(e.data);
    if (!message) return;
    heard = true;
    if (message.event === "onError") {
      onError(Number(message.info));
      return;
    }
    const info: Info =
      message.event === "onStateChange"
        ? { playerState: Number(message.info) }
        : message.event === "onPlaybackRateChange"
          ? { playbackRate: Number(message.info) }
          : message.event === "infoDelivery" || message.event === "initialDelivery"
            ? ((message.info ?? {}) as Info)
            : {};
    const before = { ...current };
    if (typeof info.currentTime === "number") current.time = info.currentTime;
    if (typeof info.playerState === "number") current.state = info.playerState;
    if (typeof info.playbackRate === "number") current.rate = info.playbackRate;
    if (current.time !== before.time || current.state !== before.state || current.rate !== before.rate) onReport({ ...current, at: performance.now() });
  };
  window.addEventListener("message", onMessage);

  return {
    play: () => command("playVideo"),
    pause: () => command("pauseVideo"),
    seekTo: (seconds) => command("seekTo", [seconds, true]),
    dispose: () => {
      clearInterval(listen);
      window.removeEventListener("message", onMessage);
    },
  };
};

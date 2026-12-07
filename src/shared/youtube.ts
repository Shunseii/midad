/**
 * Lecture videos play in YouTube's embedded player. The packaged app's page is a file:// URL,
 * which sends no Referer, and YouTube refuses to play an embed without one (error 153). The main
 * process gives the embed's request this app's own identity instead: its app id as an https URL,
 * as YouTube asks of apps that embed the player.
 */
export const EMBED_ORIGIN = "https://www.youtube-nocookie.com";
export const APP_REFERRER = "https://dev.midad.reader/";

const YOUTUBE_ID = /^[\w-]{11}$/;

export const isYoutubeId = (id: string): boolean => YOUTUBE_ID.test(id);

/**
 * The player for one video, with its controls shown and its JavaScript API (postMessage) on. Its own
 * keys are off: Midad's Space and arrow keys drive it instead, wherever focus is.
 */
export const embedUrl = (youtubeId: string): string => {
  const params = new URLSearchParams({ enablejsapi: "1", controls: "1", disablekb: "1", playsinline: "1", rel: "0", widget_referrer: APP_REFERRER });
  return `${EMBED_ORIGIN}/embed/${encodeURIComponent(youtubeId)}?${params}`;
};

/** The video on YouTube at a time, rounded down to the second as YouTube's links take it. */
export const watchUrl = ({ youtubeId, ms }: { youtubeId: string; ms: number }): string => `https://youtu.be/${encodeURIComponent(youtubeId)}?t=${Math.max(0, Math.floor(ms / 1000))}`;

/**
 * The request headers to send for a request to the embed: an embed asked for by Midad's own page
 * carries no Referer, so it gets the app's. Anything that already has one is left alone.
 */
export const withAppReferrer = (headers: Record<string, string>): Record<string, string> => {
  if (Object.keys(headers).some((name) => name.toLowerCase() === "referer")) return headers;
  return { ...headers, Referer: APP_REFERRER };
};

import { readFileSync } from "node:fs";
import { net, type Session } from "electron";
import { EMBED_ORIGIN, withAppReferrer } from "../shared/youtube";

/** Gives YouTube embed requests from Midad's file:// page the app's Referer, without which YouTube refuses to play (error 153). */
export const allowYoutubeEmbeds = (session: Session) => {
  session.webRequest.onBeforeSendHeaders({ urls: [`${EMBED_ORIGIN}/embed/*`] }, (details, callback) => {
    callback({ requestHeaders: withAppReferrer(details.requestHeaders) });
  });
};

/**
 * End-to-end checks swap YouTube's player for a stand-in page that speaks the same postMessage
 * API, served at the real embed origin so the reader's origin checks still apply. Only when
 * MIDAD_TEST_YOUTUBE_PLAYER names that page; every other request goes out as usual.
 */
export const serveTestPlayer = ({ session, page }: { session: Session; page: string }) => {
  const html = readFileSync(page);
  session.protocol.handle("https", (request) => {
    if (new URL(request.url).origin === EMBED_ORIGIN) return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
    return net.fetch(request, { bypassCustomProtocolHandlers: true });
  });
};

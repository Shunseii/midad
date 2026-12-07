import { describe, expect, it } from "vitest";
import { APP_REFERRER, embedUrl, isYoutubeId, watchUrl, withAppReferrer } from "./youtube";

describe("youtube", () => {
  it("embeds from youtube-nocookie with the JS API and controls on", () => {
    const url = new URL(embedUrl("ti0Ovt6M0-k"));
    expect(url.origin).toBe("https://www.youtube-nocookie.com");
    expect(url.pathname).toBe("/embed/ti0Ovt6M0-k");
    expect(url.searchParams.get("enablejsapi")).toBe("1");
    expect(url.searchParams.get("controls")).toBe("1");
    expect(url.searchParams.get("disablekb")).toBe("1");
  });

  it("links to a word's second, rounded down", () => {
    expect(watchUrl({ youtubeId: "ti0Ovt6M0-k", ms: 61_999 })).toBe("https://youtu.be/ti0Ovt6M0-k?t=61");
    expect(watchUrl({ youtubeId: "ti0Ovt6M0-k", ms: 0 })).toBe("https://youtu.be/ti0Ovt6M0-k?t=0");
  });

  it("adds the app's referrer only when a request has none", () => {
    expect(withAppReferrer({ Accept: "*/*" })).toEqual({ Accept: "*/*", Referer: APP_REFERRER });
    expect(withAppReferrer({ referer: "https://example.com/" })).toEqual({ referer: "https://example.com/" });
  });

  it("knows a YouTube id", () => {
    expect(isYoutubeId("ti0Ovt6M0-k")).toBe(true);
    expect(isYoutubeId("../etc")).toBe(false);
  });
});

import type { PageSummary } from "../../../shared/library";
import type { Page } from "../../../shared/page";
import { arabicNumber, clockTime } from "./format";

/** How many of a page's opening lines the bookmark preview shows. */
export const PREVIEW_LINES = 3;

/** A video segment by when it starts ("4:05"); a book page as printed ("ص ١٢"), or its place among the scans when it has no printed number. */
export const folio = ({ position, number, startMs }: { position: number; number: number | null; startMs: number | null }) =>
  startMs !== null ? clockTime(startMs) : `ص ${arabicNumber(number ?? position)}`;

export const bookmarkFolio = ({ position, pages }: { position: number; pages: PageSummary[] }) => {
  const page = pages[position - 1];
  return folio({ position, number: page?.number ?? null, startMs: page?.startMs ?? null });
};

/** The first lines of a page's main text, for the bookmark preview. */
export const openingLines = ({ page, count = PREVIEW_LINES }: { page: Page; count?: number }): string[] =>
  page.matn
    .map((b) => b.text.trim())
    .filter(Boolean)
    .slice(0, count);

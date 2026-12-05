import type { BaharFullEntry } from "./bahar-edit";

/**
 * Searching the reader's Bahar dictionary without minding harakat or the alef's hamza. One list of
 * character folds drives both the query's normalizer (in JS) and the column's (a nested SQL
 * replace()), so the two can't drift apart.
 */

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

const ALEF = 0x0627;

/** [character, replacement] by code point; null drops the character. */
const STRICT_FOLDS: ReadonlyArray<readonly [number, number | null]> = [
  // Harakat and tanwin, maddah and hamza above/below, tatweel, superscript alef.
  ...range(0x064b, 0x0655).map((c) => [c, null] as const),
  [0x0640, null],
  [0x0670, null],
  // أ إ آ ٱ are all alef. ى stays: على and علي are different words.
  ...[0x0623, 0x0625, 0x0622, 0x0671].map((c) => [c, ALEF] as const),
];

/** ة read as ه too: matches that need it rank below ones that don't. */
const LOOSE_FOLDS: ReadonlyArray<readonly [number, number | null]> = [...STRICT_FOLDS, [0x0629, 0x0647]];

const foldWith = (folds: ReadonlyArray<readonly [number, number | null]>) => {
  const map = new Map(folds.map(([from, to]) => [String.fromCodePoint(from), to === null ? "" : String.fromCodePoint(to)]));
  return (text: string) => [...text].map((ch) => map.get(ch) ?? ch).join("");
};

export const normalizeArabic = foldWith(STRICT_FOLDS);
export const normalizeArabicLoose = foldWith(LOOSE_FOLDS);

const sqlFold = ({ folds, column }: { folds: ReadonlyArray<readonly [number, number | null]>; column: string }) =>
  folds.reduce((sql, [from, to]) => `replace(${sql}, char(${from}), ${to === null ? "''" : `char(${to})`})`, column);

export const normalizedSql = (column: string) => sqlFold({ folds: STRICT_FOLDS, column });
export const normalizedLooseSql = (column: string) => sqlFold({ folds: LOOSE_FOLDS, column });

export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 50;

export interface BaharEntry {
  id: string;
  word: string;
  translation: string;
  type: string | null;
  root: string[];
  tags: string[];
  definition: string | null;
  /** The day the word was saved, YYYY-MM-DD, when the dictionary records it. */
  added?: string;
}

const OPTIONAL_COLUMNS = ["type", "root", "tags", "definition"] as const;
type OptionalColumn = (typeof OPTIONAL_COLUMNS)[number];

/**
 * The one SELECT search runs, for the columns the table has. Parameters: ?1 the query folded
 * strictly, ?2 folded loosely, ?3 lower-cased as typed, ?4 its letters for a root, ?5 the limit.
 * Ranks exact matches, then prefixes, then substrings; within each, the word before the root
 * and the translation, and strict folding before loose.
 */
export const searchSql = (columns: ReadonlySet<string>, { where = [] }: { where?: string[] } = {}): string => {
  const has = (c: OptionalColumn) => columns.has(c);
  const strict = normalizedSql("word");
  const loose = normalizedLooseSql("word");
  const translation = "lower(translation)";
  const like = (expr: string, pattern: string) => `${expr} LIKE ${pattern} ESCAPE '\\'`;
  const escaped = (n: number) => `replace(replace(replace(?${n}, '\\', '\\\\'), '%', '\\%'), '_', '\\_')`;
  const prefix = (n: number) => `${escaped(n)} || '%'`;
  const substring = (n: number) => `'%' || ${escaped(n)} || '%'`;
  const rootMatch = has("root")
    ? `(?4 <> '' AND json_valid(entry.root) AND json_type(entry.root) = 'array' AND (SELECT group_concat(${normalizedSql("value")}, '') FROM json_each(entry.root)) = ?4)`
    : "0";
  const tiers = [
    `${strict} = ?1`,
    `${loose} = ?2`,
    rootMatch,
    `${translation} = ?3`,
    like(strict, prefix(1)),
    like(loose, prefix(2)),
    like(translation, prefix(3)),
    like(strict, substring(1)),
    like(loose, substring(2)),
    like(translation, substring(3)),
  ];
  const rank = `CASE ${tiers.map((t, i) => `WHEN ${t} THEN ${i}`).join(" ")} END`;
  return `SELECT ${selectList(columns)}, rank FROM (SELECT *, ${rank} AS rank FROM dictionary_entries AS entry) AS entry WHERE ${["rank IS NOT NULL", ...where].join(" AND ")} ORDER BY rank, length(${strict}), word LIMIT ?5`;
};

/** created_at as Unix seconds, whether Bahar stored seconds, milliseconds or an ISO date. */
const ADDED_SECONDS =
  "(CASE typeof(entry.created_at) WHEN 'text' THEN CAST(strftime('%s', entry.created_at) AS INTEGER) ELSE (CASE WHEN entry.created_at > 100000000000 THEN entry.created_at / 1000 ELSE entry.created_at END) END)";

const selectList = (columns: ReadonlySet<string>) =>
  [
    "id",
    "word",
    "translation",
    ...OPTIONAL_COLUMNS.map((c) => (columns.has(c) ? c : `NULL AS ${c}`)),
    columns.has("created_at") ? `date(${ADDED_SECONDS}, 'unixepoch') AS added` : "NULL AS added",
  ].join(", ");

/** Narrows a search, or lists words without a query. Every filter given must match. */
export interface SearchFilters {
  /** Tags the word has, each matched whole and case-insensitively. */
  tags?: string[];
  type?: string;
  /** The root's letters, as parseRoot gives them. */
  root?: string[];
  /** Words saved on or after this moment, in Unix seconds. */
  since?: number;
}

export const hasFilters = (filters: SearchFilters) => Boolean(filters.tags?.length || filters.type || filters.root?.length || filters.since !== undefined);

/** WHERE clauses for the filters, numbering their parameters from `from`. A filter on a column the table lacks matches nothing. */
const filterClauses = ({ columns, filters, from }: { columns: ReadonlySet<string>; filters: SearchFilters; from: number }) => {
  const where: string[] = [];
  const args: (string | number)[] = [];
  const param = (value: string | number) => {
    args.push(value);
    return `?${from + args.length - 1}`;
  };
  const tagName = "lower(CASE WHEN tag.type = 'object' THEN json_extract(tag.value, '$.name') ELSE tag.value END)";
  for (const tag of filters.tags ?? []) {
    where.push(
      columns.has("tags")
        ? `(json_valid(entry.tags) AND json_type(entry.tags) = 'array' AND EXISTS (SELECT 1 FROM json_each(entry.tags) AS tag WHERE ${tagName} = ${param(tag.toLowerCase())}))`
        : "0",
    );
  }
  if (filters.type) where.push(columns.has("type") ? `entry.type = ${param(filters.type)}` : "0");
  if (filters.root?.length) {
    where.push(
      columns.has("root")
        ? `(json_valid(entry.root) AND json_type(entry.root) = 'array' AND (SELECT group_concat(${normalizedSql("value")}, '') FROM json_each(entry.root)) = ${param(normalizeArabic(filters.root.join("")))})`
        : "0",
    );
  }
  if (filters.since !== undefined) where.push(columns.has("created_at") ? `${ADDED_SECONDS} >= ${param(filters.since)}` : "0");
  return { where, args };
};

/**
 * The SELECT and its parameters for a search: ranked by how well the word matches when there's a
 * query, newest first when there are only filters. Null when there's neither.
 */
export const searchQuery = ({ columns, query = "", filters = {}, limit }: { columns: ReadonlySet<string>; query?: string; filters?: SearchFilters; limit: number }) => {
  if (query.trim()) {
    const args = searchArgs({ query, limit });
    if (!args) return null;
    const narrowed = filterClauses({ columns, filters, from: args.length + 1 });
    return { sql: searchSql(columns, { where: narrowed.where }), args: [...args, ...narrowed.args] };
  }
  if (!hasFilters(filters)) return null;
  const narrowed = filterClauses({ columns, filters, from: 1 });
  const newest = columns.has("created_at") ? `${ADDED_SECONDS} DESC, ` : "";
  return {
    sql: `SELECT ${selectList(columns)} FROM dictionary_entries AS entry WHERE ${narrowed.where.join(" AND ")} ORDER BY ${newest}entry.rowid DESC LIMIT ?${narrowed.args.length + 1}`,
    args: [...narrowed.args, limit],
  };
};

/** The parameters for searchSql, or null when the query has nothing to search for. */
export const searchArgs = ({ query, limit }: { query: string; limit: number }): (string | number)[] | null => {
  const trimmed = query.trim();
  const strict = normalizeArabic(trimmed);
  if (!strict.trim()) return null;
  const letters = [...strict].filter((ch) => /\p{Script=Arabic}/u.test(ch) && /\p{L}/u.test(ch)).join("");
  const rootLetters = letters.length >= 2 && letters.length <= 5 && !/[^\p{Script=Arabic}\s\-،,]/u.test(strict) ? letters : "";
  return [strict, normalizeArabicLoose(trimmed), trimmed.toLowerCase(), rootLetters, limit];
};

const jsonList = (value: unknown): string[] => {
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return typeof parsed === "string" ? [parsed] : [];
    return parsed.flatMap((item: unknown) => {
      if (typeof item === "string") return [item];
      if (item && typeof item === "object" && "name" in item && typeof item.name === "string") return [item.name];
      return [];
    });
  } catch {
    return [value];
  }
};

const text = (value: unknown) => (value === null || value === undefined ? null : String(value));

export const toEntry = (row: Record<string, unknown>): BaharEntry => ({
  id: String(row.id ?? ""),
  word: String(row.word ?? ""),
  translation: String(row.translation ?? ""),
  type: text(row.type),
  root: jsonList(row.root),
  tags: jsonList(row.tags),
  definition: text(row.definition),
  ...(typeof row.added === "string" && { added: row.added }),
});

/** A JSON column's value, or null when it's empty or not the expected shape. */
const jsonValue = (value: unknown): unknown => {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

const jsonArray = (value: unknown): unknown[] | null => {
  const parsed = jsonValue(value);
  return Array.isArray(parsed) ? parsed : null;
};

/** A whole dictionary_entries row, its JSON columns parsed, for show and edit. */
export const toFullEntry = (row: Record<string, unknown>): BaharFullEntry => {
  const root = jsonArray(row.root);
  const tags = jsonArray(row.tags);
  return {
    id: String(row.id ?? ""),
    word: String(row.word ?? ""),
    translation: String(row.translation ?? ""),
    definition: text(row.definition),
    type: text(row.type),
    root: root ? root.map(String) : null,
    tags: tags ? tags.map(String) : null,
    examples: jsonArray(row.examples),
    antonyms: jsonArray(row.antonyms),
    morphology: jsonValue(row.morphology),
  };
};

export const formatEntries = (entries: BaharEntry[]): string =>
  entries.length === 0
    ? "No matches in the reader's Bahar dictionary.\n"
    : `${entries
        .map((e) =>
          [
            `${e.word} — ${e.translation}`,
            ...(e.type ? [e.type] : []),
            ...(e.root.length ? [`root ${e.root.join("-")}`] : []),
            ...(e.tags.length ? [`tags ${e.tags.join(", ")}`] : []),
            ...(e.added ? [`added ${e.added}`] : []),
            `id ${e.id}`,
          ].join(" · "),
        )
        .join("\n")}\n`;

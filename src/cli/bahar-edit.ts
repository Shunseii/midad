/**
 * Planning an edit to a saved Bahar word. `bahar edit` replaces each field it is sent, lists
 * included, so adding one tag means sending every tag. The reader's agent says what to change
 * with three JSON objects: `set` replaces fields, `add` appends items to list fields, `remove`
 * takes items out of them. This module turns those, and the word as it is now, into the one
 * object of complete field values `bahar edit` takes, refusing anything it can't do exactly.
 */

/** The fields `bahar edit` can change, in the order they're shown. */
export const EDITABLE_FIELDS = ["word", "translation", "definition", "type", "root", "tags", "examples", "antonyms", "morphology"] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];

/** Fields holding several items, which --add and --remove work on. */
export const LIST_FIELDS = ["tags", "examples", "antonyms"] as const;
export type ListField = (typeof LIST_FIELDS)[number];

/** A saved word as Bahar stores it. A field the word doesn't have is null. */
export interface BaharFullEntry {
  id: string;
  word: string;
  translation: string;
  definition: string | null;
  type: string | null;
  root: string[] | null;
  tags: string[] | null;
  examples: unknown[] | null;
  antonyms: unknown[] | null;
  morphology: unknown;
}

export type FieldValues = Partial<Record<EditableField, unknown>>;

/** A mistake in what was asked for; nothing was saved. */
export class BaharEditError extends Error {}

const isEditable = (field: string): field is EditableField => (EDITABLE_FIELDS as readonly string[]).includes(field);
const isList = (field: string): field is ListField => (LIST_FIELDS as readonly string[]).includes(field);

/** Parses one of --set, --add, --remove: a JSON object keyed by field name. */
export const parseFieldsJson = ({ flag, text }: { flag: string; text: string }): FieldValues => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new BaharEditError(`${flag} takes a JSON object of fields, such as ${flag} '{"tags":["nahw"]}'. This isn't valid JSON: ${text}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new BaharEditError(`${flag} takes a JSON object of fields, such as ${flag} '{"tags":["nahw"]}'.`);
  }
  const unknown = Object.keys(parsed).filter((field) => !isEditable(field));
  if (unknown.length) {
    throw new BaharEditError(`${flag} names ${unknown.map((f) => `"${f}"`).join(", ")}, which isn't a field Bahar can edit. The fields are ${EDITABLE_FIELDS.join(", ")}.`);
  }
  return parsed as FieldValues;
};

/** JSON with object keys sorted, so two items compare equal however their keys were written. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v,
  );

/** A lone item stands for a list of one: --add '{"tags":"nahw"}' is --add '{"tags":["nahw"]}'. */
const asItems = (value: unknown): unknown[] => (Array.isArray(value) ? value : [value]);

const listOnly = ({ flag, values }: { flag: string; values: FieldValues }) => {
  const notLists = Object.keys(values).filter((field) => !isList(field));
  if (notLists.length) {
    throw new BaharEditError(
      `${flag} works only on the list fields (${LIST_FIELDS.join(", ")}), not on ${notLists.join(", ")}. To change ${notLists.length > 1 ? "those" : "it"}, use --set.`,
    );
  }
};

export interface EditPlan {
  /** Complete new values for the fields that change, as `bahar edit` takes them. Empty when nothing changes. */
  updates: FieldValues;
  /** Items --add asked for that the word already had, so weren't added again. */
  alreadyThere: { field: ListField; items: unknown[] }[];
}

/**
 * Works out the new value of every field the edit touches. --remove goes before --add, so
 * removing an item and adding its corrected version in one edit replaces it in place of the old.
 * Refuses (BaharEditError, nothing saved) an empty edit, --add or --remove on a field that isn't
 * a list, a field both set and added to or removed from, and removing an item the word doesn't have.
 */
export const planEdit = ({ current, set = {}, add = {}, remove = {} }: { current: BaharFullEntry; set?: FieldValues; add?: FieldValues; remove?: FieldValues }): EditPlan => {
  if (![set, add, remove].some((values) => Object.keys(values).length > 0)) {
    throw new BaharEditError("Say what to change with --set, --add or --remove.");
  }
  listOnly({ flag: "--add", values: add });
  listOnly({ flag: "--remove", values: remove });
  const clash = Object.keys(set).filter((field) => field in add || field in remove);
  if (clash.length) {
    throw new BaharEditError(`${clash.join(", ")} can't be both set and added to or removed from in one edit. Use --set with the whole new value, or --add and --remove alone.`);
  }

  const updates: FieldValues = {};
  const alreadyThere: EditPlan["alreadyThere"] = [];
  for (const [field, value] of Object.entries(set)) if (canonical(value) !== canonical(current[field as EditableField])) updates[field as EditableField] = value;

  for (const field of LIST_FIELDS) {
    if (!(field in add) && !(field in remove)) continue;
    const before = current[field] ?? [];
    const toRemove = field in remove ? asItems(remove[field]).map(canonical) : [];
    const missing = toRemove.filter((item) => !before.some((had) => canonical(had) === item));
    if (missing.length) {
      throw new BaharEditError(`The word's ${field} don't include ${missing.join(", ")}, so nothing was removed. Its ${field} are ${canonical(before)}.`);
    }
    const kept = before.filter((had) => !toRemove.includes(canonical(had)));
    const skipped: unknown[] = [];
    const after = [...kept];
    for (const item of field in add ? asItems(add[field]) : []) {
      if (after.some((has) => canonical(has) === canonical(item))) skipped.push(item);
      else after.push(item);
    }
    if (skipped.length) alreadyThere.push({ field, items: skipped });
    if (canonical(after) !== canonical(before)) updates[field] = after;
  }
  return { updates, alreadyThere };
};

const shown = (value: unknown) => (value === null || value === undefined ? "(none)" : typeof value === "string" ? value : canonical(value));

/** One line per changed field, before → after, for the edit's report. */
export const describeChanges = ({ before, updates }: { before: BaharFullEntry; updates: FieldValues }): string[] =>
  EDITABLE_FIELDS.filter((field) => field in updates).map((field) => `${field}: ${shown(before[field])} → ${shown(updates[field])}`);

/** The whole saved word, every field, for `midad bahar show`. */
export const formatFullEntry = (entry: BaharFullEntry): string => {
  const lines = [`${entry.word} — ${entry.translation}`, `id ${entry.id}`];
  if (entry.type) lines.push(`type: ${entry.type}`);
  if (entry.root?.length) lines.push(`root: ${entry.root.join("-")}`);
  if (entry.definition) lines.push(`definition: ${entry.definition}`);
  lines.push(`tags: ${entry.tags?.length ? entry.tags.join(", ") : "(none)"}`);
  if (entry.examples?.length) lines.push("examples:", ...entry.examples.map((e, i) => `  ${i + 1}. ${canonical(e)}`));
  if (entry.antonyms?.length) lines.push(`antonyms: ${canonical(entry.antonyms)}`);
  if (entry.morphology) lines.push(`morphology: ${canonical(entry.morphology)}`);
  return `${lines.join("\n")}\n`;
};

/**
 * The whole new word for `bahar add`, from the add flags and --set together, so one add can save
 * every field (morphology, antonyms, several examples). A field given both ways is refused, except
 * tags, which are merged. Every word Midad adds is tagged "midad".
 */
export const planAdd = ({ flags, set = {}, types }: { flags: FieldValues; set?: FieldValues; types: readonly string[] }): FieldValues & { tags: string[] } => {
  const clash = Object.keys(set).filter((field) => field !== "tags" && field in flags);
  if (clash.length) throw new BaharEditError(`${clash.join(", ")} given both as a flag and in --set. Give each field once.`);
  const listOf = (value: unknown, from: string): string[] => {
    if (value === undefined || value === null) return [];
    const items = asItems(value);
    if (!items.every((t): t is string => typeof t === "string")) throw new BaharEditError(`${from} tags are a list of strings, such as ["nahw"].`);
    return items;
  };
  const word: FieldValues = { ...flags, ...set };
  const missing = (["word", "translation", "type"] as const).filter((field) => typeof word[field] !== "string" || !(word[field] as string).trim());
  if (missing.length) throw new BaharEditError(`Missing ${missing.map((f) => `--${f}`).join(", ")}. Give each with its flag or in --set.`);
  if (!types.includes(word.type as string)) throw new BaharEditError(`--type is one of ${types.join(", ")}.`);
  const tags = [...new Set([...listOf(flags.tags, "--tags"), ...listOf(set.tags, "--set"), "midad"].map((t) => t.trim()).filter(Boolean))];
  for (const field of Object.keys(word)) if (word[field as EditableField] === null) delete word[field as EditableField];
  return { ...word, tags };
};

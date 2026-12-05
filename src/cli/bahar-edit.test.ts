import { describe, expect, it } from "vitest";
import { type BaharFullEntry, BaharEditError, describeChanges, formatFullEntry, parseFieldsJson, planAdd, planEdit } from "./bahar-edit";

const KHARRA: BaharFullEntry = {
  id: "e1",
  word: "خَرَّ",
  translation: "to fall down",
  definition: null,
  type: "fi'l",
  root: ["خ", "ر", "ر"],
  tags: ["أفعال", "قرآن"],
  examples: [{ sentence: "خَرَّ ساجدًا", context: "سورة" }],
  antonyms: null,
  morphology: null,
};

describe("planEdit --add", () => {
  it("sends the whole list: the tags the word had, then the new one", () => {
    expect(planEdit({ current: KHARRA, add: { tags: ["مختارات من أدب العرب"] } }).updates).toEqual({ tags: ["أفعال", "قرآن", "مختارات من أدب العرب"] });
  });

  it("starts a list the word doesn't have yet", () => {
    expect(planEdit({ current: KHARRA, add: { antonyms: [{ word: "قام" }] } }).updates).toEqual({ antonyms: [{ word: "قام" }] });
  });

  it("takes a lone item as a list of one", () => {
    expect(planEdit({ current: KHARRA, add: { tags: "نحو" } }).updates).toEqual({ tags: ["أفعال", "قرآن", "نحو"] });
  });

  it("skips items the word already has, matching objects whatever their key order", () => {
    const plan = planEdit({ current: KHARRA, add: { examples: [{ context: "سورة", sentence: "خَرَّ ساجدًا" }, { sentence: "فخرّ" }], tags: ["قرآن"] } });
    expect(plan.updates).toEqual({ examples: [...(KHARRA.examples ?? []), { sentence: "فخرّ" }] });
    expect(plan.alreadyThere).toEqual([
      { field: "tags", items: ["قرآن"] },
      { field: "examples", items: [{ context: "سورة", sentence: "خَرَّ ساجدًا" }] },
    ]);
  });

  it("changes nothing when every item is already there", () => {
    expect(planEdit({ current: KHARRA, add: { tags: ["أفعال"] } }).updates).toEqual({});
  });
});

describe("planEdit --remove", () => {
  it("sends the list without the removed items", () => {
    expect(planEdit({ current: KHARRA, remove: { tags: ["أفعال"] } }).updates).toEqual({ tags: ["قرآن"] });
  });

  it("refuses to remove an item the word doesn't have, saying what it has", () => {
    expect(() => planEdit({ current: KHARRA, remove: { tags: ["نحو"] } })).toThrow(/don't include "نحو", so nothing was removed. Its tags are \["أفعال","قرآن"\]/);
  });

  it("removes before adding, so a corrected item replaces the old one", () => {
    const plan = planEdit({ current: KHARRA, remove: { examples: [{ sentence: "خَرَّ ساجدًا", context: "سورة" }] }, add: { examples: [{ sentence: "خَرَّ سَاجِدًا", context: "سورة" }] } });
    expect(plan.updates).toEqual({ examples: [{ sentence: "خَرَّ سَاجِدًا", context: "سورة" }] });
  });
});

describe("planEdit --set", () => {
  it("replaces fields with the values given, null clearing one", () => {
    expect(planEdit({ current: KHARRA, set: { translation: "to collapse", tags: null } }).updates).toEqual({ translation: "to collapse", tags: null });
  });

  it("leaves out fields set to what they already are", () => {
    expect(planEdit({ current: KHARRA, set: { translation: "to fall down", root: ["خ", "ر", "ر"] } }).updates).toEqual({});
  });

  it("combines with --add on other fields into one edit", () => {
    expect(planEdit({ current: KHARRA, set: { definition: "سقط" }, add: { tags: ["نحو"] } }).updates).toEqual({ definition: "سقط", tags: ["أفعال", "قرآن", "نحو"] });
  });
});

describe("planEdit refusals", () => {
  it("refuses an empty edit", () => {
    expect(() => planEdit({ current: KHARRA })).toThrow(/Say what to change/);
    expect(() => planEdit({ current: KHARRA, set: {}, add: {} })).toThrow(BaharEditError);
  });

  it("refuses --add or --remove on a field that isn't a list, pointing to --set", () => {
    expect(() => planEdit({ current: KHARRA, add: { translation: "x" } })).toThrow(/--add works only on the list fields \(tags, examples, antonyms\), not on translation. To change it, use --set/);
    expect(() => planEdit({ current: KHARRA, remove: { root: ["خ"] } })).toThrow(/--remove works only on the list fields/);
  });

  it("refuses a field both set and added to", () => {
    expect(() => planEdit({ current: KHARRA, set: { tags: ["a"] }, add: { tags: ["b"] } })).toThrow(/tags can't be both set and added to or removed from/);
  });
});

describe("parseFieldsJson", () => {
  it("reads a JSON object of editable fields", () => {
    expect(parseFieldsJson({ flag: "--add", text: '{"tags":["نحو"]}' })).toEqual({ tags: ["نحو"] });
  });

  it("refuses invalid JSON, a non-object and an unknown field, naming the fields", () => {
    expect(() => parseFieldsJson({ flag: "--set", text: "{tags:" })).toThrow(/--set takes a JSON object of fields.*isn't valid JSON/);
    expect(() => parseFieldsJson({ flag: "--set", text: '["tags"]' })).toThrow(/--set takes a JSON object/);
    expect(() => parseFieldsJson({ flag: "--set", text: '{"tag":["x"]}' })).toThrow(/names "tag", which isn't a field Bahar can edit. The fields are word, translation, definition, type, root, tags, examples, antonyms, morphology/);
  });
});

describe("reports", () => {
  it("describes each changed field as before → after, in field order", () => {
    expect(describeChanges({ before: KHARRA, updates: { tags: ["قرآن"], translation: "to collapse", definition: "سقط" } })).toEqual([
      "translation: to fall down → to collapse",
      "definition: (none) → سقط",
      'tags: ["أفعال","قرآن"] → ["قرآن"]',
    ]);
  });

  it("shows every field the word has", () => {
    const text = formatFullEntry({ ...KHARRA, antonyms: [{ word: "قام" }], morphology: { verb: { past_tense: "خَرَّ" } } });
    expect(text).toContain("خَرَّ — to fall down\nid e1\ntype: fi'l\nroot: خ-ر-ر\ntags: أفعال, قرآن\nexamples:\n  1. ");
    expect(text).toContain('antonyms: [{"word":"قام"}]');
    expect(text).toContain('morphology: {"verb":{"past_tense":"خَرَّ"}}');
    expect(formatFullEntry({ ...KHARRA, tags: null })).toContain("tags: (none)");
  });
});

describe("planAdd", () => {
  const TYPES = ["ism", "fi'l", "harf", "expression"];
  const flags = { word: "نَزَعَ", translation: "to pull out", type: "fi'l" };

  it("saves every field --set gives along with the flags, in one word", () => {
    const morphology = { verb: { past_tense: "نَزَعَ", present_tense: "يَنْزِعُ" } };
    expect(planAdd({ flags, set: { morphology, antonyms: [{ word: "غَرَسَ" }], examples: [{ sentence: "أ" }, { sentence: "ب" }] }, types: TYPES })).toEqual({
      ...flags,
      morphology,
      antonyms: [{ word: "غَرَسَ" }],
      examples: [{ sentence: "أ" }, { sentence: "ب" }],
      tags: ["midad"],
    });
  });

  it("takes the required fields from --set alone", () => {
    expect(planAdd({ flags: {}, set: flags, types: TYPES })).toEqual({ ...flags, tags: ["midad"] });
  });

  it("merges tags from both, once each, always with midad", () => {
    expect(planAdd({ flags: { ...flags, tags: ["أفعال", "midad"] }, set: { tags: ["قرآن", "أفعال"] }, types: TYPES }).tags).toEqual(["أفعال", "midad", "قرآن"]);
  });

  it("refuses a field given both ways, a missing field and an unknown type", () => {
    expect(() => planAdd({ flags, set: { word: "نزع" }, types: TYPES })).toThrow(/word given both as a flag and in --set/);
    expect(() => planAdd({ flags: { word: "نزع" }, types: TYPES })).toThrow(/Missing --translation, --type/);
    expect(() => planAdd({ flags: { ...flags, type: "verb" }, types: TYPES })).toThrow(/--type is one of/);
    expect(() => planAdd({ flags, set: { tags: [1] }, types: TYPES })).toThrow(BaharEditError);
  });

  it("leaves out fields --set clears", () => {
    expect(planAdd({ flags, set: { definition: null }, types: TYPES })).not.toHaveProperty("definition");
  });
});

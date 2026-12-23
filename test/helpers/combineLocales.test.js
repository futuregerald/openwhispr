const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const repo = path.join(__dirname, "..", "..");
const read = (relative) => fs.readFileSync(path.join(repo, relative), "utf8");

const LOCALES = ["de", "en", "es", "fr", "it", "ja", "pt", "ru", "zh-CN", "zh-TW"];
const SOURCES = [
  "src/components/notes/CombineCallsDialog.tsx",
  "src/components/notes/CombineDeleteDialog.tsx",
  "src/components/notes/CombinedNoteChip.tsx",
  "src/components/notes/PersonalNotesView.tsx",
  "src/components/notes/NoteListItem.tsx",
  "src/components/notes/MeetingTranscriptChat.tsx",
  "src/helpers/combineNotes.js",
  "src/helpers/transcriptFormatter.js",
];
const ELIGIBILITY_REASONS = [
  "count",
  "notFound",
  "notMeeting",
  "hidden",
  "combinedWithSources",
  "recording",
  "pipeline",
  "timestamps",
];

const translations = Object.fromEntries(
  LOCALES.map((locale) => [locale, JSON.parse(read(`src/locales/${locale}/translation.json`))])
);
const lookup = (tree, key) => key.split(".").reduce((node, part) => node?.[part], tree);
const variablesOf = (value) =>
  [...String(value).matchAll(/{{\s*(\w+)\s*}}/g)].map((m) => m[1]).sort();

const referencedKeys = () => {
  const keys = new Set(ELIGIBILITY_REASONS.map((reason) => `notes.combine.ineligible.${reason}`));
  for (const source of SOURCES) {
    for (const match of read(source).matchAll(
      /"(notes\.(?:combine\.[A-Za-z.]+|folders\.deleteRestoresCombined))"/g
    )) {
      keys.add(match[1]);
    }
  }
  return [...keys].sort();
};

test("the combine UI and main process reference the keys they are expected to", () => {
  const keys = referencedKeys();
  for (const expected of [
    "notes.combine.selection.combine",
    "notes.combine.dialog.submit",
    "notes.combine.header.separate",
    "notes.combine.delete.alsoDelete",
    "notes.combine.divider",
    "notes.combine.contentHeading",
    "notes.combine.speakerSuffix",
    "notes.folders.deleteRestoresCombined",
  ]) {
    assert.ok(keys.includes(expected), expected);
  }
});

test("every referenced combine key exists in all ten locales with the same placeholders", () => {
  for (const key of referencedKeys()) {
    const english = lookup(translations.en, key);
    assert.equal(typeof english, "string", `en is missing ${key}`);
    for (const locale of LOCALES) {
      const value = lookup(translations[locale], key);
      assert.equal(typeof value, "string", `${locale} is missing ${key}`);
      assert.notEqual(value.trim(), "", `${locale} has an empty ${key}`);
      assert.deepEqual(variablesOf(value), variablesOf(english), `${locale} ${key} placeholders`);
    }
  }
});

test("every locale holds exactly the combine keys English holds", () => {
  const flatten = (tree, prefix = "") =>
    Object.entries(tree).flatMap(([k, v]) =>
      v && typeof v === "object" ? flatten(v, `${prefix}${k}.`) : [`${prefix}${k}`]
    );
  const english = flatten(translations.en.notes.combine).sort();
  for (const locale of LOCALES) {
    assert.deepEqual(flatten(translations[locale].notes.combine).sort(), english, locale);
  }
});

test("the speaker suffix uses full-width brackets in CJK locales", () => {
  for (const locale of ["ja", "zh-CN", "zh-TW"]) {
    assert.equal(translations[locale].notes.combine.speakerSuffix, "{{name}}（{{k}}）", locale);
  }
  assert.equal(translations.en.notes.combine.speakerSuffix, "{{name}} ({{k}})");
});

test("user-facing combine strings are translated rather than copied from English", () => {
  for (const locale of LOCALES.filter((l) => l !== "en")) {
    for (const key of [
      "notes.combine.dialog.title",
      "notes.combine.dialog.confirm",
      "notes.combine.header.separateConfirm",
      "notes.combine.delete.restore",
    ]) {
      assert.notEqual(
        lookup(translations[locale], key),
        lookup(translations.en, key),
        `${locale} ${key}`
      );
    }
  }
});

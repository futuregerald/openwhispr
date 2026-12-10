const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const repo = path.join(__dirname, "..", "..");
const read = (relative) => fs.readFileSync(path.join(repo, relative), "utf8");

const LOCALES = ["de", "en", "es", "fr", "it", "ja", "pt", "ru", "zh-CN", "zh-TW"];
const SOURCES = [
  "src/components/notes/SplitReviewSheet.tsx",
  "src/components/notes/NoteEditor.tsx",
  "src/components/notes/NoteListItem.tsx",
  "src/components/notes/CallSplitBanner.tsx",
  "src/helpers/lineSplit.js",
];

const translations = Object.fromEntries(
  LOCALES.map((locale) => [locale, JSON.parse(read(`src/locales/${locale}/translation.json`))])
);

const lookup = (tree, key) => key.split(".").reduce((node, part) => node?.[part], tree);

const referencedKeys = () => {
  const keys = new Set();
  for (const source of SOURCES) {
    for (const match of read(source).matchAll(
      /"(notes\.(?:splitReview|callSplit|splitAtLine)\.[A-Za-z]+)"/g
    )) {
      keys.add(match[1]);
    }
  }
  return [...keys].sort();
};

const variablesOf = (value) =>
  [...String(value).matchAll(/{{\s*(\w+)\s*}}/g)].map((m) => m[1]).sort();

test("the split review references the keys it is expected to", () => {
  const keys = referencedKeys();

  for (const expected of [
    "notes.splitReview.open",
    "notes.splitReview.heading",
    "notes.splitReview.verdictYes",
    "notes.splitReview.confirmIrreversible",
    "notes.splitReview.reasonTurnover",
    "notes.callSplit.failedTooManyParts",
    "notes.callSplit.failedNoCuts",
  ]) {
    assert.ok(keys.includes(expected), expected);
  }
});

test("every split review key exists in all ten locales, with the same placeholders", () => {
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

test("every locale holds the same split review keys as English", () => {
  const englishKeys = Object.keys(translations.en.notes.splitReview).sort();
  for (const locale of LOCALES) {
    assert.deepEqual(
      Object.keys(translations[locale].notes.splitReview).sort(),
      englishKeys,
      locale
    );
  }
});

test("new keys are translated rather than copied from English", () => {
  const sample = [
    "description",
    "noModel",
    "controlFailed",
    "confirmIrreversible",
    "titlePlaceholder",
  ];
  for (const locale of LOCALES.filter((l) => l !== "en")) {
    for (const key of sample) {
      assert.notEqual(
        translations[locale].notes.splitReview[key],
        translations.en.notes.splitReview[key],
        `${locale} ${key}`
      );
    }
  }
});

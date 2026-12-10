const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..", "src");

test("saving a custom meeting type does not append an action items line to the template", () => {
  const source = fs.readFileSync(
    path.join(root, "components", "notes", "MeetingTypeEditor.tsx"),
    "utf8"
  );
  assert.doesNotMatch(source, /End with an Action Items section/);
  assert.match(source, /template: template\.trim\(\)/);
});

test("the editor note no longer promises an auto-appended action items section", () => {
  const locales = fs
    .readdirSync(path.join(root, "locales"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  assert.ok(locales.length >= 9);
  const english = JSON.parse(
    fs.readFileSync(path.join(root, "locales", "en", "translation.json"), "utf8")
  ).meetingTypes.editor.actionItemsNote;
  assert.match(english, /own section/);
  for (const lng of locales) {
    const note = JSON.parse(
      fs.readFileSync(path.join(root, "locales", lng, "translation.json"), "utf8")
    ).meetingTypes.editor.actionItemsNote;
    assert.ok(note && note.length > 0, lng);
    if (lng !== "en") assert.notEqual(note, english, `${lng} must be translated`);
  }
});

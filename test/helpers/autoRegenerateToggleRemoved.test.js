const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "../..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const LOCALES = ["de", "en", "es", "fr", "it", "ja", "pt", "ru", "zh-CN", "zh-TW"];

test("the setting is gone from every locale", () => {
  for (const locale of LOCALES) {
    const file = `src/locales/${locale}/translation.json`;
    const pipeline = JSON.parse(read(file)).settings?.pipeline ?? {};
    assert.equal("autoRegenerateNotes" in pipeline, false, file);
    assert.equal("autoRegenerateNotesDescription" in pipeline, false, file);
  }
});

test("nothing in the renderer, the preload or the environment mentions the setting or the removed channel", () => {
  const files = [
    "src/stores/settingsStore.ts",
    "src/components/settings/MeetingSettings.tsx",
    "src/components/notes/NoteEditor.tsx",
    "src/types/electron.ts",
    "preload.js",
    "src/helpers/environment.js",
    "src/helpers/ipcHandlers.js",
  ];
  for (const file of files) {
    const source = read(file);
    assert.doesNotMatch(
      source,
      /autoRegenerateNotes|AutoRegenerateNotes|AUTO_REGENERATE_NOTES/,
      file
    );
    assert.doesNotMatch(source, /scheduleNotesRegeneration|schedule-notes-regeneration/, file);
    assert.doesNotMatch(source, /set-auto-regenerate-notes|setAutoRegenerateNotes/, file);
  }
});

test("the scheduler is no longer gated by a setting", () => {
  assert.doesNotMatch(read("src/helpers/ipcHandlers.js"), /isEnabled:/);
});

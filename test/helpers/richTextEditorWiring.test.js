const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(
  path.join(__dirname, "..", "..", "src", "components", "notes", "NoteEditor.tsx"),
  "utf8"
);
const editors = [...source.matchAll(/<RichTextEditor\b[\s\S]*?\/>/g)].map((m) => m[0]);

test("NoteEditor mounts three RichTextEditors, each with its own key", () => {
  assert.equal(editors.length, 3);
  const keys = editors.map((e) => e.match(/\bkey="([^"]+)"/)?.[1]);
  assert.deepEqual(keys, ["transcript", "enhanced", "content"]);
});

test("only the enhanced editor decorates timestamps", () => {
  const decorated = editors.filter((e) => /\bdecorateTimestamps\b/.test(e));
  assert.equal(decorated.length, 1);
  assert.match(decorated[0], /key="enhanced"/);
});

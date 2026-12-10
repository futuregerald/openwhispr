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

const editorSource = fs.readFileSync(
  path.join(__dirname, "..", "..", "src", "components", "ui", "RichTextEditor.tsx"),
  "utf8"
);
const viewSource = fs.readFileSync(
  path.join(__dirname, "..", "..", "src", "components", "notes", "PersonalNotesView.tsx"),
  "utf8"
);

// setEditable(..., false) is defence in depth: richTextEditorDom.test.js passes without it.
test("RichTextEditor syncs editable state without emitting an update", () => {
  assert.match(editorSource, /setEditable\(!disabled, false\)/);
});

test("RichTextEditor decides every emission through nextEditorEmission", () => {
  assert.match(editorSource, /nextEditorEmission\(/);
  assert.match(editorSource, /if \(decision\.emit\) onChange/);
});

test("NoteEditor passes note.id with every change callback", () => {
  assert.match(source, /onTitleChange\(note\.id,/);
  assert.match(source, /onContentChange\(note\.id,/);
  assert.match(source, /enhancement\?\.onChange\(note\.id,/);
});

test("PersonalNotesView routes saves through the queue and never by the active-note ref", () => {
  assert.match(viewSource, /createNoteSaveQueue(<[^>(]*>)?\(/);
  assert.doesNotMatch(viewSource, /flushPendingEnhancedSave/);
  assert.doesNotMatch(viewSource, /debouncedSave/);
  assert.doesNotMatch(viewSource, /saveTimeoutRef/);
  for (const name of ["handleTitleChange", "handleContentChange", "handleEnhancedContentChange"]) {
    const start = viewSource.indexOf(`const ${name} = useCallback(`);
    assert.ok(start >= 0, name);
    const body = viewSource.slice(start, viewSource.indexOf("\n  );\n", start));
    assert.match(body, /\(noteId: number,/, name);
    assert.doesNotMatch(body, /activeNoteRef\.current\)?\s*[,;]?\s*$/m, name);
    assert.match(body, /saveQueue\.schedule\(noteId,/, name);
  }
});

test("PersonalNotesView passes the note id on delete, not a blanket cancel", () => {
  assert.match(viewSource, /saveQueue\.cancel\(id\)/);
});

test("PersonalNotesView flushes the queue before unload", () => {
  assert.match(viewSource, /addEventListener\("beforeunload"/);
});

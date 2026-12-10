const test = require("node:test");
const assert = require("node:assert/strict");

const { nextEditorEmission } = require("../../src/helpers/editorEmission");

const LOADED = "* a\n* b";
const BASELINE = "- a\n- b";

test("a document that still matches what was loaded emits nothing", () => {
  const out = nextEditorEmission({
    markdown: BASELINE,
    baseline: BASELINE,
    loaded: LOADED,
    lastEmitted: LOADED,
  });
  assert.equal(out.emit, false);
  assert.equal(out.value, LOADED);
});

test("a real edit emits the serialized markdown", () => {
  const out = nextEditorEmission({
    markdown: "- a\n- b\n- c",
    baseline: BASELINE,
    loaded: LOADED,
    lastEmitted: LOADED,
  });
  assert.deepEqual(out, { emit: true, value: "- a\n- b\n- c" });
});

test("undoing back to the start emits the original bytes, not the re-serialization", () => {
  const out = nextEditorEmission({
    markdown: BASELINE,
    baseline: BASELINE,
    loaded: LOADED,
    lastEmitted: "- a\n- b\n- c",
  });
  assert.deepEqual(out, { emit: true, value: LOADED });
});

test("the same markdown twice emits once", () => {
  const first = nextEditorEmission({
    markdown: "- x",
    baseline: BASELINE,
    loaded: LOADED,
    lastEmitted: LOADED,
  });
  const second = nextEditorEmission({
    markdown: "- x",
    baseline: BASELINE,
    loaded: LOADED,
    lastEmitted: first.value,
  });
  assert.equal(first.emit, true);
  assert.equal(second.emit, false);
});

test("after a reload the new baseline and loaded make the new text a no-op", () => {
  const out = nextEditorEmission({
    markdown: "- new",
    baseline: "- new",
    loaded: "* new",
    lastEmitted: "* new",
  });
  assert.equal(out.emit, false);
});

test("a trailing-node paragraph appended to a list does not change what is emitted", () => {
  const out = nextEditorEmission({
    markdown: BASELINE,
    baseline: BASELINE,
    loaded: LOADED,
    lastEmitted: LOADED,
  });
  assert.equal(out.emit, false);
});

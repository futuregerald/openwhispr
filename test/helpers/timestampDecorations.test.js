const test = require("node:test");
const assert = require("node:assert/strict");

async function setup(text) {
  const { Schema } = await import("@tiptap/pm/model");
  const { EditorState } = await import("@tiptap/pm/state");
  const { createTimestampPlugin } = await import("../../src/utils/timestampDecorationPlugin.js");
  const schema = new Schema({
    nodes: {
      doc: { content: "paragraph+" },
      paragraph: { content: "text*", toDOM: () => ["p", 0] },
      text: {},
    },
  });
  const paragraph = (t) => schema.node("paragraph", null, t ? [schema.text(t)] : []);
  const plugin = createTimestampPlugin();
  const state = EditorState.create({
    schema,
    doc: schema.node("doc", null, [paragraph(text)]),
    plugins: [plugin],
  });
  return { schema, plugin, state };
}

const decoratedSlices = (plugin, state) =>
  plugin.props
    .decorations(state)
    .find()
    .map((d) => ({ text: state.doc.textBetween(d.from, d.to), cls: d.type.attrs.class }));

test("decorates timestamps in the document text with the chip class", async () => {
  const { plugin, state } = await setup("He said it [23:33] and [14:18, 38:32].");
  assert.deepEqual(decoratedSlices(plugin, state), [
    { text: "[23:33]", cls: "note-timestamp" },
    { text: "[14:18, 38:32]", cls: "note-timestamp" },
  ]);
});

test("decorations recompute when the document changes", async () => {
  const { plugin, state } = await setup("nothing here");
  assert.deepEqual(decoratedSlices(plugin, state), []);
  const tr = state.tr.insertText(" [05:00]", state.doc.content.size - 1);
  const next = state.apply(tr);
  assert.deepEqual(
    decoratedSlices(plugin, next).map((d) => d.text),
    ["[05:00]"]
  );
});

test("decorating never changes the document", async () => {
  const { plugin, state } = await setup("see [01:02]");
  const before = state.doc.toJSON();
  decoratedSlices(plugin, state);
  assert.deepEqual(state.doc.toJSON(), before);
});

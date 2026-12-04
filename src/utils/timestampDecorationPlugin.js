import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { findTimestampRanges } from "./noteTimestamps.js";

const timestampDecorationKey = new PluginKey("noteTimestampDecorations");

function buildDecorations(doc) {
  const decorations = [];
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    for (const { from, to } of findTimestampRanges(node.text)) {
      decorations.push(Decoration.inline(pos + from, pos + to, { class: "note-timestamp" }));
    }
  });
  return DecorationSet.create(doc, decorations);
}

export function createTimestampPlugin() {
  return new Plugin({
    key: timestampDecorationKey,
    state: {
      init: (_, { doc }) => buildDecorations(doc),
      apply: (tr, previous) => (tr.docChanged ? buildDecorations(tr.doc) : previous),
    },
    props: {
      decorations(state) {
        return timestampDecorationKey.getState(state);
      },
    },
  });
}

export const TimestampDecorations = Extension.create({
  name: "noteTimestampDecorations",
  addProseMirrorPlugins() {
    return [createTimestampPlugin()];
  },
});

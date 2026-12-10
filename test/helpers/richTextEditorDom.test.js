const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");

const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
  pretendToBeVisual: true,
  url: "http://localhost/",
});
const copied = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Node",
  "Element",
  "MutationObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "DOMParser",
  "Range",
  "Selection",
  "Text",
  "HTMLInputElement",
  "KeyboardEvent",
  "MouseEvent",
  "Event",
  "CustomEvent",
  "DocumentFragment",
  "XMLSerializer",
];
for (const key of copied) {
  if (dom.window[key] === undefined) continue;
  Object.defineProperty(globalThis, key, {
    value: dom.window[key],
    configurable: true,
    writable: true,
  });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
dom.window.Range.prototype.getBoundingClientRect = () => rect;
dom.window.Range.prototype.getClientRects = () => ({
  length: 0,
  item: () => null,
  [Symbol.iterator]: [][Symbol.iterator],
});
dom.window.HTMLElement.prototype.getClientRects = () => ({ length: 0, item: () => null });
dom.window.Document.prototype.elementFromPoint = () => null;

const { register } = require("tsx/cjs/api");
register();

const React = require("react");
const { createRoot } = require("react-dom/client");
const { act } = React;
globalThis.React = React;
const { RichTextEditor } = require("../../src/components/ui/RichTextEditor.tsx");

test.after(() => dom.window.close());

const LIST_DOC = "## Notes\n\n* first\n* second\n    * nested";

async function mount(initialValue) {
  const onChange = [];
  const editorRef = { current: null };
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  const render = async (value) => {
    await act(async () => {
      root.render(
        React.createElement(RichTextEditor, {
          value,
          onChange: (v) => onChange.push(v),
          editorRef,
        })
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  };
  await render(initialValue);
  return {
    onChange,
    editorRef,
    render,
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

test("mounting markdown that ends in a list emits nothing", async () => {
  const h = await mount(LIST_DOC);
  assert.ok(h.editorRef.current);
  assert.deepEqual(h.onChange, []);
  await h.unmount();
});

test("focusing and a selection transaction on a list-ending document emit nothing", async () => {
  const h = await mount(LIST_DOC);
  const editor = h.editorRef.current;
  await act(async () => {
    editor.commands.focus("end");
  });
  await act(async () => {
    editor.view.dispatch(editor.state.tr.setMeta("noop", true));
    editor.commands.setTextSelection(3);
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.deepEqual(h.onChange, []);
  await h.unmount();
});

test("an edit emits once, and undoing it emits the loaded string exactly once", async () => {
  const h = await mount(LIST_DOC);
  const editor = h.editorRef.current;
  await act(async () => {
    editor.commands.focus("end");
    editor.commands.insertContent(" more");
  });
  assert.equal(h.onChange.length, 1);
  assert.notEqual(h.onChange[0], LIST_DOC);
  assert.match(h.onChange[0], /more/);

  await act(async () => {
    editor.commands.undo();
  });
  assert.equal(h.onChange.length, 2);
  assert.equal(h.onChange[1], LIST_DOC);
  await h.unmount();
});

test("undo to the start does not call setContent again when the parent echoes the value", async () => {
  const h = await mount(LIST_DOC);
  const editor = h.editorRef.current;
  const original = editor.commands.setContent.bind(editor.commands);
  let setContentCalls = 0;
  editor.commands.setContent = (...args) => {
    setContentCalls++;
    return original(...args);
  };
  await act(async () => {
    editor.commands.focus("end");
    editor.commands.insertContent(" more");
  });
  await h.render(h.onChange[h.onChange.length - 1]);
  await act(async () => {
    editor.commands.undo();
  });
  await h.render(h.onChange[h.onChange.length - 1]);
  assert.equal(h.onChange[h.onChange.length - 1], LIST_DOC);
  assert.equal(setContentCalls, 0);
  await h.unmount();
});

test("an external value reloads the editor without emitting", async () => {
  const h = await mount(LIST_DOC);
  await h.render("## Other\n\n* x\n* y");
  assert.deepEqual(h.onChange, []);
  await h.unmount();
});

test("after an external reload, edit then undo restores the reloaded string exactly", async () => {
  const h = await mount(LIST_DOC);
  const reloaded = "## Other\n\n* x\n* y";
  await h.render(reloaded);
  const editor = h.editorRef.current;
  await act(async () => {
    editor.commands.focus("end");
    editor.commands.insertContent(" more");
  });
  await h.render(h.onChange[h.onChange.length - 1]);
  await act(async () => {
    editor.commands.undo();
  });
  assert.equal(h.onChange[h.onChange.length - 1], reloaded);
  await h.unmount();
});

test("undo after an external update does not resurrect the pre-update text", async () => {
  const h = await mount(LIST_DOC);
  const editor = h.editorRef.current;
  await act(async () => {
    editor.commands.focus("end");
    editor.commands.insertContent(" more");
  });
  const updated = "## Renamed\n\n* x\n* y";
  await h.render(updated);
  const emittedBefore = h.onChange.length;
  await act(async () => {
    editor.commands.undo();
  });
  const emittedAfter = h.onChange.slice(emittedBefore);
  for (const v of emittedAfter) {
    assert.doesNotMatch(v, /first|second|more/);
  }
  assert.equal(editor.storage.markdown.getMarkdown().includes("first"), false);
  assert.match(editor.storage.markdown.getMarkdown(), /Renamed/);
  await h.unmount();
});

test("a user edit after an external update undoes back to the updated text", async () => {
  const h = await mount(LIST_DOC);
  const updated = "## Renamed\n\n* x\n* y";
  await h.render(updated);
  const editor = h.editorRef.current;
  await act(async () => {
    editor.commands.focus("end");
    editor.commands.insertContent(" more");
  });
  await act(async () => {
    editor.commands.undo();
  });
  assert.equal(h.onChange[h.onChange.length - 1], updated);
  assert.doesNotMatch(editor.storage.markdown.getMarkdown(), /first/);
  await h.unmount();
});

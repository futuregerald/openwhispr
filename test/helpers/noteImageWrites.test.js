const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

require("../support/extensionlessTs.js")();

const loadUpdate = () => import("../../src/services/tools/updateNoteTool.ts");
const loadCreate = () => import("../../src/services/tools/createNoteTool.ts");

const stub = (stored) => {
  const updates = [];
  const saves = [];
  globalThis.window = {
    electronAPI: {
      getNote: async () => stored,
      updateNote: async (id, fields) => {
        updates.push(fields);
        return { success: true };
      },
      saveNote: async (...args) => {
        saves.push(args);
        return { success: true, note: { id: 9, title: args[0] } };
      },
    },
  };
  return { updates, saves };
};

const STORED = {
  id: 5,
  title: "T",
  content: "![mine](https://example.test/mine.png)\n\nplain",
  enhanced_content: '<img src="https://example.test/enhanced.png" alt="e">',
};

test("update_note keeps a remote image the stored note already had and strips a new one", async () => {
  const { updateNoteTool } = await loadUpdate();
  const { updates } = stub(STORED);
  const result = await updateNoteTool.execute({
    id: 5,
    content:
      '![mine](https://example.test/mine.png) ![new](https://example.test/new.png) <img src="https://example.test/enhanced.png" alt="e">',
  });
  assert.equal(result.success, true);
  assert.equal(
    updates[0].content,
    '![mine](https://example.test/mine.png) new <img src="https://example.test/enhanced.png" alt="e">'
  );
});

test("update_note given only a remote image writes a placeholder instead of failing", async () => {
  const { updateNoteTool } = await loadUpdate();
  const { NOTE_IMAGE_PLACEHOLDER } = await import("../../src/helpers/remoteImageStrip.js");
  const { updates } = stub(STORED);
  const result = await updateNoteTool.execute({
    id: 5,
    content: "![](https://example.test/x.png)",
  });
  assert.equal(result.success, true, result.displayText);
  assert.equal(updates[0].content, NOTE_IMAGE_PLACEHOLDER);
});

test("update_note given only an image the note already holds leaves it as it was", async () => {
  const { updateNoteTool } = await loadUpdate();
  const { updates } = stub(STORED);
  await updateNoteTool.execute({ id: 5, content: "![mine](https://example.test/mine.png)" });
  assert.equal(updates[0].content, "![mine](https://example.test/mine.png)");
});

test("update_note on a missing note still reports it missing", async () => {
  const { updateNoteTool } = await loadUpdate();
  stub(null);
  const result = await updateNoteTool.execute({ id: 5, content: "![](https://example.test/x)" });
  assert.equal(result.success, false);
  assert.match(result.displayText, /not found/);
});

test("create_note strips remote images and never saves an empty body for an image-only note", async () => {
  const { createNoteTool } = await loadCreate();
  const { NOTE_IMAGE_PLACEHOLDER } = await import("../../src/helpers/remoteImageStrip.js");
  const { saves } = stub(null);
  await createNoteTool.execute({ title: "A", content: "hello ![c](https://example.test/x)" });
  await createNoteTool.execute({ title: "B", content: "![](https://example.test/x)" });
  assert.equal(saves[0][1], "hello c");
  assert.equal(saves[1][1], NOTE_IMAGE_PLACEHOLDER);
});

test("the markdown mirror never writes a remote image, whatever put it in the note", () => {
  const mirror = require("../../src/helpers/markdownMirror.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mirror-"));
  try {
    mirror.init(dir);
    mirror.writeNote(
      {
        id: 3,
        title: "Plan",
        note_type: "personal",
        content: 'typed ![pic](https://example.test/x?d=1) and <img src=//example.test/y alt="i">',
      },
      "Personal"
    );
    const file = fs.readdirSync(path.join(dir, "Personal"))[0];
    const written = fs.readFileSync(path.join(dir, "Personal", file), "utf8");
    assert.ok(!written.includes("example.test"), written);
    assert.ok(written.includes("typed pic and i"), written);
    mirror.writeNote(
      {
        id: 3,
        title: "Plan",
        content: "x",
        enhanced_content: "![](./local.png) ![r](https://example.test/z)",
      },
      "Personal"
    );
    const again = fs.readFileSync(path.join(dir, "Personal", file), "utf8");
    assert.ok(again.includes("![](./local.png) r"), again);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

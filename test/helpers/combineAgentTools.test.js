const test = require("node:test");
const assert = require("node:assert/strict");

// The agent's in-app tools read the raw row through db-get-note. A conversation
// holding the id of a call that was since combined must be sent to the combined
// note, and must not be able to write the hidden original.
const updates = [];
const rows = {
  7: {
    id: 7,
    title: "Hedge trimming",
    content: "x",
    note_type: "meeting",
    combined_into_note_id: 12,
  },
  12: {
    id: 12,
    title: "Garden day",
    content: "y",
    note_type: "meeting",
    combined_into_note_id: null,
  },
};
globalThis.window = {
  electronAPI: {
    getNote: async (id) => rows[id] ?? null,
    updateNote: async (id, fields) => {
      updates.push({ id, fields });
      return { success: true };
    },
  },
};

require("tsx/cjs/api").register();
const { getNoteTool } = require("../../src/services/tools/getNoteTool.ts");
const { updateNoteTool } = require("../../src/services/tools/updateNoteTool.ts");

test("get_note on a hidden original answers where it went", async () => {
  const result = await getNoteTool.execute({ id: 7 });
  assert.equal(result.success, true);
  assert.deepEqual(result.data, { id: 7, combinedInto: 12 });
  const visible = await getNoteTool.execute({ id: 12 });
  assert.equal(visible.data.title, "Garden day");
});

test("update_note refuses a hidden original and writes nothing", async () => {
  const result = await updateNoteTool.execute({ id: 7, title: "Renamed" });
  assert.equal(result.success, false);
  assert.deepEqual(result.data, { id: 7, combinedInto: 12 });
  assert.deepEqual(updates, []);
});

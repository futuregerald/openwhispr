const test = require("node:test");
const assert = require("node:assert/strict");
const {
  selectionReducer,
  emptySelection,
  clickIntent,
} = require("../../src/helpers/noteSelection.js");

const ORDER = [50, 40, 30, 20, 10];

test("a modifier click toggles: Cmd on macOS, Ctrl elsewhere", () => {
  assert.equal(clickIntent({ metaKey: true }, true), "toggle");
  assert.equal(clickIntent({ ctrlKey: true }, true), "open");
  assert.equal(clickIntent({ ctrlKey: true }, false), "toggle");
  assert.equal(clickIntent({ metaKey: true }, false), "open");
  assert.equal(clickIntent({ shiftKey: true }, false), "range");
  assert.equal(clickIntent({}, true), "open");
});

test("toggle adds and removes, and moves the anchor", () => {
  let state = selectionReducer(emptySelection, { type: "toggle", id: 40 });
  state = selectionReducer(state, { type: "toggle", id: 20 });
  assert.deepEqual(state, { ids: [40, 20], anchorId: 20 });
  state = selectionReducer(state, { type: "toggle", id: 40 });
  assert.deepEqual(state, { ids: [20], anchorId: 40 });
});

test("shift selects the range from the anchor in list order, either direction", () => {
  let state = selectionReducer(emptySelection, { type: "toggle", id: 40 });
  state = selectionReducer(state, { type: "range", id: 10, orderedIds: ORDER });
  assert.deepEqual(state.ids, [40, 30, 20, 10]);
  const back = selectionReducer(selectionReducer(emptySelection, { type: "toggle", id: 20 }), {
    type: "range",
    id: 50,
    orderedIds: ORDER,
  });
  assert.deepEqual(back.ids.sort(), [20, 30, 40, 50]);
});

test("start seeds one note, clear empties, prune drops notes no longer listed", () => {
  const started = selectionReducer(emptySelection, { type: "start", id: 30 });
  assert.deepEqual(started, { ids: [30], anchorId: 30 });
  assert.deepEqual(selectionReducer(started, { type: "clear" }), emptySelection);
  const pruned = selectionReducer(
    { ids: [30, 20], anchorId: 20 },
    { type: "prune", visibleIds: [30, 10] }
  );
  assert.deepEqual(pruned, { ids: [30], anchorId: null });
});

const test = require("node:test");
const assert = require("node:assert/strict");

const { createEnhancedBaseTracker } = require("../../src/helpers/enhancedBaseTracker");

test("the base digest is attached only when the save carries enhanced content", () => {
  const tracker = createEnhancedBaseTracker();
  tracker.reset(1, "d0");
  assert.deepEqual(tracker.stamp(1, { enhanced_content: "x" }), {
    enhanced_content: "x",
    enhanced_base_digest: "d0",
  });
  assert.deepEqual(tracker.stamp(1, { title: "t" }), { title: "t" });
  assert.deepEqual(tracker.stamp(1, { enhanced_content: null }), {
    enhanced_content: null,
    enhanced_base_digest: "d0",
  });
});

test("nothing is attached when the server never gave a digest", () => {
  const tracker = createEnhancedBaseTracker();
  tracker.reset(1, undefined);
  assert.deepEqual(tracker.stamp(1, { enhanced_content: "x" }), { enhanced_content: "x" });
});

test("stamping never mutates the caller's fields", () => {
  const tracker = createEnhancedBaseTracker();
  tracker.reset(1, "d0");
  const fields = { enhanced_content: "x" };
  tracker.stamp(1, fields);
  assert.deepEqual(fields, { enhanced_content: "x" });
});

test("the base moves only when the returned content equals what was sent", () => {
  const tracker = createEnhancedBaseTracker();
  tracker.reset(1, "d0");
  tracker.settle(1, "sent text", { enhanced_content: "sent text", enhanced_digest: "d1" });
  assert.equal(tracker.stamp(1, { enhanced_content: "y" }).enhanced_base_digest, "d1");
  tracker.settle(1, "typed text", { enhanced_content: "rebased text", enhanced_digest: "d2" });
  assert.equal(
    tracker.stamp(1, { enhanced_content: "z" }).enhanced_base_digest,
    "d1",
    "a rebased save must not become the base, or the next keystroke reverts the rename"
  );
});

test("a failed or empty result leaves the base alone", () => {
  const tracker = createEnhancedBaseTracker();
  tracker.reset(1, "d0");
  tracker.settle(1, "x", undefined);
  tracker.settle(1, "x", { enhanced_content: "x" });
  assert.equal(tracker.stamp(1, { enhanced_content: "y" }).enhanced_base_digest, "d0");
});

test("adopting the server's content replaces the base", () => {
  const tracker = createEnhancedBaseTracker();
  tracker.reset(1, "d0");
  tracker.reset(1, "d9");
  assert.equal(tracker.stamp(1, { enhanced_content: "y" }).enhanced_base_digest, "d9");
});

test("settling a save with no enhanced content changes nothing", () => {
  const tracker = createEnhancedBaseTracker();
  tracker.reset(1, "d0");
  tracker.settle(1, undefined, { enhanced_content: "anything", enhanced_digest: "d5" });
  assert.equal(tracker.stamp(1, { enhanced_content: "y" }).enhanced_base_digest, "d0");
});

test("each note keeps its own base, so a flushed save of the old note is stamped with the old base", () => {
  const tracker = createEnhancedBaseTracker();
  tracker.reset(1, "d-one");
  tracker.reset(2, "d-two");
  assert.equal(tracker.stamp(1, { enhanced_content: "x" }).enhanced_base_digest, "d-one");
  assert.equal(tracker.stamp(2, { enhanced_content: "x" }).enhanced_base_digest, "d-two");
  tracker.settle(1, "x", { enhanced_content: "x", enhanced_digest: "d-one-b" });
  assert.equal(tracker.stamp(2, { enhanced_content: "y" }).enhanced_base_digest, "d-two");
  assert.equal(tracker.stamp(1, { enhanced_content: "y" }).enhanced_base_digest, "d-one-b");
});

test("a payload without a digest keeps the previous base instead of erasing it", () => {
  const tracker = createEnhancedBaseTracker();
  tracker.reset(1, "d0");
  tracker.reset(1, undefined);
  tracker.reset(1, null);
  assert.equal(tracker.stamp(1, { enhanced_content: "y" }).enhanced_base_digest, "d0");
});

test("the tracker remembers a bounded number of notes", () => {
  const tracker = createEnhancedBaseTracker();
  for (let id = 1; id <= 200; id += 1) tracker.reset(id, `d${id}`);
  assert.deepEqual(tracker.stamp(1, { enhanced_content: "y" }), { enhanced_content: "y" });
  assert.equal(tracker.stamp(200, { enhanced_content: "y" }).enhanced_base_digest, "d200");
});

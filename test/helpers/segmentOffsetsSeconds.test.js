const test = require("node:test");
const assert = require("node:assert/strict");

const Module = require("node:module");
const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === "electron") return { app: { getPath: () => "/tmp" } };
  return originalLoad.call(this, request, parent, isMain);
};
const { segmentOffsetsSeconds } = require("../../src/helpers/transcriptSegmentIndex.js");

const seg = (timestamp) => ({ timestamp });

test("relative seconds pass through unchanged", () => {
  assert.deepEqual(segmentOffsetsSeconds([seg(0), seg(12.5), seg(61)], null), [0, 12.5, 61]);
});

test("relative seconds with an origin are still offsets from the recording start", () => {
  assert.deepEqual(segmentOffsetsSeconds([seg(3), seg(9)], 1784143912000), [3, 9]);
});

test("epoch milliseconds are offsets from the note's origin", () => {
  const origin = 1784143912000;
  assert.deepEqual(
    segmentOffsetsSeconds([seg(origin + 5000), seg(origin + 65500)], origin),
    [5, 65.5]
  );
});

test("epoch milliseconds with no origin count from the earliest one", () => {
  const first = 1784143912000;
  assert.deepEqual(
    segmentOffsetsSeconds([seg(first + 9000), seg(first), seg(first + 30000)], null),
    [9, 0, 30]
  );
});

test("a stray epoch stamp among relative ones takes the place of the line before it", () => {
  const out = segmentOffsetsSeconds(
    [seg(637.885), seg(1784144552045), seg(642.889), seg(647.872)],
    null
  );
  assert.deepEqual(out, [637.885, 637.885, 642.889, 647.872]);
});

test("a stray epoch stamp before any relative one takes the next relative stamp", () => {
  assert.deepEqual(segmentOffsetsSeconds([seg(1784144552045), seg(4), seg(8)], null), [4, 4, 8]);
});

test("a missing or non-numeric stamp carries the previous line's offset", () => {
  assert.deepEqual(segmentOffsetsSeconds([seg(5), seg("x"), {}, seg(7)], null), [5, 5, 5, 7]);
});

test("a null stamp does not stop epoch stamps anchoring at the earliest one", () => {
  const first = 1784143912000;
  assert.deepEqual(
    segmentOffsetsSeconds([seg(first), seg(null), seg(first + 5000)], null),
    [0, 0, 5]
  );
});

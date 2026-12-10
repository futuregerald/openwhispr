const test = require("node:test");
const assert = require("node:assert/strict");

const slices = (text, ranges) => ranges.map(({ from, to }) => text.slice(from, to));

test("finds a single bracketed timestamp", async () => {
  const { findTimestampRanges } = await import("../../src/utils/noteTimestamps.js");
  const text = "He said it [23:33] twice.";
  assert.deepEqual(slices(text, findTimestampRanges(text)), ["[23:33]"]);
});

test("finds comma separated runs as one range", async () => {
  const { findTimestampRanges } = await import("../../src/utils/noteTimestamps.js");
  const text = "see [14:18, 38:32] and [22:09], [50:54]";
  assert.deepEqual(slices(text, findTimestampRanges(text)), [
    "[14:18, 38:32]",
    "[22:09]",
    "[50:54]",
  ]);
});

test("finds h:mm:ss and single digit minute forms", async () => {
  const { findTimestampRanges } = await import("../../src/utils/noteTimestamps.js");
  const text = "[1:02:03] [4:05] [00:07]";
  assert.deepEqual(slices(text, findTimestampRanges(text)), ["[1:02:03]", "[4:05]", "[00:07]"]);
});

test("ignores a markdown link label", async () => {
  const { findTimestampRanges } = await import("../../src/utils/noteTimestamps.js");
  assert.deepEqual(findTimestampRanges("[12:30](https://x.test)"), []);
});

test("ignores brackets that are not timestamps", async () => {
  const { findTimestampRanges } = await import("../../src/utils/noteTimestamps.js");
  assert.deepEqual(findTimestampRanges("**[Urgent]** [ ] [x] [a:b] [12:3] [12:75]"), []);
});

test("ignores prose times without brackets", async () => {
  const { findTimestampRanges } = await import("../../src/utils/noteTimestamps.js");
  assert.deepEqual(findTimestampRanges("meet at 12:30pm or 12:30"), []);
});

test("ignores escaped text only when backslashes remain", async () => {
  const { findTimestampRanges } = await import("../../src/utils/noteTimestamps.js");
  assert.deepEqual(findTimestampRanges("\\[23:33\\]"), []);
});

test("returns empty for empty or non-string input", async () => {
  const { findTimestampRanges } = await import("../../src/utils/noteTimestamps.js");
  assert.deepEqual(findTimestampRanges(""), []);
  assert.deepEqual(findTimestampRanges(null), []);
});

test("finds minutes past 99, which debrief citations never wrap into hours", async () => {
  const { findTimestampRanges } = await import("../../src/utils/noteTimestamps.js");
  const text = "late in the call [105:20] and [123:45, 130:02]";
  assert.deepEqual(slices(text, findTimestampRanges(text)), ["[105:20]", "[123:45, 130:02]"]);
});

test("finds a timestamp whose minutes run past 999", async () => {
  const { findTimestampRanges } = await import("../../src/utils/noteTimestamps.js");
  const text = "At [1012:34] and [7050:01, 1234:56].";
  assert.deepEqual(slices(text, findTimestampRanges(text)), ["[1012:34]", "[7050:01, 1234:56]"]);
});

const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../src/helpers/splitReviewRows.js");

const cut = (lineIndex, extra = {}) => ({
  lineIndex,
  text: `line ${lineIndex}`,
  atSeconds: lineIndex * 10,
  atMs: null,
  gapSeconds: 300,
  reasons: ["farewell-cue", "long-gap"],
  contentBacked: true,
  ...extra,
});

test("every detected cut starts ticked, in time order", async () => {
  const { rowsFromCuts } = await load();

  const rows = rowsFromCuts([cut(40), cut(10), cut(25)]);

  assert.deepEqual(
    rows.map((row) => [row.lineIndex, row.checked]),
    [
      [10, true],
      [25, true],
      [40, true],
    ]
  );
});

test("unticking a row leaves the others alone and ticking it again restores it", async () => {
  const { rowsFromCuts, toggleRow } = await load();
  const rows = rowsFromCuts([cut(10), cut(25)]);

  const off = toggleRow(rows, 10);
  const on = toggleRow(off, 10);

  assert.deepEqual(
    off.map((row) => row.checked),
    [false, true]
  );
  assert.deepEqual(
    on.map((row) => row.checked),
    [true, true]
  );
  assert.equal(rows[0].checked, true);
});

test("only ticked rows become cuts, each carrying the text the user saw", async () => {
  const { rowsFromCuts, toggleRow, chosenCuts } = await load();
  const rows = toggleRow(rowsFromCuts([cut(10), cut(25), cut(40)]), 25);

  assert.deepEqual(chosenCuts(rows), [
    { lineIndex: 10, expectedText: "line 10" },
    { lineIndex: 40, expectedText: "line 40" },
  ]);
});

test("the note splits into one more part than there are ticked cuts", async () => {
  const { rowsFromCuts, toggleRow, partCountOf } = await load();
  const rows = rowsFromCuts([cut(10), cut(25), cut(40)]);

  assert.equal(partCountOf(rows), 4);
  assert.equal(partCountOf(toggleRow(rows, 10)), 3);
  assert.equal(partCountOf(toggleRow(toggleRow(toggleRow(rows, 10), 25), 40)), 1);
});

test("a silence is told in the largest units that read naturally", async () => {
  const { silenceParts } = await load();

  assert.deepEqual(silenceParts(95), { unit: "minutes", minutes: 2 });
  assert.deepEqual(silenceParts(2 * 3600 + 14 * 60 + 5), {
    unit: "hoursMinutes",
    hours: 2,
    minutes: 14,
  });
  assert.deepEqual(silenceParts(3 * 86400 + 5 * 3600 + 20), {
    unit: "daysHours",
    days: 3,
    hours: 5,
  });
  assert.deepEqual(silenceParts(0), { unit: "minutes", minutes: 0 });
});

test("an elapsed time reads as h:mm:ss once it passes an hour, and mm:ss before", async () => {
  const { elapsedLabel } = await load();

  assert.equal(elapsedLabel(65), "01:05");
  assert.equal(elapsedLabel(3725), "1:02:05");
  assert.equal(elapsedLabel(100 * 3600), "100:00:00");
  assert.equal(elapsedLabel(-4), "00:00");
});

test("a re-scan keeps the ticks of cuts that still exist and ticks the new ones", async () => {
  const { rowsFromCuts, toggleRow } = await load();
  const before = toggleRow(rowsFromCuts([cut(10), cut(25)]), 25);

  const after = rowsFromCuts([cut(10), cut(25), cut(40)], before);

  assert.deepEqual(
    after.map((row) => [row.lineIndex, row.checked]),
    [
      [10, true],
      [25, false],
      [40, true],
    ]
  );
});

test("a cut whose line text changed is a different cut and starts ticked", async () => {
  const { rowsFromCuts, toggleRow } = await load();
  const before = toggleRow(rowsFromCuts([cut(25)]), 25);

  const after = rowsFromCuts([cut(25, { text: "edited" })], before);

  assert.equal(after[0].checked, true);
});

test("a cut time always shows the offset, and the clock time too when there is one", async () => {
  const { cutTimeLabel } = await load();
  const clock = (ms) => `clock-${ms}`;

  assert.equal(cutTimeLabel(cut(10, { atSeconds: 3725 }), clock), "1:02:05");
  assert.equal(cutTimeLabel(cut(10, { atSeconds: 125, atMs: 99 }), clock), "02:05 · clock-99");
});

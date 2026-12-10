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

// ── Split review: candidates, verdicts and the frozen snapshot ───────────────

const candidate = (position, extra = {}) => ({
  position,
  lineIndex: position,
  text: `line ${position}`,
  atSeconds: position * 10,
  atMs: null,
  gapSeconds: 30,
  reasons: [],
  score: 2,
  detected: false,
  contentBacked: false,
  window: null,
  ...extra,
});

const verdict = (lineIndex, extra = {}) => ({
  reviewId: "r1",
  lineIndex,
  state: "done",
  verdict: "yes",
  quoteBefore: "talk to you later",
  quoteAfter: "thanks for joining today",
  title: "Hiring sync",
  evidence: true,
  modelMayTick: true,
  ...extra,
});

test("review rows start ticked only for detector cuts, in time order", async () => {
  const { rowsFromCandidates } = await load();

  const rows = rowsFromCandidates([
    candidate(40, { lineIndex: 2 }),
    candidate(10, { lineIndex: 7, detected: true }),
  ]);

  assert.deepEqual(
    rows.map((row) => [row.position, row.checked, row.touched]),
    [
      [10, true, false],
      [40, false, false],
    ]
  );
});

const applied = async (row, event) => {
  const { rowsFromCandidates, applyVerdict } = await load();
  return applyVerdict(rowsFromCandidates([row])[0], event);
};

test("the pre-tick truth table", async () => {
  const cases = [
    // 1.48 measurement failed the ship rule, so a model yes never pre-ticks.
    ["verified yes with evidence and a passed control does not tick", {}, {}, false],
    ["a yes without evidence does not tick", {}, { evidence: false }, false],
    ["a yes before the control passed does not tick", {}, { modelMayTick: false }, false],
    ["an unsure leaves an extra place unticked", {}, { verdict: "unsure" }, false],
    [
      "a not-checked leaves an extra place unticked",
      {},
      { state: "not-checked", verdict: undefined },
      false,
    ],
    ["a no leaves an extra place unticked", {}, { verdict: "no" }, false],
    ["a no never unticks a detector cut", { detected: true }, { verdict: "no" }, true],
    ["an unsure keeps a detector cut ticked", { detected: true }, { verdict: "unsure" }, true],
    [
      "a not-checked keeps a detector cut ticked",
      { detected: true },
      { state: "not-checked" },
      true,
    ],
  ];
  for (const [name, rowExtra, eventExtra, checked] of cases) {
    const row = await applied(candidate(10, rowExtra), verdict(10, eventExtra));
    assert.equal(row.checked, checked, name);
  }
});

test("a verdict on a row the user already touched never changes its tick", async () => {
  const { rowsFromCandidates, toggleRow, applyVerdict } = await load();
  const touchedOff = toggleRow(rowsFromCandidates([candidate(10, { detected: true })]), 10)[0];
  const touchedOn = toggleRow(rowsFromCandidates([candidate(20)]), 20)[0];

  assert.equal(applyVerdict(touchedOff, verdict(10)).checked, false);
  assert.equal(applyVerdict(touchedOn, verdict(20, { verdict: "no" })).checked, true);
  assert.equal(applyVerdict(touchedOn, verdict(20, { verdict: "no" })).verdict, "no");
});

test("a verified yes with evidence and a passed control is shown but leaves the box unticked", async () => {
  const row = await applied(candidate(10), verdict(10));

  assert.equal(row.checked, false);
  assert.equal(row.touched, false);
  assert.equal(row.state, "done");
  assert.equal(row.verdict, "yes");
  assert.equal(row.evidence, true);
  assert.equal(row.quoteBefore, "talk to you later");
  assert.equal(row.quoteAfter, "thanks for joining today");
  assert.equal(row.suggestion, "Hiring sync");
});

test("a row being checked keeps its tick and shows the state", async () => {
  const row = await applied(candidate(10, { detected: true }), {
    reviewId: "r1",
    lineIndex: 10,
    state: "checking",
  });

  assert.equal(row.checked, true);
  assert.equal(row.state, "checking");
});

test("the model's title is kept as a suggestion, never as the title", async () => {
  const row = await applied(candidate(10), verdict(10));

  assert.equal(row.suggestion, "Hiring sync");
  assert.equal(row.titleInput, "");
});

test("the frozen snapshot holds exactly the ticked cuts, their titles and the first title", async () => {
  const { rowsFromCandidates, toggleRow, setRowTitle, freeze } = await load();
  let rows = rowsFromCandidates([
    candidate(10, { detected: true }),
    candidate(20, { detected: true }),
    candidate(30),
  ]);
  rows = toggleRow(rows, 20);
  rows = toggleRow(rows, 30);
  rows = setRowTitle(rows, 30, "  Budget review  ");

  const snapshot = freeze(rows, " Planning ");

  assert.deepEqual(snapshot.cuts, [
    { lineIndex: 10, expectedText: "line 10", title: "" },
    { lineIndex: 30, expectedText: "line 30", title: "Budget review" },
  ]);
  assert.deepEqual(
    snapshot.kept.map((row) => row.lineIndex),
    [20]
  );
  assert.equal(snapshot.firstTitle, "Planning");
  assert.ok(Object.isFrozen(snapshot.cuts));
});

test("verdicts arriving after the freeze never change the snapshot", async () => {
  const { rowsFromCandidates, applyVerdict, freeze } = await load();
  let rows = rowsFromCandidates([candidate(10), candidate(20, { detected: true })]);
  const snapshot = freeze(rows, "");
  const before = JSON.stringify(snapshot);

  rows = rows.map((row) => applyVerdict(row, verdict(row.lineIndex)));

  assert.equal(JSON.stringify(snapshot), before);
  assert.deepEqual(
    snapshot.cuts.map((cut) => cut.lineIndex),
    [20]
  );
});

const timed = (count, step = 20) =>
  Array.from({ length: count }, (_, i) => ({ text: `line ${i}`, timestamp: 100 + i * step }));

test("a line the user picks becomes a ticked, touched, unchecked row", async () => {
  const { rowsFromCandidates, addManualRow } = await load();
  const segments = timed(40);
  segments[25] = { ...segments[25], timestamp: segments[24].timestamp + 200 };
  for (let i = 26; i < 40; i += 1) segments[i].timestamp += 200;

  const { rows, added } = addManualRow(rowsFromCandidates([candidate(10)]), segments, 25, null);

  assert.equal(added, true);
  const row = rows.find((r) => r.lineIndex === 25);
  assert.equal(row.checked, true);
  assert.equal(row.touched, true);
  assert.equal(row.state, "not-checked");
  assert.equal(row.position, 25);
  assert.equal(row.gapSeconds, 200);
  assert.deepEqual(row.reasons, ["long-gap"]);
  assert.deepEqual(
    rows.map((r) => r.position),
    [10, 25]
  );
});

test("a picked line that is already a row, or the first line, is rejected", async () => {
  const { rowsFromCandidates, addManualRow } = await load();
  const rows = rowsFromCandidates([candidate(10)]);

  assert.equal(addManualRow(rows, timed(40), 10, null).added, false);
  assert.equal(addManualRow(rows, timed(40), 0, null).added, false);
  assert.equal(addManualRow(rows, timed(40), 99, null).added, false);
});

test("the parts preview lists one part per ticked cut plus one, in time order", async () => {
  const { rowsFromCandidates, partsPreview } = await load();
  const segments = timed(30).reverse();
  const rows = rowsFromCandidates([
    candidate(10, { lineIndex: 19, detected: true }),
    candidate(20, { lineIndex: 9 }),
  ]);

  const parts = partsPreview(segments, rows, null);

  assert.equal(parts.length, 2);
  assert.equal(parts[0].count, 10);
  assert.equal(parts[1].count, 20);
  assert.equal(parts[1].firstText, "line 10");
  assert.equal(parts[1].startSeconds, 300);
});

test("the line identity of a transcript ignores storage order and speaker names", async () => {
  const { lineIdentityKey } = await load();
  const lines = timed(5).map((line) => ({ ...line, speaker: "speaker_0" }));
  const renamed = lines.map((line) => ({ ...line, speakerName: "Avery" })).reverse();
  const edited = lines.map((line, i) => (i === 2 ? { ...line, text: "changed" } : line));
  const retimed = lines.map((line, i) => (i === 2 ? { ...line, timestamp: 1 } : line));

  const key = lineIdentityKey(JSON.stringify(lines));

  assert.equal(lineIdentityKey(JSON.stringify(renamed)), key);
  assert.notEqual(lineIdentityKey(JSON.stringify(edited)), key);
  assert.notEqual(lineIdentityKey(JSON.stringify(retimed)), key);
});

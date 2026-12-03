const test = require("node:test");
const assert = require("node:assert/strict");

const loadModule = () => import("../../src/helpers/callCuts.js");

const line = (timestamp, text) => ({ timestamp, text });

const twin = () => [
  line(0, "opening"),
  line(10, "same words"),
  line(20, "middle"),
  line(30, "same words"),
  line(30, "same words"),
  line(40, "closing"),
];

test("a chosen cut remembers the line's index as well as its stamp and text", async () => {
  const { chooseCuts } = await loadModule();
  const segments = twin();

  const chosen = chooseCuts(segments, [{ lineIndex: 4, expectedText: "same words" }]);

  assert.deepEqual(chosen.identities, [{ lineIndex: 4, timestamp: 30, text: "same words" }]);
});

test("two lines with the same stamp and text are told apart by the chosen index", async () => {
  const { chooseCuts, reportForChosenCuts } = await loadModule();
  const segments = twin();
  const { identities } = chooseCuts(segments, [{ lineIndex: 4, expectedText: "same words" }]);

  const report = reportForChosenCuts(segments, identities);

  assert.equal(report.refused, undefined);
  assert.deepEqual(
    report.pieces.map((piece) => piece.indices),
    [
      [0, 1, 2, 3],
      [4, 5],
    ]
  );
});

test("a cut whose line is gone is refused instead of being dropped", async () => {
  const { chooseCuts, reportForChosenCuts } = await loadModule();
  const segments = twin();
  const { identities } = chooseCuts(segments, [
    { lineIndex: 2, expectedText: "middle" },
    { lineIndex: 5, expectedText: "closing" },
  ]);
  const edited = segments.filter((segment) => segment.text !== "closing");

  const report = reportForChosenCuts(edited, identities);

  assert.equal(report.refused, "cut-not-found");
});

test("an ambiguous identity that no index disambiguates is refused", async () => {
  const { reportForChosenCuts } = await loadModule();
  const segments = twin();

  const report = reportForChosenCuts(segments, [
    { lineIndex: 0, timestamp: 30, text: "same words" },
  ]);

  assert.equal(report.refused, "cut-not-found");
});

test("cuts already split off are expected to be missing, and nothing else is", async () => {
  const { chooseCuts, reportForChosenCuts } = await loadModule();
  const segments = twin();
  const { identities } = chooseCuts(segments, [
    { lineIndex: 2, expectedText: "middle" },
    { lineIndex: 5, expectedText: "closing" },
  ]);
  const afterFirst = segments.slice(0, 5);

  const report = reportForChosenCuts(afterFirst, identities, 1);

  assert.equal(report.refused, undefined);
  assert.equal(report.boundaries.length, 1);
});

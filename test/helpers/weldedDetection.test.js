const test = require("node:test");
const assert = require("node:assert/strict");

const { segmentsFromShape } = require("../support/weldedShape.js");

const load = () => import("../../src/helpers/callBoundaries.js");

const shapeOf = (id) => require(`../fixtures/welded/${id}.shape.js`);

const FILLER = [
  "the migration runs nightly",
  "and we watch the queue depth",
  "the backfill finished at four",
  "we capped the retries at three",
];

const stretch = ({ from, count, step, speaker = "speaker_0", source = "system", name }) =>
  Array.from({ length: count }, (_, i) => {
    const line = {
      id: `seg-${from}-${i}`,
      source,
      speaker,
      text: FILLER[i % FILLER.length],
      timestamp: from + i * step,
    };
    if (name) line.speakerName = name;
    return line;
  });

const REMOTE_A = (from, count = 30) => stretch({ from, count, step: 20 });
const END_OF = (from, count, step = 20) => from + (count - 1) * step;

const everyIndexOnce = (segments, report) => {
  const seen = report.pieces.flatMap((piece) => piece.indices).sort((a, b) => a - b);
  assert.deepEqual(
    seen,
    segments.map((_, i) => i)
  );
};

test("two calls 8 hours apart, split by stray fragments, are one boundary (note 157's shape)", async () => {
  const { detectCallBoundaries } = await load();
  const segments = segmentsFromShape(shapeOf(157));

  const report = detectCallBoundaries(segments);

  assert.equal(report.refused, undefined);
  assert.equal(report.boundaries.length, 1);
  assert.ok(report.boundaries[0].reasons.includes("very-long-gap"));
  everyIndexOnce(segments, report);
  assert.equal(report.pieces.length, 2);
});

test("note 155's shape, with every remote speaker one id, yields seven boundaries", async () => {
  const { detectCallBoundaries } = await load();
  const segments = segmentsFromShape(shapeOf(155));

  const report = detectCallBoundaries(segments);

  assert.equal(report.refused, undefined);
  assert.equal(report.boundaries.length, 7);
  assert.equal(report.pieces.length, 8);
  everyIndexOnce(segments, report);
  for (const boundary of report.boundaries) {
    assert.ok(boundary.reasons.includes("very-long-gap") || boundary.reasons.includes("long-gap"));
  }
});

test("note 155 with every speaker name stripped is still welded: ids carry the turnover", async () => {
  const { detectCallBoundaries } = await load();

  const report = detectCallBoundaries(segmentsFromShape(shapeOf(155), { stripNames: true }));

  assert.ok(report.boundaries.length >= 5, `found ${report.boundaries.length}`);
});

test("a single 100 minute call (note 190) has no boundary", async () => {
  const { detectCallBoundaries } = await load();

  const report = detectCallBoundaries(segmentsFromShape(shapeOf(190)));

  assert.equal(report.refused, undefined);
  assert.deepEqual(report.boundaries, []);
});

test("a 28 minute silence inside one interview (note 152) is not a boundary", async () => {
  const { detectCallBoundaries } = await load();

  const report = detectCallBoundaries(segmentsFromShape(shapeOf(152)));

  assert.deepEqual(report.boundaries, []);
});

test("notes 62 and 74 keep their boundary when no segment carries a speaker name", async () => {
  const { detectCallBoundaries } = await load();

  for (const id of [62, 74]) {
    const report = detectCallBoundaries(segmentsFromShape(shapeOf(id), { stripNames: true }));
    assert.equal(report.boundaries.length, 1, `note ${id}`);
    assert.ok(report.boundaries[0].reasons.includes("speaker-turnover"), `note ${id}`);
  }
});

test("notes 89 and 105, whose windows hold only the recorder on one side, stay single calls", async () => {
  const { detectCallBoundaries } = await load();

  for (const id of [89, 105]) {
    for (const stripNames of [false, true]) {
      const report = detectCallBoundaries(segmentsFromShape(shapeOf(id), { stripNames }));
      assert.deepEqual(report.boundaries, [], `note ${id} stripNames=${stripNames}`);
    }
  }
});

test("note 14's shape is offered two cuts: its pieces hold under four hours of speech", async () => {
  const { detectCallBoundaries, MAX_PIECE_SECONDS } = await load();
  const segments = segmentsFromShape(shapeOf(14));

  const report = detectCallBoundaries(segments);

  assert.equal(report.boundaries.length, 2);
  for (const piece of report.pieces) {
    assert.ok(piece.activeSeconds <= MAX_PIECE_SECONDS);
  }
  assert.ok(report.pieces.some((piece) => piece.durationSeconds > MAX_PIECE_SECONDS));
  everyIndexOnce(segments, report);
});

test("a silence of 2700 seconds between two calls is a boundary, 2699 is not", async () => {
  const { detectCallBoundaries } = await load();
  const build = (gap) => [
    ...REMOTE_A(0),
    ...stretch({ from: END_OF(0, 30) + gap, count: 30, step: 20 }),
  ];

  const at = detectCallBoundaries(build(2700));
  const under = detectCallBoundaries(build(2699));

  assert.equal(at.boundaries.length, 1);
  assert.deepEqual(at.boundaries[0].reasons, ["long-gap", "very-long-gap"]);
  assert.equal(at.boundaries[0].score, 3);
  assert.deepEqual(under.boundaries, []);
});

test("fragments in a very long silence are spanned, and each stays with the nearer side", async () => {
  const { detectCallBoundaries } = await load();
  const firstEnd = END_OF(0, 30);
  const fragmentOne = stretch({ from: firstEnd + 100, count: 5, step: 10 });
  const fragmentTwo = stretch({ from: fragmentOne[4].timestamp + 100, count: 5, step: 10 });
  const fragmentThree = stretch({ from: fragmentTwo[4].timestamp + 2000, count: 5, step: 10 });
  const secondStart = fragmentThree[4].timestamp + 600;
  const segments = [
    ...REMOTE_A(0),
    ...fragmentOne,
    ...fragmentTwo,
    ...fragmentThree,
    ...stretch({ from: secondStart, count: 30, step: 20 }),
  ];

  const report = detectCallBoundaries(segments);

  assert.equal(report.boundaries.length, 1);
  const [boundary] = report.boundaries;
  assert.ok(boundary.gapSeconds >= 2700);
  assert.equal(boundary.before.count, 40);
  assert.equal(boundary.after.count, 35);
  everyIndexOnce(segments, report);
});

test("without a fragment-spanning rule the same silence would be missed", async () => {
  const { detectCallBoundaries } = await load();
  const firstEnd = END_OF(0, 30);
  const fragments = [
    ...stretch({ from: firstEnd + 1500, count: 5, step: 10 }),
    ...stretch({ from: firstEnd + 3000, count: 5, step: 10 }),
  ];
  const segments = [
    ...REMOTE_A(0),
    ...fragments,
    ...stretch({ from: firstEnd + 4500, count: 30, step: 20 }),
  ];

  const report = detectCallBoundaries(segments);

  assert.equal(report.boundaries.length, 1);
});

test("one speaker id named on some lines and bare on others is one speaker, not turnover", async () => {
  const { detectCallBoundaries } = await load();
  const before = stretch({ from: 0, count: 30, step: 20, speaker: "speaker_0", name: "Dana" });
  const afterStart = END_OF(0, 30) + 200;
  const after = stretch({ from: afterStart, count: 30, step: 20, speaker: "speaker_0" });

  const report = detectCallBoundaries([...before, ...after]);

  assert.deepEqual(report.boundaries, []);
});

test("two different ids are turnover when no name is known for either", async () => {
  const { detectCallBoundaries } = await load();
  const before = stretch({ from: 0, count: 30, step: 20, speaker: "speaker_0" });
  const after = stretch({ from: END_OF(0, 30) + 200, count: 30, step: 20, speaker: "speaker_1" });

  const report = detectCallBoundaries([...before, ...after]);

  assert.equal(report.boundaries.length, 1);
  assert.deepEqual(report.boundaries[0].reasons, ["speaker-turnover", "long-gap"]);
});

test("the recorder never counts as turnover, by id or by mic source", async () => {
  const { detectCallBoundaries } = await load();
  const mic = (from) => stretch({ from, count: 30, step: 20, speaker: "you", source: "mic" });
  const remote = (from) => stretch({ from, count: 30, step: 20, speaker: "speaker_0" });
  const gap = 200;

  const youThenRemote = detectCallBoundaries([...mic(0), ...remote(END_OF(0, 30) + gap)]);
  const micOddId = detectCallBoundaries([
    ...stretch({ from: 0, count: 30, step: 20, speaker: "speaker_9", source: "mic" }),
    ...remote(END_OF(0, 30) + gap),
  ]);

  assert.deepEqual(youThenRemote.boundaries, []);
  assert.deepEqual(micOddId.boundaries, []);
});

test("the max-piece guard counts speech time: idle hours inside a piece do not veto a cut", async () => {
  const { detectCallBoundaries, MAX_PIECE_SECONDS } = await load();
  const callOne = stretch({ from: 0, count: 30, step: 20, speaker: "speaker_0" });
  const idle = 5 * 3600;
  const callTwo = stretch({ from: END_OF(0, 30) + 200, count: 30, step: 20, speaker: "speaker_1" });
  const fragments = stretch({ from: END_OF(END_OF(0, 30) + 200, 30) + idle, count: 5, step: 10 });
  const segments = [...callOne, ...callTwo, ...fragments];

  const report = detectCallBoundaries(segments);

  assert.equal(report.boundaries.length, 1);
  assert.ok(report.pieces[1].durationSeconds > MAX_PIECE_SECONDS);
  assert.ok(report.pieces[1].activeSeconds < MAX_PIECE_SECONDS);
});

test("a piece holding more than four hours of speech is still vetoed", async () => {
  const { detectCallBoundaries, MAX_PIECE_SECONDS } = await load();
  const callOne = stretch({ from: 0, count: 30, step: 20, speaker: "speaker_0" });
  const longCall = stretch({
    from: END_OF(0, 30) + 200,
    count: 600,
    step: 29,
    speaker: "speaker_1",
  });

  const unguarded = detectCallBoundaries([...callOne, ...longCall], {
    maxPieceSeconds: Number.POSITIVE_INFINITY,
  });
  const guarded = detectCallBoundaries([...callOne, ...longCall]);

  assert.equal(unguarded.boundaries.length, 1);
  assert.ok(unguarded.pieces[1].activeSeconds > MAX_PIECE_SECONDS);
  assert.deepEqual(guarded.boundaries, []);
});

test("a boundary is content backed when a cue or a speaker change stands behind it", async () => {
  const { isContentBackedBoundary } = await load();

  assert.equal(isContentBackedBoundary({ reasons: ["farewell-cue", "long-gap"] }), true);
  assert.equal(isContentBackedBoundary({ reasons: ["opening-cue", "long-gap"] }), true);
  assert.equal(isContentBackedBoundary({ reasons: ["speaker-turnover", "long-gap"] }), true);
  assert.equal(isContentBackedBoundary({ reasons: ["long-gap", "very-long-gap"] }), false);
  assert.equal(isContentBackedBoundary({ reasons: ["very-long-gap"] }), false);
  assert.equal(isContentBackedBoundary(null), false);
});

test("a cue-backed boundary across a very long silence carries the extra weight and reason once", async () => {
  const { detectCallBoundaries } = await load();
  const first = stretch({ from: 0, count: 30, step: 20 }).map((line, i) =>
    i === 29 ? { ...line, text: "Alright, talk to you later, bye." } : line
  );
  const second = stretch({ from: END_OF(0, 30) + 3000, count: 30, step: 20 });

  const report = detectCallBoundaries([...first, ...second]);

  assert.equal(report.boundaries.length, 1);
  assert.deepEqual(report.boundaries[0].reasons, ["farewell-cue", "long-gap", "very-long-gap"]);
  assert.equal(report.boundaries[0].score, 5);
});

test("note 156's shape yields a turnover-backed boundary and a gap-only one", async () => {
  const { detectCallBoundaries, isContentBackedBoundary } = await load();

  const report = detectCallBoundaries(segmentsFromShape(shapeOf(156)));

  assert.deepEqual(
    report.boundaries.map((boundary) => isContentBackedBoundary(boundary)),
    [true, false]
  );
  assert.ok(report.boundaries[0].reasons.includes("speaker-turnover"));
});

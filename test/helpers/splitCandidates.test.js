const test = require("node:test");
const assert = require("node:assert/strict");

const { segmentsFromShape } = require("../support/weldedShape.js");

const load = () => import("../../src/helpers/splitCandidates.js");
const loadCuts = () => import("../../src/helpers/callCuts.js");
const loadLineCut = () => import("../../src/helpers/lineCut.js");

const shapeOf = (id) => require(`../fixtures/welded/${id}.shape.js`);

const FILLER = [
  "the rollout plan covers the staging cluster",
  "and the backlog grooming moves to Thursday",
  "we capped the retries at three this week",
  "the index rebuild is still in progress",
];

const stretch = ({ from, count, step = 20, speaker = "speaker_0", source = "system" }) =>
  Array.from({ length: count }, (_, i) => ({
    id: `seg-${from}-${i}`,
    source,
    speaker,
    text: FILLER[i % FILLER.length],
    timestamp: from + i * step,
  }));

const withText = (segments, at, text) =>
  segments.map((segment, i) => (i === at ? { ...segment, text } : segment));

const positionsOf = (candidates) => candidates.map((candidate) => candidate.position);

test("a detector cut is a candidate, marked detected", async () => {
  const { candidatesFor } = await load();
  const { detectedCuts } = await loadCuts();
  const { timePositionOfIndex } = await loadLineCut();
  const segments = segmentsFromShape(shapeOf(157));

  const candidates = candidatesFor(segments);
  const detected = detectedCuts(segments);

  assert.ok(detected.length > 0);
  for (const cut of detected) {
    const match = candidates.find((c) => c.lineIndex === cut.lineIndex);
    assert.ok(match, `detector cut at line ${cut.lineIndex} is missing`);
    assert.equal(match.detected, true);
    assert.equal(match.position, timePositionOfIndex(segments, cut.lineIndex));
  }
});

test("every gap of two minutes or more is a candidate, even with no words to back it", async () => {
  const { candidatesFor } = await load();
  const segments = [
    ...stretch({ from: 0, count: 30 }),
    ...stretch({ from: 30 * 20 + 130, count: 30 }),
    ...stretch({ from: 60 * 20 + 130 + 400, count: 30 }),
  ];

  const candidates = candidatesFor(segments);

  assert.deepEqual(positionsOf(candidates), [30, 60]);
  assert.ok(candidates.every((c) => c.reasons.includes("long-gap")));
  assert.ok(candidates.every((c) => c.detected === false));
});

test("a goodbye with no silence is a candidate", async () => {
  const { candidatesFor } = await load();
  const segments = withText(
    stretch({ from: 0, count: 60 }),
    29,
    "Okay, that is everything, talk to you later, bye."
  );

  const candidates = candidatesFor(segments);

  assert.equal(candidates.length, 1);
  assert.ok(candidates[0].reasons.includes("farewell-cue"));
  assert.ok(Math.abs(candidates[0].position - 30) <= 3);
});

test("a change of the people talking is a candidate", async () => {
  const { candidatesFor } = await load();
  const segments = [
    ...stretch({ from: 0, count: 40, speaker: "speaker_0" }),
    ...stretch({ from: 800, count: 40, speaker: "speaker_1" }),
  ];

  const candidates = candidatesFor(segments);

  assert.equal(candidates.length, 1);
  assert.ok(candidates[0].reasons.includes("speaker-turnover"));
  assert.equal(candidates[0].position, 40);
});

test("a note the detector refuses still gets its gap and cue candidates", async () => {
  const { candidatesFor } = await load();
  const { detectCallBoundaries } = await import("../../src/helpers/callBoundaries.js");
  const segments = [
    ...stretch({ from: 0, count: 30 }),
    ...withText(
      stretch({ from: 30 * 20 + 300, count: 30 }),
      0,
      "Hi, thanks for joining, can you hear me?"
    ),
    { id: "seg-unstamped", source: "system", speaker: "speaker_0", text: "a line with no time" },
  ];

  assert.equal(detectCallBoundaries(segments).refused, "unassigned-segments");
  const candidates = candidatesFor(segments);

  assert.deepEqual(positionsOf(candidates), [30]);
  assert.ok(candidates[0].reasons.includes("long-gap"));
  assert.ok(candidates[0].reasons.includes("opening-cue"));
});

test("candidates close together merge into one, keeping the longest gap and every reason", async () => {
  const { candidatesFor } = await load();
  const segments = [
    ...withText(stretch({ from: 0, count: 30 }), 29, "Alright, have to run, bye."),
    ...stretch({ from: 29 * 20 + 40, count: 3 }),
    ...stretch({ from: 29 * 20 + 40 + 2 * 20 + 500, count: 30, speaker: "speaker_1" }),
  ];

  const candidates = candidatesFor(segments);

  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].position, 33);
  assert.ok(candidates[0].gapSeconds >= 500);
  assert.ok(candidates[0].reasons.includes("long-gap"));
  assert.ok(candidates[0].reasons.includes("farewell-cue"));
});

test("a candidate that would leave a tiny part is dropped", async () => {
  const { candidatesFor } = await load();
  const segments = [
    ...stretch({ from: 0, count: 30 }),
    ...stretch({ from: 30 * 20 + 200, count: 2, step: 5 }),
  ];

  assert.deepEqual(candidatesFor(segments), []);
});

test("candidates are capped at forty, never dropping a detector cut or a gap of ten minutes", async () => {
  const { candidatesFor, MAX_CANDIDATES } = await load();
  const segments = [];
  let at = 0;
  for (let block = 0; block < 60; block += 1) {
    const gap = block === 0 ? 0 : block === 59 ? 900 : 130 + block;
    at += gap;
    segments.push(...stretch({ from: at, count: 16 }));
    at += 15 * 20;
  }

  const candidates = candidatesFor(segments);

  assert.equal(MAX_CANDIDATES, 40);
  assert.equal(candidates.length, 40);
  const last = candidates[candidates.length - 1];
  assert.equal(last.position, 59 * 16);
  assert.ok(last.gapSeconds >= 600);
});

test("a gap of ten minutes survives the cap even when every other place scores higher", async () => {
  const { candidatesFor } = await load();
  const segments = [];
  let at = 0;
  for (let block = 0; block < 45; block += 1) {
    segments.push(...stretch({ from: at, count: 25, speaker: `speaker_${block % 2}` }));
    at += 24 * 20 + 25;
  }
  const lastSpeaker = `speaker_${44 % 2}`;
  segments.push(...stretch({ from: at - 25 + 900, count: 25, speaker: lastSpeaker }));

  const candidates = candidatesFor(segments);

  assert.equal(candidates.length, 40);
  const gap = candidates.find((c) => c.position === 45 * 25);
  assert.ok(gap, "the ten-minute gap was dropped by the cap");
  assert.equal(gap.score, 1);
  assert.ok(candidates.filter((c) => c !== gap).every((c) => c.score >= 2));
});

test("the cap keeps every detector cut even when many stronger lines compete", async () => {
  const { candidatesFor } = await load();
  const { detectedCuts } = await loadCuts();
  const segments = segmentsFromShape(shapeOf(155));

  const candidates = candidatesFor(segments);
  const detected = detectedCuts(segments);

  assert.ok(candidates.length <= 40);
  for (const cut of detected) {
    assert.ok(
      candidates.some((c) => c.lineIndex === cut.lineIndex && c.detected),
      `detector cut ${cut.lineIndex} dropped`
    );
  }
});

test("candidates come out in time order with no duplicates", async () => {
  const { candidatesFor } = await load();
  for (const id of [14, 62, 74, 89, 105, 152, 155, 156, 157, 190]) {
    const candidates = candidatesFor(segmentsFromShape(shapeOf(id)));
    const positions = positionsOf(candidates);
    assert.deepEqual(
      positions,
      [...new Set(positions)].sort((a, b) => a - b),
      `note ${id}`
    );
  }
});

const shuffled = (segments) => {
  const out = [...segments];
  for (let i = 0; i < out.length; i += 1) {
    const j = (i * 13 + 5) % out.length;
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

test("a transcript stored out of order gives the same candidates as its sorted copy", async () => {
  const { candidatesFor } = await load();
  for (const id of [14, 157, 190]) {
    const sorted = segmentsFromShape(shapeOf(id)).map((segment, i) => ({
      ...segment,
      timestamp: segment.timestamp + i * 1e-6,
      text: i % 97 === 50 ? "Okay, that is all I had, bye." : segment.text,
    }));
    const stored = shuffled(sorted);

    const fromSorted = candidatesFor(sorted);
    const fromStored = candidatesFor(stored);

    assert.deepEqual(positionsOf(fromStored), positionsOf(fromSorted), `note ${id}`);
    for (let i = 0; i < fromStored.length; i += 1) {
      assert.equal(stored[fromStored[i].lineIndex].id, sorted[fromSorted[i].lineIndex].id);
    }
  }
});

test("the control line sits at least twenty lines from every candidate and both ends", async () => {
  const { candidatesFor, controlPositionFor, CONTROL_DISTANCE } = await load();
  for (const id of [14, 62, 152, 157, 190]) {
    const segments = segmentsFromShape(shapeOf(id));
    const candidates = candidatesFor(segments);
    const control = controlPositionFor(segments, candidates);
    if (control === null) continue;
    assert.equal(CONTROL_DISTANCE, 20);
    assert.ok(control.position >= 20 && control.position <= segments.length - 20, `note ${id}`);
    for (const candidate of candidates) {
      assert.ok(Math.abs(candidate.position - control.position) >= 20, `note ${id}`);
    }
  }
});

test("the control prefers the shortest pause, nearest the middle", async () => {
  const { controlPositionFor } = await load();
  const segments = stretch({ from: 0, count: 100 }).map((segment, i) =>
    i === 70 ? { ...segment, timestamp: segment.timestamp - 19 } : segment
  );

  const control = controlPositionFor(segments, []);

  assert.equal(control.position, 70);
  assert.equal(segments[control.lineIndex].id, segments[70].id);
});

test("there is no control when no line is far enough from every candidate", async () => {
  const { controlPositionFor } = await load();
  const segments = stretch({ from: 0, count: 60 });

  assert.equal(controlPositionFor(segments, [{ position: 30 }]), null);
  assert.equal(controlPositionFor(stretch({ from: 0, count: 30 }), []), null);
});

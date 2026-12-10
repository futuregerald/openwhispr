const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../src/helpers/callBoundaryScore.js");

const segment = (speakerName, text, timestamp) => ({
  id: `seg-${timestamp}`,
  source: "system",
  speakerName,
  text,
  timestamp,
});

// Note 95's real measured text either side of its 105.4s gap at seq 1695.
const NOTE_95_BEFORE = [
  segment("Jorge", "I have to drop out, I'm going to have lunch", 8300),
  segment("Regina", "Thank you. Good one.", 8340),
];

const NOTE_95_AFTER = [
  segment("Fabian", "You already three minutes late.", 8446),
  segment("Fabian", "that's perfectly fine. That's on time.", 8452),
  segment("Molly", "Fill me in what's happening with life.", 8460),
];

test("note 95's real 105s boundary splits, scoring every language signal", async () => {
  const { scoreCallBoundary } = await load();

  const result = scoreCallBoundary({
    before: NOTE_95_BEFORE,
    after: NOTE_95_AFTER,
    gapSeconds: 105.4,
  });

  assert.equal(result.boundary, true);
  assert.equal(result.score, 6);
  assert.deepEqual(result.reasons, ["farewell-cue", "opening-cue", "speaker-turnover"]);
});

test("the same windows at a 31s gap still split: the language carries it, not the silence", async () => {
  const { scoreCallBoundary } = await load();

  const result = scoreCallBoundary({
    before: NOTE_95_BEFORE,
    after: NOTE_95_AFTER,
    gapSeconds: 31,
  });

  assert.equal(result.boundary, true);
  assert.equal(result.score, 6);
});

test("a 200s silence with the same speakers and no cues is not a boundary", async () => {
  const { scoreCallBoundary } = await load();

  const result = scoreCallBoundary({
    before: [
      segment("Jorge", "so the migration runs nightly", 100),
      segment("Regina", "and we watch the queue depth", 140),
    ],
    after: [
      segment("Jorge", "the queue depth was flat all week", 345),
      segment("Regina", "we should still alert on it", 380),
    ],
    gapSeconds: 200,
  });

  assert.equal(result.boundary, false);
  assert.equal(result.score, 1);
  assert.deepEqual(result.reasons, ["long-gap"]);
});

test("a farewell cue alone does not split", async () => {
  const { scoreCallBoundary } = await load();

  const result = scoreCallBoundary({
    before: [segment("Jorge", "ok I have to run", 100), segment("Regina", "sure", 110)],
    after: [segment("Jorge", "back to the queue depth then", 150), segment("Regina", "right", 160)],
    gapSeconds: 40,
  });

  assert.equal(result.boundary, false);
  assert.equal(result.score, 2);
  assert.deepEqual(result.reasons, ["farewell-cue"]);
});

test("farewell plus opening splits even with no speaker turnover and a short gap", async () => {
  const { scoreCallBoundary } = await load();

  const result = scoreCallBoundary({
    before: [segment("Jorge", "that's all I had", 100), segment("Regina", "great", 110)],
    after: [segment("Jorge", "can you hear me?", 150), segment("Regina", "yes", 160)],
    gapSeconds: 45,
  });

  assert.equal(result.boundary, true);
  assert.equal(result.score, 4);
  assert.deepEqual(result.reasons, ["farewell-cue", "opening-cue"]);
});

test("speaker turnover plus an opening cue splits with no farewell", async () => {
  const { scoreCallBoundary } = await load();

  const result = scoreCallBoundary({
    before: [segment("Jorge", "the queue depth was flat", 100), segment("Regina", "agreed", 110)],
    after: [segment("Fabian", "thanks for joining", 150), segment("Molly", "no problem", 160)],
    gapSeconds: 45,
  });

  assert.equal(result.boundary, true);
  assert.equal(result.score, 4);
  assert.deepEqual(result.reasons, ["opening-cue", "speaker-turnover"]);
});

test("an empty before window never throws and never splits", async () => {
  const { scoreCallBoundary } = await load();

  const result = scoreCallBoundary({
    before: [],
    after: NOTE_95_AFTER,
    gapSeconds: 300,
  });

  // An empty side carries no language to judge, so the surviving signals must not
  // be allowed to reach the threshold on their own: here they otherwise would (3).
  assert.equal(result.boundary, false);
  assert.equal(result.score, 3);
  assert.deepEqual(result.reasons, ["opening-cue", "long-gap"]);
});

test("an empty after window never throws and never splits", async () => {
  const { scoreCallBoundary } = await load();

  const result = scoreCallBoundary({
    before: NOTE_95_BEFORE,
    after: [],
    gapSeconds: 300,
  });

  assert.equal(result.boundary, false);
  assert.equal(result.score, 3);
  assert.deepEqual(result.reasons, ["farewell-cue", "long-gap"]);
});

test("a farewell in the middle of the before window, not its last 3 segments, does not split", async () => {
  const { scoreCallBoundary } = await load();

  const before = [
    segment("Jorge", "first a quick recap", 10),
    segment("Regina", "ok I have to drop in a minute but go on", 20),
    segment("Jorge", "the migration runs nightly", 30),
    segment("Regina", "and we watch the queue depth", 40),
    segment("Jorge", "which was flat all week", 50),
    segment("Regina", "so we leave the alert as it is", 60),
  ];

  const result = scoreCallBoundary({
    before,
    after: [
      segment("Jorge", "one more thing about the alert", 110),
      segment("Regina", "go ahead", 120),
    ],
    gapSeconds: 45,
  });

  assert.equal(result.boundary, false);
  assert.equal(result.score, 0);
  assert.deepEqual(result.reasons, []);
});

test("punctuation and case do not hide a cue: Bye! and BYE. both match", async () => {
  const { scoreCallBoundary } = await load();

  for (const farewell of ["Bye!", "BYE."]) {
    const result = scoreCallBoundary({
      before: [segment("Jorge", farewell, 100)],
      after: [segment("Jorge", "back to the queue depth", 150)],
      gapSeconds: 45,
    });

    assert.deepEqual(result.reasons, ["farewell-cue"], farewell);
  }
});

test("an apostrophe cue still matches once punctuation is stripped from both sides", async () => {
  const { scoreCallBoundary } = await load();

  const result = scoreCallBoundary({
    before: [segment("Jorge", "I'll let you go", 100)],
    after: [segment("Jorge", "back to the queue depth", 150)],
    gapSeconds: 45,
  });

  assert.deepEqual(result.reasons, ["farewell-cue"]);
});

test("missing text and speaker names are tolerated", async () => {
  const { scoreCallBoundary } = await load();

  const result = scoreCallBoundary({
    before: [{ text: null, speakerName: null, timestamp: 100 }, { timestamp: 110 }],
    after: [{ text: undefined, speakerName: "   ", timestamp: 150 }],
    gapSeconds: 45,
  });

  assert.equal(result.boundary, false);
  assert.deepEqual(result.reasons, []);
});

test("the 120s window is exported as a named constant for the caller to slice by", async () => {
  const { BOUNDARY_WINDOW_SECONDS } = await load();

  assert.equal(BOUNDARY_WINDOW_SECONDS, 120);
});

// Cue matching used to be a bare substring test, so a cue could be found inside
// an unrelated word boundary-free span of ordinary speech. Each of these fired a
// cue in the real code before the match was anchored to phrase boundaries.
test("ordinary mid-call speech does not fire a farewell cue", async () => {
  const { scoreCallBoundary } = await load();

  const innocuous = [
    "We have to drop the column first.",
    "Can you see your screen?",
    "Talk to your manager about it.",
    "Good ones, both of them.",
    "we have to run the migration first",
  ];

  for (const text of innocuous) {
    const result = scoreCallBoundary({
      before: [segment("Jorge", text, 100)],
      after: [segment("Jorge", "back to the queue depth", 150)],
      gapSeconds: 45,
    });
    assert.deepEqual(result.reasons, [], text);
  }
});

test("a closing phrase does not fire the opening cue it happens to contain", async () => {
  const { scoreCallBoundary } = await load();

  // "later on, time to wrap up" normalises to "later on time to wrap up", which
  // contains the opening cue "on time" as a substring but not as a phrase.
  const result = scoreCallBoundary({
    before: [segment("Jorge", "so the queue depth was flat", 100)],
    after: [segment("Jorge", "later on, time to wrap up", 150)],
    gapSeconds: 45,
  });

  assert.deepEqual(result.reasons, []);
});

const byId = (speaker, timestamp, extra = {}) => ({
  id: `seg-${timestamp}`,
  source: "system",
  speaker,
  text: "the migration runs nightly",
  timestamp,
  ...extra,
});

test("speaker turnover reads speaker ids when no segment carries a name", async () => {
  const { scoreCallBoundary } = await load();

  const result = scoreCallBoundary({
    before: [byId("speaker_0", 100), byId("speaker_0", 140)],
    after: [byId("speaker_1", 300), byId("speaker_1", 340)],
    gapSeconds: 200,
  });

  assert.deepEqual(result.reasons, ["speaker-turnover", "long-gap"]);
});

test("the recorder is never a speaker: a window with only the mic has no turnover to report", async () => {
  const { scoreCallBoundary } = await load();

  const byRecorderId = scoreCallBoundary({
    before: [byId("you", 100, { source: "mic" })],
    after: [byId("speaker_0", 300)],
    gapSeconds: 200,
  });
  const byMicSource = scoreCallBoundary({
    before: [byId("speaker_7", 100, { source: "mic" })],
    after: [byId("speaker_0", 300)],
    gapSeconds: 200,
  });

  assert.deepEqual(byRecorderId.reasons, ["long-gap"]);
  assert.deepEqual(byMicSource.reasons, ["long-gap"]);
});

test("a resolved identity beats the raw fields, so one named id is one speaker", async () => {
  const { scoreCallBoundary, speakerIdentityResolver } = await load();
  const everything = [
    byId("speaker_0", 100, { speakerName: "Dana" }),
    byId("speaker_0", 140),
    byId("speaker_0", 300),
  ];
  const identityOf = speakerIdentityResolver(everything);
  const withIdentity = (segment) => ({ ...segment, speakerIdentity: identityOf(segment) });

  const result = scoreCallBoundary({
    before: [withIdentity(everything[0])],
    after: [withIdentity(everything[2])],
    gapSeconds: 200,
  });

  assert.equal(identityOf(everything[1]), "dana");
  assert.deepEqual(result.reasons, ["long-gap"]);
});

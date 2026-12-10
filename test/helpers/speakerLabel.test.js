const test = require("node:test");
const assert = require("node:assert/strict");

const { resolveSpeakerLabel } = require("../../src/helpers/speakerLabel.js");

const YOU = "You";

test("a mapping row wins over a non-placeholder speakerName (the renderer's order)", () => {
  const seg = { speaker: "speaker_2", speakerName: "Jay", speakerIsPlaceholder: false };
  assert.deepEqual(resolveSpeakerLabel(seg, { speaker_2: "Someone Else" }, YOU), {
    label: "Someone Else",
    kind: "name",
  });
});

test("a mapping equal to the localised You (any case, padded) is the recorder", () => {
  const seg = { speaker: "speaker_2" };
  assert.equal(resolveSpeakerLabel(seg, { speaker_2: "  you " }, YOU).kind, "you");
});

test("a real speakerName is a name", () => {
  const seg = { speaker: "speaker_1", speakerName: "Anselm", speakerIsPlaceholder: false };
  assert.deepEqual(resolveSpeakerLabel(seg, {}, YOU), { label: "Anselm", kind: "name" });
});

test("a placeholder-flagged speakerName falls through to the numbered placeholder", () => {
  const seg = { speaker: "speaker_1", speakerName: "Speaker 2", speakerIsPlaceholder: true };
  assert.deepEqual(resolveSpeakerLabel(seg, {}, YOU), { label: "Speaker 2", kind: "placeholder" });
});

test("a speakerName equal to the segment's own id is a placeholder, not a name", () => {
  const seg = { speaker: "speaker_4", speakerName: "speaker_4" };
  assert.deepEqual(resolveSpeakerLabel(seg, {}, YOU), { label: "Speaker 5", kind: "placeholder" });
});

test("a speakerName shaped like speaker_N is a placeholder", () => {
  const seg = { speaker: "speaker_4", speakerName: "speaker_9" };
  assert.equal(resolveSpeakerLabel(seg, {}, YOU).kind, "placeholder");
});

test("a speakerName equal to the localised You is the recorder", () => {
  const seg = { speaker: "you", speakerName: "You" };
  assert.equal(resolveSpeakerLabel(seg, {}, YOU).kind, "you");
  const other = { speaker: "speaker_0", speakerName: " you" };
  assert.equal(resolveSpeakerLabel(other, {}, YOU).kind, "you");
});

test("the mic speaker is the recorder and never labelled Recorder", () => {
  const out = resolveSpeakerLabel({ speaker: "you" }, {}, YOU);
  assert.deepEqual(out, { label: "You", kind: "you" });
  assert.notEqual(resolveSpeakerLabel({ source: "mic" }, {}, YOU).label, "Recorder");
});

test("a numbered id becomes a one-indexed placeholder", () => {
  assert.deepEqual(resolveSpeakerLabel({ speaker: "speaker_0" }, {}, YOU), {
    label: "Speaker 1",
    kind: "placeholder",
  });
});

test("source decides when there is no speaker id", () => {
  assert.deepEqual(resolveSpeakerLabel({ source: "mic" }, {}, YOU), { label: "You", kind: "you" });
  assert.equal(resolveSpeakerLabel({ source: "system" }, {}, YOU).kind, "others");
  assert.deepEqual(resolveSpeakerLabel({}, {}, YOU), { label: "Unknown Speaker", kind: "unknown" });
});

test("a missing mappings object is tolerated", () => {
  assert.equal(resolveSpeakerLabel({ speaker: "speaker_1" }, undefined, YOU).label, "Speaker 2");
});

test("a speakerName equal to a non-numbered segment id is still not a person's name", () => {
  const seg = { speaker: "cluster-a", speakerName: "cluster-a", source: "system" };
  assert.equal(resolveSpeakerLabel(seg, {}, YOU).kind, "others");
});

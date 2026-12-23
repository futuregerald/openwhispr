const test = require("node:test");
const assert = require("node:assert/strict");
const { setupIpc, seedMeeting, flushImmediates } = require("../support/combineHarness.js");
const {
  parseTranscriptSegments,
  serializeTranscriptSegments,
  lockTranscriptSpeaker,
  applyTranscriptSpeakerPatch,
} = require("../../src/helpers/transcriptSpeakerState.js");
const { foldSpeakersInto } = require("../../src/helpers/speakerFold.js");

const T0 = Date.UTC(2026, 10, 11, 9, 30, 0);

async function storedCombined(ctx) {
  const a = seedMeeting(ctx.databaseManager, {
    originMs: T0,
    segments: [
      { text: "Mulch the beds", source: "system", speaker: "speaker_0", timestamp: 0, rangeEnd: 3 },
      {
        text: "Order the bark",
        source: "system",
        speaker: "speaker_1",
        timestamp: 5,
        suggestedName: "Ivo",
        suggestedProfileId: 4,
      },
    ],
  });
  const b = seedMeeting(ctx.databaseManager, {
    originMs: T0 + 600_000,
    segments: [{ text: "Bark arrived", source: "system", speaker: "speaker_0", timestamp: 0 }],
  });
  const result = await ctx.invoke("combine-notes", {
    sourceIds: [a, b],
    title: { kind: "generate" },
  });
  await flushImmediates();
  return ctx.databaseManager.getNote(result.combinedNoteId);
}

const everyLineKeepsItsSource = (serialized) => {
  for (const line of JSON.parse(serialized)) {
    assert.equal(Number.isInteger(line.sourceNoteId), true, JSON.stringify(line));
    assert.equal(typeof line.sourceTimestamp, "number", JSON.stringify(line));
  }
};

// The four edits NoteEditor persists through persistDisplaySegments: rename
// (handleMapSpeaker), merge (handleMergeSpeakers), bulk assign and dismiss.
test("rename, merge, bulk-assign and dismiss keep sourceNoteId and sourceTimestamp on every line", async () => {
  const ctx = setupIpc();
  const note = await storedCombined(ctx);
  const segments = parseTranscriptSegments(note.transcript);

  const renamed = segments.map((s) =>
    s.speaker === "speaker_0"
      ? lockTranscriptSpeaker(s, {
          speakerName: "Ivo",
          speaker: "speaker_0",
          speakerIsPlaceholder: false,
        })
      : s
  );
  const merged = foldSpeakersInto(segments, "speaker_0", ["speaker_1"], "Ivo");
  const bulk = segments.map((s, i) =>
    i === 1 ? lockTranscriptSpeaker(s, { speakerName: "Ivo", speakerIsPlaceholder: false }) : s
  );
  const dismissed = segments.map((s) =>
    applyTranscriptSpeakerPatch(s, { suggestedName: undefined, suggestedProfileId: undefined })
  );

  for (const next of [renamed, merged, bulk, dismissed]) {
    const serialized = serializeTranscriptSegments(next);
    everyLineKeepsItsSource(serialized);
    const result = await ctx.invoke("db-update-note", note.id, { transcript: serialized });
    assert.equal(result.success, true);
    everyLineKeepsItsSource(ctx.databaseManager.getNote(note.id).transcript);
  }
  const first = JSON.parse(serializeTranscriptSegments(segments))[0];
  assert.equal(first.rangeEnd, 3);
  assert.equal(first.sourceRangeEnd, 3);
});

test("a transcript without the new fields serializes exactly as before", () => {
  const raw = JSON.stringify([
    {
      text: "plain",
      source: "mic",
      timestamp: 1,
      speaker: "you",
      speakerStatus: "locked",
      speakerLocked: true,
      speakerLockSource: "user",
    },
  ]);
  const roundTrip = serializeTranscriptSegments(parseTranscriptSegments(raw));
  assert.equal(roundTrip, raw);
  assert.equal(roundTrip.includes("sourceNoteId"), false);
});

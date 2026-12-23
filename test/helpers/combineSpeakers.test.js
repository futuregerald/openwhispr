const test = require("node:test");
const assert = require("node:assert/strict");
const { setupIpc, seedMeeting, addProfile } = require("../support/combineHarness.js");
const { resolveSpeakerLabel } = require("../../src/helpers/speakerLabel.js");

const T0 = Date.UTC(2026, 10, 3, 14, 0, 0);
const say = (speaker, timestamp, extra = {}) => ({
  text: `${speaker} says something about compost at ${timestamp}`,
  source: "system",
  speaker,
  timestamp,
  ...extra,
});

function seedCall(ctx, { offsetMin, speakers, mappings = [], embeddings = [], extra = {}, title }) {
  return seedMeeting(ctx.databaseManager, {
    title: title ?? `Call at +${offsetMin}`,
    originMs: T0 + offsetMin * 60_000,
    segments: speakers.map((speaker, i) => say(speaker, i * 10)),
    mappings,
    embeddings,
    extra,
  });
}

// A split family: the parent points at itself, the child at the parent.
function seedFamily(ctx, { parent, child }) {
  const p = seedCall(ctx, parent);
  ctx.databaseManager.updateNote(p, { split_parent_note_id: p });
  const c = seedCall(ctx, { ...child, extra: { split_parent_note_id: p, slice_start_s: 0 } });
  return [p, c];
}

async function combined(ctx, ids) {
  const result = await ctx.invoke("combine-notes", { sourceIds: ids, title: { kind: "generate" } });
  assert.equal(result.success, true, JSON.stringify(result));
  const note = ctx.databaseManager.getNote(result.combinedNoteId);
  const segments = JSON.parse(note.transcript);
  const mappings = Object.fromEntries(
    ctx.databaseManager.getSpeakerMappings(note.id).map((m) => [m.speaker_id, m])
  );
  const idOf = (sourceNoteId, rawSpeaker) =>
    segments.find(
      (seg) => seg.sourceNoteId === sourceNoteId && seg.text.startsWith(`${rawSpeaker} says`)
    ).speaker;
  return { note, segments, mappings, idOf };
}

test("the same voice profile in two unrelated calls becomes one speaker", async () => {
  const ctx = setupIpc();
  const profile = addProfile(ctx.databaseManager, "Mira");
  const a = seedCall(ctx, {
    offsetMin: 0,
    speakers: ["speaker_0", "speaker_1"],
    mappings: [{ speakerId: "speaker_1", profileId: profile, name: "Mira", origin: "auto" }],
  });
  const b = seedCall(ctx, {
    offsetMin: 30,
    speakers: ["speaker_0", "speaker_3"],
    mappings: [{ speakerId: "speaker_3", profileId: profile, name: "Mira", origin: "manual" }],
  });

  const { idOf, mappings } = await combined(ctx, [a, b]);
  assert.equal(idOf(a, "speaker_1"), idOf(b, "speaker_3"));
  assert.notEqual(idOf(a, "speaker_0"), idOf(b, "speaker_0"), "unrelated unmapped ids stay apart");
  const merged = mappings[idOf(a, "speaker_1")];
  assert.equal(merged.profile_id, profile);
  assert.equal(merged.origin, "manual", "a manual mapping wins over an auto one");
});

test("one split family keeps one speaker space even after its audio was deleted", async () => {
  const ctx = setupIpc();
  const [p, c] = seedFamily(ctx, {
    parent: { offsetMin: 0, speakers: ["speaker_0", "speaker_1"] },
    child: { offsetMin: 20, speakers: ["speaker_1", "speaker_0"] },
  });
  assert.equal(ctx.databaseManager.getNote(p).system_audio_path, null);

  const { idOf } = await combined(ctx, [p, c]);
  assert.equal(idOf(p, "speaker_0"), idOf(c, "speaker_0"));
  assert.equal(idOf(p, "speaker_1"), idOf(c, "speaker_1"));
});

test("a family member named in one part and unnamed in the other is still one person", async () => {
  const ctx = setupIpc();
  const [p, c] = seedFamily(ctx, {
    parent: {
      offsetMin: 0,
      speakers: ["speaker_1"],
      mappings: [{ speakerId: "speaker_1", name: "Odo" }],
    },
    child: { offsetMin: 20, speakers: ["speaker_1"] },
  });

  const { idOf, mappings } = await combined(ctx, [p, c]);
  assert.equal(idOf(p, "speaker_1"), idOf(c, "speaker_1"));
  assert.equal(mappings[idOf(c, "speaker_1")].display_name, "Odo");
});

test("family members mapped to different names stay separate", async () => {
  const ctx = setupIpc();
  const [p, c] = seedFamily(ctx, {
    parent: {
      offsetMin: 0,
      speakers: ["speaker_1"],
      mappings: [{ speakerId: "speaker_1", name: "Odo" }],
    },
    child: {
      offsetMin: 20,
      speakers: ["speaker_1"],
      mappings: [{ speakerId: "speaker_1", name: "Tamsin" }],
    },
  });

  const { idOf } = await combined(ctx, [p, c]);
  assert.notEqual(idOf(p, "speaker_1"), idOf(c, "speaker_1"));
});

test("a name-only mapping never merges across families; a repeated name is suffixed", async () => {
  const ctx = setupIpc();
  const a = seedCall(ctx, {
    offsetMin: 0,
    speakers: ["speaker_0"],
    mappings: [{ speakerId: "speaker_0", name: "Alex" }],
  });
  const b = seedCall(ctx, {
    offsetMin: 30,
    speakers: ["speaker_0"],
    mappings: [{ speakerId: "speaker_0", name: "Alex" }],
  });

  const { idOf, mappings } = await combined(ctx, [a, b]);
  assert.notEqual(idOf(a, "speaker_0"), idOf(b, "speaker_0"));
  assert.equal(mappings[idOf(a, "speaker_0")].display_name, "Alex");
  assert.equal(mappings[idOf(b, "speaker_0")].display_name, "Alex (2)");
});

test("every id is speaker_N or you, numbered by first appearance, and none renders as Others", async () => {
  const ctx = setupIpc();
  const a = seedCall(ctx, { offsetMin: 0, speakers: ["speaker_4", "you", "speaker_2"] });
  const b = seedMeeting(ctx.databaseManager, {
    originMs: T0 + 30 * 60_000,
    segments: [say("speaker_7", 0), { text: "mic line", source: "mic", timestamp: 5 }],
  });

  const { segments, mappings } = await combined(ctx, [a, b]);
  const ids = segments.map((seg) => seg.speaker).filter(Boolean);
  for (const id of ids) assert.match(id, /^(speaker_\d+|you)$/);
  assert.deepEqual(
    segments.filter((seg) => seg.speaker && seg.speaker !== "you").map((seg) => seg.speaker),
    ["speaker_0", "speaker_1", "speaker_2"]
  );
  const micLine = segments.find((seg) => seg.text === "mic line");
  assert.equal(micLine.speaker, undefined);
  assert.equal(segments.find((seg) => seg.speaker === "you").sourceNoteId, a);
  const names = Object.fromEntries(Object.entries(mappings).map(([k, m]) => [k, m.display_name]));
  for (const seg of segments) {
    const { kind } = resolveSpeakerLabel(seg, names, "You");
    assert.ok(!["others", "unknown"].includes(kind), `${seg.speaker} rendered as ${kind}`);
  }
});

test("collapsed embeddings keep the one with the most speech", async () => {
  const ctx = setupIpc();
  const profile = addProfile(ctx.databaseManager, "Mira");
  const a = seedCall(ctx, {
    offsetMin: 0,
    speakers: ["speaker_0"],
    mappings: [{ speakerId: "speaker_0", profileId: profile, name: "Mira" }],
    embeddings: [{ speakerId: "speaker_0", vector: [1, 0, 0], speechS: 12 }],
  });
  const b = seedCall(ctx, {
    offsetMin: 30,
    speakers: ["speaker_5"],
    mappings: [{ speakerId: "speaker_5", profileId: profile, name: "Mira" }],
    embeddings: [{ speakerId: "speaker_5", vector: [0, 1, 0], speechS: 40 }],
  });

  const { note, idOf } = await combined(ctx, [a, b]);
  const rows = ctx.databaseManager.db
    .prepare("SELECT speaker_id, speech_s FROM note_speaker_embeddings WHERE note_id = ?")
    .all(note.id);
  assert.deepEqual(rows, [{ speaker_id: idOf(a, "speaker_0"), speech_s: 40 }]);
});

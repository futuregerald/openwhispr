const test = require("node:test");
const assert = require("node:assert/strict");
const {
  setupIpc,
  seedMeeting,
  addProfile,
  snapshotNote,
  flushImmediates,
} = require("../support/combineHarness.js");
const { JobStore } = require("../../src/helpers/jobStore.js");

const T0 = Date.UTC(2026, 10, 4, 15, 0, 0);
const say = (speaker, timestamp) => ({
  text: `${speaker} talks about the orchard at ${timestamp}`,
  source: "system",
  speaker,
  timestamp,
});

function seedTwoCalls(ctx) {
  const profile = addProfile(ctx.databaseManager, "Mira");
  const a = seedMeeting(ctx.databaseManager, {
    title: "Orchard plan",
    originMs: T0,
    content: "typed by hand",
    segments: [say("speaker_0", 0), say("speaker_1", 12), say("speaker_0", 30)],
    mappings: [{ speakerId: "speaker_1", profileId: profile, name: "Mira", origin: "auto" }],
    embeddings: [
      { speakerId: "speaker_0", vector: [0, 1, 0], speechS: 9 },
      { speakerId: "speaker_1", vector: [1, 0, 0], speechS: 14 },
    ],
    extra: { enhanced_content: "## Notes\n- Mira will prune", enhanced_speaker_names: null },
  });
  const b = seedMeeting(ctx.databaseManager, {
    title: "Orchard plan (continued)",
    originMs: T0 + 1_200_000,
    createdAt: "2026-11-04 15:20:00",
    segments: [say("speaker_2", 0), say("speaker_3", 8)],
    mappings: [{ speakerId: "speaker_3", profileId: profile, name: "Mira", origin: "manual" }],
    embeddings: [{ speakerId: "speaker_2", vector: [0, 0, 1], speechS: 5 }],
  });
  return { profile, a, b };
}

test("Separate again restores every source row and its speaker rows byte for byte", async () => {
  const ctx = setupIpc();
  const { profile, a, b } = seedTwoCalls(ctx);
  const store = new JobStore(ctx.databaseManager.db);
  const failed = store.insert(`post-call-${a}`, "post-call-pipeline", { noteId: a });
  store.markFailed(failed.id, new Error("model missing"));
  const before = [a, b].map((id) => snapshotNote(ctx.databaseManager, id));

  const combined = await ctx.invoke("combine-notes", {
    sourceIds: [a, b],
    title: { kind: "generate" },
  });
  assert.equal(combined.success, true);
  const combinedId = combined.combinedNoteId;
  ctx.databaseManager.createAgentConversation("Chat about the orchard", combinedId);

  // Everything that runs at startup or in the background, aimed at the hidden rows.
  assert.equal(
    store.recoverInterrupted().some((row) => row.payload.includes(`"noteId":${a}`)),
    false
  );
  await ctx.handlers.postCallPipelineManager.run(a, { fromStep: "notes" });
  await ctx.handlers.postCallPipelineManager.runSingleStep(a, "notes", { allowOverwrite: true });
  await ctx.handlers.postCallPipelineManager.runSingleStep(b, "title", {});
  ctx.handlers.noteSpeakerNameSync.runStartupPass();
  assert.equal(ctx.handlers.noteSpeakerNameSync.sync(a).status, "missing");
  ctx.handlers.backfillTranscriptOrigin(b, T0 - 5000);
  ctx.handlers.repairNoteAttribution(a);
  const profileRow = ctx.databaseManager.db
    .prepare("SELECT * FROM speaker_profiles WHERE id = ?")
    .get(profile);
  ctx.handlers._retroactiveMapping(profileRow);
  await flushImmediates();
  await flushImmediates();
  const renamed = ctx.databaseManager.renameSpeakerProfileEverywhere(profile, "Mira Q");
  assert.deepEqual(renamed.noteIds, [combinedId]);
  ctx.databaseManager.reconcileCombineMembers();
  ctx.databaseManager.reconcileTranscriptSegments(100);
  assert.deepEqual(ctx.databaseManager.listNotesMissingTranscriptOrigin(), []);
  assert.equal(
    ctx.databaseManager.listNoteTranscripts().some((row) => row.id === a || row.id === b),
    false
  );

  const separated = await ctx.invoke("separate-combined-note", combinedId);
  await flushImmediates();

  assert.equal(separated.success, true, JSON.stringify(separated));
  assert.deepEqual(separated.restoredNoteIds.sort(), [a, b].sort());
  const after = [a, b].map((id) => snapshotNote(ctx.databaseManager, id));
  assert.deepEqual(after, before);

  const db = ctx.databaseManager.db;
  assert.equal(ctx.databaseManager.getNote(combinedId), null);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS c FROM speaker_mappings WHERE note_id = ?").get(combinedId).c,
    0
  );
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM note_combine_members").get().c, 0);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS c FROM agent_conversations WHERE note_id = ?").get(combinedId).c,
    0
  );
  const segments = db.prepare("SELECT COUNT(*) AS c FROM transcript_segments WHERE note_id = ?");
  assert.equal(segments.get(a).c, 3, "the restored note is searchable again");
  assert.ok(
    ctx.broadcasts.some((b2) => b2.channel === "note-deleted" && b2.payload.id === combinedId)
  );
  assert.deepEqual(ctx.mirrorDeletes.includes(combinedId), true);
  assert.ok(ctx.vectorUpserts.includes(a) && ctx.vectorUpserts.includes(b));
});

test("Separate again refuses a note that was never combined", async () => {
  const ctx = setupIpc();
  const plain = seedMeeting(ctx.databaseManager, {});
  const result = await ctx.invoke("separate-combined-note", plain);
  assert.deepEqual(result, { success: false, reason: "not-combined" });
});

test("combining hides the sources from the list and announces them as removed", async () => {
  const ctx = setupIpc();
  const { a, b } = seedTwoCalls(ctx);
  const combined = await ctx.invoke("combine-notes", {
    sourceIds: [a, b],
    title: { kind: "generate" },
  });
  await flushImmediates();

  const listed = ctx.databaseManager.getNotes(null, 100).map((note) => note.id);
  assert.deepEqual(listed, [combined.combinedNoteId]);
  for (const id of [a, b]) {
    assert.ok(ctx.broadcasts.some((x) => x.channel === "note-deleted" && x.payload.id === id));
    assert.ok(ctx.vectorDeletes.includes(id));
    assert.ok(ctx.mirrorDeletes.includes(id));
  }
  assert.ok(
    ctx.broadcasts.some(
      (x) => x.channel === "note-added" && x.payload.id === combined.combinedNoteId
    )
  );
});

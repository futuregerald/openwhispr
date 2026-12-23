const test = require("node:test");
const assert = require("node:assert/strict");
const { setupIpc, seedMeeting, lines, flushImmediates } = require("../support/combineHarness.js");
const { splitNoteAtLine } = require("../../src/helpers/noteCallSplit.js");

const T0 = Date.UTC(2026, 10, 5, 8, 0, 0);
const loadSafety = () => import("../../src/helpers/splitSafety.js");

async function combinedPair(ctx) {
  const a = seedMeeting(ctx.databaseManager, {
    title: "Seed swap",
    originMs: T0,
    segments: lines(6, { step: 30 }),
  });
  const b = seedMeeting(ctx.databaseManager, {
    title: "Seed swap again",
    originMs: T0 + 1_800_000,
    createdAt: "2026-11-05 08:30:00",
    segments: lines(6, { step: 30, speaker: "speaker_1", label: "Later" }),
  });
  const result = await ctx.invoke("combine-notes", {
    sourceIds: [a, b],
    title: { kind: "generate" },
  });
  assert.equal(result.success, true);
  return { a, b, combinedId: result.combinedNoteId };
}

async function splitCombined(ctx, combinedId) {
  const note = ctx.databaseManager.getNote(combinedId);
  const segments = JSON.parse(note.transcript);
  const result = await splitNoteAtLine({
    databaseManager: ctx.databaseManager,
    noteId: combinedId,
    lineIndex: 6,
    firstTitle: "First part",
    secondTitle: "Second part",
    expectedText: segments[6].text,
    onNoteCreated: () => {},
    onNoteChanged: () => {},
  });
  assert.equal(result.success, true, JSON.stringify(result));
  return result.childNoteIds[0];
}

test("a combined note passes the split safety check", async () => {
  const ctx = setupIpc();
  const { combinedId } = await combinedPair(ctx);
  const { splitSafetyOf } = await loadSafety();
  assert.deepEqual(splitSafetyOf(ctx.databaseManager.getNote(combinedId)), { ok: true });
});

test("after a split, Separate again refuses and the parts carry the call lines", async () => {
  const ctx = setupIpc();
  const { a, combinedId } = await combinedPair(ctx);
  const child = await splitCombined(ctx, combinedId);

  const refused = await ctx.invoke("separate-combined-note", combinedId);
  assert.deepEqual(refused, { success: false, reason: "split" });
  const childNote = ctx.databaseManager.getNote(child);
  assert.equal(childNote.transcript_origin_source, "combined");
  assert.equal(childNote.system_audio_path, null);
  assert.ok(JSON.parse(childNote.transcript).every((seg) => Number.isInteger(seg.sourceNoteId)));
  assert.equal(ctx.databaseManager.getNote(a).combined_into_note_id, combinedId);
});

test("deleting a split combined note offers keep or delete, and keep re-points to the survivor", async () => {
  const ctx = setupIpc();
  const { a, b, combinedId } = await combinedPair(ctx);
  const child = await splitCombined(ctx, combinedId);

  const info = await ctx.invoke("get-combined-sources", combinedId);
  assert.deepEqual(info.deleteOptions.options, ["keep", "delete"]);
  assert.equal(info.canSeparate, false);
  assert.equal(info.separateBlocked, "split");

  const result = await ctx.invoke("db-delete-note", combinedId, { originals: "keep" });
  await flushImmediates();
  assert.equal(result.success, true);
  assert.equal(ctx.databaseManager.getNote(a).combined_into_note_id, child);
  assert.equal(ctx.databaseManager.getNote(b).combined_into_note_id, child);
  const members = ctx.databaseManager.db
    .prepare("SELECT DISTINCT combined_note_id AS id FROM note_combine_members")
    .all();
  assert.deepEqual(members, [{ id: child }]);

  const last = await ctx.invoke("get-combined-sources", child);
  assert.deepEqual(last.deleteOptions.options, ["restore", "delete"]);
  const restored = await ctx.invoke("db-delete-note", child, { originals: "restore" });
  await flushImmediates();
  assert.deepEqual(restored.restoredNoteIds.sort(), [a, b].sort());
  assert.equal(ctx.databaseManager.getNote(a).combined_into_note_id, null);
  assert.ok(ctx.broadcasts.some((x) => x.channel === "note-added" && x.payload.id === a));
});

test("keep only re-points to a visible survivor; with none left it restores", async () => {
  const ctx = setupIpc();
  const { a, combinedId } = await combinedPair(ctx);
  const child = await splitCombined(ctx, combinedId);
  ctx.databaseManager.updateNote(child, { deleted_at: "2026-11-05 09:00:00" });

  const options = await ctx.invoke("get-combined-sources", combinedId);
  assert.deepEqual(options.deleteOptions.options, ["restore", "delete"]);
  const result = await ctx.invoke("db-delete-note", combinedId, { originals: "keep" });
  assert.equal(result.success, true);
  assert.equal(ctx.databaseManager.getNote(a).combined_into_note_id, null);
});

test("an unsplit combined note offers restore or delete; delete removes the originals too", async () => {
  const ctx = setupIpc();
  const { a, b, combinedId } = await combinedPair(ctx);
  const info = await ctx.invoke("get-combined-sources", combinedId);
  assert.deepEqual(info.deleteOptions.options, ["restore", "delete"]);
  assert.equal(info.canSeparate, true);
  assert.deepEqual(
    info.sources.map((source) => [source.id, source.ordinal, source.title]),
    [
      [a, 1, "Seed swap"],
      [b, 2, "Seed swap again"],
    ]
  );

  const result = await ctx.invoke("db-delete-note", combinedId, { originals: "delete" });
  await flushImmediates();
  assert.equal(result.success, true);
  assert.equal(ctx.databaseManager.getNote(a), null);
  assert.equal(ctx.databaseManager.getNote(b), null);
  assert.equal(ctx.databaseManager.getNote(combinedId), null);
});

test("a plain delete with no choice restores the originals (the safe default)", async () => {
  const ctx = setupIpc();
  const { a, combinedId } = await combinedPair(ctx);
  const result = await ctx.invoke("db-delete-note", combinedId);
  assert.equal(result.success, true);
  assert.equal(ctx.databaseManager.getNote(a).combined_into_note_id, null);
});

test("a hidden id cannot be deleted directly", async () => {
  const ctx = setupIpc();
  const { a, combinedId } = await combinedPair(ctx);
  const result = await ctx.invoke("db-delete-note", a);
  assert.deepEqual(result, { success: false, id: a, reason: "combined", combinedInto: combinedId });
  assert.ok(ctx.databaseManager.getNote(a));
});

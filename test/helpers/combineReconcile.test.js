const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const {
  setupIpc,
  seedMeeting,
  reopenDatabase,
  flushImmediates,
} = require("../support/combineHarness.js");

const T0 = Date.UTC(2026, 10, 6, 10, 0, 0);

async function combinedPair(ctx, { folderId = null, sourceFolderId = null } = {}) {
  const a = seedMeeting(ctx.databaseManager, {
    title: "Beekeeping",
    originMs: T0,
    folderId: sourceFolderId,
  });
  const b = seedMeeting(ctx.databaseManager, {
    title: "Beekeeping (continued)",
    originMs: T0 + 600_000,
    folderId: sourceFolderId,
  });
  const result = await ctx.invoke("combine-notes", {
    sourceIds: [a, b],
    title: { kind: "generate" },
    ...(folderId ? { folderId } : {}),
  });
  assert.equal(result.success, true);
  return { a, b, combinedId: result.combinedNoteId };
}

const memberCount = (databaseManager) =>
  databaseManager.db.prepare("SELECT COUNT(*) AS c FROM note_combine_members").get().c;

test("a plain DB delete of the combined note un-hides the sources; the next launch reconciles them", async () => {
  const ctx = setupIpc();
  const { a, b, combinedId } = await combinedPair(ctx);
  ctx.databaseManager.deleteNote(combinedId);
  assert.equal(ctx.databaseManager.getNote(a).combined_into_note_id, null);
  assert.equal(memberCount(ctx.databaseManager), 2, "the cascade leaves the member rows behind");

  const relaunched = reopenDatabase(ctx.databaseManager);

  assert.deepEqual(relaunched._startupCombineRestores.sort(), [a, b].sort());
  assert.equal(memberCount(relaunched), 0);
  assert.ok(relaunched._dirtyTranscriptNotes.has(a));
});

test("a tombstoned combined note purged at launch gives its sources back", async () => {
  const ctx = setupIpc();
  const { a, b, combinedId } = await combinedPair(ctx);
  ctx.databaseManager.db
    .prepare("UPDATE notes SET deleted_at = '2026-11-06 12:00:00' WHERE id = ?")
    .run(combinedId);

  const relaunched = reopenDatabase(ctx.databaseManager);

  assert.equal(relaunched.getNote(combinedId), null);
  assert.equal(relaunched.getNote(a).combined_into_note_id, null);
  assert.deepEqual(relaunched._startupCombineRestores.sort(), [a, b].sort());
  assert.equal(memberCount(relaunched), 0);
});

test("a re-pointed member row is brought up to date at launch", async () => {
  const ctx = setupIpc();
  const { a, combinedId } = await combinedPair(ctx);
  const other = seedMeeting(ctx.databaseManager, { title: "Other host" });
  ctx.databaseManager.db
    .prepare("UPDATE notes SET combined_into_note_id = ? WHERE id = ?")
    .run(other, a);

  const relaunched = reopenDatabase(ctx.databaseManager);
  const row = relaunched.db
    .prepare("SELECT combined_note_id FROM note_combine_members WHERE source_note_id = ?")
    .get(a);
  assert.equal(row.combined_note_id, other);
  assert.notEqual(other, combinedId);
});

test("deleting a folder: a combined note inside gives back sources outside; hidden sources outside their combined note are re-filed", async () => {
  const ctx = setupIpc();
  const doomed = ctx.databaseManager.createFolder("Doomed").folder.id;
  const kept = ctx.databaseManager.createFolder("Kept").folder.id;
  const inside = await combinedPair(ctx, { folderId: doomed, sourceFolderId: kept });
  const outside = await combinedPair(ctx, { folderId: kept, sourceFolderId: doomed });

  const result = await ctx.invoke("db-delete-folder", doomed);
  await flushImmediates();

  assert.equal(result.success, true, JSON.stringify(result));
  assert.deepEqual(result.restoredNoteIds.sort(), [inside.a, inside.b].sort());
  assert.equal(ctx.databaseManager.getNote(inside.combinedId), null);
  assert.equal(ctx.databaseManager.getNote(inside.a).combined_into_note_id, null);
  for (const id of [outside.a, outside.b]) {
    const note = ctx.databaseManager.getNote(id);
    assert.equal(note.folder_id, kept, "re-filed to the combined note's folder");
    assert.equal(note.combined_into_note_id, outside.combinedId);
  }
  assert.ok(ctx.broadcasts.some((x) => x.channel === "note-added" && x.payload.id === inside.a));
  assert.equal(memberCount(ctx.databaseManager), 2);
});

test("when Qdrant becomes ready, hidden notes lose their vectors and restored notes get theirs back", async () => {
  const ctx = setupIpc({ stubAnnouncers: false });
  const vectorIndex = require(path.join(__dirname, "../../src/helpers/vectorIndex.js"));
  const calls = { deleted: [], upserted: [] };
  const original = {
    isReady: vectorIndex.isReady,
    deleteNote: vectorIndex.deleteNote,
    upsertNote: vectorIndex.upsertNote,
  };
  vectorIndex.isReady = () => false;
  try {
    const first = await combinedPair(ctx);
    const second = await combinedPair(ctx);
    ctx.databaseManager.deleteNote(second.combinedId);
    ctx.databaseManager = reopenDatabase(ctx.databaseManager);
    ctx.handlers.databaseManager = ctx.databaseManager;

    vectorIndex.isReady = () => true;
    vectorIndex.deleteNote = async (id) => calls.deleted.push(id);
    vectorIndex.upsertNote = async (id) => calls.upserted.push(id);
    const outcome = await ctx.handlers.reconcileCombinedVectors();

    assert.deepEqual(calls.deleted.sort(), [first.a, first.b].sort());
    assert.deepEqual(calls.upserted.sort(), [second.a, second.b].sort());
    assert.deepEqual(outcome, { deleted: 2, upserted: 2 });
    assert.deepEqual(ctx.databaseManager._startupCombineRestores, []);
  } finally {
    Object.assign(vectorIndex, original);
  }
});

test("the vector and mirror writers ignore a hidden row", async () => {
  const ctx = setupIpc({ stubAnnouncers: false });
  const { a } = await combinedPair(ctx);
  await flushImmediates();
  const vectorIndex = require(path.join(__dirname, "../../src/helpers/vectorIndex.js"));
  const original = { isReady: vectorIndex.isReady, upsertNote: vectorIndex.upsertNote };
  const upserted = [];
  vectorIndex.isReady = () => true;
  vectorIndex.upsertNote = async (id) => upserted.push(id);
  try {
    ctx.handlers._noteFilesEnabled = true;
    ctx.handlers._asyncVectorUpsert(ctx.databaseManager.getNote(a));
    ctx.handlers._asyncMirrorWrite(ctx.databaseManager.getNote(a));
    await flushImmediates();
    assert.equal(upserted.includes(a), false);
    assert.throws(
      () => ctx.handlers._asyncVectorUpsert({ id: a, title: "partial" }),
      /combined_into_note_id/
    );
  } finally {
    Object.assign(vectorIndex, original);
  }
});

test("the folder delete confirm can say how many combined notes will give back their calls", async () => {
  const ctx = setupIpc();
  const doomed = ctx.databaseManager.createFolder("Doomed").folder.id;
  const kept = ctx.databaseManager.createFolder("Kept").folder.id;
  await combinedPair(ctx, { folderId: doomed, sourceFolderId: kept });
  await combinedPair(ctx, { folderId: doomed, sourceFolderId: doomed });
  assert.equal(await ctx.invoke("count-folder-combined-restores", doomed), 1);
  assert.equal(await ctx.invoke("count-folder-combined-restores", kept), 0);
});

// main.js cannot be booted in a test; this pins the two hooks the reconcile
// relies on, so removing either is caught here rather than by a stale index.
test("main.js runs the startup announce and the Qdrant-ready vector reconcile", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(path.join(__dirname, "../../main.js"), "utf8");
  assert.match(source, /ipcHandlers\?\.announceStartupCombineRestores\?\.\(\)/);
  assert.match(
    source,
    /ensureCollection\(\)\s*\.then\(\(\) => ipcHandlers\?\.reconcileCombinedVectors\?\.\(\)\)/
  );
});

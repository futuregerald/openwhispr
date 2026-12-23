const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  newDatabase,
  reopenDatabase,
  setupIpc,
  seedMeeting,
  flushImmediates,
  userDataDir,
} = require("../support/combineHarness.js");
const { HIDDEN_FREEZE_EXEMPT } = require("../../src/helpers/database.js");

function hiddenPair(databaseManager) {
  const host = seedMeeting(databaseManager, { title: "Combined host" });
  const hidden = seedMeeting(databaseManager, {
    title: "Original call",
    extra: { mic_audio_path: "/tmp/a-mic.opus", system_audio_path: "/tmp/a-system.opus" },
  });
  databaseManager.hideNotesInto(host, [hidden]);
  return { host, hidden };
}

const notesColumns = (db) =>
  db
    .prepare("PRAGMA table_info(notes)")
    .all()
    .map((c) => c.name);

test("the migration adds the pointer column, the members table and the combined origin", () => {
  const databaseManager = newDatabase();
  const columns = notesColumns(databaseManager.db);
  assert.ok(columns.includes("combined_into_note_id"));
  const members = databaseManager.db
    .prepare("PRAGMA table_info(note_combine_members)")
    .all()
    .map((c) => c.name);
  assert.deepEqual(members, ["source_note_id", "combined_note_id", "ordinal", "hidden_at"]);

  const id = seedMeeting(databaseManager, {});
  const result = databaseManager.updateNote(id, {
    transcript_origin_ms: 1_790_000_000_000,
    transcript_origin_source: "combined",
  });
  assert.equal(result.success, true);
  assert.equal(result.note.transcript_origin_source, "combined");
});

test("updateNote cannot write the pointer", () => {
  const databaseManager = newDatabase();
  const id = seedMeeting(databaseManager, {});
  const other = seedMeeting(databaseManager, {});
  const result = databaseManager.updateNote(id, { combined_into_note_id: other });
  assert.equal(result.success, false);
  assert.equal(databaseManager.getNote(id).combined_into_note_id, null);
});

test("every frozen column of a hidden row refuses a raw UPDATE with note-hidden", () => {
  const databaseManager = newDatabase();
  const { hidden } = hiddenPair(databaseManager);
  const frozen = notesColumns(databaseManager.db).filter((c) => !HIDDEN_FREEZE_EXEMPT.has(c));
  assert.ok(frozen.includes("title") && frozen.includes("transcript") && frozen.includes("id"));
  for (const column of frozen) {
    assert.throws(
      () =>
        databaseManager.db
          .prepare(
            column === "id"
              ? "UPDATE notes SET id = id + 1000 WHERE id = ?"
              : `UPDATE notes SET "${column}" = COALESCE("${column}", '') || 'z' WHERE id = ?`
          )
          .run(hidden),
      /note-hidden/,
      column
    );
  }
});

test("the trigger's column list is PRAGMA table_info(notes) minus the exemptions", () => {
  const databaseManager = newDatabase();
  const sql = databaseManager.db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'notes_hidden_frozen'"
    )
    .get().sql;
  const inTrigger = new Set([...sql.matchAll(/new\."([a-z_]+)"/g)].map((m) => m[1]));
  const expected = notesColumns(databaseManager.db).filter(
    (c) => !["combined_into_note_id", "folder_id", "updated_at"].includes(c)
  );
  assert.deepEqual([...inTrigger].sort(), expected.sort());
  assert.deepEqual(
    [...HIDDEN_FREEZE_EXEMPT].sort(),
    [
      "combined_into_note_id",
      "folder_id",
      "meeting_type_id",
      "mic_audio_path",
      "system_audio_path",
      "updated_at",
    ].sort()
  );
});

test("the exempt writes pass: pointer, folder, audio to NULL, meeting type to NULL, updated_at", () => {
  const databaseManager = newDatabase();
  const { host, hidden } = hiddenPair(databaseManager);
  const other = seedMeeting(databaseManager, { title: "Second host" });
  const db = databaseManager.db;
  db.prepare("UPDATE notes SET combined_into_note_id = ? WHERE id = ?").run(other, hidden);
  db.prepare("UPDATE notes SET combined_into_note_id = ? WHERE id = ?").run(host, hidden);
  const folder = databaseManager.createFolder("Elsewhere").folder.id;
  db.prepare("UPDATE notes SET folder_id = ? WHERE id = ?").run(folder, hidden);
  db.prepare("UPDATE notes SET updated_at = '2030-01-01 00:00:00' WHERE id = ?").run(hidden);
  db.prepare("UPDATE notes SET mic_audio_path = NULL WHERE id = ?").run(hidden);
  db.prepare("UPDATE notes SET meeting_type_id = NULL WHERE id = ?").run(hidden);
  assert.equal(databaseManager.updateNote(hidden, { system_audio_path: null }).success, true);
  const row = databaseManager.getNote(hidden);
  assert.equal(row.folder_id, folder);
  assert.equal(row.mic_audio_path, null);
  assert.equal(row.system_audio_path, null);
});

test("an exempt column still refuses a non-NULL value", () => {
  const databaseManager = newDatabase();
  const { hidden } = hiddenPair(databaseManager);
  const db = databaseManager.db;
  assert.throws(
    () =>
      db.prepare("UPDATE notes SET mic_audio_path = '/tmp/other.opus' WHERE id = ?").run(hidden),
    /note-hidden/
  );
  const type = databaseManager.createMeetingType("Retro", "");
  assert.throws(
    () => db.prepare("UPDATE notes SET meeting_type_id = ? WHERE id = ?").run(type.id, hidden),
    /note-hidden/
  );
});

test("a transcript, title or content write through updateNote on a hidden row aborts", () => {
  const databaseManager = newDatabase();
  const { hidden } = hiddenPair(databaseManager);
  for (const updates of [
    { transcript: "[]" },
    { title: "Renamed" },
    { content: "typed" },
    { enhanced_content: "notes" },
  ]) {
    assert.throws(() => databaseManager.updateNote(hidden, updates), /note-hidden/);
  }
});

test("delete-note-audio on a visible sibling clears the hidden sibling's shared paths", async () => {
  const { databaseManager, invoke } = setupIpc();
  const audio = path.join(userDataDir(), "shared-system.opus");
  fs.writeFileSync(audio, "x");
  const host = seedMeeting(databaseManager, { title: "Host" });
  const visible = seedMeeting(databaseManager, { extra: { system_audio_path: audio } });
  const hidden = seedMeeting(databaseManager, { extra: { system_audio_path: audio } });
  databaseManager.hideNotesInto(host, [hidden]);

  const result = await invoke("delete-note-audio", visible);
  await flushImmediates();

  assert.equal(result.success, true);
  assert.deepEqual(result.clearedNoteIds.sort(), [visible, hidden].sort());
  assert.equal(databaseManager.getNote(hidden).system_audio_path, null);
  assert.equal(databaseManager.getNote(hidden).combined_into_note_id, host);
});

test("audio retention clears an expired hidden note's paths without tripping the freeze", () => {
  const databaseManager = newDatabase();
  const AudioStorageManager = require("../../src/helpers/audioStorage.js");
  const storage = new AudioStorageManager();
  const host = seedMeeting(databaseManager, { title: "Host" });
  const hidden = seedMeeting(databaseManager, {
    content: "x",
    extra: { enhanced_content: "done" },
  });
  const name = `OpenWhispr-meeting-${hidden}-x-mic.opus`;
  const file = path.join(storage.audioDir, name);
  fs.writeFileSync(file, "x");
  const old = new Date(Date.now() - 90 * 86400000);
  fs.utimesSync(file, old, old);
  databaseManager.updateNote(hidden, { mic_audio_path: file });
  databaseManager.hideNotesInto(host, [hidden]);

  storage.cleanupExpiredAudio(30, databaseManager);

  assert.equal(fs.existsSync(file), false);
  assert.equal(databaseManager.getNote(hidden).mic_audio_path, null);
});

test("deleting a meeting type clears it on a hidden note", () => {
  const databaseManager = newDatabase();
  const type = databaseManager.createMeetingType("Retro", "");
  const host = seedMeeting(databaseManager, { title: "Host" });
  const hidden = seedMeeting(databaseManager, { extra: { meeting_type_id: type.id } });
  databaseManager.hideNotesInto(host, [hidden]);

  assert.equal(databaseManager.deleteMeetingType(type.id).success, true);
  assert.equal(databaseManager.getNote(hidden).meeting_type_id, null);
});

test("a legacy cloud column is still dropped when a hidden row exists, and the trigger is rebuilt", () => {
  let databaseManager = newDatabase();
  hiddenPair(databaseManager);
  databaseManager.db.exec("ALTER TABLE notes ADD COLUMN cloud_id TEXT");
  databaseManager.db.exec("DROP TRIGGER IF EXISTS notes_hidden_frozen");
  databaseManager.db.exec(`CREATE TRIGGER notes_hidden_frozen BEFORE UPDATE ON notes
    WHEN old.combined_into_note_id IS NOT NULL AND new."cloud_id" IS NOT old."cloud_id"
    BEGIN SELECT RAISE(ABORT, 'note-hidden'); END`);

  databaseManager = reopenDatabase(databaseManager);

  assert.equal(notesColumns(databaseManager.db).includes("cloud_id"), false);
  const sql = databaseManager.db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'notes_hidden_frozen'"
    )
    .get().sql;
  assert.equal(sql.includes("cloud_id"), false);
  assert.ok(sql.includes('new."title"'));
});

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { requireSqlite } = require("../support/sqlite.js");

let userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "openwhispr-speaker-names-"));
const originalLoad = Module._load;

Module._load = function patchedLoad(request, parent, isMain) {
  if (request === "electron") {
    return {
      app: {
        getPath: () => userDataDir,
        getAppPath: () => process.cwd(),
        isReady: () => false,
      },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

process.env.NODE_ENV = "test";

const DatabaseManager = require("../../src/helpers/database.js");
const { parseRecord } = require("../../src/helpers/noteSpeakerNames.js");

function createDb() {
  requireSqlite();
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "openwhispr-speaker-names-"));
  return new DatabaseManager();
}

const TRANSCRIPT = [
  { text: "hello from the first speaker", timestamp: 1, speaker: "speaker_0" },
  { text: "and a reply from the second", timestamp: 2, speaker: "speaker_1" },
];

function seedNote(
  dbm,
  { transcript = TRANSCRIPT, enhanced = "Speaker 2 agreed.", title = "T" } = {}
) {
  const { note } = dbm.saveNote(title, "", "meeting");
  dbm.db
    .prepare("UPDATE notes SET transcript = ?, enhanced_content = ? WHERE id = ?")
    .run(JSON.stringify(transcript), enhanced, note.id);
  return note.id;
}

const row = (dbm, id) => dbm.db.prepare("SELECT * FROM notes WHERE id = ?").get(id);
const recordOf = (dbm, id) => parseRecord(row(dbm, id).enhanced_speaker_names);
const labelsOf = (dbm, id) => (recordOf(dbm, id)?.names || []).map((n) => n.label);
const tick = () => new Promise((resolve) => setImmediate(resolve));

function listen(dbm) {
  const seen = [];
  dbm.onSpeakerLabelsChanged((noteId) => seen.push(noteId));
  return seen;
}

test("the migration adds two nullable columns and a second start changes no row", () => {
  const dbm = createDb();
  const id = seedNote(dbm);
  const before = row(dbm, id);
  assert.ok("enhanced_speaker_names" in before && "title_generated_hash" in before);
  assert.equal(before.enhanced_speaker_names, null);
  assert.equal(before.title_generated_hash, null);
  dbm.db.close();
  const again = new DatabaseManager();
  assert.deepEqual(row(again, id), before);
});

test("updateNote cannot write the record or the title hash", () => {
  const dbm = createDb();
  const id = seedNote(dbm);
  const result = dbm.updateNote(id, {
    enhanced_speaker_names: '{"v":1,"next":0,"names":[]}',
    title_generated_hash: "abc",
  });
  assert.equal(result.success, false);
  const stored = row(dbm, id);
  assert.equal(stored.enhanced_speaker_names, null);
  assert.equal(stored.title_generated_hash, null);
});

test("setSpeakerMapping records the label the notes were written with before it changes", async () => {
  const dbm = createDb();
  const id = seedNote(dbm);
  const seen = listen(dbm);
  dbm.setSpeakerMapping(id, "speaker_1", null, "Anselm", { origin: "manual" });
  assert.deepEqual(labelsOf(dbm, id), ["Speaker 1", "Speaker 2"]);
  assert.deepEqual(seen, [], "the event waits for the surrounding code to finish");
  await tick();
  assert.deepEqual(seen, [id]);
});

test("removeSpeakerMapping records the mapped label before it disappears", async () => {
  const dbm = createDb();
  const id = seedNote(dbm, { enhanced: "Anselm agreed." });
  dbm.db
    .prepare(
      "INSERT INTO speaker_mappings (note_id, speaker_id, display_name, origin) VALUES (?, 'speaker_1', 'Anselm', 'manual')"
    )
    .run(id);
  const seen = listen(dbm);
  dbm.removeSpeakerMapping(id, "speaker_1");
  assert.deepEqual(labelsOf(dbm, id), ["Speaker 1", "Anselm"]);
  await tick();
  assert.deepEqual(seen, [id]);
});

test("updateNote with a transcript captures first and emits after", async () => {
  const dbm = createDb();
  const id = seedNote(dbm);
  const seen = listen(dbm);
  const folded = TRANSCRIPT.map((s) => ({ ...s, speaker: "speaker_0", speakerName: "Anselm" }));
  dbm.updateNote(id, { transcript: JSON.stringify(folded) });
  assert.deepEqual(labelsOf(dbm, id), ["Speaker 1", "Speaker 2"]);
  await tick();
  assert.deepEqual(seen, [id]);
});

test("updateNote without a transcript neither captures nor emits", async () => {
  const dbm = createDb();
  const id = seedNote(dbm);
  const seen = listen(dbm);
  dbm.updateNote(id, { title: "New" });
  assert.equal(row(dbm, id).enhanced_speaker_names, null);
  await tick();
  assert.deepEqual(seen, []);
});

test("updateNoteTranscriptKeepingUpdatedAt captures first and emits after", async () => {
  const dbm = createDb();
  const id = seedNote(dbm);
  const seen = listen(dbm);
  dbm.updateNoteTranscriptKeepingUpdatedAt(id, JSON.stringify(TRANSCRIPT));
  assert.deepEqual(labelsOf(dbm, id), ["Speaker 1", "Speaker 2"]);
  await tick();
  assert.deepEqual(seen, [id]);
});

test("a rename through renameNoteSpeaker leaves the record at the pre-rename labels", async () => {
  const dbm = createDb();
  const id = seedNote(dbm);
  dbm.renameNoteSpeaker(id, "speaker_1", "Anselm");
  assert.deepEqual(labelsOf(dbm, id), ["Speaker 1", "Speaker 2"]);
});

test("mergeSpeakerProfiles captures each relabelled note first and emits for each", async () => {
  const dbm = createDb();
  const a = seedNote(dbm, { enhanced: "Joaquin Mercer said." });
  const b = seedNote(dbm, { enhanced: "J. Mercer said." });
  const embedding = Buffer.from(new Float32Array([1, 0, 0]).buffer);
  const winner = dbm.upsertSpeakerProfile("Joaquin Mercer", null, embedding);
  const loser = dbm.upsertSpeakerProfile("J. Mercer", null, embedding);
  dbm.setSpeakerMapping(a, "speaker_0", winner.id, "Joaquin Mercer", { origin: "manual" });
  dbm.setSpeakerMapping(b, "speaker_0", loser.id, "J. Mercer", { origin: "manual" });
  await tick();
  dbm.db.prepare("UPDATE notes SET enhanced_speaker_names = NULL").run();
  const seen = listen(dbm);
  dbm.mergeSpeakerProfiles(winner, loser);
  assert.deepEqual(labelsOf(dbm, b), ["J. Mercer", "Speaker 2"]);
  await tick();
  assert.deepEqual([...seen].sort(), [a, b].sort());
});

test("renameSpeakerProfileEverywhere captures every target first and emits for each", async () => {
  const dbm = createDb();
  const a = seedNote(dbm, { enhanced: "Joaquin said." });
  const b = seedNote(dbm, { enhanced: "Joaquin said." });
  const embedding = Buffer.from(new Float32Array([1, 0, 0]).buffer);
  const profile = dbm.upsertSpeakerProfile("Joaquin", null, embedding);
  dbm.setSpeakerMapping(a, "speaker_0", profile.id, "Joaquin", { origin: "manual" });
  dbm.setSpeakerMapping(b, "speaker_0", profile.id, "Joaquin", { origin: "manual" });
  await tick();
  dbm.db.prepare("UPDATE notes SET enhanced_speaker_names = NULL").run();
  const seen = listen(dbm);
  dbm.renameSpeakerProfileEverywhere(profile.id, "Joaquin Mercer");
  assert.deepEqual(labelsOf(dbm, a), ["Joaquin", "Speaker 2"]);
  assert.deepEqual(labelsOf(dbm, b), ["Joaquin", "Speaker 2"]);
  await tick();
  assert.deepEqual([...seen].sort(), [a, b].sort());
});

test("a rolled-back profile rename leaves no record behind", async () => {
  const dbm = createDb();
  const a = seedNote(dbm, { enhanced: "Joaquin said." });
  const embedding = Buffer.from(new Float32Array([1, 0, 0]).buffer);
  const profile = dbm.upsertSpeakerProfile("Joaquin", null, embedding);
  dbm.setSpeakerMapping(a, "speaker_0", profile.id, "Joaquin", { origin: "manual" });
  dbm.db.prepare("UPDATE notes SET enhanced_speaker_names = NULL").run();
  dbm._renameSpeakerInTranscript = () => {
    throw new Error("disk full");
  };
  assert.throws(() => dbm.renameSpeakerProfileEverywhere(profile.id, "Joaquin Mercer"), /disk full/);
  assert.equal(row(dbm, a).enhanced_speaker_names, null);
});

test("a note with no notes and no AI title gets no record but still emits", async () => {
  const dbm = createDb();
  const id = seedNote(dbm, { enhanced: "" });
  const seen = listen(dbm);
  dbm.setSpeakerMapping(id, "speaker_1", null, "Anselm", { origin: "manual" });
  assert.equal(row(dbm, id).enhanced_speaker_names, null);
  await tick();
  assert.deepEqual(seen, [id]);
});

test("a note with only an AI title is captured", () => {
  const dbm = createDb();
  const id = seedNote(dbm, { enhanced: "" });
  dbm.setTitleGeneratedHash(id, "deadbeef");
  dbm.setSpeakerMapping(id, "speaker_1", null, "Anselm", { origin: "manual" });
  assert.deepEqual(labelsOf(dbm, id), ["Speaker 1", "Speaker 2"]);
});

test("an existing valid record is never overwritten by the lazy capture", () => {
  const dbm = createDb();
  const id = seedNote(dbm);
  const record = { v: 1, next: 5, names: [{ ids: [4], label: "Old", anchors: [[1, "hello"]] }] };
  dbm.setNoteSpeakerNames(id, record);
  dbm.setSpeakerMapping(id, "speaker_1", null, "Anselm", { origin: "manual" });
  assert.deepEqual(recordOf(dbm, id), record);
});

test("an invalid stored record is recaptured", () => {
  const dbm = createDb();
  const id = seedNote(dbm);
  dbm.db.prepare("UPDATE notes SET enhanced_speaker_names = 'garbage' WHERE id = ?").run(id);
  dbm.setSpeakerMapping(id, "speaker_1", null, "Anselm", { origin: "manual" });
  assert.deepEqual(labelsOf(dbm, id), ["Speaker 1", "Speaker 2"]);
});

test("a failing capture never fails the rename", () => {
  const dbm = createDb();
  const id = seedNote(dbm);
  dbm.db.prepare("UPDATE notes SET transcript = '[{not json' WHERE id = ?").run(id);
  const result = dbm.setSpeakerMapping(id, "speaker_1", null, "Anselm", { origin: "manual" });
  assert.equal(result.success, true);
});

test("a throwing listener does not break the others or the write", async () => {
  const dbm = createDb();
  const id = seedNote(dbm);
  const seen = [];
  dbm.onSpeakerLabelsChanged(() => {
    throw new Error("boom");
  });
  dbm.onSpeakerLabelsChanged((noteId) => seen.push(noteId));
  dbm.setSpeakerMapping(id, "speaker_1", null, "Anselm", { origin: "manual" });
  await tick();
  assert.deepEqual(seen, [id]);
});

test("an unsubscribed listener hears nothing", async () => {
  const dbm = createDb();
  const id = seedNote(dbm);
  const seen = [];
  const off = dbm.onSpeakerLabelsChanged((noteId) => seen.push(noteId));
  off();
  dbm.setSpeakerMapping(id, "speaker_1", null, "Anselm", { origin: "manual" });
  await tick();
  assert.deepEqual(seen, []);
});

test("the emit is skipped once the database is closed", async () => {
  const dbm = createDb();
  const id = seedNote(dbm);
  const seen = listen(dbm);
  dbm.setSpeakerMapping(id, "speaker_1", null, "Anselm", { origin: "manual" });
  dbm.db.close();
  dbm.db = null;
  await tick();
  assert.deepEqual(seen, []);
});

test("writeRetranscribedTranscript re-anchors the record by speaker id in one write", () => {
  const dbm = createDb();
  const id = seedNote(dbm);
  dbm.setSpeakerMapping(id, "speaker_1", null, "Anselm", { origin: "manual" });
  const fresh = [
    { text: "brand new words", timestamp: 40, speaker: "speaker_0" },
    { text: "other new words", timestamp: 41, speaker: "speaker_1", speakerName: "Anselm" },
  ];
  dbm.writeRetranscribedTranscript(id, JSON.stringify(fresh), { retranscribe_outcome: "ok" });
  const record = recordOf(dbm, id);
  const stamps = record.names.flatMap((n) => n.anchors.map((a) => a[0]));
  assert.deepEqual(
    stamps.sort((a, b) => a - b),
    [40, 41]
  );
  assert.equal(row(dbm, id).retranscribe_outcome, "ok");
});

test("applySpeakerNameSync is compare-and-swap and keeps updated_at", () => {
  const dbm = createDb();
  const id = seedNote(dbm, { enhanced: "old", title: "Title" });
  dbm.db.prepare("UPDATE notes SET updated_at = '2020-01-01 00:00:00' WHERE id = ?").run(id);
  const record = { v: 1, next: 1, names: [] };
  const ok = dbm.applySpeakerNameSync(id, {
    expectedContent: "old",
    expectedTitle: "Title",
    content: "new",
    title: "Title 2",
    generatedHash: "h1",
    titleGeneratedHash: "h2",
    record,
  });
  assert.equal(ok, true);
  const stored = row(dbm, id);
  assert.equal(stored.enhanced_content, "new");
  assert.equal(stored.title, "Title 2");
  assert.equal(stored.enhanced_generated_hash, "h1");
  assert.equal(stored.title_generated_hash, "h2");
  assert.equal(stored.updated_at, "2020-01-01 00:00:00");
  const refused = dbm.applySpeakerNameSync(id, {
    expectedContent: "old",
    expectedTitle: "Title 2",
    content: "other",
    title: "Title 2",
    generatedHash: null,
    titleGeneratedHash: null,
    record,
  });
  assert.equal(refused, false);
  assert.equal(row(dbm, id).enhanced_content, "new");
});

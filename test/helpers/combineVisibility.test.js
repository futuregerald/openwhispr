const test = require("node:test");
const assert = require("node:assert/strict");
const {
  setupIpc,
  seedMeeting,
  addProfile,
  flushImmediates,
} = require("../support/combineHarness.js");

const T0 = Date.UTC(2026, 10, 7, 13, 0, 0);

// Two calls about invented topics; each distinctive line must be found exactly
// once after combining, and only in the combined note.
async function combinedLibrary() {
  const ctx = setupIpc();
  const db = ctx.databaseManager;
  const profile = addProfile(db, "Quill");
  db.db
    .prepare(
      "INSERT INTO calendar_events (id, calendar_id, summary, start_time, end_time) VALUES ('evt-hive', 'cal', 'Hive review', '2026-11-07T13:00:00Z', '2026-11-07T14:00:00Z')"
    )
    .run();
  const participants = [{ email: "quill@example.test", name: "Quill" }];
  const a = seedMeeting(db, {
    title: "Hive inspection zephyr",
    originMs: T0,
    createdAt: "2026-11-07 13:00:00",
    participants,
    audioDuration: 1200,
    segments: [
      {
        text: "The marigold frames need a new queen excluder",
        source: "system",
        speaker: "speaker_0",
        timestamp: 0,
      },
      {
        text: "Varroa counts dropped after the oxalic treatment",
        source: "system",
        speaker: "speaker_1",
        timestamp: 30,
      },
    ],
    mappings: [{ speakerId: "speaker_1", profileId: profile, name: "Quill" }],
    extra: { calendar_event_id: "evt-hive" },
  });
  const b = seedMeeting(db, {
    title: "Hive inspection zephyr (continued)",
    originMs: T0 + 1_500_000,
    createdAt: "2026-11-07 13:25:00",
    participants,
    audioDuration: 600,
    segments: [
      {
        text: "Swarm cells appeared on the brood comb",
        source: "system",
        speaker: "speaker_0",
        timestamp: 0,
      },
      {
        text: "We should split the colony before the flow",
        source: "system",
        speaker: "speaker_2",
        timestamp: 40,
      },
    ],
    mappings: [{ speakerId: "speaker_2", profileId: profile, name: "Quill" }],
    extra: { calendar_event_id: "evt-hive" },
  });
  for (const id of [a, b]) db._reindexTranscriptNow(id);
  const before = {
    notes: db.getNotes(null, 100).length,
    folderTotal: db.getFolderNoteCounts().reduce((sum, row) => sum + row.count, 0),
    stats: db.getStats({ groupBy: "month", bySpeaker: true }),
    people: db.listPeople({}),
  };
  const result = await ctx.invoke("combine-notes", {
    sourceIds: [a, b],
    title: { kind: "source", noteId: a },
  });
  assert.equal(result.success, true);
  await flushImmediates();
  return { ctx, db, a, b, combinedId: result.combinedNoteId, before };
}

const sum = (rows, key) => rows.reduce((total, row) => total + (row[key] || 0), 0);

test("lists, counts and stats count each call once after combining", async () => {
  const { db, combinedId, before } = await combinedLibrary();
  assert.equal(db.getNotes(null, 100).length, before.notes - 1);
  assert.deepEqual(
    db.getNotes("meeting", 100).map((note) => note.id),
    [combinedId]
  );
  assert.equal(
    db.getFolderNoteCounts().reduce((total, row) => total + row.count, 0),
    before.folderTotal - 1
  );
  assert.equal(sum(db.getFolderSummaries(), "note_count"), before.folderTotal - 1);
  const stats = db.getStats({ groupBy: "month", bySpeaker: true });
  assert.equal(sum(stats.buckets, "notes"), sum(before.stats.buckets, "notes") - 1);
  assert.equal(sum(stats.buckets, "total_duration_seconds"), 1800);
  assert.deepEqual(stats.by_speaker, before.stats.by_speaker);
  assert.deepEqual(
    db.getNoteSummaries({ limit: 50 }).notes.map((note) => note.id),
    [combinedId]
  );
});

test("every distinctive line is found once, in the combined note", async () => {
  const { db, combinedId } = await combinedLibrary();
  for (const phrase of ["marigold", "oxalic", "swarm", "colony"]) {
    const hits = db.searchTranscriptSegments({ query: phrase });
    assert.deepEqual(
      hits.map((hit) => hit.note_id),
      [combinedId],
      phrase
    );
  }
  assert.deepEqual(
    db.searchNotes("zephyr").map((note) => note.id),
    [combinedId]
  );
});

test("people, calendar links and the index status never see the hidden originals", async () => {
  const { db, a, b, combinedId, before } = await combinedLibrary();
  const quill = (list) => list.find((person) => person.display_name === "Quill");
  assert.equal(quill(db.listPeople({})).spoken_segments, quill(before.people).spoken_segments);
  const activity = db.getPersonActivity({
    name: "Quill",
    include: ["spoken", "mentioned", "attended"],
  });
  for (const kind of ["spoken", "attended"]) {
    for (const row of activity[kind] || []) assert.equal(row.note_id, combinedId, kind);
  }
  const events = db.getCalendarEventsForMcp({ eventId: "evt-hive" });
  assert.equal(events[0].linked_note_id, combinedId);
  assert.deepEqual(db.getCalendarEventsForMcp({ noteId: a }), []);
  assert.equal(db.getNoteByCalendarEventId("evt-hive").id, combinedId);

  assert.deepEqual(db.getPendingTranscriptIndexNoteIds(), []);
  assert.equal(db.getSearchIndexStatus().transcript_segments.pending_notes, 0);
  assert.deepEqual(db.getNotesWithUnmappedSpeakers().includes(b), false);
});

test("semantic search drops a hidden note whose vector survived", async () => {
  const { ctx, a, combinedId } = await combinedLibrary();
  const vectorIndex = require("../../src/helpers/vectorIndex.js");
  const original = { isReady: vectorIndex.isReady, search: vectorIndex.search };
  vectorIndex.isReady = () => true;
  vectorIndex.search = async () => [
    { noteId: a, score: 0.9 },
    { noteId: combinedId, score: 0.8 },
  ];
  try {
    const results = await ctx.handlers.semanticSearchNotes("bees", 5);
    assert.deepEqual(
      results.map((note) => note.id),
      [combinedId]
    );
  } finally {
    Object.assign(vectorIndex, original);
  }
});

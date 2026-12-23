const test = require("node:test");
const assert = require("node:assert/strict");
const { setupIpc, newDatabase, seedMeeting, lines } = require("../support/combineHarness.js");
const { JobStore } = require("../../src/helpers/jobStore.js");

const loadEligibility = () => import("../../src/helpers/combineEligibility.js");

const meeting = (id, overrides = {}) => ({
  id,
  note: {
    id,
    note_type: "meeting",
    transcript: JSON.stringify(lines(3)),
    transcript_origin_ms: 1_790_000_000_000,
    created_at: "2026-11-02 09:00:00",
    updated_at: "2026-11-02 10:00:00",
    deleted_at: null,
    combined_into_note_id: null,
    ...overrides,
  },
});
const facts = (extra = {}) => ({ anchorMsOf: () => 1_790_000_000_000, ...extra });

test("two plain meetings are eligible", async () => {
  const { combineEligibilityOf } = await loadEligibility();
  assert.deepEqual(combineEligibilityOf([meeting(1), meeting(2)], facts()), { ok: true });
});

test("fewer than two or more than ten distinct notes are refused", async () => {
  const { combineEligibilityOf } = await loadEligibility();
  assert.equal(combineEligibilityOf([meeting(1), meeting(1)], facts()).problems[0].reason, "count");
  const eleven = Array.from({ length: 11 }, (_, i) => meeting(i + 1));
  assert.equal(combineEligibilityOf(eleven, facts()).problems[0].reason, "count");
  const ten = Array.from({ length: 10 }, (_, i) => meeting(i + 1));
  assert.equal(combineEligibilityOf(ten, facts()).ok, true);
});

test("each refusal names the note and its reason", async () => {
  const { combineEligibilityOf } = await loadEligibility();
  const cases = [
    [{ id: 9, note: null }, "notFound"],
    [meeting(9, { note_type: "personal" }), "notMeeting"],
    [meeting(9, { combined_into_note_id: 77 }), "hidden"],
    [meeting(9, { deleted_at: "2026-11-02 10:00:00" }), "hidden"],
    [meeting(9, { transcript: "plain words" }), "timestamps"],
    [meeting(9, { transcript: "[]" }), "timestamps"],
    [meeting(9, { transcript: JSON.stringify([{ text: "a", timestamp: null }]) }), "timestamps"],
    [
      meeting(9, {
        transcript: JSON.stringify([
          { text: "a", timestamp: 1_790_000_000_000 },
          { text: "b", timestamp: 4 },
        ]),
      }),
      "timestamps",
    ],
  ];
  for (const [entry, reason] of cases) {
    const result = combineEligibilityOf([meeting(1), entry], facts());
    assert.equal(result.ok, false, reason);
    assert.deepEqual(result.problems, [{ noteId: 9, reason }]);
  }
});

test("recording, running jobs and hidden sources are refused", async () => {
  const { combineEligibilityOf } = await loadEligibility();
  const pick = (extra) => combineEligibilityOf([meeting(1), meeting(2)], facts(extra)).problems;
  assert.deepEqual(pick({ recordingNoteId: 2 }), [{ noteId: 2, reason: "recording" }]);
  assert.deepEqual(pick({ activeJobNoteIds: new Set([1]) }), [{ noteId: 1, reason: "pipeline" }]);
  assert.deepEqual(pick({ withHiddenSources: new Set([2]) }), [
    { noteId: 2, reason: "combinedWithSources" },
  ]);
});

test("relative stamps with no anchor are refused; all-epoch with no origin is fine", async () => {
  const { combineEligibilityOf } = await loadEligibility();
  const relative = meeting(2, { transcript_origin_ms: null });
  assert.equal(
    combineEligibilityOf([meeting(1), relative], facts({ anchorMsOf: () => null })).problems[0]
      .reason,
    "timestamps"
  );
  const epoch = meeting(2, {
    transcript_origin_ms: null,
    transcript: JSON.stringify(lines(3, { start: 1_790_000_000_000, step: 5000 })),
  });
  const originOnly = facts({ anchorMsOf: (note) => note.transcript_origin_ms ?? null });
  assert.equal(combineEligibilityOf([meeting(1), epoch], originOnly).ok, true);
  const oneLine = meeting(2, { transcript: JSON.stringify(lines(1)) });
  assert.equal(combineEligibilityOf([meeting(1), oneLine], facts()).ok, true);
});

test("activeJobNoteIds sees every job kind, pending or running, but not failed ones", () => {
  const databaseManager = newDatabase();
  const store = new JobStore(databaseManager.db);
  store.insert("regenerate-title-5", "regenerate-title", { noteId: 5 });
  const running = store.insert("repair-note-attribution-6", "repair-note-attribution", {
    noteId: 6,
  });
  store.markRunning(running.id);
  const failed = store.insert("regenerate-notes-7", "regenerate-notes", { noteId: 7 });
  store.markFailed(failed.id, new Error("x"));
  databaseManager.db
    .prepare(
      "INSERT INTO jobs (job_key, kind, payload) VALUES ('broken', 'post-call-pipeline', 'x')"
    )
    .run();

  assert.deepEqual([...store.activeJobNoteIds([5, 6, 7, 8])].sort(), [5, 6]);
});

test("the IPC refuses a note with a pending regenerate-title job and writes nothing", async () => {
  const { databaseManager, handlers, invoke } = setupIpc();
  const a = seedMeeting(databaseManager, { title: "Call A" });
  const b = seedMeeting(databaseManager, { title: "Call B", createdAt: "2026-11-02 10:00:00" });
  handlers._jobStore.insert(`regenerate-title-${b}`, "regenerate-title", { noteId: b });
  const before = databaseManager.getNotes(null, 100).length;

  const result = await invoke("combine-notes", { sourceIds: [a, b], title: { kind: "generate" } });

  assert.equal(result.success, false);
  assert.equal(result.reason, "ineligible");
  assert.deepEqual(result.problems, [{ noteId: b, reason: "pipeline" }]);
  assert.equal(databaseManager.getNotes(null, 100).length, before);
  assert.equal(databaseManager.getNote(b).combined_into_note_id, null);
});

test("the IPC refuses the note being recorded", async () => {
  const { databaseManager, handlers, invoke } = setupIpc();
  const a = seedMeeting(databaseManager, {});
  const b = seedMeeting(databaseManager, { createdAt: "2026-11-02 10:00:00" });
  handlers.meetingDetectionEngine = { _meetingRecording: { noteId: a } };

  const result = await invoke("combine-notes", { sourceIds: [a, b], title: { kind: "generate" } });
  assert.deepEqual(result.problems, [{ noteId: a, reason: "recording" }]);
});

test("the IPC refuses nesting: a combined note with hidden sources cannot be combined again", async () => {
  const { databaseManager, invoke } = setupIpc();
  const a = seedMeeting(databaseManager, {});
  const b = seedMeeting(databaseManager, { createdAt: "2026-11-02 10:00:00" });
  const c = seedMeeting(databaseManager, { createdAt: "2026-11-02 11:00:00" });
  const first = await invoke("combine-notes", { sourceIds: [a, b], title: { kind: "generate" } });
  assert.equal(first.success, true);

  const again = await invoke("combine-notes", {
    sourceIds: [first.combinedNoteId, c],
    title: { kind: "generate" },
  });
  assert.deepEqual(again.problems, [
    { noteId: first.combinedNoteId, reason: "combinedWithSources" },
  ]);
  const hidden = await invoke("combine-notes", { sourceIds: [a, c], title: { kind: "generate" } });
  assert.deepEqual(hidden.problems, [{ noteId: a, reason: "hidden" }]);
});

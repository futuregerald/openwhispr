const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { requireSqlite } = require("../support/sqlite.js");

// The real IPC handlers, registered against a stub electron and driven directly.
// A test that only re-read the handler's source text could not fail; this one
// calls the handler and reads the database afterwards.
let userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "openwhispr-call-split-ipc-"));
const registered = new Map();

const fakeElectron = {
  ipcMain: {
    handle: (channel, fn) => registered.set(channel, fn),
    on: () => {},
    removeHandler: () => {},
  },
  app: {
    getPath: () => userDataDir,
    getAppPath: () => process.cwd(),
    getVersion: () => "0.0.0",
    isPackaged: false,
    isReady: () => false,
    on: () => {},
    whenReady: () => Promise.resolve(),
  },
  BrowserWindow: class {
    static getAllWindows() {
      return [];
    }
  },
  shell: {},
  dialog: {},
  clipboard: {},
  net: { fetch: () => Promise.reject(new Error("no network in tests")) },
  safeStorage: { isEncryptionAvailable: () => false },
  systemPreferences: { getMediaAccessStatus: () => "granted" },
  nativeTheme: {},
  screen: {},
  session: {},
  desktopCapturer: {},
};

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === "electron") return fakeElectron;
  return originalLoad.call(this, request, parent, isMain);
};

process.env.NODE_ENV = "test";

const IPCHandlers = require(path.join(__dirname, "../../src/helpers/ipcHandlers.js"));
const DatabaseManager = require(path.join(__dirname, "../../src/helpers/database.js"));

const SEGMENTS_PER_CALL = 25;
const SPACING_SECONDS = 25;
const SILENCE_SECONDS = 150;

// Call A ends on a farewell (+2) and call B opens on a greeting (+2), against a
// threshold of 3. Each side holds 25 segments and spans 600s, clearing
// MIN_SESSION_SEGMENTS and MIN_PIECE_SECONDS.
function weldedSegments(callCount = 2) {
  const segments = [];
  for (let call = 0; call < callCount; call += 1) {
    const base = call * ((SEGMENTS_PER_CALL - 1) * SPACING_SECONDS + SILENCE_SECONDS);
    for (let i = 0; i < SEGMENTS_PER_CALL; i += 1) {
      let text = `Call ${call} turn ${i}: we walked the migration plan and the staffing for it.`;
      if (i === 0 && call > 0) text = "Hey, thanks for joining, can you hear me?";
      if (i === SEGMENTS_PER_CALL - 1 && call < callCount - 1) {
        text = "Alright, talk to you later, bye.";
      }
      segments.push({
        id: `seg-${call}-${i}`,
        text,
        source: "system",
        speaker: `speaker_${call}`,
        timestamp: base + i * SPACING_SECONDS,
      });
    }
  }
  return segments;
}

function singleCallSegments() {
  return weldedSegments(1);
}

function setup() {
  requireSqlite();
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "openwhispr-call-split-ipc-"));
  registered.clear();

  const handlers = Object.create(IPCHandlers.prototype);
  const databaseManager = new DatabaseManager();
  const broadcasts = [];
  const vectorUpserts = [];
  const enqueued = [];

  Object.assign(handlers, {
    databaseManager,
    broadcastToWindows: (channel, payload) => broadcasts.push({ channel, payload }),
    _noteFilesEnabled: false,
    _asyncVectorUpsert: (note) => vectorUpserts.push(note.id),
    _asyncMirrorWrite: () => {},
  });

  handlers.setupHandlers();
  handlers.backgroundJobQueue.enqueueKind = (key, kind, payload) => {
    enqueued.push({ key, kind, payload });
    return true;
  };

  return { handlers, databaseManager, broadcasts, vectorUpserts, enqueued };
}

// Every renderer broadcast in these handlers is deferred with setImmediate, the
// same way db-save-note defers note-added, so a synchronous assertion would read
// an empty list and prove nothing.
const flushBroadcasts = () => new Promise((resolve) => setImmediate(resolve));

const invoke = (channel, ...args) => {
  const handler = registered.get(channel);
  assert.ok(handler, `no handler registered for ${channel}`);
  return handler({}, ...args);
};

function seedNote(databaseManager, { segments, audioPath = null, title = "Team sync" }) {
  const created = databaseManager.saveNote(title, "", "meeting", null, 1400, null);
  const updates = { transcript: JSON.stringify(segments) };
  if (audioPath) updates.system_audio_path = audioPath;
  databaseManager.updateNote(created.note.id, updates);
  return created.note.id;
}

// ── Scanning ────────────────────────────────────────────────────────────────

test("the scan reports how many calls a welded recording holds", async () => {
  const { databaseManager } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });

  const result = await invoke("scan-note-call-boundaries", noteId);

  assert.equal(result.success, true);
  assert.equal(result.noteId, noteId);
  assert.equal(result.boundaryCount, 1);
  assert.equal(result.callCount, 2);
});

test("the scan lists each cut with its first line, time, gap and reasons for the review sheet", async () => {
  const { databaseManager } = setup();
  const segments = weldedSegments(3);
  const noteId = seedNote(databaseManager, { segments });

  const { cuts } = await invoke("scan-note-call-boundaries", noteId);

  assert.equal(cuts.length, 2);
  assert.deepEqual(
    cuts.map((cut) => cut.lineIndex),
    [SEGMENTS_PER_CALL, SEGMENTS_PER_CALL * 2]
  );
  assert.equal(cuts[0].text, segments[SEGMENTS_PER_CALL].text);
  assert.equal(cuts[0].atSeconds, segments[SEGMENTS_PER_CALL].timestamp);
  assert.ok(cuts[0].gapSeconds >= 150);
  assert.ok(cuts[0].reasons.includes("farewell-cue"));
  assert.equal(cuts[0].contentBacked, true);
});

test("a cut's clock time comes from the note's created_at when it has no transcript origin", async () => {
  const { databaseManager } = setup();
  const segments = weldedSegments(2);
  const noteId = seedNote(databaseManager, { segments });
  databaseManager.setNoteCreatedAt(noteId, "2026-10-02 09:00:00");

  const { cuts } = await invoke("scan-note-call-boundaries", noteId);

  assert.equal(cuts[0].atMs, Date.UTC(2026, 9, 2, 9, 0, 0) + cuts[0].atSeconds * 1000);
});

test("a split-off part counts its cut times from the call's start, not from its own created_at", async () => {
  const { databaseManager } = setup();
  const segments = weldedSegments(2).map((segment) => ({
    ...segment,
    timestamp: segment.timestamp + 600,
  }));
  const noteId = seedNote(databaseManager, { segments });
  databaseManager.setNoteCreatedAt(noteId, "2026-10-02 09:10:00");
  databaseManager.updateNote(noteId, { split_parent_note_id: 4242, slice_start_s: 600 });

  const { cuts } = await invoke("scan-note-call-boundaries", noteId);

  assert.equal(
    cuts[0].atMs,
    Date.UTC(2026, 9, 2, 9, 0, 0) + segments[SEGMENTS_PER_CALL].timestamp * 1000
  );
});

test("a cut has no clock time when the note has neither an origin nor a created_at to count from", async () => {
  const { databaseManager } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments(2) });
  databaseManager.db.prepare("UPDATE notes SET created_at = NULL WHERE id = ?").run(noteId);

  const { cuts } = await invoke("scan-note-call-boundaries", noteId);

  assert.equal(cuts[0].atMs, null);
});

test("the scan of a recording with no boundary lists no cuts", async () => {
  const { databaseManager } = setup();
  const noteId = seedNote(databaseManager, { segments: singleCallSegments() });

  const result = await invoke("scan-note-call-boundaries", noteId);

  assert.deepEqual(result.cuts, []);
});

test("the scan reports one call for a recording with no boundary", async () => {
  const { databaseManager } = setup();
  const noteId = seedNote(databaseManager, { segments: singleCallSegments() });

  const result = await invoke("scan-note-call-boundaries", noteId);
  assert.equal(result.callCount, 1);
  assert.equal(result.boundaryCount, 0);
});

test("the scan refuses a note that does not exist instead of claiming one call", async () => {
  setup();
  const result = await invoke("scan-note-call-boundaries", 9999);
  assert.equal(result.success, false);
  assert.match(result.error, /not found/i);
});

// ── Splitting ───────────────────────────────────────────────────────────────

test("splitting a welded note creates the sibling and schedules its own notes", async () => {
  const { databaseManager, broadcasts, vectorUpserts, enqueued } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });

  const result = await invoke("split-note-calls", noteId);
  assert.equal(result.success, true);
  assert.equal(result.childNoteIds.length, 1);
  const childId = result.childNoteIds[0];

  assert.equal(JSON.parse(databaseManager.getNote(noteId).transcript).length, SEGMENTS_PER_CALL);
  assert.equal(JSON.parse(databaseManager.getNote(childId).transcript).length, SEGMENTS_PER_CALL);

  assert.equal(
    databaseManager.getNote(childId).title,
    "",
    "an inherited title is not a placeholder, so the pipeline would refuse to title the child"
  );

  await flushBroadcasts();
  const added = broadcasts.filter((b) => b.channel === "note-added").map((b) => b.payload.id);
  assert.deepEqual(added, [childId], "the renderer only learns about a new note from note-added");
  assert.ok(
    broadcasts.some((b) => b.channel === "note-updated" && b.payload.id === noteId),
    "the parent's transcript changed in place and the renderer has no other refresh path"
  );
  assert.ok(
    vectorUpserts.includes(noteId) && vectorUpserts.includes(childId),
    "both halves must be re-embedded or search_notes still answers with the welded text"
  );

  // The parent keeps its meeting type and its title, so it needs neither
  // classify nor title — and the full pipeline's notes step writes
  // enhanced_content UNCONDITIONALLY, so running it on the parent would destroy
  // notes the user had hand-edited, which is exactly what the confirm dialog
  // promises will not happen. Its notes do have to be regenerated, because its
  // transcript is now one call rather than two, so it gets the notes-only job
  // that keeps hand edits.
  assert.deepEqual(
    enqueued.map((job) => ({ kind: job.kind, ...job.payload })).sort((a, b) => a.noteId - b.noteId),
    [
      { kind: "regenerate-notes", noteId },
      { kind: "post-call-pipeline", noteId: childId, fromStep: "classify" },
    ],
    "the parent must not re-run the full pipeline over its own hand edits"
  );
});

test("a hand-edited parent keeps its notes when the split is confirmed", async () => {
  const { databaseManager, enqueued } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });
  databaseManager.updateNote(noteId, {
    enhanced_content: "## My own notes\n\nwhich I wrote by hand",
    enhanced_generated_hash: "a-hash-of-something-else",
  });

  await invoke("split-note-calls", noteId);

  const parentJob = enqueued.find((job) => job.payload.noteId === noteId);
  assert.equal(parentJob.kind, "regenerate-notes");
  assert.notEqual(
    parentJob.payload.allowOverwrite,
    true,
    "allowOverwrite: true is what makes runSingleStep skip the hand-edit guard"
  );
});

test("splitting a three-call recording yields three notes", async () => {
  const { databaseManager } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments(3) });

  const result = await invoke("split-note-calls", noteId);
  assert.equal(result.success, true);
  assert.equal(result.childNoteIds.length, 2);
  for (const id of [noteId, ...result.childNoteIds]) {
    assert.equal(JSON.parse(databaseManager.getNote(id).transcript).length, SEGMENTS_PER_CALL);
  }
});

test("splitting a note with no boundary writes nothing", async () => {
  const { databaseManager, broadcasts, enqueued } = setup();
  const noteId = seedNote(databaseManager, { segments: singleCallSegments() });
  const before = databaseManager.getNote(noteId).transcript;

  const result = await invoke("split-note-calls", noteId);
  assert.equal(result.success, false);
  assert.equal(result.reason, "no-boundary");
  assert.equal(databaseManager.getNote(noteId).transcript, before);
  assert.deepEqual(
    broadcasts.filter((b) => b.channel === "note-added"),
    []
  );
  assert.deepEqual(enqueued, []);
});

// ── Dismissing ──────────────────────────────────────────────────────────────

test("dismissing the suggestion persists, so the banner stays gone", async () => {
  const { databaseManager, broadcasts } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });

  const result = await invoke("dismiss-note-call-split", noteId);
  assert.equal(result.success, true);
  assert.equal(databaseManager.getNote(noteId).call_split_dismissed, 1);
  await flushBroadcasts();
  assert.ok(broadcasts.some((b) => b.channel === "note-updated" && b.payload.id === noteId));
});

// ── Deleting shared audio (plan §6 / Phase D fix I6) ────────────────────────

test("deleting the audio clears the path on every note that shares the file", async () => {
  const { databaseManager } = setup();
  const audioPath = path.join(userDataDir, "welded.opus");
  fs.writeFileSync(audioPath, "audio");

  const parentId = seedNote(databaseManager, { segments: weldedSegments(), audioPath });
  const childId = (await invoke("split-note-calls", parentId)).childNoteIds[0];
  assert.equal(databaseManager.getNote(childId).system_audio_path, audioPath);

  const result = await invoke("delete-note-audio", parentId);
  assert.equal(result.success, true);
  assert.equal(fs.existsSync(audioPath), false, "the file itself must be gone");

  assert.equal(databaseManager.getNote(parentId).system_audio_path, null);
  assert.equal(
    databaseManager.getNote(childId).system_audio_path,
    null,
    "a sibling left pointing at a deleted file is an orphan the player cannot load"
  );
});

test("deleting the audio leaves a note that does not share the file alone", async () => {
  const { databaseManager } = setup();
  const sharedPath = path.join(userDataDir, "shared.opus");
  const otherPath = path.join(userDataDir, "other.opus");
  fs.writeFileSync(sharedPath, "audio");
  fs.writeFileSync(otherPath, "audio");

  const noteId = seedNote(databaseManager, {
    segments: singleCallSegments(),
    audioPath: sharedPath,
  });
  const unrelatedId = seedNote(databaseManager, {
    segments: singleCallSegments(),
    audioPath: otherPath,
  });

  await invoke("delete-note-audio", noteId);

  assert.equal(databaseManager.getNote(unrelatedId).system_audio_path, otherPath);
  assert.equal(fs.existsSync(otherPath), true);
});

test("deleting the audio of a note that does not exist reports it", async () => {
  setup();
  const result = await invoke("delete-note-audio", 9999);
  assert.equal(result.success, false);
  assert.match(result.error, /not found/i);
});

// ── The split loop itself (moved here from the pipeline, which no longer splits)

// splitNoteCalls splits at the LAST boundary each time and re-detects, so a
// three-call morning needs two iterations. Every candidate note in the real
// library has exactly one boundary, so without this a loop that ran once would
// still pass every other test and a three-call recording would come out as one
// note plus a still-welded two-call note.
test("the split loop keeps going until no boundary is left", async () => {
  const { splitNoteCalls } = require("../../src/helpers/noteCallSplit.js");
  const { databaseManager } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments(3) });

  const result = await splitNoteCalls({
    databaseManager,
    noteId,
    onNoteCreated: () => {},
  });

  assert.equal(result.success, true);
  assert.equal(result.childNoteIds.length, 2);
  for (const id of [noteId, ...result.childNoteIds]) {
    assert.equal(JSON.parse(databaseManager.getNote(id).transcript).length, SEGMENTS_PER_CALL);
  }
});

test("the split loop terminates at maxSplits rather than looping forever", async () => {
  const { splitNoteCalls } = require("../../src/helpers/noteCallSplit.js");
  const { databaseManager } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments(3) });

  const result = await splitNoteCalls({
    databaseManager,
    noteId,
    onNoteCreated: () => {},
    maxSplits: 1,
  });

  assert.equal(result.success, true);
  assert.equal(result.childNoteIds.length, 1, "the cap stops the loop one split in");
  assert.equal(
    JSON.parse(databaseManager.getNote(noteId).transcript).length,
    SEGMENTS_PER_CALL * 2,
    "the parent is left still holding two calls, which the banner will offer again"
  );
});

// Every note the pipeline has already re-transcribed has transcript_origin_ms
// NULL and transcript_origin_source "unanchored", and the origin backfill skips
// rows that already have a source, so the origin never comes back. Without an
// anchor the child inherits the parent's created_at, and since PR #116 that is
// both the date the notes list shows and the key it sorts on — so the two pieces
// would show one date and sit next to each other, which is the opposite of what
// splitting is for. The banner is now the only split path, so this is the main
// case, not an edge one.
test("a split dates each half from its own meeting time even with no transcript origin", async () => {
  const { databaseManager } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });
  assert.equal(databaseManager.setNoteCreatedAt(noteId, "2026-10-02 09:00:00").success, true);
  assert.equal(databaseManager.getNote(noteId).transcript_origin_ms, null);

  const childId = (await invoke("split-note-calls", noteId)).childNoteIds[0];

  const childFirstOffsetSeconds = (SEGMENTS_PER_CALL - 1) * SPACING_SECONDS + SILENCE_SECONDS;
  const expected = new Date(Date.UTC(2026, 9, 2, 9, 0, 0) + childFirstOffsetSeconds * 1000)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");

  assert.equal(databaseManager.getNote(childId).created_at, expected);
  assert.notEqual(
    databaseManager.getNote(childId).created_at,
    databaseManager.getNote(noteId).created_at,
    "two pieces sharing a date sort together and read as one meeting"
  );
});

test("the anchor reads created_at as UTC, the way CURRENT_TIMESTAMP wrote it", async () => {
  // created_at is stored 'YYYY-MM-DD HH:MM:SS' in UTC. Parsing it with
  // new Date("2026-01-02 03:00:00") reads it as LOCAL time, which shifts every
  // split child by the machine's offset — invisible in UTC-0 and wrong anywhere
  // else.
  const { databaseManager } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });
  databaseManager.setNoteCreatedAt(noteId, "2026-01-02 03:00:00");

  const childId = (await invoke("split-note-calls", noteId)).childNoteIds[0];

  assert.equal(databaseManager.getNote(childId).created_at, "2026-01-02 03:12:30");
});

// ── The 30-day audio sweep over a shared recording ──────────────────────────

// delete-note-audio has no renderer caller; the retention sweep is the path
// that actually deletes meeting audio, and it derives the owning note from the
// FILENAME. A split child's id appears in no filename, so the sweep used to ask
// only the parent whether the meeting was processed and to clear only the
// parent's columns.
function seedSplitPairSharingAudio(databaseManager) {
  const AudioStorageManager = require("../../src/helpers/audioStorage.js");
  const audioStorageManager = new AudioStorageManager();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });
  const audioPath = path.join(
    audioStorageManager.audioDir,
    `OpenWhispr-meeting-${noteId}-20261002-system.opus`
  );
  fs.writeFileSync(audioPath, "audio");
  databaseManager.updateNote(noteId, { system_audio_path: audioPath });

  return { audioStorageManager, noteId, audioPath };
}

test("the sweep keeps a shared recording while either half still has no notes", async () => {
  const { databaseManager } = setup();
  const { audioStorageManager, noteId, audioPath } = seedSplitPairSharingAudio(databaseManager);
  const childId = (await invoke("split-note-calls", noteId)).childNoteIds[0];

  databaseManager.updateNote(noteId, { enhanced_content: "## Notes for the first call" });
  databaseManager.updateNote(childId, { enhanced_content: null });

  audioStorageManager.cleanupExpiredAudio(0, databaseManager);

  assert.equal(fs.existsSync(audioPath), true, "the child's meeting has no other copy");
  assert.equal(databaseManager.getNote(noteId).system_audio_path, audioPath);
  assert.equal(databaseManager.getNote(childId).system_audio_path, audioPath);
});

test("when the sweep deletes a shared recording it clears the path on both halves", async () => {
  const { databaseManager } = setup();
  const { audioStorageManager, noteId, audioPath } = seedSplitPairSharingAudio(databaseManager);
  const childId = (await invoke("split-note-calls", noteId)).childNoteIds[0];

  for (const id of [noteId, childId]) {
    databaseManager.updateNote(id, { enhanced_content: "## Notes" });
  }

  audioStorageManager.cleanupExpiredAudio(0, databaseManager);

  assert.equal(fs.existsSync(audioPath), false);
  assert.equal(databaseManager.getNote(noteId).system_audio_path, null);
  assert.equal(
    databaseManager.getNote(childId).system_audio_path,
    null,
    "a sibling pointing at a deleted file still hands the player a URL, and its Reprocess is disabled"
  );
});

// ── Manual re-transcription over a slice ─────────────────────────────────────

// The pipeline's retranscribe step grew a slice gate; this handler, which calls
// the same module on the same whole shared audio file and writes straight into
// notes.transcript, did not get one. Running it on either half re-welds the full
// recording into that note. The handler's own comment warns that it once carried
// a second copy of this logic and so a second copy of a bug, and the gate went
// into only one of the two copies.
test("manual re-transcription refuses a slice instead of re-welding it", async () => {
  const { databaseManager } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });
  const childId = (await invoke("split-note-calls", noteId)).childNoteIds[0];

  for (const id of [noteId, childId]) {
    const before = databaseManager.getNote(id).transcript;
    const result = await invoke("retranscribe-meeting-note", id);

    assert.equal(result.success, false, `note ${id} is a slice of a longer recording`);
    assert.match(result.error, /part of a longer recording/i);
    assert.equal(databaseManager.getNote(id).transcript, before);
  }
});

// ── A failure partway through the loop ───────────────────────────────────────

// splitNoteCalls had no try/catch and the banner had try/finally with no catch,
// so a throw on the second iteration left the first child committed, enqueued no
// jobs for anything, and told the user nothing at all.
test("a throw partway through the loop reports the failure and keeps what committed", async () => {
  const { splitNoteCalls } = require("../../src/helpers/noteCallSplit.js");
  const { databaseManager } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments(3) });

  let calls = 0;
  const result = await splitNoteCalls({
    databaseManager,
    noteId,
    onNoteCreated: () => {
      calls += 1;
      if (calls === 2) throw new Error("the renderer broadcast blew up");
    },
  });

  assert.equal(result.success, false);
  assert.equal(result.reason, "split-failed-partway");
  assert.match(result.error, /blew up/);
  assert.deepEqual(result.childNoteIds.length, 1, "the first child committed and must be reported");
  assert.equal(
    JSON.parse(databaseManager.getNote(result.childNoteIds[0]).transcript).length,
    SEGMENTS_PER_CALL
  );
});

test("the halves that did commit still get their own notes scheduled", async () => {
  const { databaseManager, enqueued } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments(3) });

  const { splitNoteCalls } = require("../../src/helpers/noteCallSplit.js");
  const partway = await splitNoteCalls({
    databaseManager,
    noteId,
    onNoteCreated: () => {},
    maxSplits: 1,
  });
  assert.equal(partway.childNoteIds.length, 1);

  // Drive the handler on a fresh note so the enqueue list belongs to one split.
  const otherId = seedNote(databaseManager, { segments: weldedSegments() });
  await invoke("split-note-calls", otherId);
  assert.ok(
    enqueued.some((job) => job.payload.noteId === otherId && job.kind === "regenerate-notes"),
    "the parent is left with notes describing a transcript it no longer has"
  );
});

// ── A caller-supplied cut source (NEXT marks) ────────────────────────────────

test("the split loop cuts where reportFor says, re-reading the shrunken parent each time", async () => {
  const { splitNoteCalls } = require("../../src/helpers/noteCallSplit.js");
  const { cutReportAt, cutPositionsForOffsets } = await import("../../src/helpers/lineCut.js");
  const { databaseManager } = setup();
  const noteId = seedNote(databaseManager, { segments: singleCallSegments() });
  const marks = [8 * SPACING_SECONDS, 16 * SPACING_SECONDS];
  const seenLengths = [];

  const result = await splitNoteCalls({
    databaseManager,
    noteId,
    onNoteCreated: () => {},
    reportFor: (segments) => {
      seenLengths.push(segments.length);
      return cutReportAt(segments, cutPositionsForOffsets(segments, marks));
    },
  });

  assert.equal(result.success, true);
  assert.deepEqual(seenLengths, [25, 16, 8], "each attempt must see the transcript as it now is");
  assert.equal(result.childNoteIds.length, 2);
  const lengths = [noteId, ...result.childNoteIds].map(
    (id) => JSON.parse(databaseManager.getNote(id).transcript).length
  );
  assert.deepEqual(lengths, [8, 8, 9]);
  const firstStamps = result.childNoteIds.map(
    (id) => JSON.parse(databaseManager.getNote(id).transcript)[0].timestamp
  );
  assert.deepEqual(
    firstStamps,
    [8 * SPACING_SECONDS, 16 * SPACING_SECONDS],
    "children in time order"
  );
});

test("a reportFor that finds nothing to cut leaves the note alone", async () => {
  const { splitNoteCalls } = require("../../src/helpers/noteCallSplit.js");
  const { cutReportAt } = await import("../../src/helpers/lineCut.js");
  const { databaseManager } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });
  const before = databaseManager.getNote(noteId).transcript;

  const result = await splitNoteCalls({
    databaseManager,
    noteId,
    onNoteCreated: () => {},
    reportFor: (segments) => cutReportAt(segments, []),
  });

  assert.equal(result.success, false);
  assert.equal(result.reason, "no-boundary");
  assert.deepEqual(result.childNoteIds, []);
  assert.equal(databaseManager.getNote(noteId).transcript, before);
});

// ── Splitting at a chosen line ───────────────────────────────────────────────

test("splitting at a line partitions the transcript at that line and schedules both notes", async () => {
  const { databaseManager, broadcasts, vectorUpserts, enqueued } = setup();
  const segments = singleCallSegments();
  const noteId = seedNote(databaseManager, { segments });

  const result = await invoke("split-note-at-line", noteId, 10, {});

  assert.equal(result.success, true);
  assert.equal(result.parentNoteId, noteId);
  assert.equal(result.childNoteIds.length, 1);
  const childId = result.childNoteIds[0];

  const parent = JSON.parse(databaseManager.getNote(noteId).transcript);
  const child = JSON.parse(databaseManager.getNote(childId).transcript);
  assert.deepEqual(
    parent.map((s) => s.id),
    segments.slice(0, 10).map((s) => s.id)
  );
  assert.deepEqual(
    child.map((s) => s.id),
    segments.slice(10).map((s) => s.id)
  );
  assert.equal(databaseManager.getNote(childId).split_parent_note_id, noteId);

  await flushBroadcasts();
  assert.deepEqual(
    broadcasts.filter((b) => b.channel === "note-added").map((b) => b.payload.id),
    [childId]
  );
  assert.ok(broadcasts.some((b) => b.channel === "note-updated" && b.payload.id === noteId));
  assert.ok(vectorUpserts.includes(noteId) && vectorUpserts.includes(childId));

  assert.deepEqual(
    enqueued.map((job) => ({ kind: job.kind, ...job.payload })).sort((a, b) => a.noteId - b.noteId),
    [
      { kind: "regenerate-notes", noteId },
      { kind: "post-call-pipeline", noteId: childId, fromStep: "classify" },
    ]
  );
});

test("the line index is a position in the stored array, whatever order the array is in", async () => {
  const { databaseManager } = setup();
  const stamps = [30, 0, 20, 10];
  const segments = stamps.map((timestamp, i) => ({
    id: `s${i}`,
    text: `invented ${i}`,
    source: "system",
    speaker: "speaker_0",
    timestamp,
  }));
  const noteId = seedNote(databaseManager, { segments });

  const result = await invoke("split-note-at-line", noteId, 2, {});

  assert.equal(result.success, true);
  const parentIds = JSON.parse(databaseManager.getNote(noteId).transcript).map((s) => s.id);
  const childIds = JSON.parse(databaseManager.getNote(result.childNoteIds[0]).transcript).map(
    (s) => s.id
  );
  assert.deepEqual(parentIds, ["s1", "s3"], "lines before ts 20 in time");
  assert.deepEqual(childIds, ["s2", "s0"]);
});

test("the second name titles the new note and the first renames the original", async () => {
  const { databaseManager } = setup();
  const noteId = seedNote(databaseManager, { segments: singleCallSegments(), title: "Team sync" });

  const result = await invoke("split-note-at-line", noteId, 10, {
    firstTitle: "  Planning  ",
    secondTitle: "Retro",
  });

  assert.equal(databaseManager.getNote(noteId).title, "Planning");
  assert.equal(databaseManager.getNote(result.childNoteIds[0]).title, "Retro");
});

test("blank names leave the original title alone and the new note untitled", async () => {
  const { databaseManager } = setup();
  const noteId = seedNote(databaseManager, { segments: singleCallSegments(), title: "Team sync" });

  const result = await invoke("split-note-at-line", noteId, 10, {
    firstTitle: "   ",
    secondTitle: "",
  });

  assert.equal(databaseManager.getNote(noteId).title, "Team sync");
  assert.equal(databaseManager.getNote(result.childNoteIds[0]).title, "");

  const second = seedNote(databaseManager, { segments: singleCallSegments(), title: "Other" });
  await invoke("split-note-at-line", second, 5);
  assert.equal(databaseManager.getNote(second).title, "Other");
});

test("a line that is not a valid cut is refused and nothing is written", async () => {
  const { databaseManager, broadcasts, enqueued } = setup();
  const noteId = seedNote(databaseManager, { segments: singleCallSegments() });
  const before = databaseManager.getNote(noteId).transcript;

  for (const lineIndex of [0, -1, 25, 999, 1.5, "3", null, undefined, NaN]) {
    const result = await invoke("split-note-at-line", noteId, lineIndex, {});
    assert.equal(result.success, false, String(lineIndex));
    assert.equal(result.reason, "invalid-line", String(lineIndex));
  }
  assert.equal(databaseManager.getNote(noteId).transcript, before);
  assert.deepEqual(enqueued, []);
  await flushBroadcasts();
  assert.deepEqual(
    broadcasts.filter((b) => b.channel === "note-added"),
    []
  );
});

test("the earliest line in time is not a valid cut even when it is not first in the array", async () => {
  const { databaseManager } = setup();
  const segments = [30, 0, 20, 10].map((timestamp, i) => ({
    id: `s${i}`,
    text: `invented ${i}`,
    source: "system",
    speaker: "speaker_0",
    timestamp,
  }));
  const noteId = seedNote(databaseManager, { segments });

  const result = await invoke("split-note-at-line", noteId, 1, {});
  assert.equal(result.success, false);
  assert.equal(result.reason, "invalid-line");
});

test("a note whose timing cannot be cut safely is refused with the reason", async () => {
  const { databaseManager, enqueued } = setup();
  const base = 1790870467607;
  const mixed = [4.5, 10.5, 14.3, base + 2000, base + 9000].map((timestamp, i) => ({
    id: `s${i}`,
    text: `invented ${i}`,
    source: "system",
    speaker: "speaker_0",
    timestamp,
  }));
  const mixedId = seedNote(databaseManager, { segments: mixed });

  const result = await invoke("split-note-at-line", mixedId, 2, {});

  assert.equal(result.success, false);
  assert.equal(result.reason, "unsafe-timing");
  assert.equal(result.safetyReason, "mixed-units");
  assert.deepEqual(JSON.parse(databaseManager.getNote(mixedId).transcript), mixed);
  assert.deepEqual(enqueued, []);

  const plainId = databaseManager.saveNote("Plain", "", "meeting", null, null, null).note.id;
  databaseManager.updateNote(plainId, { transcript: "just some words" });
  const plain = await invoke("split-note-at-line", plainId, 1, {});
  assert.equal(plain.reason, "unsafe-timing");
  assert.equal(plain.safetyReason, "plain-text");
});

test("splitting at a line of a note that does not exist reports it", async () => {
  setup();
  const result = await invoke("split-note-at-line", 9999, 3, {});
  assert.equal(result.success, false);
  assert.equal(result.reason, "note-not-found");
});

test("a split at a line keeps the audio paths and dates the new note from its first line", async () => {
  const { databaseManager } = setup();
  const noteId = seedNote(databaseManager, {
    segments: singleCallSegments(),
    audioPath: "/tmp/openwhispr-test/system.opus",
  });
  databaseManager.setNoteCreatedAt(noteId, "2026-10-02 09:00:00");

  const result = await invoke("split-note-at-line", noteId, 10, {});

  const child = databaseManager.getNote(result.childNoteIds[0]);
  assert.equal(child.system_audio_path, "/tmp/openwhispr-test/system.opus");
  assert.equal(child.created_at, "2026-10-02 09:04:10");
  const parent = databaseManager.getNote(noteId);
  assert.ok(parent.slice_end_s <= child.slice_start_s);
});

// ── Splits are refused while the note's pipeline is queued or running ───────

const queuePipelineJob = (
  handlers,
  noteId,
  { status = "pending", key = `post-call-${noteId}` } = {}
) => {
  const row = handlers._jobStore.insert(key, "post-call-pipeline", { noteId });
  if (status === "running") handlers._jobStore.markRunning(row.id);
  if (status === "failed") handlers._jobStore.markFailed(row.id, new Error("boom"));
  return row;
};

for (const status of ["pending", "running"]) {
  test(`a split at a line is refused while the note's pipeline is ${status}`, async () => {
    const { handlers, databaseManager, enqueued } = setup();
    const noteId = seedNote(databaseManager, { segments: singleCallSegments() });
    const before = databaseManager.getNote(noteId).transcript;
    queuePipelineJob(handlers, noteId, { status, key: `post-call-retry-${noteId}` });

    const result = await invoke("split-note-at-line", noteId, 10, {});

    assert.deepEqual(result, { success: false, reason: "pipeline-running" });
    assert.equal(databaseManager.getNote(noteId).transcript, before);
    assert.deepEqual(enqueued, []);
  });

  test(`a call split is refused while the note's pipeline is ${status}`, async () => {
    const { handlers, databaseManager } = setup();
    const noteId = seedNote(databaseManager, { segments: weldedSegments(2) });
    const before = databaseManager.getNote(noteId).transcript;
    queuePipelineJob(handlers, noteId, { status });

    const result = await invoke("split-note-calls", noteId);

    assert.deepEqual(result, { success: false, reason: "pipeline-running" });
    assert.equal(databaseManager.getNote(noteId).transcript, before);
  });
}

test("another note's pipeline, a failed job and a regenerate job do not block a split", async () => {
  const { handlers, databaseManager } = setup();
  const noteId = seedNote(databaseManager, { segments: singleCallSegments() });
  const otherId = seedNote(databaseManager, { segments: singleCallSegments() });
  queuePipelineJob(handlers, otherId);
  queuePipelineJob(handlers, noteId, { status: "failed" });
  handlers._jobStore.insert(`regenerate-notes-${noteId}`, "regenerate-notes", { noteId });

  const result = await invoke("split-note-at-line", noteId, 10, {});

  assert.equal(result.success, true);
});

test("a split at a line is refused when the stored line is no longer the one the user chose", async () => {
  const { databaseManager, enqueued } = setup();
  const segments = singleCallSegments();
  const noteId = seedNote(databaseManager, { segments });
  const before = databaseManager.getNote(noteId).transcript;

  const result = await invoke("split-note-at-line", noteId, 10, {}, "words that were edited away");

  assert.deepEqual(result, { success: false, reason: "transcript-changed" });
  assert.equal(databaseManager.getNote(noteId).transcript, before);
  assert.deepEqual(enqueued, []);
});

test("a split at a line goes ahead when the stored line still reads as the user saw it", async () => {
  const { databaseManager } = setup();
  const segments = singleCallSegments();
  const noteId = seedNote(databaseManager, { segments });

  const result = await invoke("split-note-at-line", noteId, 10, {}, segments[10].text);

  assert.equal(result.success, true);
});

// ── Waiting for a split ─────────────────────────────────────────────────────

test("the retry list reports a welded recording as waiting, not as a note to retry", async () => {
  const { databaseManager } = setup();
  const waiting = seedNote(databaseManager, { segments: weldedSegments() });
  const kept = seedNote(databaseManager, { segments: weldedSegments() });
  databaseManager.updateNote(kept, { call_split_dismissed: 1 });
  const single = seedNote(databaseManager, { segments: singleCallSegments() });

  const result = await invoke("get-note-retry-steps", [waiting, kept, single]);

  assert.equal(result.steps[waiting], null);
  assert.equal(result.awaitingSplit[waiting], true);
  assert.equal(result.steps[kept], "notes");
  assert.equal(result.awaitingSplit[kept], false);
  assert.equal(result.steps[single], "notes");
  assert.equal(result.awaitingSplit[single], false);
});

// ── Choosing which cuts to make ─────────────────────────────────────────────

const cutAt = (segments, lineIndex) => ({ lineIndex, expectedText: segments[lineIndex].text });

test("splitting at only the chosen cuts leaves the other seam inside the note", async () => {
  const { databaseManager } = setup();
  const segments = weldedSegments(3);
  const noteId = seedNote(databaseManager, { segments });

  const result = await invoke("split-note-calls", noteId, [cutAt(segments, SEGMENTS_PER_CALL * 2)]);

  assert.equal(result.success, true);
  assert.equal(result.childNoteIds.length, 1);
  assert.equal(
    JSON.parse(databaseManager.getNote(noteId).transcript).length,
    SEGMENTS_PER_CALL * 2
  );
  assert.equal(
    JSON.parse(databaseManager.getNote(result.childNoteIds[0]).transcript).length,
    SEGMENTS_PER_CALL
  );
});

test("choosing both cuts makes three notes, and choosing the first alone keeps calls two and three together", async () => {
  const { databaseManager } = setup();
  const segments = weldedSegments(3);
  const both = seedNote(databaseManager, { segments });
  const first = seedNote(databaseManager, { segments });

  const all = await invoke("split-note-calls", both, [
    cutAt(segments, SEGMENTS_PER_CALL),
    cutAt(segments, SEGMENTS_PER_CALL * 2),
  ]);
  const onlyFirst = await invoke("split-note-calls", first, [cutAt(segments, SEGMENTS_PER_CALL)]);

  assert.equal(all.childNoteIds.length, 2);
  assert.equal(onlyFirst.childNoteIds.length, 1);
  assert.equal(
    JSON.parse(databaseManager.getNote(onlyFirst.childNoteIds[0]).transcript).length,
    SEGMENTS_PER_CALL * 2
  );
});

test("ten chosen cuts make eleven notes, past the detector's own limit of eight", async () => {
  const { databaseManager } = setup();
  const segments = weldedSegments(11);
  const noteId = seedNote(databaseManager, { segments });
  const cuts = Array.from({ length: 10 }, (_, i) => cutAt(segments, SEGMENTS_PER_CALL * (i + 1)));

  const result = await invoke("split-note-calls", noteId, cuts);

  assert.equal(result.success, true);
  assert.equal(result.childNoteIds.length, 10);
  assert.equal(JSON.parse(databaseManager.getNote(noteId).transcript).length, SEGMENTS_PER_CALL);
});

test("a seam the user left unticked is recorded as declined on the parent that still holds it", async () => {
  const { databaseManager } = setup();
  const segments = weldedSegments(3);
  const noteId = seedNote(databaseManager, { segments });

  const result = await invoke("split-note-calls", noteId, [cutAt(segments, SEGMENTS_PER_CALL * 2)]);

  assert.equal(databaseManager.getNote(noteId).call_split_dismissed, 1);
  assert.notEqual(databaseManager.getNote(result.childNoteIds[0]).call_split_dismissed, 1);
});

test("a seam left unticked is declined on the child that carries it, not on the parent that does not", async () => {
  const { databaseManager } = setup();
  const segments = weldedSegments(3);
  const noteId = seedNote(databaseManager, { segments });

  const result = await invoke("split-note-calls", noteId, [cutAt(segments, SEGMENTS_PER_CALL)]);

  assert.notEqual(databaseManager.getNote(noteId).call_split_dismissed, 1);
  assert.equal(databaseManager.getNote(result.childNoteIds[0]).call_split_dismissed, 1);
});

test("the windows hear about a declined seam, so the banner stops offering it", async () => {
  const { databaseManager, broadcasts } = setup();
  const segments = weldedSegments(3);
  const noteId = seedNote(databaseManager, { segments });

  const result = await invoke("split-note-calls", noteId, [cutAt(segments, SEGMENTS_PER_CALL)]);
  await flushBroadcasts();

  const lastHeardOf = (id) => broadcasts.filter((b) => b.payload.id === id).at(-1).payload;
  assert.equal(lastHeardOf(result.childNoteIds[0]).call_split_dismissed, 1);
});

test("a parent that keeps a declined seam rewrites its stale notes and does not wait", async () => {
  const { databaseManager, enqueued } = setup();
  const segments = weldedSegments(3);
  const noteId = seedNote(databaseManager, { segments });
  databaseManager.updateNote(noteId, { enhanced_content: "## Notes of all three calls" });

  const result = await invoke("split-note-calls", noteId, [cutAt(segments, SEGMENTS_PER_CALL * 2)]);

  const { noteAwaitsSplit } = require("../../src/helpers/noteAwaitsSplit.js");
  assert.equal(await noteAwaitsSplit(databaseManager.getNote(noteId)), false);
  assert.equal(await noteAwaitsSplit(databaseManager.getNote(result.childNoteIds[0])), false);
  assert.deepEqual(
    enqueued.find((job) => job.kind === "regenerate-notes"),
    {
      key: `regenerate-notes-${noteId}`,
      kind: "regenerate-notes",
      payload: { noteId, allowOverwrite: true },
    }
  );
});

test("ticking every detected cut records no declined seam", async () => {
  const { databaseManager, enqueued } = setup();
  const segments = weldedSegments(3);
  const noteId = seedNote(databaseManager, { segments });

  const result = await invoke("split-note-calls", noteId, [
    cutAt(segments, SEGMENTS_PER_CALL),
    cutAt(segments, SEGMENTS_PER_CALL * 2),
  ]);

  for (const id of [noteId, ...result.childNoteIds]) {
    assert.notEqual(databaseManager.getNote(id).call_split_dismissed, 1);
  }
  assert.deepEqual(enqueued.find((job) => job.kind === "regenerate-notes").payload, { noteId });
});

test("choosing no cut writes nothing and says so", async () => {
  const { databaseManager, enqueued } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments(3) });
  const before = databaseManager.getNote(noteId).transcript;

  const result = await invoke("split-note-calls", noteId, []);

  assert.deepEqual(result, { success: false, reason: "no-cuts-chosen", childNoteIds: [] });
  assert.equal(databaseManager.getNote(noteId).transcript, before);
  assert.deepEqual(enqueued, []);
});

test("a chosen cut whose line has since changed is refused before anything is written", async () => {
  const { databaseManager, enqueued } = setup();
  const segments = weldedSegments(3);
  const noteId = seedNote(databaseManager, { segments });
  const before = databaseManager.getNote(noteId).transcript;

  const result = await invoke("split-note-calls", noteId, [
    cutAt(segments, SEGMENTS_PER_CALL),
    { lineIndex: SEGMENTS_PER_CALL * 2, expectedText: "words that were edited away" },
  ]);

  assert.deepEqual(result, { success: false, reason: "transcript-changed", childNoteIds: [] });
  assert.equal(databaseManager.getNote(noteId).transcript, before);
  assert.deepEqual(enqueued, []);
});

test("a chosen cut is refused when the note's timing cannot be cut safely", async () => {
  const { databaseManager } = setup();
  const segments = weldedSegments(3).map((segment) => ({ ...segment, timestamp: null }));
  const noteId = seedNote(databaseManager, { segments });

  const result = await invoke("split-note-calls", noteId, [cutAt(segments, SEGMENTS_PER_CALL)]);

  assert.equal(result.success, false);
  assert.equal(result.reason, "unsafe-timing");
});

test("a split of chosen cuts is refused while the note's pipeline is running", async () => {
  const { handlers, databaseManager } = setup();
  const segments = weldedSegments(3);
  const noteId = seedNote(databaseManager, { segments });
  queuePipelineJob(handlers, noteId, { status: "running" });

  const result = await invoke("split-note-calls", noteId, [cutAt(segments, SEGMENTS_PER_CALL)]);

  assert.deepEqual(result, { success: false, reason: "pipeline-running" });
});

test("more cuts than the cap are refused instead of being split part way", async () => {
  const { databaseManager } = setup();
  const segments = weldedSegments(3);
  const noteId = seedNote(databaseManager, { segments });
  const many = Array.from({ length: 17 }, () => cutAt(segments, SEGMENTS_PER_CALL));

  const result = await invoke("split-note-calls", noteId, many);

  assert.equal(result.success, false);
  assert.equal(result.reason, "too-many-parts");
});

// ── Titles chosen in the review ─────────────────────────────────────────────

const titledCut = (segments, lineIndex, title) => ({ ...cutAt(segments, lineIndex), title });

test("each new note gets the title of the cut it starts at, and an empty title stays empty", async () => {
  const { databaseManager } = setup();
  const segments = weldedSegments(4);
  const noteId = seedNote(databaseManager, { segments, title: "Whole morning" });

  const result = await invoke(
    "split-note-calls",
    noteId,
    [
      titledCut(segments, SEGMENTS_PER_CALL * 3, "Vendor call"),
      titledCut(segments, SEGMENTS_PER_CALL, "  Hiring sync  "),
      titledCut(segments, SEGMENTS_PER_CALL * 2, ""),
    ],
    { firstTitle: "" }
  );

  assert.equal(result.success, true);
  assert.equal(result.childNoteIds.length, 3);
  const firstLines = result.childNoteIds.map(
    (id) => JSON.parse(databaseManager.getNote(id).transcript)[0].id
  );
  const titles = result.childNoteIds.map((id) => databaseManager.getNote(id).title);
  assert.deepEqual(firstLines, ["seg-1-0", "seg-2-0", "seg-3-0"]);
  assert.deepEqual(titles, ["Hiring sync", "", "Vendor call"]);
  assert.equal(databaseManager.getNote(noteId).title, "Whole morning");
});

test("titles follow their lines on a transcript stored out of time order", async () => {
  const { databaseManager } = setup();
  const segments = weldedSegments(3).reverse();
  const noteId = seedNote(databaseManager, { segments });
  const lineOf = (id) => segments.findIndex((segment) => segment.id === id);

  const result = await invoke("split-note-calls", noteId, [
    titledCut(segments, lineOf("seg-2-0"), "Third call"),
    titledCut(segments, lineOf("seg-1-0"), "Second call"),
  ]);

  assert.equal(result.success, true);
  for (const id of result.childNoteIds) {
    const child = databaseManager.getNote(id);
    const firstInTime = JSON.parse(child.transcript).reduce((best, line) =>
      line.timestamp < best.timestamp ? line : best
    );
    assert.equal(child.title, firstInTime.id === "seg-1-0" ? "Second call" : "Third call");
  }
});

test("the first title renames the part before the first cut", async () => {
  const { databaseManager } = setup();
  const segments = weldedSegments(2);
  const noteId = seedNote(databaseManager, { segments, title: "Whole morning" });

  await invoke("split-note-calls", noteId, [cutAt(segments, SEGMENTS_PER_CALL)], {
    firstTitle: "  Standup  ",
  });

  assert.equal(databaseManager.getNote(noteId).title, "Standup");
});

test("a first title longer than the limit is cut to it in the main process", async () => {
  const { databaseManager } = setup();
  const segments = weldedSegments(2);
  const noteId = seedNote(databaseManager, { segments, title: "Whole morning" });

  await invoke("split-note-calls", noteId, [cutAt(segments, SEGMENTS_PER_CALL)], {
    firstTitle: "y".repeat(900),
  });

  assert.equal(databaseManager.getNote(noteId).title, "y".repeat(200));
});

test("the duplicate-cut refusal has a message", async () => {
  const { splitFailureKey } = await import("../../src/helpers/lineSplit.js");

  assert.notEqual(splitFailureKey("duplicate-cut"), "notes.callSplit.failedUnknown");
});

test("a machine-written parent title left blank is written again for what is left", async () => {
  const { databaseManager, enqueued } = setup();
  const { digestGeneratedNotes } = require("../../src/helpers/generatedNotesDigest.js");
  const segments = weldedSegments(2);
  const noteId = seedNote(databaseManager, { segments, title: "Generated title" });
  databaseManager.setTitleGeneratedHash(noteId, digestGeneratedNotes("Generated title"));

  await invoke("split-note-calls", noteId, [cutAt(segments, SEGMENTS_PER_CALL)], {
    firstTitle: "",
  });

  assert.ok(
    enqueued.some((job) => job.kind === "regenerate-title" && job.payload.noteId === noteId)
  );
  assert.ok(
    enqueued.some((job) => job.kind === "regenerate-notes" && job.payload.noteId === noteId)
  );
});

test("a title the user wrote, or a first title given, is never written again", async () => {
  const { databaseManager, enqueued } = setup();
  const { digestGeneratedNotes } = require("../../src/helpers/generatedNotesDigest.js");
  const segments = weldedSegments(2);
  const typed = seedNote(databaseManager, { segments, title: "My own title" });
  const named = seedNote(databaseManager, { segments, title: "Generated title" });
  databaseManager.setTitleGeneratedHash(named, digestGeneratedNotes("Generated title"));

  await invoke("split-note-calls", typed, [cutAt(segments, SEGMENTS_PER_CALL)], { firstTitle: "" });
  await invoke("split-note-calls", named, [cutAt(segments, SEGMENTS_PER_CALL)], {
    firstTitle: "Standup",
  });

  assert.ok(!enqueued.some((job) => job.kind === "regenerate-title"));
});

test("the review's refusals have their own messages", async () => {
  const { splitFailureKey } = await import("../../src/helpers/lineSplit.js");

  assert.equal(splitFailureKey("too-many-parts"), "notes.callSplit.failedTooManyParts");
  assert.equal(splitFailureKey("no-cuts-chosen"), "notes.callSplit.failedNoCuts");
});

// ── The clock a child's relative stamps count from ──────────────────────────

const relativeChildOf = async (databaseManager, handlerChannel, args) => {
  const segments = singleCallSegments().map((segment, i) => ({
    ...segment,
    timestamp: 600 + i * SPACING_SECONDS,
  }));
  const noteId = seedNote(databaseManager, { segments });
  databaseManager.setNoteCreatedAt(noteId, "2026-10-02 09:10:00");
  databaseManager.updateNote(noteId, { split_parent_note_id: 4242, slice_start_s: 600 });
  const result = await invoke(handlerChannel, noteId, ...args(segments));
  return { segments, noteId, result };
};

test("a child with relative stamps and no origin anchors at created_at minus its slice start", async () => {
  const { databaseManager } = setup();

  const { segments, result } = await relativeChildOf(databaseManager, "split-note-at-line", (s) => [
    10,
    {},
    s[10].text,
  ]);

  const grandchild = databaseManager.getNote(result.childNoteIds[0]);
  const expected = new Date(Date.UTC(2026, 9, 2, 9, 0, 0) + segments[10].timestamp * 1000)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
  assert.equal(grandchild.created_at, expected);
});

test("the same anchor holds when the cut comes from a chosen cut", async () => {
  const { databaseManager } = setup();

  const { segments, result } = await relativeChildOf(databaseManager, "split-note-calls", (s) => [
    [{ lineIndex: 10, expectedText: s[10].text }],
  ]);

  const grandchild = databaseManager.getNote(result.childNoteIds[0]);
  const expected = new Date(Date.UTC(2026, 9, 2, 9, 0, 0) + segments[10].timestamp * 1000)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
  assert.equal(grandchild.created_at, expected);
});

test("a parent that kept its own created_at is not shifted by its slice start", async () => {
  const { databaseManager } = setup();
  const segments = singleCallSegments();
  const noteId = seedNote(databaseManager, { segments });
  databaseManager.setNoteCreatedAt(noteId, "2026-10-02 09:00:00");
  databaseManager.updateNote(noteId, { split_parent_note_id: noteId, slice_start_s: 300 });

  const result = await invoke("split-note-at-line", noteId, 10, {}, segments[10].text);

  const child = databaseManager.getNote(result.childNoteIds[0]);
  assert.equal(child.created_at, "2026-10-02 09:04:10");
});

const datedAt = (seconds) =>
  new Date(Date.UTC(2026, 9, 2, 9, 0, 0) + seconds * 1000)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");

const relativeChild = (databaseManager) => {
  const segments = singleCallSegments().map((segment, i) => ({
    ...segment,
    timestamp: 600 + i * SPACING_SECONDS,
  }));
  const noteId = seedNote(databaseManager, { segments });
  databaseManager.setNoteCreatedAt(noteId, "2026-10-02 09:10:00");
  databaseManager.updateNote(noteId, { split_parent_note_id: 4242, slice_start_s: 600 });
  return { segments, noteId };
};

test("two chosen cuts on a child with relative stamps date both grandchildren from the call's start", async () => {
  const { databaseManager } = setup();
  const { segments, noteId } = relativeChild(databaseManager);

  const result = await invoke("split-note-calls", noteId, [
    cutAt(segments, 8),
    cutAt(segments, 16),
  ]);

  assert.equal(result.success, true);
  assert.deepEqual(
    result.childNoteIds.map((id) => databaseManager.getNote(id).created_at),
    [datedAt(segments[8].timestamp), datedAt(segments[16].timestamp)]
  );
});

test("a child split twice in separate requests dates the second grandchild from the call's start", async () => {
  const { databaseManager } = setup();
  const { segments, noteId } = relativeChild(databaseManager);

  const first = await invoke("split-note-at-line", noteId, 16, {}, segments[16].text);
  const second = await invoke("split-note-at-line", noteId, 8, {}, segments[8].text);

  assert.equal(
    databaseManager.getNote(first.childNoteIds[0]).created_at,
    datedAt(segments[16].timestamp)
  );
  assert.equal(
    databaseManager.getNote(second.childNoteIds[0]).created_at,
    datedAt(segments[8].timestamp)
  );
});

test("a split keeps the chain to the recording's first note instead of pointing the parent at itself", async () => {
  const { databaseManager } = setup();
  const { segments, noteId } = relativeChild(databaseManager);

  await invoke("split-note-at-line", noteId, 10, {}, segments[10].text);

  assert.equal(databaseManager.getNote(noteId).split_parent_note_id, 4242);
});

test("an original recording still anchors at its own created_at across repeated splits", async () => {
  const { databaseManager } = setup();
  const segments = singleCallSegments();
  const noteId = seedNote(databaseManager, { segments });
  databaseManager.setNoteCreatedAt(noteId, "2026-10-02 09:00:00");

  const first = await invoke("split-note-at-line", noteId, 16, {}, segments[16].text);
  const second = await invoke("split-note-at-line", noteId, 8, {}, segments[8].text);

  assert.equal(databaseManager.getNote(noteId).split_parent_note_id, noteId);
  assert.equal(
    databaseManager.getNote(first.childNoteIds[0]).created_at,
    datedAt(segments[16].timestamp)
  );
  assert.equal(
    databaseManager.getNote(second.childNoteIds[0]).created_at,
    datedAt(segments[8].timestamp)
  );
});

// ── Keeping a recording as one ──────────────────────────────────────────────

test("keeping a recording as one writes the flag and asks for its notes when there are none", async () => {
  const { databaseManager, enqueued } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });

  const result = await invoke("dismiss-note-call-split", noteId);

  assert.deepEqual(result, { success: true });
  assert.equal(databaseManager.getNote(noteId).call_split_dismissed, 1);
  assert.deepEqual(enqueued, [
    {
      key: `regenerate-notes-${noteId}`,
      kind: "regenerate-notes",
      payload: { noteId, onlyIfMissing: true },
    },
  ]);
});

test("keeping a recording as one never queues a regeneration over existing notes", async () => {
  const { databaseManager, enqueued } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });
  databaseManager.updateNote(noteId, { enhanced_content: "## Notes" });

  await invoke("dismiss-note-call-split", noteId);

  assert.deepEqual(enqueued, []);
});

for (const status of ["pending", "running"]) {
  test(`keeping a recording as one queues nothing while its pipeline is ${status}`, async () => {
    const { handlers, databaseManager, enqueued } = setup();
    const noteId = seedNote(databaseManager, { segments: weldedSegments() });
    queuePipelineJob(handlers, noteId, { status });

    const result = await invoke("dismiss-note-call-split", noteId);

    assert.equal(result.success, true);
    assert.equal(databaseManager.getNote(noteId).call_split_dismissed, 1);
    assert.deepEqual(enqueued, []);
  });
}

// ── A recording that stops waiting gets its notes ───────────────────────────

const settleListeners = () => new Promise((resolve) => setTimeout(resolve, 60));

const regenerationsOf = (enqueued) => enqueued.filter((job) => job.kind === "regenerate-notes");

test("notes are written once a waiting recording's transcript stops showing a call ending", async () => {
  const { databaseManager, enqueued } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });
  const listed = await invoke("get-note-retry-steps", [noteId]);
  assert.equal(listed.awaitingSplit[noteId], true);

  databaseManager.updateNote(noteId, { transcript: JSON.stringify(singleCallSegments()) });
  await settleListeners();

  assert.deepEqual(regenerationsOf(enqueued), [
    {
      key: `regenerate-notes-${noteId}`,
      kind: "regenerate-notes",
      payload: { noteId, onlyIfMissing: true },
    },
  ]);
});

test("a transcript change that leaves the recording waiting queues nothing", async () => {
  const { databaseManager, enqueued } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });
  await invoke("get-note-retry-steps", [noteId]);

  databaseManager.updateNote(noteId, { transcript: JSON.stringify(weldedSegments()) });
  await settleListeners();

  assert.deepEqual(regenerationsOf(enqueued), []);
});

test("a recording that was never waiting is not given notes by a transcript change", async () => {
  const { databaseManager, enqueued } = setup();
  const noteId = seedNote(databaseManager, { segments: singleCallSegments() });

  databaseManager.updateNote(noteId, { transcript: JSON.stringify(singleCallSegments()) });
  await settleListeners();

  assert.deepEqual(regenerationsOf(enqueued), []);
});

test("a waiting recording that has notes by the time it stops waiting is left alone", async () => {
  const { databaseManager, enqueued } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });
  await invoke("get-note-retry-steps", [noteId]);
  databaseManager.updateNote(noteId, { enhanced_content: "## Notes" });

  databaseManager.updateNote(noteId, { transcript: JSON.stringify(singleCallSegments()) });
  await settleListeners();

  assert.deepEqual(regenerationsOf(enqueued), []);
});

test("a waiting recording whose pipeline is already running is left to that pipeline", async () => {
  const { handlers, databaseManager, enqueued } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });
  await invoke("get-note-retry-steps", [noteId]);
  queuePipelineJob(handlers, noteId, { status: "running" });

  databaseManager.updateNote(noteId, { transcript: JSON.stringify(singleCallSegments()) });
  await settleListeners();

  assert.deepEqual(regenerationsOf(enqueued), []);
});

// ── Keep as one landing while the pipeline was finishing ────────────────────

const finishPipelineJob = (handlers, noteId) =>
  handlers.backgroundJobQueue.emit("status", {
    jobId: `post-call-retry-${noteId}`,
    status: "complete",
  });

test("a recording kept as one while its pipeline was ending gets notes once that job is done", async () => {
  const { handlers, databaseManager, enqueued } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });
  databaseManager.updateNote(noteId, { call_split_dismissed: 1 });

  finishPipelineJob(handlers, noteId);
  await settleListeners();

  assert.deepEqual(regenerationsOf(enqueued), [
    {
      key: `regenerate-notes-${noteId}`,
      kind: "regenerate-notes",
      payload: { noteId, onlyIfMissing: true },
    },
  ]);
});

test("a finished pipeline job queues nothing for a recording that was not kept as one", async () => {
  const { handlers, databaseManager, enqueued } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });

  finishPipelineJob(handlers, noteId);
  await settleListeners();

  assert.deepEqual(regenerationsOf(enqueued), []);
});

test("a finished pipeline job queues nothing when the kept recording already has notes", async () => {
  const { handlers, databaseManager, enqueued } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });
  databaseManager.updateNote(noteId, { call_split_dismissed: 1, enhanced_content: "## Notes" });

  finishPipelineJob(handlers, noteId);
  await settleListeners();

  assert.deepEqual(regenerationsOf(enqueued), []);
});

test("a finished job that is not a pipeline job is ignored", async () => {
  const { handlers, databaseManager, enqueued } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });
  databaseManager.updateNote(noteId, { call_split_dismissed: 1 });

  handlers.backgroundJobQueue.emit("status", {
    jobId: `regenerate-notes-${noteId}`,
    status: "complete",
  });
  await settleListeners();

  assert.deepEqual(regenerationsOf(enqueued), []);
});

// ── Reprocess runs the notes as asked ───────────────────────────────────────

test("an explicit reprocess carries its waiver into the queued pipeline job", async () => {
  const { databaseManager, enqueued } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });

  await invoke("retry-pipeline-step", noteId, "retranscribe", { allowOverwrite: true });
  await invoke("retry-pipeline-step", noteId, "notes");

  assert.deepEqual(
    enqueued.map((job) => job.payload),
    [
      { noteId, fromStep: "retranscribe", allowOverwrite: true },
      { noteId, fromStep: "notes" },
    ]
  );
});

const pendingRetryOf = (handlers, noteId, payload) => {
  handlers.backgroundJobQueue.enqueueKind = () => false;
  const key = `post-call-retry-${noteId}`;
  handlers._jobStore.insert(key, "post-call-pipeline", payload);
  return () =>
    JSON.parse(
      handlers._jobStore.db.prepare("SELECT payload FROM jobs WHERE job_key = ?").get(key).payload
    );
};

test("an explicit reprocess that meets a pending retry widens it instead of being dropped", async () => {
  const { handlers, databaseManager } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });
  const payloadNow = pendingRetryOf(handlers, noteId, { noteId, fromStep: "notes" });

  const result = await invoke("retry-pipeline-step", noteId, "retranscribe", {
    allowOverwrite: true,
  });

  assert.deepEqual(result, { success: true, queued: true });
  assert.deepEqual(payloadNow(), { noteId, fromStep: "retranscribe", allowOverwrite: true });
});

test("a later step never narrows the pending retry that starts earlier", async () => {
  const { handlers, databaseManager } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });
  const payloadNow = pendingRetryOf(handlers, noteId, { noteId, fromStep: "classify" });

  await invoke("retry-pipeline-step", noteId, "notes", { allowOverwrite: true });

  assert.deepEqual(payloadNow(), { noteId, fromStep: "classify", allowOverwrite: true });
});

test("a plain retry that meets a pending one adds no waiver", async () => {
  const { handlers, databaseManager } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });
  const payloadNow = pendingRetryOf(handlers, noteId, { noteId, fromStep: "notes" });

  await invoke("retry-pipeline-step", noteId, "title");

  assert.deepEqual(payloadNow(), { noteId, fromStep: "title" });
});

test("a retry with nothing pending to widen reports that it queued nothing", async () => {
  const { handlers, databaseManager } = setup();
  const noteId = seedNote(databaseManager, { segments: weldedSegments() });
  handlers.backgroundJobQueue.enqueueKind = () => false;

  const result = await invoke("retry-pipeline-step", noteId, "notes", { allowOverwrite: true });

  assert.deepEqual(result, { success: true, queued: false });
});

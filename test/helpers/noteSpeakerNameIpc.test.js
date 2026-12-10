const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { requireSqlite } = require("../support/sqlite.js");

let userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "openwhispr-name-ipc-"));
const registered = new Map();
const fakeWindows = [];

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
      return fakeWindows;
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
const { digestGeneratedNotes } = require("../../src/helpers/generatedNotesDigest.js");
const { resolveNoteBody } = require("../../src/helpers/noteBody.js");

const TRANSCRIPT = [
  { text: "hello from the first speaker", timestamp: 1, speaker: "speaker_0" },
  { text: "and a reply from the second", timestamp: 2, speaker: "speaker_1" },
];

function setup() {
  requireSqlite();
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "openwhispr-name-ipc-"));
  registered.clear();
  const handlers = Object.create(IPCHandlers.prototype);
  const databaseManager = new DatabaseManager();
  const broadcasts = [];
  fakeWindows.length = 0;
  fakeWindows.push({
    isDestroyed: () => false,
    webContents: { send: (channel, payload) => broadcasts.push({ channel, payload }) },
  });
  Object.assign(handlers, {
    databaseManager,
    _noteFilesEnabled: false,
    _asyncVectorUpsert: () => {},
    _asyncMirrorWrite: () => {},
  });
  handlers.setupHandlers();
  current = { handlers, databaseManager };
  return { handlers, databaseManager, broadcasts };
}

let current = null;
const turn = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    await turn();
    const sync = current.handlers.noteSpeakerNameSync;
    const emitting = current.databaseManager._pendingLabelEmits.size;
    if (!emitting && !sync._draining && sync._pending.size === 0) {
      await turn();
      return;
    }
  }
};
const invoke = (channel, ...args) => {
  const handler = registered.get(channel);
  assert.ok(handler, `no handler registered for ${channel}`);
  return handler({}, ...args);
};

function seedNote(databaseManager, { enhanced = "Speaker 2 agreed.", title = "Call" } = {}) {
  const { note } = databaseManager.saveNote(title, "", "meeting");
  databaseManager.db
    .prepare(
      "UPDATE notes SET transcript = ?, enhanced_content = ?, enhanced_generated_hash = ? WHERE id = ?"
    )
    .run(JSON.stringify(TRANSCRIPT), enhanced, digestGeneratedNotes(enhanced), note.id);
  return note.id;
}

const stored = (dbm, id) => dbm.db.prepare("SELECT * FROM notes WHERE id = ?").get(id);

test("the regeneration channel and the auto-regenerate toggle channel are gone", () => {
  setup();
  assert.equal(registered.has("schedule-notes-regeneration"), false);
  assert.equal(registered.has("set-auto-regenerate-notes"), false);
});

test("a UI rename renames the notes and broadcasts the renamed note", async () => {
  const { handlers, databaseManager, broadcasts } = setup();
  const id = seedNote(databaseManager);
  handlers._setSpeakerMapping(id, "speaker_1", "Anselm", null, null);
  await settle();
  assert.equal(stored(databaseManager, id).enhanced_content, "Anselm agreed.");
  const announced = broadcasts.filter((b) => b.channel === "note-updated" && b.payload.id === id);
  assert.ok(announced.some((b) => b.payload.enhanced_content === "Anselm agreed."));
  assert.equal(handlers.notesRegenerationScheduler.schedule === undefined, false);
});

test("a rename schedules no regeneration", async () => {
  const { handlers, databaseManager } = setup();
  const scheduled = [];
  handlers.notesRegenerationScheduler.schedule = (noteId) => scheduled.push(noteId);
  const id = seedNote(databaseManager);
  handlers._setSpeakerMapping(id, "speaker_1", "Anselm", null, null);
  await settle();
  assert.deepEqual(scheduled, []);
});

test("a profile merge updates the notes and MCP's note body shows the merged name", async () => {
  const { databaseManager } = setup();
  const a = seedNote(databaseManager, { enhanced: "Joaquin Mercer said." });
  const b = seedNote(databaseManager, { enhanced: "J. Mercer said." });
  const embedding = Buffer.from(new Float32Array([1, 0, 0]).buffer);
  const winner = databaseManager.upsertSpeakerProfile("Joaquin Mercer", null, embedding);
  const loser = databaseManager.upsertSpeakerProfile("J. Mercer", null, embedding);
  databaseManager.setSpeakerMapping(a, "speaker_0", winner.id, "Joaquin Mercer", {
    origin: "manual",
  });
  databaseManager.setSpeakerMapping(b, "speaker_0", loser.id, "J. Mercer", { origin: "manual" });
  await settle();
  databaseManager.mergeSpeakerProfiles(winner, loser);
  await settle();
  assert.equal(stored(databaseManager, b).enhanced_content, "Joaquin Mercer said.");
  databaseManager.db.prepare("UPDATE notes SET enhanced_content = '' WHERE id = ?").run(b);
  databaseManager._drainDirtyTranscriptNotes(10);
  const body = resolveNoteBody(databaseManager.db, stored(databaseManager, b));
  assert.match(body.body, /Joaquin Mercer/);
  assert.doesNotMatch(body.body, /J\. Mercer/);
});

test("db-get-note, db-update-note and the note-updated broadcast carry the notes digest", async () => {
  const { databaseManager, broadcasts } = setup();
  const id = seedNote(databaseManager, { enhanced: "Plain notes." });
  const fetched = await invoke("db-get-note", id);
  assert.equal(fetched.enhanced_digest, digestGeneratedNotes("Plain notes."));
  const updated = await invoke("db-update-note", id, { enhanced_content: "Changed notes." });
  assert.equal(updated.note.enhanced_digest, digestGeneratedNotes("Changed notes."));
  await settle();
  const payload = broadcasts.filter((b) => b.channel === "note-updated").pop().payload;
  assert.equal(payload.enhanced_digest, digestGeneratedNotes("Changed notes."));
});

test("db-update-note strips the sync fields and never writes them to the row", async () => {
  const { databaseManager } = setup();
  const id = seedNote(databaseManager, { enhanced: "Plain notes." });
  await invoke("db-update-note", id, {
    enhanced_content: "Edited notes.",
    enhanced_base_digest: digestGeneratedNotes("Plain notes."),
    title_generated: true,
    title: "AI Title",
  });
  const row = stored(databaseManager, id);
  assert.equal(row.enhanced_content, "Edited notes.");
  assert.equal(row.title, "AI Title");
  assert.equal(row.title_generated_hash, digestGeneratedNotes("AI Title"));
});

test("a title saved without the flag is never stamped as generated", async () => {
  const { databaseManager } = setup();
  const id = seedNote(databaseManager);
  await invoke("db-update-note", id, { title: "Typed title" });
  assert.equal(stored(databaseManager, id).title_generated_hash, null);
});

test("a stale save from before a rename is rebased through db-update-note", async () => {
  const { handlers, databaseManager } = setup();
  const id = seedNote(databaseManager, { enhanced: "Speaker 2 agreed." });
  const baseDigest = digestGeneratedNotes("Speaker 2 agreed.");
  handlers._setSpeakerMapping(id, "speaker_1", "Anselm", null, null);
  await settle();
  const result = await invoke("db-update-note", id, {
    enhanced_content: "Speaker 2 agreed. Speaker 2 will follow up.",
    enhanced_base_digest: baseDigest,
  });
  assert.equal(result.note.enhanced_content, "Anselm agreed. Anselm will follow up.");
});

test("a save based on the current content is written exactly as sent", async () => {
  const { handlers, databaseManager } = setup();
  const id = seedNote(databaseManager, { enhanced: "Speaker 2 agreed." });
  handlers._setSpeakerMapping(id, "speaker_1", "Anselm", null, null);
  await settle();
  const current = stored(databaseManager, id).enhanced_content;
  const result = await invoke("db-update-note", id, {
    enhanced_content: `${current} Speaker 2 is a typo I typed on purpose.`,
    enhanced_base_digest: digestGeneratedNotes(current),
  });
  assert.equal(result.note.enhanced_content, `${current} Speaker 2 is a typo I typed on purpose.`);
});

test("the startup pass renames a note whose rename was never synced", async () => {
  const { handlers, databaseManager } = setup();
  const id = seedNote(databaseManager, { enhanced: "Speaker 2 agreed." });
  databaseManager.setSpeakerMapping(id, "speaker_1", null, "Anselm", { origin: "manual" });
  handlers.noteSpeakerNameSync._pending.clear();
  assert.equal(stored(databaseManager, id).enhanced_content, "Speaker 2 agreed.");
  handlers.noteSpeakerNameSync.runStartupPass();
  await settle();
  assert.equal(stored(databaseManager, id).enhanced_content, "Anselm agreed.");
});

test("the pipeline is handed the same sync service the database listener feeds", () => {
  const { handlers } = setup();
  assert.ok(handlers.noteSpeakerNameSync);
  assert.equal(handlers.postCallPipelineManager._speakerNameSync, handlers.noteSpeakerNameSync);
});

test("a fresh save drops the remembered bases, so an older base is no longer rebased", async () => {
  const { handlers, databaseManager } = setup();
  const id = seedNote(databaseManager, { enhanced: "Speaker 2 agreed." });
  const oldBase = digestGeneratedNotes("Speaker 2 agreed.");
  handlers._setSpeakerMapping(id, "speaker_1", "Anselm", null, null);
  await settle();
  const current = stored(databaseManager, id).enhanced_content;
  await invoke("db-update-note", id, {
    enhanced_content: `${current} More.`,
    enhanced_base_digest: digestGeneratedNotes(current),
  });
  const result = await invoke("db-update-note", id, {
    enhanced_content: "Speaker 2 again.",
    enhanced_base_digest: oldBase,
  });
  assert.equal(result.note.enhanced_content, "Speaker 2 again.");
});

test("an action's generated title and content both carry a rename that landed mid-run", async () => {
  const { handlers, databaseManager } = setup();
  const id = seedNote(databaseManager, { enhanced: "Speaker 2 agreed." });
  const baseDigest = digestGeneratedNotes("Speaker 2 agreed.");
  handlers._setSpeakerMapping(id, "speaker_1", "Anselm", null, null);
  await settle();
  const result = await invoke("db-update-note", id, {
    enhanced_content: "Speaker 2 will follow up.",
    title: "Speaker 2 follow-up",
    title_generated: true,
    enhanced_base_digest: baseDigest,
  });
  assert.equal(result.note.enhanced_content, "Anselm will follow up.");
  assert.equal(result.note.title, "Anselm follow-up");
  assert.equal(
    stored(databaseManager, id).title_generated_hash,
    digestGeneratedNotes("Anselm follow-up")
  );
});

test("a generated title is renamed even when the action sent no base digest", async () => {
  const { handlers, databaseManager } = setup();
  const id = seedNote(databaseManager, { enhanced: "Speaker 2 agreed." });
  handlers._setSpeakerMapping(id, "speaker_1", "Anselm", null, null);
  await settle();
  const result = await invoke("db-update-note", id, {
    enhanced_content: "Speaker 2 will follow up.",
    title: "Speaker 2 follow-up",
    title_generated: true,
  });
  assert.equal(result.note.title, "Anselm follow-up");
  assert.equal(result.note.enhanced_content, "Anselm will follow up.");
});

test("a title typed by the user is never rewritten", async () => {
  const { handlers, databaseManager } = setup();
  const id = seedNote(databaseManager, { enhanced: "Speaker 2 agreed." });
  const baseDigest = digestGeneratedNotes("Speaker 2 agreed.");
  handlers._setSpeakerMapping(id, "speaker_1", "Anselm", null, null);
  await settle();
  const result = await invoke("db-update-note", id, {
    enhanced_content: "Speaker 2 will follow up.",
    title: "Speaker 2 follow-up",
    enhanced_base_digest: baseDigest,
  });
  assert.equal(result.note.title, "Speaker 2 follow-up");
  assert.equal(stored(databaseManager, id).title_generated_hash, null);
});

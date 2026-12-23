const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { requireSqlite } = require("./sqlite.js");

// Real IPC handlers and a real DatabaseManager on a temp userData directory, with
// electron stubbed. Shared by the combine tests so every one drives the same
// runtime path instead of re-implementing a guard.
let userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "openwhispr-combine-"));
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

const SRC = path.join(__dirname, "..", "..", "src", "helpers");
const DatabaseManager = require(path.join(SRC, "database.js"));

function freshUserData() {
  requireSqlite();
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "openwhispr-combine-"));
  return userDataDir;
}

function newDatabase() {
  freshUserData();
  return new DatabaseManager();
}

// Reopens the same file, which is what a relaunch does: initDatabase runs again,
// including the tombstone purge and the combine reconcile.
function reopenDatabase(databaseManager) {
  databaseManager.db.close();
  return new DatabaseManager();
}

function setupIpc({ stubAnnouncers = true } = {}) {
  freshUserData();
  registered.clear();
  const IPCHandlers = require(path.join(SRC, "ipcHandlers.js"));
  const handlers = Object.create(IPCHandlers.prototype);
  const databaseManager = new DatabaseManager();
  const broadcasts = [];
  const vectorUpserts = [];
  const vectorDeletes = [];
  const mirrorWrites = [];
  const mirrorDeletes = [];
  const enqueued = [];

  Object.assign(handlers, {
    databaseManager,
    broadcastToWindows: (channel, payload) => broadcasts.push({ channel, payload }),
    _noteFilesEnabled: false,
  });
  if (stubAnnouncers) {
    Object.assign(handlers, {
      _asyncVectorUpsert: (note) => vectorUpserts.push(note.id),
      _asyncVectorDelete: (id) => vectorDeletes.push(id),
      _asyncMirrorWrite: (note) => mirrorWrites.push(note.id),
      _asyncMirrorDelete: (id) => mirrorDeletes.push(id),
    });
  }

  handlers.setupHandlers();
  handlers.backgroundJobQueue.enqueueKind = (key, kind, payload) => {
    enqueued.push({ key, kind, payload });
    return true;
  };

  const invoke = (channel, ...args) => {
    const handler = registered.get(channel);
    if (!handler) throw new Error(`no handler registered for ${channel}`);
    return handler({}, ...args);
  };

  return {
    handlers,
    databaseManager,
    broadcasts,
    vectorUpserts,
    vectorDeletes,
    mirrorWrites,
    mirrorDeletes,
    enqueued,
    invoke,
  };
}

const flushImmediates = () => new Promise((resolve) => setImmediate(resolve));

// Synthetic lines only: invented names, no real call content.
function lines(count, { start = 0, step = 20, speaker = "speaker_0", label = "Line" } = {}) {
  return Array.from({ length: count }, (_, i) => ({
    text: `${label} ${i} about the greenhouse budget`,
    source: "system",
    speaker,
    timestamp: start + i * step,
  }));
}

function seedMeeting(
  databaseManager,
  {
    title = "Garden sync",
    segments = lines(4),
    createdAt = "2026-11-02 09:00:00",
    originMs = null,
    originSource = null,
    content = "",
    participants = null,
    folderId = null,
    noteType = "meeting",
    audioDuration = 600,
    mappings = [],
    embeddings = [],
    extra = {},
  } = {}
) {
  const created = databaseManager.saveNote(title, content, noteType, null, audioDuration, folderId);
  const id = created.note.id;
  const updates = {
    transcript: typeof segments === "string" ? segments : JSON.stringify(segments),
    ...extra,
  };
  if (originMs != null) {
    updates.transcript_origin_ms = originMs;
    updates.transcript_origin_source = originSource ?? "audio:system";
  }
  if (participants) updates.participants = JSON.stringify(participants);
  databaseManager.updateNote(id, updates);
  if (createdAt) databaseManager.setNoteCreatedAt(id, createdAt);
  for (const mapping of mappings) {
    databaseManager.db
      .prepare(
        "INSERT INTO speaker_mappings (note_id, speaker_id, profile_id, display_name, origin, confidence) VALUES (?, ?, ?, ?, ?, ?)"
      )
      .run(
        id,
        mapping.speakerId,
        mapping.profileId ?? null,
        mapping.name,
        mapping.origin ?? "manual",
        mapping.confidence ?? null
      );
  }
  for (const embedding of embeddings) {
    databaseManager.db
      .prepare(
        "INSERT INTO note_speaker_embeddings (note_id, speaker_id, embedding, model_id, speech_s) VALUES (?, ?, ?, ?, ?)"
      )
      .run(
        id,
        embedding.speakerId,
        Buffer.from(Float32Array.from(embedding.vector ?? [1, 0, 0]).buffer),
        embedding.modelId ?? "test-model",
        embedding.speechS ?? null
      );
  }
  return id;
}

function addProfile(databaseManager, name) {
  return databaseManager.db
    .prepare(
      "INSERT INTO speaker_profiles (display_name, embedding, model_id) VALUES (?, ?, 'test-model')"
    )
    .run(name, Buffer.from(Float32Array.from([1, 0, 0]).buffer)).lastInsertRowid;
}

function snapshotNote(databaseManager, id) {
  const db = databaseManager.db;
  const row = db.prepare("SELECT * FROM notes WHERE id = ?").get(id);
  const mappings = db
    .prepare("SELECT * FROM speaker_mappings WHERE note_id = ? ORDER BY speaker_id")
    .all(id);
  const embeddings = db
    .prepare("SELECT * FROM note_speaker_embeddings WHERE note_id = ? ORDER BY speaker_id")
    .all(id)
    .map((r) => ({ ...r, embedding: Buffer.from(r.embedding).toString("hex") }));
  return { row, mappings, embeddings };
}

module.exports = {
  DatabaseManager,
  newDatabase,
  reopenDatabase,
  setupIpc,
  flushImmediates,
  lines,
  seedMeeting,
  addProfile,
  snapshotNote,
  registered,
  userDataDir: () => userDataDir,
};

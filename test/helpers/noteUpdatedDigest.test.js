const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

const sent = [];
const fakeWindow = {
  isDestroyed: () => false,
  webContents: { send: (channel, payload) => sent.push({ channel, payload }) },
};

const originalLoad = Module._load;
Module._load = function patchedLoad(request, ...rest) {
  if (request === "electron") {
    return {
      BrowserWindow: { getAllWindows: () => [fakeWindow] },
      shell: {},
      app: { getPath: () => require("node:os").tmpdir(), getAppPath: () => process.cwd() },
    };
  }
  return originalLoad.call(this, request, ...rest);
};

const MeetingDetectionEngine = require("../../src/helpers/meetingDetectionEngine");
const { digestGeneratedNotes } = require("../../src/helpers/generatedNotesDigest");

test("the meeting engine's note-updated broadcast carries the enhanced digest", () => {
  sent.length = 0;
  const engine = Object.create(MeetingDetectionEngine.prototype);
  engine.broadcastToWindows("note-updated", { id: 1, enhanced_content: "notes body" });
  engine.broadcastToWindows("note-added", { id: 2, enhanced_content: null });
  engine.broadcastToWindows("something-else", { id: 3, enhanced_content: "x" });
  assert.equal(sent[0].payload.enhanced_digest, digestGeneratedNotes("notes body"));
  assert.equal(sent[1].payload.enhanced_digest, digestGeneratedNotes(""));
  assert.equal("enhanced_digest" in sent[2].payload, false);
});

test("the retranscribe handler announces the note with its digest", () => {
  const source = fs.readFileSync(path.join(__dirname, "../../src/helpers/ipcHandlers.js"), "utf8");
  const start = source.indexOf('ipcMain.handle("retranscribe-meeting-note"');
  const end = source.indexOf('ipcMain.handle("check-whisper-model-downloaded"');
  const handler = source.slice(start, end);
  assert.match(
    handler,
    /"note-updated",\s*withEnhancedDigest\(this\.databaseManager\.getNote\(noteId\)\)/
  );
});

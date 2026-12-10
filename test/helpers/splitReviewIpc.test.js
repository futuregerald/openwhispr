const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { requireSqlite } = require("../support/sqlite.js");

// The real IPC handlers, driven through the real candidate finder, prompt builder
// and runner. Only the model call and the "is it downloaded" check are stubbed.
let userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "openwhispr-split-review-ipc-"));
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

const PER_CALL = 25;
const STEP = 25;
const SILENCE = 150;

// Invented two-call recording: call A ends on a goodbye, call B opens on a greeting.
function weldedSegments() {
  const segments = [];
  for (let call = 0; call < 2; call += 1) {
    const base = call * ((PER_CALL - 1) * STEP + SILENCE);
    for (let i = 0; i < PER_CALL; i += 1) {
      let text = `Call ${call} turn ${i}: we went over the release checklist together.`;
      if (call === 1 && i === 0) text = "Hey, thanks for joining, can you hear me?";
      if (call === 0 && i === PER_CALL - 1) text = "Alright, talk to you later, bye.";
      segments.push({
        id: `seg-${call}-${i}`,
        text,
        source: "system",
        speaker: `speaker_${call}`,
        timestamp: base + i * STEP,
      });
    }
  }
  return segments;
}

const NO = "VERDICT: no\nBEFORE: -\nAFTER: -\nTITLE: -";
const YES =
  "VERDICT: yes\nBEFORE: talk to you later, bye\nAFTER: thanks for joining, can you hear me\nTITLE: Second call";

function sender() {
  const events = [];
  const listeners = new Map();
  let destroyed = false;
  const add = (name, fn) => {
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name).add(fn);
  };
  const emit = (name, ...args) => {
    for (const fn of [...(listeners.get(name) ?? [])]) fn(...args);
  };
  return {
    events,
    id: 7,
    send: (channel, payload) => events.push({ channel, payload }),
    isDestroyed: () => destroyed,
    on: add,
    once: (name, fn) => {
      const wrapped = (...args) => {
        listeners.get(name)?.delete(wrapped);
        fn(...args);
      };
      wrapped.original = fn;
      add(name, wrapped);
    },
    removeListener: (name, fn) => {
      for (const entry of listeners.get(name) ?? []) {
        if (entry === fn || entry.original === fn) listeners.get(name).delete(entry);
      }
    },
    listenerCount: (name) => listeners.get(name)?.size ?? 0,
    emit,
    destroy: () => {
      destroyed = true;
      emit("destroyed");
    },
  };
}

function setup({ answer = () => NO, downloaded = true, provider = "local" } = {}) {
  requireSqlite();
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "openwhispr-split-review-ipc-"));
  registered.clear();
  process.env.NOTE_FORMATTING_PROVIDER = provider;
  process.env.NOTE_FORMATTING_MODEL = "gemma-test-q4_k_m";

  const handlers = Object.create(IPCHandlers.prototype);
  const databaseManager = new DatabaseManager();
  const calls = [];
  const enqueued = [];
  Object.assign(handlers, {
    databaseManager,
    broadcastToWindows: () => {},
    _noteFilesEnabled: false,
    _asyncVectorUpsert: () => {},
    _asyncMirrorWrite: () => {},
    _splitReviewInfer: async (prompt, modelId, options) => {
      calls.push({ prompt, modelId, options });
      await new Promise((resolve) => setImmediate(resolve));
      if (options.signal?.aborted) {
        throw Object.assign(new Error("aborted"), { code: "LOCAL_INFERENCE_ABORTED" });
      }
      return answer(prompt, calls.length);
    },
    _splitReviewIsModelDownloaded: async () => downloaded,
  });
  handlers.setupHandlers();
  handlers.backgroundJobQueue.enqueueKind = (key, kind, payload) => {
    enqueued.push({ key, kind, payload });
    return true;
  };
  return { handlers, databaseManager, calls, enqueued };
}

const invokeAs = (event, channel, ...args) => {
  const handler = registered.get(channel);
  assert.ok(handler, `no handler registered for ${channel}`);
  return handler(event, ...args);
};

function seedNote(databaseManager, segments) {
  const created = databaseManager.saveNote("Team sync", "", "meeting", null, 1400, null);
  databaseManager.updateNote(created.note.id, { transcript: JSON.stringify(segments) });
  return created.note.id;
}

const progress = (s) =>
  s.events.filter((e) => e.channel === "split-review-progress").map((e) => e.payload);

async function until(predicate, label) {
  for (let i = 0; i < 500; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`timed out waiting for ${label}`);
}

const finished = (s, reviewId) => progress(s).find((e) => e.reviewId === reviewId && e.finished);

test("starting a review returns the candidates with their windows, then reports each verdict", async () => {
  const { databaseManager, calls } = setup({
    answer: (prompt) => (prompt.includes("talk to you later, bye") ? YES : NO),
  });
  const segments = weldedSegments();
  const noteId = seedNote(databaseManager, segments);
  const s = sender();

  const result = await invokeAs({ sender: s }, "split-review-start", noteId);

  assert.equal(result.success, true);
  assert.equal(result.modelAvailable, true);
  const seam = result.candidates.find((c) => c.lineIndex === PER_CALL);
  assert.ok(seam, "the seam between the calls is a candidate");
  assert.equal(seam.detected, true);
  assert.equal(seam.text, "Hey, thanks for joining, can you hear me?");
  assert.equal(seam.window.before.length, 8);
  assert.equal(seam.window.after.length, 8);
  assert.equal(seam.window.before[7].text, "Alright, talk to you later, bye.");

  await until(() => finished(s, result.reviewId), "the run to finish");
  const done = progress(s).find((e) => e.lineIndex === PER_CALL && e.state === "done");
  assert.equal(done.verdict, "yes");
  assert.equal(done.evidence, true);
  assert.equal(done.title, "Second call");
  assert.ok(calls.every((call) => call.options.priority === "interactive"));
  assert.ok(calls.every((call) => call.modelId === "gemma-test-q4_k_m"));
  const seamPrompt = calls.find((call) => call.prompt.includes("talk to you later, bye")).prompt;
  assert.match(seamPrompt, /\[10:00\] .*: Alright, talk to you later, bye\./);
});

test("a review runs while the note's pipeline is busy, but the split itself still waits", async () => {
  const { handlers, databaseManager } = setup();
  const segments = weldedSegments();
  const noteId = seedNote(databaseManager, segments);
  const row = handlers._jobStore.insert(`post-call-${noteId}`, "post-call-pipeline", { noteId });
  handlers._jobStore.markRunning(row.id);
  const s = sender();

  const review = await invokeAs({ sender: s }, "split-review-start", noteId);
  const split = await invokeAs({}, "split-note-calls", noteId, [
    { lineIndex: PER_CALL, expectedText: segments[PER_CALL].text },
  ]);

  assert.equal(review.success, true);
  assert.ok(review.candidates.length > 0);
  assert.deepEqual(split, { success: false, reason: "pipeline-running" });
  await until(() => finished(s, review.reviewId), "the run to finish");
});

for (const [label, options, reason] of [
  ["a cloud note-formatting provider", { provider: "openai" }, "not-local"],
  ["a model that is not downloaded", { downloaded: false }, "not-downloaded"],
]) {
  test(`with ${label} the review offers code candidates only and never asks a model`, async () => {
    const { databaseManager, calls } = setup(options);
    const noteId = seedNote(databaseManager, weldedSegments());
    const s = sender();

    const result = await invokeAs({ sender: s }, "split-review-start", noteId);

    assert.equal(result.modelAvailable, false);
    assert.equal(result.unavailableReason, reason);
    assert.ok(result.candidates.length > 0);
    await until(() => finished(s, result.reviewId), "the run to finish");
    assert.equal(finished(s, result.reviewId).finished, "model-unavailable");
    assert.equal(calls.length, 0);
  });
}

test("a note whose timing cannot be split gets no review", async () => {
  const { databaseManager, calls } = setup();
  const segments = weldedSegments().map((segment, i) =>
    i === 3 ? { ...segment, timestamp: null } : segment
  );
  const noteId = seedNote(databaseManager, segments);

  const result = await invokeAs({ sender: sender() }, "split-review-start", noteId);

  assert.equal(result.reviewId, null);
  assert.equal(result.safety.ok, false);
  assert.deepEqual(result.candidates, []);
  assert.equal(calls.length, 0);
});

test("a new review of the same note cancels the one before", async () => {
  const { handlers, databaseManager } = setup();
  const noteId = seedNote(databaseManager, weldedSegments());
  const s = sender();

  const first = await invokeAs({ sender: s }, "split-review-start", noteId);
  const firstController = handlers._splitReviews.get(first.reviewId).controller;
  const second = await invokeAs({ sender: s }, "split-review-start", noteId);

  assert.equal(firstController.signal.aborted, true);
  assert.equal(handlers._splitReviews.has(first.reviewId), false);
  assert.notEqual(first.reviewId, second.reviewId);
  await until(() => finished(s, second.reviewId), "the second run to finish");
  assert.equal(finished(s, first.reviewId)?.finished ?? "cancelled", "cancelled");
});

test("cancelling a review stops it asking the model", async () => {
  const { databaseManager, calls } = setup();
  const noteId = seedNote(databaseManager, weldedSegments());
  const s = sender();

  const result = await invokeAs({ sender: s }, "split-review-start", noteId);
  const cancelled = await invokeAs({}, "split-review-cancel", result.reviewId);
  await until(() => finished(s, result.reviewId), "the run to finish");

  assert.deepEqual(cancelled, { success: true });
  assert.equal(finished(s, result.reviewId).finished, "cancelled");
  assert.ok(calls.length <= 1);
});

test("a window that goes away cancels its review and is sent nothing more", async () => {
  const { handlers, databaseManager } = setup();
  const noteId = seedNote(databaseManager, weldedSegments());
  const s = sender();

  const result = await invokeAs({ sender: s }, "split-review-start", noteId);
  const controller = handlers._splitReviews.get(result.reviewId).controller;
  s.destroy();
  const before = s.events.length;
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(controller.signal.aborted, true);
  assert.equal(s.events.length, before);
});

test("check again rebuilds the window from the stored transcript and asks the model", async () => {
  const { databaseManager, calls } = setup();
  const segments = weldedSegments();
  const noteId = seedNote(databaseManager, segments);
  const s = sender();
  const result = await invokeAs({ sender: s }, "split-review-start", noteId);
  await until(() => finished(s, result.reviewId), "the run to finish");
  const asked = calls.length;

  const check = await invokeAs({}, "split-review-check", result.reviewId, 10);
  await until(
    () => progress(s).some((e) => e.lineIndex === 10 && e.state === "done"),
    "the extra seam"
  );

  assert.equal(check.success, true);
  assert.equal(check.window.before.length, 8);
  assert.equal(check.window.after[0].text, segments[10].text);
  assert.equal(calls.length, asked + 1);
  assert.ok(calls[asked].prompt.includes(segments[9].text));
});

test("check again is refused once the transcript's lines have changed", async () => {
  const { databaseManager, calls } = setup();
  const segments = weldedSegments();
  const noteId = seedNote(databaseManager, segments);
  const s = sender();
  const result = await invokeAs({ sender: s }, "split-review-start", noteId);
  await until(() => finished(s, result.reviewId), "the run to finish");
  const asked = calls.length;
  databaseManager.updateNote(noteId, {
    transcript: JSON.stringify(
      segments.map((seg, i) => (i === 5 ? { ...seg, text: "edited" } : seg))
    ),
  });

  const check = await invokeAs({}, "split-review-check", result.reviewId, 10);

  assert.deepEqual(check, { success: false, reason: "transcript-changed" });
  assert.equal(calls.length, asked);
});

test("renaming a speaker does not invalidate the review", async () => {
  const { databaseManager } = setup();
  const segments = weldedSegments();
  const noteId = seedNote(databaseManager, segments);
  const s = sender();
  const result = await invokeAs({ sender: s }, "split-review-start", noteId);
  await until(() => finished(s, result.reviewId), "the run to finish");
  databaseManager.updateNote(noteId, {
    transcript: JSON.stringify(segments.map((seg) => ({ ...seg, speakerName: "Avery" }))),
  });

  const check = await invokeAs({}, "split-review-check", result.reviewId, 10);

  assert.equal(check.success, true);
});

test("splitting the note cancels its review", async () => {
  const { handlers, databaseManager } = setup();
  const segments = weldedSegments();
  const noteId = seedNote(databaseManager, segments);
  const s = sender();
  const result = await invokeAs({ sender: s }, "split-review-start", noteId);
  const controller = handlers._splitReviews.get(result.reviewId).controller;

  const split = await invokeAs({}, "split-note-calls", noteId, [
    { lineIndex: PER_CALL, expectedText: segments[PER_CALL].text },
  ]);

  assert.equal(split.success, true);
  assert.equal(controller.signal.aborted, true);
});

test("reopening a review many times leaves one set of window listeners, and cancel removes them", async () => {
  const { databaseManager } = setup();
  const noteId = seedNote(databaseManager, weldedSegments());
  const s = sender();

  let last = null;
  for (let i = 0; i < 12; i += 1) {
    last = await invokeAs({ sender: s }, "split-review-start", noteId);
  }

  assert.equal(s.listenerCount("destroyed"), 1);
  assert.equal(s.listenerCount("did-start-navigation"), 1);

  await invokeAs({}, "split-review-cancel", last.reviewId);

  assert.equal(s.listenerCount("destroyed"), 0);
  assert.equal(s.listenerCount("did-start-navigation"), 0);
  await until(() => finished(s, last.reviewId), "the run to finish");
});

test("a renderer reload cancels its review; an in-page navigation or a subframe does not", async () => {
  const { handlers, databaseManager } = setup();
  const noteId = seedNote(databaseManager, weldedSegments());
  const s = sender();

  const result = await invokeAs({ sender: s }, "split-review-start", noteId);
  const controller = handlers._splitReviews.get(result.reviewId).controller;

  s.emit("did-start-navigation", {}, "http://localhost/#notes", true, true);
  s.emit("did-start-navigation", {}, "http://localhost/frame", false, false);
  assert.equal(controller.signal.aborted, false);

  s.emit("did-start-navigation", {}, "http://localhost/", false, true);

  assert.equal(controller.signal.aborted, true);
  assert.equal(handlers._splitReviews.has(result.reviewId), false);
  assert.equal(s.listenerCount("did-start-navigation"), 0);
});

test("the review reports the clock its rows use, anchored like the split itself", async () => {
  const { databaseManager } = setup();
  const noteId = seedNote(databaseManager, weldedSegments());
  const { createdAtAnchorMsOf } = require("../../src/helpers/noteCallSplit.js");
  const note = databaseManager.getNote(noteId);

  const result = await invokeAs({ sender: sender() }, "split-review-start", noteId);

  assert.equal(note.transcript_origin_ms ?? null, null);
  assert.equal(result.clockMs, createdAtAnchorMsOf(note));
  assert.ok(Number.isFinite(result.clockMs));
  const seam = result.candidates.find((c) => c.lineIndex === PER_CALL);
  assert.equal(seam.atMs, result.clockMs + seam.atSeconds * 1000);
});

test("the review says whether a blank first title will be written again", async () => {
  const { databaseManager } = setup();
  const { digestGeneratedNotes } = require("../../src/helpers/generatedNotesDigest.js");
  const generated = seedNote(databaseManager, weldedSegments());
  databaseManager.setTitleGeneratedHash(generated, digestGeneratedNotes("Team sync"));
  const typed = seedNote(databaseManager, weldedSegments());

  const a = await invokeAs({ sender: sender() }, "split-review-start", generated);
  const b = await invokeAs({ sender: sender() }, "split-review-start", typed);

  assert.equal(a.titleRegenerates, true);
  assert.equal(b.titleRegenerates, false);
});

test("stop keeps the session: check again and resume ask the model again", async () => {
  const { databaseManager, calls } = setup();
  const noteId = seedNote(databaseManager, weldedSegments());
  const s = sender();
  const result = await invokeAs({ sender: s }, "split-review-start", noteId);

  const stopped = await invokeAs({}, "split-review-stop", result.reviewId);
  await until(() => finished(s, result.reviewId), "the run to stop");
  const asked = calls.length;

  const check = await invokeAs({}, "split-review-check", result.reviewId, 10);
  await until(
    () => progress(s).some((e) => e.lineIndex === 10 && e.state === "done"),
    "the checked seam"
  );
  const resumed = await invokeAs({}, "split-review-resume", result.reviewId);
  await until(
    () => progress(s).filter((e) => e.reviewId === result.reviewId && e.finished).length >= 3,
    "the resumed run"
  );

  assert.deepEqual(stopped, { success: true });
  assert.equal(check.success, true);
  assert.deepEqual(resumed, { success: true });
  assert.ok(calls.length > asked + 1);
});

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  setupIpc,
  seedMeeting,
  flushImmediates,
  userDataDir,
} = require("../support/combineHarness.js");
const transcriptFormatter = require("../../src/helpers/transcriptFormatter.js");
const markdownMirror = require("../../src/helpers/markdownMirror.js");
const { dividersFor } = require("../../src/helpers/combinedDividers.js");
const { parseTranscriptSegments } = require("../../src/helpers/transcriptSpeakerState.js");

const T0 = Date.UTC(2026, 10, 10, 11, 0, 0);
const say = (speaker, timestamp, text) => ({ text, source: "system", speaker, timestamp });

async function combinedNote(ctx) {
  const a = seedMeeting(ctx.databaseManager, {
    title: "Kiln firing",
    originMs: T0,
    segments: [
      say("speaker_0", 0, "Load the glaze tests"),
      say("speaker_1", 20, "Cone six tonight"),
    ],
  });
  const b = seedMeeting(ctx.databaseManager, {
    title: "Kiln unload",
    originMs: T0 + 3_600_000,
    segments: [say("speaker_0", 0, "Two pots cracked"), say("speaker_0", 1, "The rest look good")],
  });
  const result = await ctx.invoke("combine-notes", {
    sourceIds: [a, b],
    title: { kind: "generate" },
  });
  await flushImmediates();
  return { a, b, note: ctx.databaseManager.getNote(result.combinedNoteId) };
}

test("dividers fall exactly where the source changes, numbered by ordinal", () => {
  const segments = [
    { sourceNoteId: 5, timestamp: 0 },
    { sourceNoteId: 5, timestamp: 4 },
    { sourceNoteId: 9, timestamp: 8 },
    { sourceNoteId: 5, timestamp: 9 },
  ];
  const sources = [
    { id: 5, title: "A", ordinal: 1 },
    { id: 9, title: "B", ordinal: 2 },
  ];
  assert.deepEqual(dividersFor(segments, sources, 1000), [
    { index: 0, sourceNoteId: 5, k: 1, title: "A", startedAtMs: 1000 },
    { index: 2, sourceNoteId: 9, k: 2, title: "B", startedAtMs: 9000 },
    { index: 3, sourceNoteId: 5, k: 1, title: "A", startedAtMs: 10000 },
  ]);
  assert.deepEqual(dividersFor([{ timestamp: 0 }], sources, 0), []);
  assert.deepEqual(dividersFor(segments, [], 0), []);
});

test("txt and md mark each call, and never merge lines across a call boundary", async () => {
  const ctx = setupIpc();
  const { note } = await combinedNote(ctx);
  const segments = JSON.parse(note.transcript);
  const sources = ctx.handlers._combinedSourcesForNote(note);

  const txt = transcriptFormatter.formatTxt(note, segments, {}, sources);
  assert.match(txt, /── Call 1 · Kiln firing · .+ ──/);
  assert.match(txt, /── Call 2 · Kiln unload · .+ ──/);
  assert.ok(
    txt.indexOf("Call 1") < txt.indexOf("Cone six") &&
      txt.indexOf("Call 2") > txt.indexOf("Cone six")
  );
  const md = transcriptFormatter.formatMd(note, segments, {}, sources);
  assert.equal((md.match(/^### Call \d · /gm) || []).length, 2);

  const touching = [
    { text: "end of call one", speaker: "speaker_0", timestamp: 10, sourceNoteId: 1 },
    { text: "start of call two", speaker: "speaker_0", timestamp: 11, sourceNoteId: 2 },
  ];
  assert.equal(transcriptFormatter.mergeSegments(touching).length, 2);
});

test("a non-combined transcript formats byte-for-byte as before", () => {
  const note = { title: "Plain", created_at: "2026-11-10 11:00:00", participants: null };
  const segments = [
    say("speaker_0", 0, "one"),
    say("speaker_0", 1, "two"),
    say("speaker_1", 5, "three"),
  ];
  assert.equal(
    transcriptFormatter.formatTxt(note, segments, {}, undefined),
    transcriptFormatter.formatTxt(note, segments, {})
  );
  assert.equal(
    transcriptFormatter.formatMd(note, segments, {}, undefined),
    transcriptFormatter.formatMd(note, segments, {})
  );
  assert.equal(transcriptFormatter.formatTxt(note, segments, {}).includes("Call "), false);
});

test("the export IPC writes dividers for a combined note and none for a plain one", async () => {
  const ctx = setupIpc();
  const { a, note } = await combinedNote(ctx);
  const electron = require("electron");
  const written = [];
  electron.dialog.showSaveDialog = async () => {
    const filePath = path.join(userDataDir(), `export-${written.length}.txt`);
    written.push(filePath);
    return { canceled: false, filePath };
  };

  await ctx.invoke("export-transcript", note.id, "txt");
  const plain = seedMeeting(ctx.databaseManager, { title: "Plain call" });
  await ctx.invoke("export-transcript", plain, "md");

  assert.match(fs.readFileSync(written[0], "utf8"), /── Call 2 · Kiln unload/);
  assert.equal(fs.readFileSync(written[1], "utf8").includes("Call "), false);
  assert.ok(a);
});

test("the mirror writes the combined transcript file with dividers", async () => {
  const ctx = setupIpc();
  const { note } = await combinedNote(ctx);
  const base = path.join(userDataDir(), "mirror");
  markdownMirror.init(base);
  markdownMirror.writeTranscript(note, "Meetings", {}, ctx.handlers._combinedSourcesForNote(note));
  const dir = path.join(base, "Meetings");
  const file = fs.readdirSync(dir).find((name) => name.endsWith("-transcript.md"));
  assert.match(fs.readFileSync(path.join(dir, file), "utf8"), /### Call 1 · Kiln firing/);
});

test("renderer-parsed segments keep the source fields the dividers need", async () => {
  const ctx = setupIpc();
  const { note, a, b } = await combinedNote(ctx);
  const parsed = parseTranscriptSegments(note.transcript);
  const dividers = dividersFor(
    parsed,
    [
      { id: a, title: "Kiln firing", ordinal: 1 },
      { id: b, title: "Kiln unload", ordinal: 2 },
    ],
    note.transcript_origin_ms
  );
  assert.deepEqual(
    dividers.map((d) => [d.index, d.k]),
    [
      [0, 1],
      [2, 2],
    ]
  );
});

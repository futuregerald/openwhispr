const test = require("node:test");
const assert = require("node:assert/strict");
const {
  setupIpc,
  seedMeeting,
  addProfile,
  lines,
  flushImmediates,
} = require("../support/combineHarness.js");
const { splitNoteAtLine } = require("../../src/helpers/noteCallSplit.js");

const T0 = Date.UTC(2026, 10, 9, 16, 0, 0);

async function combinedPair(ctx, title = { kind: "generate" }) {
  const a = seedMeeting(ctx.databaseManager, {
    title: "Fence repair",
    originMs: T0,
    segments: lines(6, { step: 30 }),
    extra: {
      system_audio_path: "/tmp/fence-a-system.opus",
      mic_audio_path: "/tmp/fence-a-mic.opus",
    },
  });
  const b = seedMeeting(ctx.databaseManager, {
    title: "Fence repair (continued)",
    originMs: T0 + 1_800_000,
    segments: lines(6, { step: 30, speaker: "speaker_1" }),
    extra: { system_audio_path: "/tmp/fence-b-system.opus" },
  });
  const result = await ctx.invoke("combine-notes", { sourceIds: [a, b], title });
  assert.equal(result.success, true);
  await flushImmediates();
  return { a, b, combinedId: result.combinedNoteId };
}

test("get-note-audio-paths returns a source's tracks only for a member of the combine lineage", async () => {
  const ctx = setupIpc();
  const { a, b, combinedId } = await combinedPair(ctx);
  const stranger = seedMeeting(ctx.databaseManager, {
    extra: { system_audio_path: "/tmp/stranger.opus" },
  });

  const own = await ctx.invoke("get-note-audio-paths", combinedId);
  assert.equal(own.systemPath, null);
  const fromA = await ctx.invoke("get-note-audio-paths", combinedId, a);
  assert.equal(fromA.systemPath, "/tmp/fence-a-system.opus");
  assert.equal(fromA.micPath, "/tmp/fence-a-mic.opus");
  assert.equal(
    (await ctx.invoke("get-note-audio-paths", combinedId, b)).systemPath,
    "/tmp/fence-b-system.opus"
  );

  const refused = await ctx.invoke("get-note-audio-paths", combinedId, stranger);
  assert.equal(refused.refused, true);
  assert.equal(refused.systemPath, null);
  const otherWay = await ctx.invoke("get-note-audio-paths", stranger, a);
  assert.equal(otherWay.refused, true);

  const note = ctx.databaseManager.getNote(combinedId);
  const segments = JSON.parse(note.transcript);
  const split = await splitNoteAtLine({
    databaseManager: ctx.databaseManager,
    noteId: combinedId,
    lineIndex: 6,
    expectedText: segments[6].text,
    onNoteCreated: () => {},
    onNoteChanged: () => {},
  });
  const child = split.childNoteIds[0];
  assert.equal(
    (await ctx.invoke("get-note-audio-paths", child, b)).systemPath,
    "/tmp/fence-b-system.opus",
    "a split part of a combined note may audition its calls"
  );
});

test("Combine enqueues the pipeline from the title, or from the notes when a title was chosen", async () => {
  const generated = setupIpc();
  const first = await combinedPair(generated);
  assert.deepEqual(generated.enqueued.at(-1), {
    key: `post-call-retry-${first.combinedId}`,
    kind: "post-call-pipeline",
    payload: { noteId: first.combinedId, fromStep: "title" },
  });

  const chosen = setupIpc();
  const a = seedMeeting(chosen.databaseManager, { originMs: T0 });
  const b = seedMeeting(chosen.databaseManager, { originMs: T0 + 60_000 });
  const result = await chosen.invoke("combine-notes", {
    sourceIds: [a, b],
    title: { kind: "custom", text: "Fence plan" },
  });
  assert.equal(chosen.enqueued.at(-1).payload.fromStep, "notes");
  assert.equal(chosen.enqueued.at(-1).payload.noteId, result.combinedNoteId);
});

test("the real pipeline run on a combined note skips retranscribe and classify and writes title and notes", async () => {
  const ctx = setupIpc();
  const { combinedId } = await combinedPair(ctx);
  const payload = ctx.enqueued.at(-1).payload;
  const manager = ctx.handlers.postCallPipelineManager;
  const calls = [];
  manager._retranscribeStep = async () => {
    calls.push("retranscribe");
    return {};
  };
  manager._classifyMeetingType = async () => {
    calls.push("classify");
    return null;
  };
  manager._generateTitle = async () => {
    calls.push("title");
    return "Fence repair review";
  };
  manager._generateNotes = async () => {
    calls.push("notes");
    return "## Summary\n- Posts arrive Tuesday";
  };

  await manager.run(payload.noteId, { fromStep: payload.fromStep });

  assert.deepEqual(calls, ["title", "notes"]);
  const note = ctx.databaseManager.getNote(combinedId);
  assert.equal(note.title, "Fence repair review");
  assert.ok(note.enhanced_content.includes("Posts arrive Tuesday"));
});

test("every writer refuses a hidden id and names the combined note", async () => {
  const ctx = setupIpc();
  const { a, combinedId } = await combinedPair(ctx);
  const before = ctx.databaseManager.getNote(a);
  const expected = { success: false, reason: "combined", combinedInto: combinedId };

  const calls = [
    ["db-update-note", a, { title: "New" }],
    ["set-speaker-mapping", a, "speaker_0", "Wren", null, null],
    ["remove-speaker-mapping", a, "speaker_0"],
    ["save-note-speaker-embeddings", a, { speaker_0: [1, 0, 0] }],
    ["split-note-calls", a, [], {}],
    ["split-note-at-line", a, 3, {}, undefined],
    ["split-review-start", a],
    ["retry-pipeline-step", a, "notes"],
    ["regenerate-notes", a],
    ["retranscribe-meeting-note", a],
    ["delete-note-audio", a],
    ["dismiss-note-call-split", a],
    ["set-note-meeting-type", a, null],
  ];
  for (const [channel, ...args] of calls) {
    assert.deepEqual(await ctx.invoke(channel, ...args), expected, channel);
  }
  const steps = await ctx.invoke("get-note-retry-steps", [a]);
  assert.equal(steps.steps[a], null);
  assert.deepEqual(ctx.databaseManager.getNote(a), before);
  assert.deepEqual(
    ctx.enqueued.filter((job) => job.payload.noteId === a),
    []
  );
});

test("a profile merge relabels the hidden source's mapping but announces only visible notes", async () => {
  const ctx = setupIpc();
  const winner = addProfile(ctx.databaseManager, "Wren");
  const loser = addProfile(ctx.databaseManager, "Wren B");
  const a = seedMeeting(ctx.databaseManager, {
    originMs: T0,
    mappings: [{ speakerId: "speaker_0", profileId: loser, name: "Wren B" }],
  });
  const b = seedMeeting(ctx.databaseManager, { originMs: T0 + 600_000 });
  const combined = await ctx.invoke("combine-notes", {
    sourceIds: [a, b],
    title: { kind: "generate" },
  });
  await flushImmediates();
  const announced = [];
  ctx.databaseManager.onSpeakerLabelsChanged((noteId) => announced.push(noteId));
  const rows = ctx.databaseManager.db.prepare("SELECT * FROM speaker_profiles WHERE id IN (?, ?)");
  const [w, l] = rows.all(winner, loser);

  ctx.databaseManager.mergeSpeakerProfiles({ ...w, sample_count: 5 }, { ...l, sample_count: 1 });
  await flushImmediates();

  assert.deepEqual(announced, [combined.combinedNoteId]);
  assert.equal(ctx.databaseManager.getSpeakerMappings(a)[0].display_name, "Wren");
});

test("check-combine-eligibility reports the same problems the combine would", async () => {
  const ctx = setupIpc();
  const a = seedMeeting(ctx.databaseManager, { originMs: T0 });
  const personal = seedMeeting(ctx.databaseManager, { noteType: "personal" });
  const result = await ctx.invoke("check-combine-eligibility", [a, personal]);
  assert.deepEqual(result, { ok: false, problems: [{ noteId: personal, reason: "notMeeting" }] });
});

test("background pipeline runs on a hidden original do nothing at all", async () => {
  const ctx = setupIpc();
  const { a } = await combinedPair(ctx);
  const before = ctx.databaseManager.getNote(a);
  const manager = ctx.handlers.postCallPipelineManager;
  const calls = [];
  for (const step of [
    "_retranscribeStep",
    "_classifyMeetingType",
    "_generateTitle",
    "_generateNotes",
  ]) {
    manager[step] = async () => {
      calls.push(step);
      return step === "_retranscribeStep" ? {} : "x";
    };
  }
  const statuses = [];
  const originalEmit = manager._emitStatus.bind(manager);
  manager._emitStatus = (noteId, ...rest) => {
    if (noteId === a) statuses.push(rest.join(":"));
    return originalEmit(noteId, ...rest);
  };

  await manager.run(a);
  await manager.run(a, { fromStep: "notes", allowOverwrite: true });
  await manager.runSingleStep(a, "notes", { allowOverwrite: true });
  await manager.runSingleStep(a, "title", {});

  assert.deepEqual(calls, []);
  assert.deepEqual(statuses, []);
  assert.deepEqual(ctx.databaseManager.getNote(a), before);
});

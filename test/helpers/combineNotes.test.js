const test = require("node:test");
const assert = require("node:assert/strict");
const { setupIpc, seedMeeting, lines } = require("../support/combineHarness.js");
const { createdAtAnchorMsOf, splitNoteAtLine } = require("../../src/helpers/noteCallSplit.js");
const transcriptFormatter = require("../../src/helpers/transcriptFormatter.js");

const ORIGIN_A = Date.UTC(2026, 10, 2, 9, 0, 0);
const parse = (note) => JSON.parse(note.transcript);
const absOf = (combined, seg) => combined.transcript_origin_ms + Math.round(seg.timestamp * 1000);

async function combine(ctx, sourceIds, extra = {}) {
  const result = await ctx.invoke("combine-notes", {
    sourceIds,
    title: { kind: "generate" },
    ...extra,
  });
  assert.equal(result.success, true, JSON.stringify(result));
  return { result, combined: ctx.databaseManager.getNote(result.combinedNoteId) };
}

test("combining an unanchored parent's two split children keeps every line's absolute time", async () => {
  const ctx = setupIpc();
  const segments = [
    ...lines(10, { start: 0, step: 30, label: "First" }),
    ...lines(10, { start: 900.4, step: 30, speaker: "speaker_1", label: "Second" }),
  ];
  const parent = seedMeeting(ctx.databaseManager, {
    segments,
    createdAt: "2026-11-02 09:00:00",
    originMs: null,
  });
  const split = await splitNoteAtLine({
    databaseManager: ctx.databaseManager,
    noteId: parent,
    lineIndex: 10,
    firstTitle: "Part one",
    secondTitle: "Part two",
    expectedText: segments[10].text,
    onNoteCreated: () => {},
    onNoteChanged: () => {},
  });
  assert.equal(split.success, true, JSON.stringify(split));
  const child = split.childNoteIds[0];
  const sources = [parent, child].map((id) => ctx.databaseManager.getNote(id));
  const anchors = new Map(sources.map((note) => [note.id, createdAtAnchorMsOf(note)]));
  assert.notEqual(anchors.get(child), anchors.get(parent), "the child's anchor is truncated");

  const { combined } = await combine(ctx, [child, parent]);
  const parentCreatedMs = Date.UTC(2026, 10, 2, 9, 0, 0);

  assert.equal(combined.transcript_origin_source, "combined");
  const combinedLines = parse(combined);
  assert.equal(combinedLines.length, 20);
  for (const seg of combinedLines) {
    const expected = anchors.get(seg.sourceNoteId) + Math.round(seg.sourceTimestamp * 1000);
    assert.equal(absOf(combined, seg), expected);
    assert.ok(Math.abs(expected - (parentCreatedMs + seg.sourceTimestamp * 1000)) < 1000);
  }
  assert.equal(combinedLines[0].timestamp, 0);
  assert.equal(combined.transcript_origin_ms, anchors.get(parent));
});

test("lines are ordered by absolute time across out-of-order sources, ties by call then index", async () => {
  const ctx = setupIpc();
  const a = seedMeeting(ctx.databaseManager, {
    title: "Call A",
    originMs: ORIGIN_A,
    segments: [
      { text: "a0", source: "system", speaker: "speaker_0", timestamp: 0 },
      { text: "a2", source: "system", speaker: "speaker_0", timestamp: 40 },
      { text: "a1", source: "system", speaker: "speaker_0", timestamp: 20, rangeEnd: 25 },
      { text: "a3", source: "system", speaker: "speaker_0", timestamp: 60 },
    ],
  });
  const b = seedMeeting(ctx.databaseManager, {
    title: "Call B",
    originMs: ORIGIN_A + 20_000,
    segments: [
      { text: "b1", source: "system", speaker: "speaker_0", timestamp: 30 },
      { text: "b0", source: "system", speaker: "speaker_0", timestamp: 0 },
    ],
  });

  const { result, combined } = await combine(ctx, [b, a]);
  const order = parse(combined).map((seg) => seg.text);
  assert.deepEqual(order, ["a0", "a1", "b0", "a2", "b1", "a3"]);
  assert.deepEqual(result.sourceIds, [a, b], "ordinals follow each call's first line");

  const a1 = parse(combined).find((seg) => seg.text === "a1");
  assert.equal(a1.sourceNoteId, a);
  assert.equal(a1.sourceTimestamp, 20);
  assert.equal(a1.sourceRangeEnd, 25);
  assert.equal(a1.rangeEnd, 25);
  const b0 = parse(combined).find((seg) => seg.text === "b0");
  assert.equal(b0.timestamp, 20);
  assert.equal("sourceRangeEnd" in b0, false);
});

test("a fractional epoch stamp is rounded before the origin is taken", async () => {
  const ctx = setupIpc();
  const a = seedMeeting(ctx.databaseManager, {
    originMs: null,
    segments: [
      { text: "e0", source: "system", speaker: "speaker_0", timestamp: ORIGIN_A + 0.6 },
      { text: "e1", source: "system", speaker: "speaker_0", timestamp: ORIGIN_A + 5000.2 },
    ],
  });
  const b = seedMeeting(ctx.databaseManager, { originMs: ORIGIN_A + 60_000 });

  const { combined } = await combine(ctx, [a, b]);
  assert.equal(combined.transcript_origin_ms, ORIGIN_A + 1);
  assert.ok(Number.isSafeInteger(combined.transcript_origin_ms));
  assert.equal(parse(combined)[1].timestamp, 4.999);
});

test("the combined row: origin, no audio, split dismissed, participants, content, date, length", async () => {
  const ctx = setupIpc();
  const type = ctx.databaseManager.createMeetingType("Planning", "");
  const folder = ctx.databaseManager.createFolder("Projects").folder.id;
  const a = seedMeeting(ctx.databaseManager, {
    title: "Kickoff",
    originMs: ORIGIN_A,
    createdAt: "2026-11-02 09:00:00",
    content: "Bring the seed list",
    participants: [{ email: "Mira@example.test", name: "Mira" }, { name: "Odo" }],
    audioDuration: 600,
    folderId: folder,
    extra: {
      mic_audio_path: "/tmp/a-mic.opus",
      meeting_type_id: type.id,
      calendar_event_id: "evt-1",
    },
  });
  const b = seedMeeting(ctx.databaseManager, {
    title: "Kickoff (continued)",
    originMs: ORIGIN_A + 900_000,
    createdAt: "2026-11-02 09:15:00",
    content: "",
    participants: [{ email: "mira@example.test" }, { name: "Tamsin" }],
    audioDuration: 300,
  });

  const { combined } = await combine(ctx, [a, b]);

  assert.equal(combined.note_type, "meeting");
  assert.equal(combined.transcript_origin_source, "combined");
  assert.equal(combined.mic_audio_path, null);
  assert.equal(combined.system_audio_path, null);
  assert.equal(combined.call_split_dismissed, 1);
  assert.equal(combined.split_parent_note_id, null);
  assert.equal(combined.created_at, "2026-11-02 09:00:00");
  assert.equal(combined.audio_duration_seconds, 900);
  assert.equal(combined.meeting_type_id, type.id);
  assert.equal(combined.folder_id, folder);
  assert.equal(combined.calendar_event_id, "evt-1");
  assert.equal(combined.enhanced_content, null);
  assert.equal(combined.title_generated_hash, null);
  assert.equal(combined.title, "Untitled Note");
  const people = JSON.parse(combined.participants);
  assert.equal(people.length, 3);
  assert.ok(combined.content.includes("Call 1 · Kickoff"));
  assert.ok(combined.content.includes("Bring the seed list"));
  assert.equal(combined.content.includes("Call 2"), false, "an empty source adds no heading");
});

test("the dialog's choices override the defaults: a source's title, a typed title, type, folder", async () => {
  const ctx = setupIpc();
  const folder = ctx.databaseManager.createFolder("Elsewhere").folder.id;
  const a = seedMeeting(ctx.databaseManager, { title: "Weekly garden", originMs: ORIGIN_A });
  const b = seedMeeting(ctx.databaseManager, { title: "Other", originMs: ORIGIN_A + 60_000 });

  const fromSource = await combine(ctx, [a, b], {
    title: { kind: "source", noteId: b },
    folderId: folder,
    meetingTypeId: null,
  });
  assert.equal(fromSource.combined.title, "Other");
  assert.equal(fromSource.combined.folder_id, folder);
  assert.equal(fromSource.combined.meeting_type_id, null);

  const c = seedMeeting(ctx.databaseManager, { originMs: ORIGIN_A + 7_200_000 });
  const d = seedMeeting(ctx.databaseManager, { originMs: ORIGIN_A + 7_300_000 });
  const typed = await combine(ctx, [c, d], { title: { kind: "custom", text: "  Seed swap  " } });
  assert.equal(typed.combined.title, "Seed swap");
});

test("the originals are hidden without touching updated_at, and their segment index is cleared", async () => {
  const ctx = setupIpc();
  const a = seedMeeting(ctx.databaseManager, { originMs: ORIGIN_A });
  const b = seedMeeting(ctx.databaseManager, { originMs: ORIGIN_A + 60_000 });
  ctx.databaseManager._reindexTranscriptNow(a);
  const updatedAt = ctx.databaseManager.getNote(a).updated_at;

  const { result } = await combine(ctx, [a, b]);

  const hidden = ctx.databaseManager.getNote(a);
  assert.equal(hidden.combined_into_note_id, result.combinedNoteId);
  assert.equal(hidden.updated_at, updatedAt);
  const segments = ctx.databaseManager.db
    .prepare("SELECT COUNT(*) AS c FROM transcript_segments WHERE note_id = ?")
    .get(a).c;
  assert.equal(segments, 0);
  const members = ctx.databaseManager.db
    .prepare("SELECT source_note_id, ordinal FROM note_combine_members ORDER BY ordinal")
    .all();
  assert.deepEqual(members, [
    { source_note_id: a, ordinal: 1 },
    { source_note_id: b, ordinal: 2 },
  ]);
});

test("stored relative seconds survive the text formatter as call-relative times", async () => {
  const ctx = setupIpc();
  const a = seedMeeting(ctx.databaseManager, { originMs: ORIGIN_A });
  const b = seedMeeting(ctx.databaseManager, { originMs: ORIGIN_A + 3_600_000 });

  const { combined } = await combine(ctx, [a, b]);
  const text = transcriptFormatter.formatTxt(combined, parse(combined), {});
  assert.ok(text.includes("[01:00:00]"), text);
  assert.equal(/\[\d{4,}:/.test(text), false);
});

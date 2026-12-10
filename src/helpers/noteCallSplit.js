// @ts-check

const { splitNoteAtBoundary } = require("./splitNoteAtBoundary.js");

const MAX_CALL_SPLITS = 8;

const parseSegments = (transcript) => {
  if (typeof transcript !== "string" || transcript.trim() === "") return null;
  try {
    const parsed = JSON.parse(transcript);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const titleOrEmpty = (title) => (typeof title === "string" ? title.trim() : "");

const UTC_SQLITE_TIMESTAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

const isSplitChild = (note) =>
  Number.isInteger(note.split_parent_note_id) && note.split_parent_note_id !== note.id;

/**
 * @param {{ created_at?: unknown, id?: unknown, split_parent_note_id?: unknown, slice_start_s?: unknown }} note
 * @returns {number | null}
 */
const createdAtAnchorMsOf = (note) => {
  const createdAt = note && note.created_at;
  if (typeof createdAt !== "string" || !UTC_SQLITE_TIMESTAMP.test(createdAt)) return null;
  const ms = Date.parse(`${createdAt.replace(" ", "T")}Z`);
  if (!Number.isSafeInteger(ms)) return null;
  const sliceStart = Number(note.slice_start_s);
  if (isSplitChild(note) && Number.isFinite(sliceStart) && sliceStart > 0) {
    return ms - Math.round(sliceStart * 1000);
  }
  return ms;
};

const boundaryCountOf = (report) =>
  report && !report.refused && Array.isArray(report.boundaries) ? report.boundaries.length : 0;

async function scanNoteCallBoundaries({ databaseManager, noteId }) {
  const note = databaseManager.getNote(noteId);
  if (!note) return { success: false, error: "Note not found" };

  const segments = parseSegments(note.transcript);
  if (!segments) return { success: true, noteId, boundaryCount: 0, callCount: 1, cuts: [] };

  const { detectCallBoundaries } = await import("./callBoundaries.js");
  const { detectedCuts } = await import("./callCuts.js");
  const boundaryCount = boundaryCountOf(detectCallBoundaries(segments));
  const clockMs = Number.isFinite(note.transcript_origin_ms)
    ? note.transcript_origin_ms
    : createdAtAnchorMsOf(note);
  return {
    success: true,
    noteId,
    boundaryCount,
    callCount: boundaryCount + 1,
    cuts: detectedCuts(segments, clockMs),
  };
}

async function prepareChosenCuts({ databaseManager, noteId, cuts }) {
  const { chooseCuts, reportForChosenCuts } = await import("./callCuts.js");
  const { splitSafetyOf } = await import("./splitSafety.js");
  const { timePositionOfIndex } = await import("./lineCut.js");

  const note = databaseManager.getNote(noteId);
  if (!note) return { refusal: "note-not-found" };

  const segments = parseSegments(note.transcript);
  if (!segments) return { refusal: "unreadable-transcript" };
  if (!splitSafetyOf(note).ok) return { refusal: "unsafe-timing" };

  const chosen = chooseCuts(segments, cuts);
  if ("reason" in chosen) return { refusal: chosen.reason };

  const { detectedCuts } = await import("./callCuts.js");
  const chosenKeys = new Set(chosen.identities.map(identityKey));
  const declined = new Set(
    detectedCuts(segments)
      .map((cut) => identityKey({ timestamp: segments[cut.lineIndex].timestamp, text: cut.text }))
      .filter((key) => !chosenKeys.has(key))
  );

  const titlesLatestFirst = chosen.identities
    .map((identity) => ({
      title: identity.title,
      position: timePositionOfIndex(segments, identity.lineIndex),
      lineIndex: identity.lineIndex,
    }))
    .sort((left, right) => right.position - left.position || right.lineIndex - left.lineIndex)
    .map((entry) => entry.title);

  let attempts = 0;
  return {
    refusal: null,
    splitLimit: chosen.identities.length,
    declined,
    childTitleFor: (round) => titlesLatestFirst[round] ?? "",
    reportFor: (current) => reportForChosenCuts(current, chosen.identities, attempts++),
  };
}

const identityKey = ({ timestamp, text }) => `${timestamp}\u0000${text}`;

async function dismissCarriedSeams({ databaseManager, noteIds, declined }) {
  const { detectedCuts } = await import("./callCuts.js");
  const dismissed = [];
  for (const id of noteIds) {
    const segments = parseSegments(databaseManager.getNote(id)?.transcript);
    if (!segments) continue;
    const remaining = detectedCuts(segments).map((cut) =>
      identityKey({ timestamp: segments[cut.lineIndex].timestamp, text: cut.text })
    );
    if (remaining.length === 0 || !remaining.every((key) => declined.has(key))) continue;
    if (databaseManager.updateNote(id, { call_split_dismissed: 1 })?.success) dismissed.push(id);
  }
  return dismissed;
}

async function splitNoteCalls({
  databaseManager,
  noteId,
  onNoteCreated,
  onNoteChanged,
  childTitle = "",
  maxSplits = MAX_CALL_SPLITS,
  reportFor = null,
  cuts = null,
  firstTitle = "",
}) {
  const { detectCallBoundaries } = await import("./callBoundaries.js");
  let reportOf = reportFor ?? ((segments) => detectCallBoundaries(segments));
  let splitLimit = maxSplits;
  let declined = new Set();
  let childTitleFor = (_round) => childTitle;

  if (cuts !== null && cuts !== undefined) {
    const prepared = await prepareChosenCuts({ databaseManager, noteId, cuts });
    if (prepared.refusal) return { success: false, reason: prepared.refusal, childNoteIds: [] };
    reportOf = prepared.reportFor;
    splitLimit = prepared.splitLimit;
    declined = prepared.declined;
    childTitleFor = prepared.childTitleFor;
  }

  const childNoteIds = [];
  let lastRefusal = "no-boundary";

  for (let attempt = 0; attempt < splitLimit; attempt += 1) {
    const note = databaseManager.getNote(noteId);
    if (!note) {
      lastRefusal = "note-not-found";
      break;
    }

    const segments = parseSegments(note.transcript);
    if (!segments) {
      lastRefusal = "unreadable-transcript";
      break;
    }

    const report = reportOf(segments, note);
    if (report && report.refused === "cut-not-found") {
      lastRefusal = "cut-not-found";
      break;
    }
    if (boundaryCountOf(report) === 0) break;

    let result;
    try {
      result = splitNoteAtBoundary({
        databaseManager,
        noteId,
        report,
        boundaryIndex: report.boundaries.length - 1,
        onNoteCreated,
        childTitle: childTitleFor(attempt),
        createdAtAnchorMs: createdAtAnchorMsOf(note),
      });
    } catch (err) {
      return {
        success: false,
        reason: "split-failed-partway",
        error: err.message,
        parentNoteId: noteId,
        childNoteIds,
      };
    }

    if (result.success !== true) {
      lastRefusal = result.reason;
      break;
    }

    childNoteIds.unshift(result.childNoteId);
    if (onNoteChanged) onNoteChanged(databaseManager.getNote(noteId));
  }

  if (childNoteIds.length === 0) return { success: false, reason: lastRefusal, childNoteIds };
  if (lastRefusal === "cut-not-found") {
    return { success: false, reason: lastRefusal, parentNoteId: noteId, childNoteIds };
  }

  const { capSplitTitle } = await import("./callCuts.js");
  const renamedParent = capSplitTitle(firstTitle);
  const parentBefore = databaseManager.getNote(noteId);
  if (renamedParent !== "" && parentBefore && renamedParent !== parentBefore.title) {
    databaseManager.updateNote(noteId, { title: renamedParent });
    if (onNoteChanged) onNoteChanged(databaseManager.getNote(noteId));
  }

  const dismissedNoteIds =
    declined.size > 0
      ? await dismissCarriedSeams({
          databaseManager,
          noteIds: [noteId, ...childNoteIds],
          declined,
        })
      : [];
  return { success: true, parentNoteId: noteId, childNoteIds, dismissedNoteIds };
}

async function splitNoteAtLine({
  databaseManager,
  noteId,
  lineIndex,
  firstTitle,
  secondTitle,
  expectedText,
  onNoteCreated,
  onNoteChanged,
}) {
  const note = databaseManager.getNote(noteId);
  if (!note) return { success: false, reason: "note-not-found" };

  const { splitSafetyOf } = await import("./splitSafety.js");
  const safety = splitSafetyOf(note);
  if (!safety.ok) return { success: false, reason: "unsafe-timing", safetyReason: safety.reason };

  const segments = parseSegments(note.transcript);
  const { cutReportAt, timePositionOfIndex } = await import("./lineCut.js");
  const position = timePositionOfIndex(segments, lineIndex);
  if (position < 1) return { success: false, reason: "invalid-line" };
  if (typeof expectedText === "string" && segments[lineIndex]?.text !== expectedText) {
    return { success: false, reason: "transcript-changed" };
  }

  let result;
  try {
    result = splitNoteAtBoundary({
      databaseManager,
      noteId,
      report: cutReportAt(segments, [position]),
      boundaryIndex: 0,
      onNoteCreated,
      childTitle: titleOrEmpty(secondTitle),
      createdAtAnchorMs: createdAtAnchorMsOf(note),
    });
  } catch (err) {
    return { success: false, reason: "split-failed", error: err.message };
  }
  if (result.success !== true) return { success: false, reason: result.reason };

  const renamedParent = titleOrEmpty(firstTitle);
  if (renamedParent !== "" && renamedParent !== note.title) {
    databaseManager.updateNote(noteId, { title: renamedParent });
  }
  if (onNoteChanged) onNoteChanged(databaseManager.getNote(noteId));

  return { success: true, parentNoteId: noteId, childNoteIds: [result.childNoteId] };
}

module.exports = {
  MAX_CALL_SPLITS,
  createdAtAnchorMsOf,
  scanNoteCallBoundaries,
  splitNoteCalls,
  splitNoteAtLine,
};

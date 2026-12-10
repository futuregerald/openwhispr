const { parseTranscriptSegments } = require("./transcriptSpeakerState.js");

async function noteAwaitsSplit(note) {
  if (!note || note.call_split_dismissed === 1) return false;
  if (note.note_type != null && note.note_type !== "meeting") return false;

  const segments = parseTranscriptSegments(note.transcript);
  if (!segments || segments.length === 0) return false;

  const { detectCallBoundaries, isContentBackedBoundary } = await import("./callBoundaries.js");
  const report = detectCallBoundaries(segments);
  return !report.refused && report.boundaries.some(isContentBackedBoundary);
}

module.exports = { noteAwaitsSplit };

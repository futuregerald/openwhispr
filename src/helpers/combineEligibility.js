import { splitSafetyOf } from "./splitSafety.js";

const EPOCH_MS_FLOOR = 1e9;
export const MIN_COMBINE_NOTES = 2;
export const MAX_COMBINE_NOTES = 10;
const TOLERATED_SAFETY = new Set(["pending", "too-short"]);

const parseSegments = (transcript) => {
  if (typeof transcript !== "string" || !transcript.trim().startsWith("[")) return null;
  try {
    const parsed = JSON.parse(transcript);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const asSet = (value) => (value instanceof Set ? value : new Set(value || []));

function timestampsUsable(note, anchorMsOf) {
  const segments = parseSegments(note.transcript);
  if (!segments || segments.length === 0) return false;
  const stamps = segments.map((segment) => segment && segment.timestamp);
  if (!stamps.every((stamp) => typeof stamp === "number" && Number.isFinite(stamp))) return false;
  const safety = splitSafetyOf(note);
  if (!safety.ok && !TOLERATED_SAFETY.has(safety.reason)) return false;
  const epochCount = stamps.filter((stamp) => stamp > EPOCH_MS_FLOOR).length;
  if (epochCount > 0 && epochCount < stamps.length) return false;
  if (epochCount < stamps.length && anchorMsOf(note) == null) return false;
  return true;
}

function problemOf(note, facts) {
  if (!note) return "notFound";
  if (note.note_type !== "meeting") return "notMeeting";
  if (note.deleted_at || note.combined_into_note_id != null) return "hidden";
  if (facts.withHiddenSources.has(note.id)) return "combinedWithSources";
  if (facts.recordingNoteId != null && note.id === facts.recordingNoteId) return "recording";
  if (facts.activeJobNoteIds.has(note.id)) return "pipeline";
  if (!timestampsUsable(note, facts.anchorMsOf)) return "timestamps";
  return null;
}

export function combineEligibilityOf(entries, rawFacts = {}) {
  const facts = {
    recordingNoteId: rawFacts.recordingNoteId ?? null,
    activeJobNoteIds: asSet(rawFacts.activeJobNoteIds),
    withHiddenSources: asSet(rawFacts.withHiddenSources),
    anchorMsOf: rawFacts.anchorMsOf || (() => null),
  };
  const seen = new Set();
  const distinct = [];
  for (const entry of entries || []) {
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    distinct.push(entry);
  }
  if (distinct.length < MIN_COMBINE_NOTES || distinct.length > MAX_COMBINE_NOTES) {
    return { ok: false, problems: [{ noteId: null, reason: "count" }] };
  }
  const problems = [];
  for (const entry of distinct) {
    const reason = problemOf(entry.note, facts);
    if (reason) problems.push({ noteId: entry.id, reason });
  }
  return problems.length ? { ok: false, problems } : { ok: true };
}

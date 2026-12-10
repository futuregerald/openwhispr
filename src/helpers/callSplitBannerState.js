import { splitSafetyOf } from "./splitSafety.js";

const hasNotesOf = (note) =>
  Boolean(note && note.enhanced_content && String(note.enhanced_content).trim());

const disabledReasonOf = (entry) => {
  if (entry && entry.kind === "enabled") return null;
  if (entry && entry.kind === "disabled") return entry.reason;
  return "transcript-not-ready";
};

export function callSplitBannerState({ note, callCount, cuts, entry }) {
  if (!note || note.call_split_dismissed === 1 || callCount < 2) return { visible: false };
  const holdsContentBackedCut = Array.isArray(cuts) && cuts.some((cut) => cut.contentBacked);
  return {
    visible: true,
    waiting: holdsContentBackedCut && !hasNotesOf(note),
    disabledReason: disabledReasonOf(entry),
  };
}

const BEFORE_SPLIT_STEPS = new Set(["retranscribe"]);
const ACTIVE_STATUSES = new Set(["pending", "running"]);

const pipelineHoldsTranscript = (pipeline) => {
  if (!pipeline || pipeline.currentStatus === "error") return false;
  if (pipeline.currentStep === "pipeline") return pipeline.currentStatus === "running";
  if (BEFORE_SPLIT_STEPS.has(pipeline.currentStep)) return true;
  return pipeline.currentStep === "splitCalls" && ACTIVE_STATUSES.has(pipeline.currentStatus);
};

export function splitEntryState({ note, isRecording, pipeline }) {
  if (
    !note ||
    note.note_type !== "meeting" ||
    isRecording ||
    typeof note.transcript !== "string" ||
    note.transcript.trim() === ""
  ) {
    return { kind: "hidden" };
  }
  if (pipelineHoldsTranscript(pipeline)) {
    return { kind: "disabled", reason: "transcript-not-ready" };
  }
  const safety = splitSafetyOf(note);
  if (!safety.ok) {
    return {
      kind: "disabled",
      reason: safety.reason === "pending" ? "transcript-not-ready" : "unsafe",
    };
  }
  return { kind: "enabled" };
}

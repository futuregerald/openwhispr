const hasNotesOf = (note) =>
  Boolean(note && note.enhanced_content && String(note.enhanced_content).trim());

const disabledReasonOf = (pipelineRunning, safety) => {
  if (pipelineRunning) return "transcript-not-ready";
  if (safety && !safety.ok) return safety.reason === "pending" ? "transcript-not-ready" : "unsafe";
  return null;
};

export function callSplitBannerState({ note, callCount, cuts, pipelineRunning, safety }) {
  if (!note || note.call_split_dismissed === 1 || callCount < 2) return { visible: false };
  const holdsContentBackedCut = Array.isArray(cuts) && cuts.some((cut) => cut.contentBacked);
  return {
    visible: true,
    waiting: holdsContentBackedCut && !hasNotesOf(note),
    disabledReason: disabledReasonOf(pipelineRunning, safety),
  };
}

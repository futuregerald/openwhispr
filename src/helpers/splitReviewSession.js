const { buildSeamPrompt, seamWindow } = require("./splitReviewPrompt.js");
const { redactLabel } = require("./promptFence.js");

const LONG_GAP_SECONDS = 120;
const EPOCH_MS_FLOOR = 1e9;

const parseSegments = (transcript) => {
  if (typeof transcript !== "string" || transcript.trim() === "") return null;
  try {
    const parsed = JSON.parse(transcript);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const clockOf = (segments) => {
  const stamps = segments.map((segment) => segment && segment.timestamp).filter(Number.isFinite);
  const epoch = stamps.filter((stamp) => stamp > EPOCH_MS_FLOOR).length >= 2;
  const zero = stamps.length > 0 ? Math.min(...stamps) : 0;
  return { epoch, zero };
};

const timingOf = (stamp, { epoch, zero }, clockMs) => ({
  atSeconds: epoch ? (stamp - zero) / 1000 : stamp,
  atMs: epoch ? stamp : Number.isFinite(clockMs) ? clockMs + stamp * 1000 : null,
});

const displayWindow = (window) => {
  const shown = (line) => ({
    ...line,
    label: redactLabel(line.label, undefined, { breaksOnly: true }),
  });
  return { before: window.before.map(shown), after: window.after.map(shown) };
};

async function prepareSplitReview({ note, labelOf, clockMs }) {
  const { splitSafetyOf } = await import("./splitSafety.js");
  const { candidatesFor, controlPositionFor } = await import("./splitCandidates.js");
  const { lineIdentityKey } = await import("./splitReviewRows.js");

  const safety = splitSafetyOf(note);
  const segments = parseSegments(note && note.transcript);
  if (!segments || !safety.ok) return { safety, segments, candidates: [], control: null };

  const clock = clockOf(segments);
  const found = candidatesFor(segments);
  const candidates = found.map((candidate) => {
    const line = segments[candidate.lineIndex];
    return {
      ...candidate,
      text: typeof line.text === "string" ? line.text : "",
      ...timingOf(line.timestamp, clock, clockMs),
      window: displayWindow(seamWindow(segments, candidate.position, labelOf)),
    };
  });
  const control = controlPositionFor(segments, found);

  const seamOf = (candidate) => ({
    lineIndex: candidate.lineIndex,
    candidate,
    built: buildSeamPrompt({
      window: seamWindow(segments, candidate.position, labelOf),
      gapSeconds: candidate.gapSeconds,
    }),
  });

  return {
    safety,
    segments,
    identity: lineIdentityKey(note.transcript),
    candidates,
    control,
    seams: found.map(seamOf),
    controlSeam: control ? seamOf({ ...control, reasons: [], detected: false, score: 0 }) : null,
  };
}

async function seamForLine({ note, lineIndex, labelOf, identity, known }) {
  const { lineIdentityKey } = await import("./splitReviewRows.js");
  const { timePositionOfIndex, timeOrder } = await import("./lineCut.js");

  const segments = parseSegments(note && note.transcript);
  if (!segments) return { refusal: "unreadable-transcript" };
  if (lineIdentityKey(note.transcript) !== identity) return { refusal: "transcript-changed" };
  if (!Number.isInteger(lineIndex) || !segments[lineIndex]) return { refusal: "invalid-line" };
  const position = timePositionOfIndex(segments, lineIndex);
  if (position < 1) return { refusal: "invalid-line" };

  const ordered = timeOrder(segments);
  const divisor = clockOf(segments).epoch ? 1000 : 1;
  const gapSeconds = (ordered[position].stamp - ordered[position - 1].stamp) / divisor;
  const candidate = known ?? {
    position,
    lineIndex,
    gapSeconds,
    reasons: gapSeconds >= LONG_GAP_SECONDS ? ["long-gap"] : [],
    score: 0,
    detected: false,
  };
  const window = seamWindow(segments, position, labelOf);
  return {
    refusal: null,
    window: displayWindow(window),
    seam: {
      lineIndex,
      candidate,
      built: buildSeamPrompt({ window, gapSeconds: candidate.gapSeconds }),
    },
  };
}

module.exports = { prepareSplitReview, seamForLine };

import { detectCallBoundaries, isContentBackedBoundary } from "./callBoundaries.js";
import { cutReportAt, firstLineInTime, timePositionOfIndex } from "./lineCut.js";

export const MAX_CHOSEN_CUTS = 16;
export const MAX_SPLIT_TITLE_CHARS = 200;

export const capSplitTitle = (value) =>
  typeof value === "string" ? value.trim().slice(0, MAX_SPLIT_TITLE_CHARS).trim() : "";

const absoluteMsOf = (stamp, unit, clockMs) => {
  if (unit === "epoch-ms") return stamp;
  return Number.isFinite(clockMs) ? clockMs + stamp * 1000 : null;
};

const secondsOf = (stamp, unit, zeroStamp) =>
  unit === "epoch-ms" ? (stamp - zeroStamp) / 1000 : stamp;

export function detectedCuts(segments, clockMs = null) {
  if (!Array.isArray(segments) || segments.length === 0) return [];
  const report = detectCallBoundaries(segments);
  if (report.refused) return [];
  return report.boundaries.map((boundary) => {
    const lineIndex = firstLineInTime(segments, boundary.after.indices);
    const stamp = segments[lineIndex].timestamp;
    return {
      lineIndex,
      text: typeof segments[lineIndex].text === "string" ? segments[lineIndex].text : "",
      atSeconds: secondsOf(stamp, report.unit, report.pieces[0].startsAt),
      atMs: absoluteMsOf(stamp, report.unit, clockMs),
      gapSeconds: boundary.gapSeconds,
      reasons: boundary.reasons,
      contentBacked: isContentBackedBoundary(boundary),
    };
  });
}

export function chooseCuts(segments, cuts) {
  if (!Array.isArray(cuts) || cuts.length === 0) return { ok: false, reason: "no-cuts-chosen" };
  if (cuts.length > MAX_CHOSEN_CUTS) return { ok: false, reason: "too-many-parts" };

  const identities = [];
  const seen = new Set();
  for (const cut of cuts) {
    const line = Number.isInteger(cut?.lineIndex) ? segments[cut.lineIndex] : null;
    if (!line) return { ok: false, reason: "invalid-line" };
    if (seen.has(cut.lineIndex)) return { ok: false, reason: "duplicate-cut" };
    seen.add(cut.lineIndex);
    if (typeof cut.expectedText === "string" && line.text !== cut.expectedText) {
      return { ok: false, reason: "transcript-changed" };
    }
    if (timePositionOfIndex(segments, cut.lineIndex) < 1) {
      return { ok: false, reason: "invalid-line" };
    }
    identities.push({
      lineIndex: cut.lineIndex,
      timestamp: line.timestamp,
      text: line.text,
      title: capSplitTitle(cut.title),
    });
  }
  return { ok: true, identities };
}

const sameLine = (segment, identity) =>
  Boolean(segment) && segment.timestamp === identity.timestamp && segment.text === identity.text;

const indexOfIdentity = (segments, identity) => {
  if (sameLine(segments[identity.lineIndex], identity)) return identity.lineIndex;
  const matches = [];
  segments.forEach((segment, index) => {
    if (sameLine(segment, identity)) matches.push(index);
  });
  return matches.length === 1 ? matches[0] : -1;
};

export function reportForChosenCuts(segments, identities, alreadySplit = 0) {
  const positions = [];
  for (const identity of identities) {
    const index = indexOfIdentity(segments, identity);
    if (index !== -1) positions.push(timePositionOfIndex(segments, index));
  }
  if (positions.length !== identities.length - alreadySplit) {
    return { refused: "cut-not-found", pieces: [], boundaries: [] };
  }
  return cutReportAt(segments, positions);
}

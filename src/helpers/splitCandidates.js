import { detectedCuts } from "./callCuts.js";
import { isContentBackedBoundary } from "./callBoundaries.js";
import {
  LONG_GAP_SECONDS,
  scoreCallBoundary,
  speakerIdentityResolver,
} from "./callBoundaryScore.js";
import { timeOrder, timePositionOfIndex } from "./lineCut.js";

export const CONTENT_SCORE_THRESHOLD = 2;
export const SCORE_WINDOW_LINES = 20;
export const MERGE_LINES = 10;
export const MERGE_SECONDS = 60;
export const MIN_PART_SECONDS = 120;
export const MIN_PART_LINES = 15;
export const MAX_CANDIDATES = 40;
export const PROTECTED_GAP_SECONDS = 600;
export const CONTROL_DISTANCE = 20;

const EPOCH_MS_FLOOR = 1e9;

const divisorOf = (ordered) =>
  ordered.filter((entry) => Number.isFinite(entry.stamp) && entry.stamp > EPOCH_MS_FLOOR).length >=
  2
    ? 1000
    : 1;

const orderedLinesOf = (segments) => {
  const ordered = timeOrder(segments).filter((entry) => Number.isFinite(entry.stamp));
  const identityOf = speakerIdentityResolver(segments);
  const lines = ordered.map((entry) => ({
    ...segments[entry.index],
    speakerIdentity: identityOf(segments[entry.index]),
  }));
  return { ordered, lines, divisor: divisorOf(ordered) };
};

const gapAt = (ordered, position, divisor) =>
  (ordered[position].stamp - ordered[position - 1].stamp) / divisor;

const unionOf = (left, right) => [...new Set([...left, ...right])];

const outranks = (left, right) => {
  if (left.detected !== right.detected) return left.detected;
  if (left.gapSeconds !== right.gapSeconds) return left.gapSeconds > right.gapSeconds;
  if (left.reasons.length !== right.reasons.length) {
    return left.reasons.length > right.reasons.length;
  }
  if (left.score !== right.score) return left.score > right.score;
  return left.position < right.position;
};

const rawCandidates = (segments, ordered, lines, divisor) => {
  const byPosition = new Map();
  for (let position = 1; position < ordered.length; position += 1) {
    const gapSeconds = gapAt(ordered, position, divisor);
    const scored = scoreCallBoundary({
      before: lines.slice(Math.max(0, position - SCORE_WINDOW_LINES), position),
      after: lines.slice(position, position + SCORE_WINDOW_LINES),
      gapSeconds,
    });
    if (scored.score >= CONTENT_SCORE_THRESHOLD || gapSeconds >= LONG_GAP_SECONDS) {
      byPosition.set(position, {
        position,
        gapSeconds,
        reasons: scored.reasons,
        score: scored.score,
        detected: false,
      });
    }
  }

  for (const cut of detectedCuts(segments)) {
    const position = timePositionOfIndex(segments, cut.lineIndex);
    if (position < 1) continue;
    const local = byPosition.get(position);
    byPosition.set(position, {
      position,
      gapSeconds: Math.max(cut.gapSeconds, local ? local.gapSeconds : 0),
      reasons: unionOf(cut.reasons, local ? local.reasons : []),
      score: Math.max(local ? local.score : 0, CONTENT_SCORE_THRESHOLD),
      detected: true,
    });
  }

  return [...byPosition.values()].sort((left, right) => left.position - right.position);
};

const near = (ordered, divisor, left, right) =>
  Math.abs(left.position - right.position) <= MERGE_LINES ||
  Math.abs(ordered[left.position].stamp - ordered[right.position].stamp) / divisor <= MERGE_SECONDS;

const absorb = (keeper, other) => ({
  ...keeper,
  reasons: unionOf(keeper.reasons, other.reasons),
  score: Math.max(keeper.score, other.score),
});

const merged = (raw, ordered, divisor) => {
  const detected = raw.filter((candidate) => candidate.detected);
  const loose = [];
  const anchored = new Map(detected.map((candidate) => [candidate.position, candidate]));

  for (const candidate of raw) {
    if (candidate.detected) continue;
    const anchor = detected.find((cut) => near(ordered, divisor, cut, candidate));
    if (anchor) {
      anchored.set(anchor.position, absorb(anchored.get(anchor.position), candidate));
    } else {
      loose.push(candidate);
    }
  }

  const clusters = [];
  for (const candidate of loose) {
    const current = clusters[clusters.length - 1];
    if (current && near(ordered, divisor, current.last, candidate)) {
      current.members.push(candidate);
      current.last = candidate;
    } else {
      clusters.push({ members: [candidate], last: candidate });
    }
  }

  const representatives = clusters.map(({ members }) => {
    const best = members.reduce((top, member) => (outranks(member, top) ? member : top));
    return members.reduce((acc, member) => (member === best ? acc : absorb(acc, member)), best);
  });

  return [...anchored.values(), ...representatives].sort(
    (left, right) => left.position - right.position
  );
};

const isShortPart = (ordered, divisor, from, to) =>
  to - from < MIN_PART_LINES &&
  (ordered[to - 1].stamp - ordered[from].stamp) / divisor < MIN_PART_SECONDS;

const withoutShortParts = (candidates, ordered, divisor) => {
  let kept = [...candidates];
  for (;;) {
    const edges = [0, ...kept.map((candidate) => candidate.position), ordered.length];
    let drop = -1;
    for (let part = 0; part < edges.length - 1 && drop === -1; part += 1) {
      if (!isShortPart(ordered, divisor, edges[part], edges[part + 1])) continue;
      const bordering = [part - 1, part]
        .filter((index) => index >= 0 && index < kept.length && !kept[index].detected)
        .sort((left, right) => (outranks(kept[left], kept[right]) ? 1 : -1));
      if (bordering.length > 0) drop = bordering[0];
    }
    if (drop === -1) return kept;
    kept = kept.filter((_, index) => index !== drop);
  }
};

const isProtected = (candidate) =>
  candidate.detected || candidate.gapSeconds >= PROTECTED_GAP_SECONDS;

const capped = (candidates) => {
  if (candidates.length <= MAX_CANDIDATES) return candidates;
  const kept = candidates.filter(isProtected);
  const rest = candidates
    .filter((candidate) => !isProtected(candidate))
    .sort((left, right) =>
      left.score !== right.score ? right.score - left.score : outranks(left, right) ? -1 : 1
    );
  return [...kept, ...rest.slice(0, Math.max(0, MAX_CANDIDATES - kept.length))].sort(
    (left, right) => left.position - right.position
  );
};

export function candidatesFor(segments) {
  const list = Array.isArray(segments) ? segments : [];
  if (list.length < 2) return [];
  const { ordered, lines, divisor } = orderedLinesOf(list);
  if (ordered.length < 2) return [];

  const raw = rawCandidates(list, ordered, lines, divisor);
  const settled = capped(withoutShortParts(merged(raw, ordered, divisor), ordered, divisor));

  return settled.map((candidate) => ({
    position: candidate.position,
    lineIndex: ordered[candidate.position].index,
    gapSeconds: candidate.gapSeconds,
    reasons: candidate.reasons,
    score: candidate.score,
    detected: candidate.detected,
    contentBacked: isContentBackedBoundary(candidate),
  }));
}

export function controlPositionFor(segments, candidates) {
  const list = Array.isArray(segments) ? segments : [];
  const ordered = timeOrder(list).filter((entry) => Number.isFinite(entry.stamp));
  const divisor = divisorOf(ordered);
  const taken = (Array.isArray(candidates) ? candidates : []).map((c) => c.position);
  const middle = ordered.length / 2;

  let best = null;
  for (
    let position = CONTROL_DISTANCE;
    position <= ordered.length - CONTROL_DISTANCE;
    position += 1
  ) {
    if (taken.some((at) => Math.abs(at - position) < CONTROL_DISTANCE)) continue;
    const gapSeconds = gapAt(ordered, position, divisor);
    if (!Number.isFinite(gapSeconds)) continue;
    const better =
      best === null ||
      gapSeconds < best.gapSeconds ||
      (gapSeconds === best.gapSeconds &&
        Math.abs(position - middle) < Math.abs(best.position - middle));
    if (better) best = { position, lineIndex: ordered[position].index, gapSeconds };
  }
  return best;
}

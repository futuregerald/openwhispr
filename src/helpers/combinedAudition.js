// @ts-check

export const OWN_TRACKS = "own";

/**
 * @param {Array<{ speaker?: string, sourceNoteId?: unknown }>} segments
 * @param {string} speakerId
 * @returns {number | null}
 */
export function auditionSourceOf(segments, speakerId) {
  /** @type {Map<number, number>} */
  const counts = new Map();
  for (const segment of Array.isArray(segments) ? segments : []) {
    if (!segment || segment.speaker !== speakerId) continue;
    const id = segment.sourceNoteId;
    if (!Number.isInteger(id)) continue;
    counts.set(/** @type {number} */ (id), (counts.get(/** @type {number} */ (id)) || 0) + 1);
  }
  let best = null;
  let bestCount = 0;
  for (const [id, count] of counts) {
    if (count > bestCount) {
      best = id;
      bestCount = count;
    }
  }
  return best;
}

/**
 * @template {{ sourceNoteId?: unknown, sourceTimestamp?: unknown, timestamp?: number }} T
 * @param {T[]} segments
 * @param {number} sourceNoteId
 * @returns {T[]}
 */
export function sourceAuditionSegments(segments, sourceNoteId) {
  return (Array.isArray(segments) ? segments : [])
    .filter((segment) => segment && segment.sourceNoteId === sourceNoteId)
    .map((segment) => ({
      ...segment,
      timestamp:
        typeof segment.sourceTimestamp === "number" ? segment.sourceTimestamp : segment.timestamp,
    }));
}

/**
 * @param {Array<{ speaker?: string, sourceNoteId?: unknown }>} segments
 * @param {string[]} speakerIds
 * @returns {Map<string, string>}
 */
export function auditionTrackKeys(segments, speakerIds) {
  const keys = new Map();
  for (const speakerId of speakerIds) {
    const source = auditionSourceOf(segments, speakerId);
    keys.set(speakerId, source == null ? OWN_TRACKS : String(source));
  }
  return keys;
}

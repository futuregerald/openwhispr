// @ts-check

/**
 * @param {Array<{ sourceNoteId?: unknown, timestamp?: unknown }>} segments
 * @param {Array<{ id: number, title?: string | null, ordinal?: number | null }>} sources
 * @param {number | null} [originMs]
 * @returns {Array<{ index: number, sourceNoteId: number, k: number, title: string, startedAtMs: number | null }>}
 */
export function dividersFor(segments, sources, originMs = null) {
  if (!Array.isArray(segments) || !Array.isArray(sources) || sources.length === 0) return [];
  const byId = new Map(sources.map((source) => [source.id, source]));
  const firstSeen = new Map();
  const dividers = [];
  let previous;
  segments.forEach((segment, index) => {
    const raw = segment && segment.sourceNoteId;
    if (!Number.isInteger(raw)) {
      previous = undefined;
      return;
    }
    const id = /** @type {number} */ (raw);
    if (!firstSeen.has(id)) firstSeen.set(id, firstSeen.size + 1);
    if (id === previous) return;
    previous = id;
    const source = byId.get(id);
    const stamp = segment.timestamp;
    dividers.push({
      index,
      sourceNoteId: id,
      k: Number.isInteger(source?.ordinal)
        ? /** @type {number} */ (source?.ordinal)
        : firstSeen.get(id),
      title: source?.title ?? "",
      startedAtMs:
        Number.isFinite(originMs) && typeof stamp === "number" && Number.isFinite(stamp)
          ? /** @type {number} */ (originMs) + Math.round(stamp * 1000)
          : null,
    });
  });
  return dividers;
}

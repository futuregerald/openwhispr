const CLOCK = String.raw`(?:\d{1,2}:)?\d{1,3}:[0-5]\d`;
const TIMESTAMP_RUN = new RegExp(String.raw`\[${CLOCK}(?:,\s*${CLOCK})*\](?!\()`, "g");

export function findTimestampRanges(text) {
  if (typeof text !== "string" || !text) return [];
  const ranges = [];
  for (const match of text.matchAll(TIMESTAMP_RUN)) {
    ranges.push({ from: match.index, to: match.index + match[0].length });
  }
  return ranges;
}

const PLACEHOLDER_ID = /^speaker_\d+$/i;
const PLACEHOLDER_LABEL = /^Speaker \d+$/;

function sameLabel(a, b) {
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

function classifyGivenName(name, speakerId, youLabel) {
  const trimmed = String(name ?? "").trim();
  if (!trimmed) return null;
  if (youLabel && sameLabel(trimmed, youLabel)) return { label: trimmed, kind: "you" };
  if (PLACEHOLDER_ID.test(trimmed) || (speakerId && trimmed === speakerId)) return null;
  if (PLACEHOLDER_LABEL.test(trimmed)) return { label: trimmed, kind: "placeholder" };
  return { label: trimmed, kind: "name" };
}

function resolveSpeakerLabel(seg, mappings, youLabel, othersLabel = "Others") {
  const segment = seg || {};
  const id = segment.speaker;
  const mapped = id && mappings ? mappings[id] : undefined;
  const fromMapping = classifyGivenName(mapped, id, youLabel);
  if (fromMapping) return fromMapping;
  if (!segment.speakerIsPlaceholder) {
    const fromSegment = classifyGivenName(segment.speakerName, id, youLabel);
    if (fromSegment) return fromSegment;
  }
  if (id === "you") return { label: youLabel, kind: "you" };
  if (id) {
    const num = parseInt(String(id).replace("speaker_", ""), 10);
    if (!Number.isNaN(num)) return { label: `Speaker ${num + 1}`, kind: "placeholder" };
  }
  if (segment.source === "mic") return { label: youLabel, kind: "you" };
  if (segment.source === "system") return { label: othersLabel, kind: "others" };
  return { label: "Unknown Speaker", kind: "unknown" };
}

module.exports = { resolveSpeakerLabel, PLACEHOLDER_LABEL };

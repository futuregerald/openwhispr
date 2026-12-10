import { MARKER_REDACTION } from "./userContextBlock.js";

const TRANSCRIPT_TAG = /<\/?\s*transcript\s*>/gi;

export function wrapCleanupTranscript(text) {
  const safe = String(text ?? "").replace(TRANSCRIPT_TAG, MARKER_REDACTION);
  return `<transcript>\n${safe}\n</transcript>\n\nOutput only the cleaned transcript.`;
}

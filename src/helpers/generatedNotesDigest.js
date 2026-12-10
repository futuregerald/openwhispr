const crypto = require("crypto");

function digestGeneratedNotes(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function withEnhancedDigest(note) {
  if (!note || typeof note !== "object" || !("enhanced_content" in note)) return note;
  return { ...note, enhanced_digest: digestGeneratedNotes(note.enhanced_content ?? "") };
}

module.exports = { digestGeneratedNotes, withEnhancedDigest };

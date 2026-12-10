const fingerprintOf = (text) => {
  if (typeof text !== "string" || text === "") return "0";
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${text.length}x${(hash >>> 0).toString(36)}`;
};

const fingerprints = new WeakMap();

const fingerprintOfNote = (note) => {
  const known = fingerprints.get(note);
  if (known && known.text === note.transcript) return known.value;
  const value = fingerprintOf(note.transcript);
  fingerprints.set(note, { text: note.transcript, value });
  return value;
};

export function meetingStateKeyOf(notes) {
  return notes
    .filter((note) => note.note_type === "meeting")
    .map(
      (note) =>
        `${note.id}:${note.call_split_dismissed ? 1 : 0}:${note.enhanced_content ? 1 : 0}:${fingerprintOfNote(note)}`
    )
    .join(",");
}

export function meetingIdsOfKey(key) {
  return key ? key.split(",").map((entry) => Number(entry.split(":")[0])) : [];
}

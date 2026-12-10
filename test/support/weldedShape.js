const FILLER = [
  "the migration runs nightly",
  "and we watch the queue depth",
  "the backfill finished at four",
  "we capped the retries at three",
  "the index is still building",
  "staging looks identical now",
];

const lineOf = (entry, counter) => {
  const [timestamp, speaker, cue, name] = entry;
  const text = cue ? cue[1] : FILLER[counter % FILLER.length];
  const line = {
    id: `seg-${counter}`,
    source: speaker === "you" ? "mic" : "system",
    speaker,
    text,
    timestamp,
  };
  if (name) line.speakerName = name;
  return line;
};

const middleOf = (session, headEntries, tailEntries) => {
  const need = session.count - headEntries.length - tailEntries.length;
  if (need <= 0) return [];
  const from = headEntries.length ? headEntries[headEntries.length - 1][0] : session.start;
  const to = tailEntries.length ? tailEntries[0][0] : session.end;
  const speakers = session.speakers && session.speakers.length ? session.speakers : ["speaker_0"];
  const out = [];
  for (let i = 0; i < need; i += 1) {
    const at = from + ((to - from) * (i + 1)) / (need + 1);
    out.push([Number(at.toFixed(3)), speakers[i % speakers.length], null, null]);
  }
  return out;
};

const entriesOf = (session) => {
  if (session.lines) return session.lines;
  const seen = new Set();
  const head = session.head.filter(
    (e) => !seen.has(JSON.stringify(e)) && seen.add(JSON.stringify(e))
  );
  const tail = session.tail.filter(
    (e) => !seen.has(JSON.stringify(e)) && seen.add(JSON.stringify(e))
  );
  return [...head, ...middleOf(session, head, tail), ...tail];
};

const segmentsFromShape = (shape, { stripNames = false, epochOriginMs = null } = {}) => {
  const segments = [];
  for (const session of shape.sessions) {
    for (const entry of entriesOf(session)) {
      const line = lineOf(entry, segments.length);
      if (stripNames) delete line.speakerName;
      if (epochOriginMs != null) line.timestamp = epochOriginMs + line.timestamp * 1000;
      segments.push(line);
    }
  }
  return segments;
};

module.exports = { segmentsFromShape, FILLER };

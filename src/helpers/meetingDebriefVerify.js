const { formatDebriefTimestamp } = require("./meetingDebriefPrompts");

const QUOTED = /[«"“]([^"“”\n]+(?:\n[^"“”\n]+){0,4})[»"”]/g;
const ELLIPSIS = /\s*(?:\.\.\.|…)\s*/;

// Anchored to the start of a line, because renderDebriefTranscript only ever
// emits a stamp there. Unanchored, an [mm:ss] a speaker happened to say out loud
// lands inside a turn's words and whitelists a citation pointing at a moment no
// turn starts at -- and transcript text is untrusted input.
const TRANSCRIPT_STAMP = /^\[(\d{2,}:[0-5]\d)\] /gm;
const TRANSCRIPT_TURN = /^\[(\d{2,}:[0-5]\d)\] (?:([^:\n]+): )?(.*)$/gm;

const CLOCK = "\\d+:[0-5]\\d(?::[0-5]\\d)?";
const COMMA_RUN = new RegExp(`\\[\\s*(${CLOCK}(?:\\s*,\\s*${CLOCK})+)\\s*\\](?!\\()`, "g");
const INNER_RANGE = new RegExp(`\\[\\s*(${CLOCK})\\s*-\\s*(${CLOCK})\\s*\\](?!\\()`, "g");
const SPLIT_RANGE = new RegExp(
  `([^\\S\\n]*)\\[\\s*(${CLOCK})\\s*\\](?!\\()[^\\S\\n]*-[^\\S\\n]*\\[\\s*(${CLOCK})\\s*\\](?!\\()`,
  "g"
);
const SPEECH_VERBS =
  "(?:said|stated|mentioned|noted|warned|asked|added|explained|argued|suggested|claimed|admitted|replied)";
const ATTRIBUTION_WINDOW = 40;
const STAMP = /\[\s*(\d+):([0-5]\d)(?::([0-5]\d))?\s*\](?!\()/g;
const STAMP_SRC = "\\[\\s*\\d+:[0-5]\\d(?::[0-5]\\d)?\\s*\\](?!\\()";
const DIRECT_CITATIONS = new RegExp(
  `^[.,)]?(?:[^\\S\\n]*(?:(?:at|around|near|from|by)[^\\S\\n]+|[—–][^\\S\\n]*)?${STAMP_SRC})+`
);
// The introducing connector is consumed along with the citation, so removing one
// mid-sentence leaves "Dana said that it slipped" rather than the broken "Dana
// said at that it slipped". The (?!\() keeps a markdown link whose label happens
// to read like a time intact.
const CITED =
  /([^\S\n]*)((?:\b(?:at|around|near|from|by)\b[^\S\n]+|[—–][^\S\n]*)?)\[\s*(\d+):([0-5]\d)(?::([0-5]\d))?\s*\](?!\()/g;

const BARE_LIST_LINE = /^[^\S\n]*(?:[-*+]|\d+[.)])(?:[^\S\n]*\[[ xX]\])?[^\S\n]*$\n?/gm;

// Below this, a quoted span is far likelier to be a scare quote, a title or a
// term of art than a claim of verbatim speech -- and a span this short matches
// the transcript by coincidence often enough that checking it buys little.
const MIN_QUOTED_WORDS = 4;

const normalise = (value) =>
  String(value)
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[.,;:!?—–-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

const wordCount = (value) => normalise(value).split(" ").filter(Boolean).length;

const stampSeconds = (a, b, c) =>
  c === undefined ? Number(a) * 60 + Number(b) : Number(a) * 3600 + Number(b) * 60 + Number(c);

function transcriptStamps(transcript) {
  const stamps = new Set();
  for (const [, stamp] of String(transcript ?? "").matchAll(TRANSCRIPT_STAMP)) stamps.add(stamp);
  return stamps;
}

function turnIndex(transcript) {
  return [...String(transcript ?? "").matchAll(TRANSCRIPT_TURN)].map(([, stamp, label, said]) => ({
    stamp,
    label: label ? label.trim() : null,
    norm: normalise(said),
  }));
}

const clockStamp = (clock) => {
  const [, a, b, c] = /^(\d+):([0-5]\d)(?::([0-5]\d))?$/.exec(clock);
  return formatDebriefTimestamp(stampSeconds(a, b, c));
};

const splitCommaRuns = (text, stamps) =>
  text.replace(COMMA_RUN, (whole, run) => {
    const clocks = run.split(",").map((clock) => clock.trim());
    if (!clocks.every((clock) => stamps.has(clockStamp(clock)))) return whole;
    return clocks.map((clock) => `[${clock}]`).join(" ");
  });

function normaliseRanges(text, stamps) {
  let normalised = 0;
  let invalid = 0;
  const valid = (clock) => stamps.has(clockStamp(clock));
  const inner = text.replace(INNER_RANGE, (whole, a, b) => {
    if (!valid(a)) invalid += 1;
    if (!valid(a) || !valid(b)) return whole;
    normalised += 1;
    return `[${a}]`;
  });
  const out = inner.replace(SPLIT_RANGE, (whole, before, a, b) => {
    if (valid(a)) {
      normalised += 1;
      return `${before}[${a}]`;
    }
    if (valid(b)) {
      invalid += 1;
      return `${before}[${b}]`;
    }
    invalid += 2;
    return "";
  });
  return { text: out, normalised, invalid };
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function countMisattributedQuotes(text, turns) {
  const labels = [...new Set(turns.map((turn) => turn.label).filter(Boolean))].sort(
    (a, b) => b.length - a.length
  );
  if (labels.length === 0) return 0;
  const lead = new RegExp(
    `(?<![\\p{L}\\p{N}_])(${labels.map(escapeRegExp).join("|")}) ${SPEECH_VERBS}\\b[^\\n"“”«»]{0,${ATTRIBUTION_WINDOW}}$`,
    "u"
  );
  let count = 0;
  for (const span of quoteSpans(text)) {
    const lineStart = text.lastIndexOf("\n", span.start) + 1;
    const named = lead.exec(text.slice(lineStart, span.start))?.[1];
    if (!named) continue;
    const target = uniqueTurn(turns, span.part);
    if (target?.label && target.label !== named) count += 1;
  }
  return count;
}

const firstQuotedPart = (inner) =>
  String(inner).replace(CITED, " ").split(ELLIPSIS).map(normalise).filter(Boolean)[0] ?? "";

function quoteSpans(text) {
  return [...text.matchAll(QUOTED)]
    .filter(([, inner]) => wordCount(inner) >= MIN_QUOTED_WORDS)
    .map((match) => ({
      start: match.index,
      end: match.index + match[0].length,
      part: firstQuotedPart(match[1]),
    }))
    .filter((span) => span.part);
}

function uniqueTurn(turns, part) {
  const hits = [];
  turns.forEach((turn, i) => {
    if (turn.norm.includes(part)) hits.push(i);
  });
  if (hits.length === 0) return null;
  const { label } = turns[hits[0]];
  const oneRun = hits.every(
    (at, k) => turns[at].label === label && (k === 0 || at === hits[k - 1] + 1)
  );
  return oneRun ? turns[hits[0]] : null;
}

const applyEdits = (text, edits) =>
  edits
    .sort((a, b) => b.from - a.from)
    .reduce((out, edit) => out.slice(0, edit.from) + edit.to + out.slice(edit.end), text);

function reanchorCitations(text, turns) {
  const edits = [];
  for (const span of quoteSpans(text)) {
    const scope = DIRECT_CITATIONS.exec(text.slice(span.end))?.[0] ?? "";
    const scoped = [...scope.matchAll(STAMP)].map((m) => ({
      at: span.end + m.index,
      length: m[0].length,
      stamp: formatDebriefTimestamp(stampSeconds(m[1], m[2], m[3])),
    }));
    if (scoped.length === 0) continue;
    const scopedStamps = new Set(scoped.map((s) => s.stamp));
    const holdsQuote = turns.some((t) => scopedStamps.has(t.stamp) && t.norm.includes(span.part));
    if (holdsQuote) continue;
    const target = uniqueTurn(turns, span.part);
    if (!target) continue;
    edits.push({
      from: scoped[0].at,
      end: scoped[0].at + scoped[0].length,
      to: `[${target.stamp}]`,
    });
  }
  return { text: applyEdits(text, edits), count: edits.length };
}

function verifyDebriefSection(body, transcript, userContext = "", options = {}) {
  const source = `${normalise(transcript)} ${normalise(userContext)}`;
  let unverifiedQuotes = 0;

  const stamps = transcriptStamps(transcript);
  const ranged = normaliseRanges(splitCommaRuns(String(body ?? ""), stamps), stamps);
  let text = ranged.text.replace(QUOTED, (whole, inner) => {
    if (wordCount(inner) < MIN_QUOTED_WORDS) return whole;
    const parts = String(inner).replace(CITED, " ").split(ELLIPSIS).map(normalise).filter(Boolean);
    if (parts.length > 0 && parts.every((part) => source.includes(part))) return whole;
    unverifiedQuotes += 1;
    return inner;
  });

  const turns = turnIndex(transcript);
  let reanchoredCitations = 0;
  let misattributedQuotes = 0;
  if (turns.length > 0) {
    if (options.checkAttribution) misattributedQuotes = countMisattributedQuotes(text, turns);
    const reanchored = reanchorCitations(text, turns);
    text = reanchored.text;
    reanchoredCitations = reanchored.count;
  }

  let invalidTimestamps = ranged.invalid;

  const cited = text.replace(CITED, (whole, before, connector, a, b, c) => {
    const stamp = formatDebriefTimestamp(stampSeconds(a, b, c));
    if (stamps.has(stamp)) return `${before}${connector}[${stamp}]`;
    invalidTimestamps += 1;
    return "";
  });

  return {
    text: invalidTimestamps === 0 ? cited : cited.replace(BARE_LIST_LINE, ""),
    unverifiedQuotes,
    invalidTimestamps,
    reanchoredCitations,
    normalisedRanges: ranged.normalised,
    misattributedQuotes,
  };
}

module.exports = { verifyDebriefSection };

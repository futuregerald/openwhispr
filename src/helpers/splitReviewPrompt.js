const {
  createFenceToken,
  fenceBlock,
  redactLabel,
  redactSpokenStamps,
  redactUntrusted,
} = require("./promptFence.js");
const { scoreCallBoundary } = require("./callBoundaryScore.js");
const { timeOrder } = require("./lineCut.js");

const SEAM_WINDOW_LINES = 8;
const SEAM_QUOTE_LINES = 3;
const SEAM_LINE_CHARS = 280;
const SEAM_MAX_TOKENS = 120;
const MIN_QUOTE_WORDS = 3;
const MIN_TITLE_CHARS = 3;
const MAX_TITLE_CHARS = 80;
const EPOCH_MS_FLOOR = 1e9;
const EVIDENCE_GAP_REASONS = ["long-gap", "very-long-gap"];

const SEAM_SYSTEM_PROMPT =
  "You read the end of one stretch of a recording and the start of the next. Decide whether one call or meeting ended and a different one began between them. A new topic inside the same call is not a new call. Follow the answer format exactly.";

const LINE_BREAKS = new RegExp("[\\r\\n\\u2028\\u2029\\u0085]+", "g");

const ANSWER_FORMAT = `Answer with exactly these four lines and nothing else:
VERDICT: yes, no or unsure
BEFORE: words copied exactly from one of the last ${SEAM_QUOTE_LINES} lines of the BEFORE block that show the call ending (at least ${MIN_QUOTE_WORDS} words), or -
AFTER: words copied exactly from one of the first ${SEAM_QUOTE_LINES} lines of the AFTER block that show a new call starting (at least ${MIN_QUOTE_WORDS} words), or -
TITLE: a title of at most 8 words for the call that starts in the AFTER block, or -
Example answer:
VERDICT: no
BEFORE: -
AFTER: -
TITLE: -`;

const plural = (count, unit) => `${count} ${unit}${count === 1 ? "" : "s"}`;

function silenceText(gapSeconds) {
  const whole = Math.max(0, Math.round(Number(gapSeconds) || 0));
  if (whole < 60) return plural(whole, "second");
  if (whole < 3600) {
    const seconds = whole % 60;
    const minutes = plural(Math.floor(whole / 60), "minute");
    return seconds ? `${minutes} ${plural(seconds, "second")}` : minutes;
  }
  const minutes = Math.floor((whole % 3600) / 60);
  const hours = plural(Math.floor(whole / 3600), "hour");
  return minutes ? `${hours} ${plural(minutes, "minute")}` : hours;
}

const stampLabel = (offsetSeconds) => {
  const whole = Math.max(0, Math.floor(Number(offsetSeconds) || 0));
  const minutes = String(Math.floor(whole / 60)).padStart(2, "0");
  const seconds = String(whole % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
};

const oneLine = (text) =>
  String(text ?? "")
    .replace(LINE_BREAKS, " ")
    .replace(/\s+/g, " ")
    .trim();

const clip = (text, limit) => (text.length > limit ? text.slice(0, limit).trimEnd() : text);

function seamWindow(segments, position, labelOf, size = SEAM_WINDOW_LINES) {
  const list = Array.isArray(segments) ? segments : [];
  const ordered = timeOrder(list).filter((entry) => Number.isFinite(entry.stamp));
  const divisor = ordered.filter((entry) => entry.stamp > EPOCH_MS_FLOOR).length >= 2 ? 1000 : 1;
  const zero = ordered.length > 0 ? ordered[0].stamp : 0;
  const lineAt = (entry) => ({
    lineIndex: entry.index,
    offsetSeconds: (entry.stamp - zero) / divisor,
    label: labelOf(list[entry.index]),
    text: typeof list[entry.index].text === "string" ? list[entry.index].text : "",
  });
  return {
    before: ordered.slice(Math.max(0, position - size), position).map(lineAt),
    after: ordered.slice(position, position + size).map(lineAt),
  };
}

const shownText = (text, token) =>
  clip(redactUntrusted(oneLine(redactSpokenStamps(text)), token), SEAM_LINE_CHARS);

const shownLabel = (label, token) => oneLine(redactLabel(label, token)).replace(/:/g, " ").trim();

function buildSeamPrompt({ window, gapSeconds, token = createFenceToken() }) {
  const before = Array.isArray(window?.before) ? window.before : [];
  const after = Array.isArray(window?.after) ? window.after : [];
  const shown = {
    before: before.map((l) => shownText(l.text, token)),
    after: after.map((l) => shownText(l.text, token)),
  };
  const render = (lines, texts) =>
    lines
      .map((l, i) => `[${stampLabel(l.offsetSeconds)}] ${shownLabel(l.label, token)}: ${texts[i]}`)
      .join("\n");

  const prompt = [
    `The recording was silent for ${silenceText(gapSeconds)} between the two blocks.`,
    fenceBlock({
      name: "BEFORE",
      token,
      body: render(before, shown.before),
      note: "The last lines before the break, oldest first.",
    }),
    fenceBlock({
      name: "AFTER",
      token,
      body: render(after, shown.after),
      note: "The first lines after the break, oldest first.",
    }),
    "Did one call or meeting end at the end of the BEFORE block, and a different one begin at the start of the AFTER block?",
    ANSWER_FORMAT,
  ].join("\n\n");

  return { prompt, systemPrompt: SEAM_SYSTEM_PROMPT, token, shown };
}

const KEY_LINE = /^(VERDICT|BEFORE|AFTER|TITLE)\s*:\s*(.*)$/i;
const KEYS = ["VERDICT", "BEFORE", "AFTER", "TITLE"];
const VERDICTS = new Set(["yes", "no", "unsure"]);

const normalise = (text) =>
  String(text ?? "")
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();

const cleanQuote = (text) =>
  normalise(text)
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/[\s.,;:!?]+$/g, "")
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim();

const normaliseCharOf = (char) => char.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"');

const mappedNormal = (text) => {
  let normal = "";
  const origin = [];
  const source = String(text ?? "");
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (/\s/.test(char)) {
      if (normal.endsWith(" ")) continue;
      normal += " ";
      origin.push(index);
      continue;
    }
    for (const piece of normaliseCharOf(char)) {
      normal += piece;
      origin.push(index);
    }
  }
  return { normal, origin, source };
};

const originalSpan = (text, cleaned) => {
  const { normal, origin, source } = mappedNormal(text);
  const at = normal.indexOf(cleaned);
  if (at === -1) return cleaned;
  const end = origin[at + cleaned.length - 1] + 1;
  return source.slice(origin[at], end).replace(/\s+/g, " ");
};

const findQuoted = (quote, lines) => {
  const cleaned = cleanQuote(quote);
  if (cleaned === "" || cleaned === "-") return null;
  if (cleaned.split(" ").length < MIN_QUOTE_WORDS) return null;
  const found = lines.find((text) => normalise(text).includes(cleaned));
  return found === undefined ? null : { quote: originalSpan(found, cleaned), line: found };
};

const unsure = (malformed) => ({
  verdict: "unsure",
  quoteBefore: null,
  quoteAfter: null,
  title: null,
  beforeLine: null,
  afterLine: null,
  malformed,
});

const fieldsOf = (text) => {
  const keyed = String(text ?? "")
    .split("\n")
    .map((row) => row.trim())
    .map((row) => KEY_LINE.exec(row))
    .filter(Boolean)
    .map((match) => ({ key: match[1].toUpperCase(), value: match[2].trim() }));
  if (keyed.length !== KEYS.length) return null;
  if (!keyed.every((field, i) => field.key === KEYS[i])) return null;
  return Object.fromEntries(keyed.map((field) => [field.key, field.value]));
};

const titleOf = (raw, token) => {
  if (typeof raw !== "string" || /[\r\n]/.test(raw)) return null;
  const cleaned = redactLabel(raw.replace(/^["'“”]+|["'“”]+$/g, ""), token);
  if (cleaned === "-" || cleaned.length < MIN_TITLE_CHARS || cleaned.length > MAX_TITLE_CHARS) {
    return null;
  }
  return cleaned;
};

function parseSeamAnswer(text, shown, token) {
  const fields = fieldsOf(text);
  if (!fields) return unsure(true);
  const verdict = fields.VERDICT.toLowerCase();
  if (!VERDICTS.has(verdict)) return unsure(true);
  if (verdict !== "yes") return { ...unsure(false), verdict };

  const lastBefore = (shown?.before ?? []).slice(-SEAM_QUOTE_LINES);
  const firstAfter = (shown?.after ?? []).slice(0, SEAM_QUOTE_LINES);
  const before = findQuoted(fields.BEFORE, lastBefore);
  const after = findQuoted(fields.AFTER, firstAfter);
  if (!before || !after) return unsure(false);

  return {
    verdict: "yes",
    quoteBefore: before.quote,
    quoteAfter: after.quote,
    title: titleOf(fields.TITLE, token),
    beforeLine: before.line,
    afterLine: after.line,
    malformed: false,
  };
}

function evidenceOf(candidate, parsed) {
  const reasons = Array.isArray(candidate?.reasons) ? candidate.reasons : [];
  if (reasons.some((reason) => EVIDENCE_GAP_REASONS.includes(reason))) return true;
  if (!parsed || parsed.verdict !== "yes") return false;
  const farewell = scoreCallBoundary({ before: [{ text: parsed.beforeLine }] }).reasons;
  const opening = scoreCallBoundary({ after: [{ text: parsed.afterLine }] }).reasons;
  return farewell.includes("farewell-cue") || opening.includes("opening-cue");
}

module.exports = {
  SEAM_SYSTEM_PROMPT,
  SEAM_WINDOW_LINES,
  SEAM_QUOTE_LINES,
  SEAM_MAX_TOKENS,
  silenceText,
  seamWindow,
  buildSeamPrompt,
  parseSeamAnswer,
  evidenceOf,
};

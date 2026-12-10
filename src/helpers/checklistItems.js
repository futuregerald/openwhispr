const BOX = "\\\\?\\[ \\\\?\\]";
const ITEM_LINE = new RegExp(`^\\s*[-*+]?\\s*${BOX}\\s*(\\S.*)$`);
const CITATION = /\\?\[(\d+:[0-5]\d(?::[0-5]\d)?)\\?\]/g;
const CORE_BREAK = /\s[—–]\s/;
const BOLD_OWNER = /^\*\*([^*]+?)\*\*\s*:?\s*/;
const DUPLICATE_JACCARD = 0.8;
const SAME_STAMP_JACCARD = 0.5;
const STOPWORDS = new Set(
  "a an and are as at be by for from i in is it its me my of on or our so that the their them then this to up we with you your".split(
    " "
  )
);
const DISTINGUISHING_WORD = new RegExp(
  [
    "^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?",
    "sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|mon(?:day)?|tue(?:s(?:day)?)?",
    "wed(?:nesday)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|q[1-4]|h[12]",
    "quarter|week|month|year|today|tomorrow|yesterday|tonight|eod|eow|eom|eoy)$",
  ].join("|"),
  "u"
);

const wordsOf = (text) =>
  String(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

const tokenise = (text) => new Set(wordsOf(text).map((word) => word.toLowerCase()));

function protectedTokens(text) {
  const protectedSet = new Set();
  for (const word of wordsOf(text)) {
    const lower = word.toLowerCase();
    if (/\p{N}/u.test(word) || /^\p{Lu}/u.test(word) || DISTINGUISHING_WORD.test(lower)) {
      protectedSet.add(lower);
    }
  }
  return protectedSet;
}

function jaccard(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / (a.size + b.size - shared);
}

function parseChecklistItem(line) {
  const match = ITEM_LINE.exec(String(line ?? ""));
  if (!match) return null;
  let rest = match[1];
  let owner = null;
  const bold = BOLD_OWNER.exec(rest);
  if (bold) {
    owner = bold[1].replace(/:\s*$/, "").trim().toLowerCase() || null;
    rest = rest.slice(bold[0].length);
  }
  const body = rest.replace(CITATION, " ");
  const core = rest.split(CORE_BREAK)[0].replace(CITATION, " ");
  const stamps = new Set([...rest.matchAll(CITATION)].map((m) => m[1]));
  return {
    owner,
    stamps,
    tokens: tokenise(body),
    marked: protectedTokens(body),
    norm: wordsOf(body).join(" ").toLowerCase(),
    coreTokens: tokenise(core),
    coreMarked: protectedTokens(core),
  };
}

function isExactDuplicate(a, b) {
  if (a.owner && b.owner && a.owner !== b.owner) return false;
  return a.norm !== "" && a.norm === b.norm;
}

function isDuplicateItem(a, b) {
  if (a.owner && b.owner && a.owner !== b.owner) return false;
  if (jaccard(a.tokens, b.tokens) < DUPLICATE_JACCARD) return false;
  for (const token of a.tokens) {
    if (!b.tokens.has(token) && a.marked.has(token)) return false;
  }
  for (const token of b.tokens) {
    if (!a.tokens.has(token) && b.marked.has(token)) return false;
  }
  return true;
}

function sharesCoreWords(a, b) {
  const left = new Set([...a.coreTokens].filter((token) => !STOPWORDS.has(token)));
  const right = new Set([...b.coreTokens].filter((token) => !STOPWORDS.has(token)));
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  return shared >= 2 || jaccard(left, right) >= SAME_STAMP_JACCARD;
}

function isCrossSectionDuplicate(a, b) {
  if (a.owner && b.owner) {
    if (a.owner !== b.owner) return false;
    for (const stamp of a.stamps) {
      if (b.stamps.has(stamp) && sharesCoreWords(a, b)) return true;
    }
  }
  if (jaccard(a.coreTokens, b.coreTokens) < DUPLICATE_JACCARD) return false;
  for (const token of a.coreTokens) {
    if (!b.coreTokens.has(token) && a.coreMarked.has(token)) return false;
  }
  for (const token of b.coreTokens) {
    if (!a.coreTokens.has(token) && b.coreMarked.has(token)) return false;
  }
  return true;
}

const indentOf = (line) => /^\s*/.exec(line)[0].replace(/\t/g, "    ").length;

function itemBlockEnd(lines, index) {
  const indent = indentOf(lines[index]);
  let end = index + 1;
  let cursor = end;
  while (cursor < lines.length) {
    if (lines[cursor].trim() === "") {
      cursor += 1;
      continue;
    }
    if (indentOf(lines[cursor]) <= indent) break;
    end = cursor + 1;
    cursor = end;
  }
  return end;
}

const TRAILING_LABEL = /\s\*\*[^*\n]+:\*\*|\s\*\*[^*\n]+\*\*:/;

function splitRunOn(rest) {
  const segments = rest.split(new RegExp(BOX, "g")).slice(1);
  const items = segments.map((segment) => segment.trim()).filter(Boolean);
  if (items.length === 0) return { items, trailing: "" };
  const last = items[items.length - 1];
  const owner = BOLD_OWNER.exec(last);
  const from = owner ? owner[0].length : 0;
  const cut = TRAILING_LABEL.exec(last.slice(from));
  if (!cut) return { items, trailing: "" };
  const at = from + cut.index;
  items[items.length - 1] = last.slice(0, at).trim();
  return { items, trailing: last.slice(at).trim() };
}

module.exports = {
  BOX,
  ITEM_LINE,
  parseChecklistItem,
  isDuplicateItem,
  isCrossSectionDuplicate,
  isExactDuplicate,
  itemBlockEnd,
  splitRunOn,
  jaccard,
};

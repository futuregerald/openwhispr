const {
  ITEM_LINE,
  BOX,
  parseChecklistItem,
  isDuplicateItem,
  isCrossSectionDuplicate,
  isExactDuplicate,
  itemBlockEnd,
  splitRunOn,
} = require("./checklistItems");
const { INSTRUCTION_LEAK_LABELS } = require("./meetingDebriefPrompts");

const ACTION_HEADER =
  /^\s*(?:#{1,6}\s*)?(?:\*\*|__)?(?:action items|next steps)(?:\*\*|__)?\s*:?\s*(?:\*\*|__)?[ \t]*(.*)$/i;
const COMMITMENTS_HEADER =
  /^\s*(?:(?:[-*+]|\d+[.)])\s+)?(?:#{1,6}\s*)?(?:\*\*|__)?commitments?(?:\s+made)?\s*:?\s*(?:\*\*|__)?\s*:?\s*$/i;
const BOX_START = new RegExp(`^[-*+]?\\s*${BOX}`);
const FENCE = /^\s*(```|~~~)/;
const COMMITMENTS_SECTION = "commitments";
const ACTION_LIST_SECTIONS = new Set(["topics", "tldr", "gaps"]);
const BULLET_PREFIX = /^\s*(?:[-*+]|\d+[.)])\s+/;
const SENTENCE_BREAK = /(?<=[.!?]["”')\]]?)\s+(?=[A-Z0-9"“*(])/;
const FILLER_HEAD =
  /^(?:\*\*)?(?:You should note that )?There (?:were|was) no (?:questions|outcomes)\b/i;
const FILLER_TAIL =
  /\b(?:announced|never asked|(?:in|from) the analysis notes|not already stated)\b/i;
const ANALYSIS_NOTES_MENTION = /\b(?:in|from) the analysis notes\b/i;
const STAMP_PRESENT = /\\?\[\d+:[0-5]\d(?::[0-5]\d)?\\?\]/;

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const EXTRA_LEAK_LABELS = [
  "CANDID",
  "UNASKED ITEM",
  "UNASKED ITEMS",
  "MISSING OUTCOME",
  "MISSING OUTCOMES",
  "UNASKED TOPIC",
  "UNASKED TOPICS",
];

const labelKey = (label) => label.replace(/\s+/g, " ").toLowerCase();

const joinNames = (labels) =>
  [...labels]
    .sort((a, b) => b.length - a.length)
    .map((label) => escapeRegExp(label).replace(/ /g, "\\s+"))
    .join("|");

const BOLDED_IN_TEMPLATE = /(\*{2,3})([^*\n]+?)\s*:?\1/g;

function templateBoldLabels(templateText) {
  const bolded = new Set();
  for (const [, , inner] of String(templateText ?? "").matchAll(BOLDED_IN_TEMPLATE)) {
    bolded.add(labelKey(inner.trim()));
  }
  return bolded;
}

function buildLeakStrippers(templateText) {
  const bolded = templateBoldLabels(templateText);
  const allowed = (labels) => labels.filter((label) => !bolded.has(labelKey(label)));
  const names = joinNames(allowed([...INSTRUCTION_LEAK_LABELS]));
  const leadingNames = joinNames(allowed([...INSTRUCTION_LEAK_LABELS, ...EXTRA_LEAK_LABELS]));
  if (!names || !leadingNames) return { leading: null, forms: [] };
  return {
    leading: new RegExp(
      `^(\\s*(?:(?:[-*+]|\\d+[.)])[ \\t]+)?)(\\*{2,3})(?:${leadingNames})\\s*:?\\2:?[ \\t]*(?=\\S)`,
      "i"
    ),
    forms: [
      new RegExp(`(\\*{2,3})(?:${names}):?\\1:?[ \\t]*(?=\\S)`, "g"),
      new RegExp(`(?<![A-Za-z])(?:${names}):[ \\t]+(?=\\S)`, "g"),
      new RegExp(`[ \\t]*\\((?:${names})\\)`, "g"),
      new RegExp(`(?<![A-Za-z])Per (?:${names}),?[ \\t]+(?=\\S)`, "g"),
    ],
  };
}

const DEFAULT_LEAK_STRIPPERS = buildLeakStrippers("");

const isBlank = (line) => line.trim() === "";
const isItemLine = (line) => ITEM_LINE.test(line);

function actionListBlocks(lines, from) {
  const blocks = [];
  let cursor = from;
  while (cursor < lines.length) {
    while (cursor < lines.length && isBlank(lines[cursor])) cursor += 1;
    if (cursor >= lines.length || !isItemLine(lines[cursor])) break;
    const end = itemBlockEnd(lines, cursor);
    blocks.push({ start: cursor, end });
    cursor = end;
  }
  return blocks;
}

const checklistItemsOf = (body) =>
  String(body ?? "")
    .split("\n")
    .map(parseChecklistItem)
    .filter(Boolean);

const ESCAPED_STAMP = /\\\[(\d+:[0-5]\d(?::[0-5]\d)?)\\\]/g;

const asDashItem = (text) => `- [ ] ${text.replace(ESCAPED_STAMP, "[$1]")}`;

function movedBlock(lines, block) {
  const first = ITEM_LINE.exec(lines[block.start])[1];
  return [asDashItem(first), ...lines.slice(block.start + 1, block.end)].join("\n");
}

function commitmentsListBlocks(lines, from, headerIsBullet) {
  const blocks = [];
  let cursor = from;
  const headerIndent = headerIsBullet ? indentOf(lines[from - 1]) : -1;
  let childIndent = null;
  while (cursor < lines.length) {
    const line = lines[cursor];
    if (isBlank(line)) break;
    if (!BULLET_PREFIX.test(line) || indentOf(line) <= headerIndent) break;
    if (childIndent === null) childIndent = indentOf(line);
    if (indentOf(line) !== childIndent) break;
    const end = itemBlockEnd(lines, cursor);
    blocks.push({ start: cursor, end });
    cursor = end;
  }
  return blocks;
}

const commitmentItemOf = (line) =>
  parseChecklistItem(`- [ ] ${line.replace(BULLET_PREFIX, "").replace(BOX_START, "").trim()}`);

function stripCommitmentsList(lines, headerIndex, known) {
  const headerIsBullet = BULLET_PREFIX.test(lines[headerIndex]);
  const blocks = commitmentsListBlocks(lines, headerIndex + 1, headerIsBullet);
  if (blocks.length === 0) return null;
  const keptItems = [];
  const kept = [];
  let removed = 0;
  for (const block of blocks) {
    const item = commitmentItemOf(lines[block.start]);
    const childless = block.end === block.start + 1;
    const heldByPass = item && known.some((row) => isCrossSectionDuplicate(row, item));
    const repeat =
      item && childless && keptItems.some((earlier) => isExactDuplicate(earlier, item));
    if (heldByPass || repeat) {
      removed += 1;
      continue;
    }
    if (item) keptItems.push(item);
    kept.push(...lines.slice(block.start, block.end));
  }
  if (removed === 0) return null;
  return { end: blocks[blocks.length - 1].end, kept, removed };
}

function stripActionList(
  body,
  commitmentsBody = "",
  { keepUnique = false, commitmentLists = false } = {}
) {
  const source = String(body ?? "");
  const lines = source.split("\n");
  const known = checklistItemsOf(commitmentsBody);
  const out = [];
  const moved = [];
  let fence = null;
  let removed = 0;
  let touched = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1];
      else if (fence === fenceMatch[1]) fence = null;
    }
    if (keepUnique && commitmentLists && !fence && !fenceMatch && COMMITMENTS_HEADER.test(line)) {
      const listed = stripCommitmentsList(lines, i, known);
      if (listed) {
        removed += listed.removed;
        touched = true;
        if (listed.kept.length > 0) {
          out.push(line, ...listed.kept);
        } else if (
          out.length > 0 &&
          isBlank(out[out.length - 1]) &&
          (listed.end >= lines.length || isBlank(lines[listed.end]))
        ) {
          out.pop();
        }
        i = listed.end - 1;
        continue;
      }
    }
    const header = fence || fenceMatch ? null : ACTION_HEADER.exec(line);
    const rest = header ? header[1].trim() : null;
    if (rest === null || (rest !== "" && !BOX_START.test(rest))) {
      out.push(line);
      continue;
    }
    const blocks = actionListBlocks(lines, i + 1);
    if (rest === "" && blocks.length === 0) {
      out.push(line);
      continue;
    }
    const end = blocks.length > 0 ? blocks[blocks.length - 1].end : i + 1;
    const runOn = rest === "" ? { items: [], trailing: "" } : splitRunOn(rest);
    const candidates = [
      ...runOn.items.map((text) => ({ text: asDashItem(text) })),
      ...blocks.map((block) => ({ text: movedBlock(lines, block) })),
    ];
    const sameItem = keepUnique ? isCrossSectionDuplicate : isDuplicateItem;
    const duplicate = candidates.map((candidate) => {
      const item = parseChecklistItem(candidate.text.split("\n")[0]);
      return known.some((earlier) => sameItem(earlier, item));
    });
    if (keepUnique) {
      const dropped = duplicate.filter(Boolean).length;
      if (dropped === 0) {
        out.push(line);
        continue;
      }
      removed += dropped;
      touched = true;
      const keptRunOn = candidates
        .slice(0, runOn.items.length)
        .filter((_, k) => !duplicate[k])
        .map((candidate) => candidate.text);
      const keptBlocks = blocks
        .filter((_, k) => !duplicate[runOn.items.length + k])
        .flatMap((block) => lines.slice(block.start, block.end));
      const kept = [...keptRunOn, ...keptBlocks];
      if (kept.length === 0) {
        if (runOn.trailing) out.push(runOn.trailing);
        else if (
          out.length > 0 &&
          isBlank(out[out.length - 1]) &&
          (end >= lines.length || isBlank(lines[end]))
        ) {
          out.pop();
        }
      } else {
        out.push(line.slice(0, line.length - header[1].length).trimEnd(), ...kept);
        if (runOn.trailing) out.push(runOn.trailing);
      }
      i = end - 1;
      continue;
    }
    duplicate.forEach((isDuplicate, k) => {
      if (isDuplicate) removed += 1;
      else moved.push(candidates[k].text);
    });
    touched = true;
    if (runOn.trailing) out.push(runOn.trailing);
    else if (
      out.length > 0 &&
      isBlank(out[out.length - 1]) &&
      (end >= lines.length || isBlank(lines[end]))
    ) {
      out.pop();
    }
    i = end - 1;
  }

  if (!touched) return { text: source, removed: 0, moved: [] };
  while (out.length > 0 && isBlank(out[0])) out.shift();
  return { text: out.join("\n"), removed, moved };
}

function hasChecklistItem(body) {
  return String(body ?? "")
    .split("\n")
    .some(isItemLine);
}

function dedupeChecklist(body) {
  const lines = String(body ?? "").split("\n");
  const kept = [];
  const out = [];
  let removed = 0;
  for (let i = 0; i < lines.length; i++) {
    const item = parseChecklistItem(lines[i]);
    if (!item) {
      out.push(lines[i]);
      continue;
    }
    const childless = itemBlockEnd(lines, i) === i + 1;
    if (childless && kept.some((earlier) => isDuplicateItem(earlier, item))) {
      removed += 1;
      continue;
    }
    kept.push(item);
    out.push(lines[i]);
  }
  return { text: removed === 0 ? String(body ?? "") : out.join("\n"), removed };
}

const isFillerSentence = (plain) => {
  if (STAMP_PRESENT.test(plain)) return false;
  return (FILLER_HEAD.test(plain) && FILLER_TAIL.test(plain)) || ANALYSIS_NOTES_MENTION.test(plain);
};

const stripLeakLabels = (line, strippers) =>
  strippers.forms.reduce(
    (text, form) => text.replace(form, ""),
    strippers.leading ? line.replace(strippers.leading, "$1") : line
  );

const EMPTY_LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])(?:\s*\[[ xX]\])?\s*$/;
const indentOf = (line) => line.length - line.trimStart().length;

function headsChildren(lines, index) {
  const indent = indentOf(lines[index]);
  for (let next = index + 1; next < lines.length; next++) {
    if (isBlank(lines[next])) continue;
    return indentOf(lines[next]) > indent;
  }
  return false;
}

function dropForbiddenSentences(body, { templateText = "" } = {}) {
  const strippers = templateText ? buildLeakStrippers(templateText) : DEFAULT_LEAK_STRIPPERS;
  const out = [];
  let droppedSentences = 0;
  let strippedLabels = 0;
  const lines = String(body ?? "").split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const prefix = BULLET_PREFIX.exec(line)?.[0] ?? "";
    const sentences = line.slice(prefix.length).split(SENTENCE_BREAK);
    const kept = sentences.filter((sentence) => !isFillerSentence(sentence.trim()));
    droppedSentences += sentences.length - kept.length;
    if (kept.length === 0) continue;
    const rebuilt = kept.length === sentences.length ? line : prefix + kept.join(" ");
    let cleaned = stripLeakLabels(rebuilt, strippers);
    if (cleaned !== rebuilt && EMPTY_LIST_ITEM.test(cleaned)) {
      if (!headsChildren(lines, index)) {
        strippedLabels += 1;
        continue;
      }
      cleaned = rebuilt;
    }
    if (cleaned !== rebuilt) strippedLabels += 1;
    out.push(cleaned);
  }
  const untouched = droppedSentences === 0 && strippedLabels === 0;
  return {
    text: untouched ? String(body ?? "") : out.join("\n"),
    droppedSentences,
    strippedLabels,
  };
}

const normaliseLine = (line) => line.replace(/\s+/g, " ").trim();

function listItemBlockEnd(lines, start) {
  const indent = indentOf(lines[start]);
  let end = start + 1;
  let cursor = start + 1;
  while (cursor < lines.length) {
    if (isBlank(lines[cursor])) {
      cursor += 1;
      continue;
    }
    if (indentOf(lines[cursor]) <= indent) break;
    cursor += 1;
    end = cursor;
  }
  return end;
}

const DONE_BOX_START = /^[-*+]?\s*\\?\[[xX]\\?\]/;

function dropDuplicateListItems(body) {
  const source = String(body ?? "");
  const lines = source.split("\n");
  let seen = new Set();
  const out = [];
  let removed = 0;
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const fenceMatch = FENCE.exec(lines[i]);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1];
      else if (fence === fenceMatch[1]) fence = null;
    }
    if (fence || fenceMatch) {
      out.push(lines[i]);
      continue;
    }
    if (!BULLET_PREFIX.test(lines[i])) {
      if (!isBlank(lines[i])) seen = new Set();
      out.push(lines[i]);
      continue;
    }
    if (EMPTY_LIST_ITEM.test(lines[i])) {
      out.push(lines[i]);
      continue;
    }
    const end = listItemBlockEnd(lines, i);
    const block = lines.slice(i, end);
    const trimmed = lines[i].trimStart();
    if (BOX_START.test(trimmed) || DONE_BOX_START.test(trimmed)) {
      out.push(...block);
      i = end - 1;
      continue;
    }
    const key = `${indentOf(lines[i])}|${block.map(normaliseLine).join("\n")}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(...block);
      i = end - 1;
      continue;
    }
    removed += 1;
    i = end - 1;
    if (isBlank(out[out.length - 1] ?? "x") && isBlank(lines[i + 1] ?? "x")) i += 1;
  }
  return { text: removed === 0 ? source : out.join("\n"), removed };
}

const RECORDER_QUOTE_SPAN = '([«"“])([^"“”»\\n]*)([»"”])';
const QUOTE_MARK = /["“”«»]/g;
const WORD_EDGE = "(?<![\\p{L}\\p{N}_])";
const WORD_END = "(?![\\p{L}\\p{N}_])";
const THE = "(?:the[ \\t]+)?";
const LINE_START =
  /^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)?(?:\[[ xX]\][ \t]+)?(?:#{1,6}[ \t]+)?(?:\*\*|__)?$/;
const SENTENCE_START = /[.!?]["”')\]]?[ \t]+$/;
const BOLD_OPEN = /(?:\*\*|__)$/;

const atSentenceStart = (before) =>
  LINE_START.test(before) || SENTENCE_START.test(before.replace(BOLD_OPEN, ""));

const withCase = (word, upper) =>
  word ? (upper ? word[0].toUpperCase() : word[0].toLowerCase()) + word.slice(1) : word;

function restoreRecorderLabel(body, debriefLabel, placeholder) {
  const label = escapeRegExp(String(debriefLabel ?? ""));
  const stand = String(placeholder ?? "").trim();
  const english = stand.toLowerCase() === "you";
  const pronoun = (upper, possessive) =>
    english ? withCase(possessive ? "your" : "you", upper) : withCase(stand, upper);
  let restored = 0;
  let unrestored = 0;
  const pattern = new RegExp(
    [
      RECORDER_QUOTE_SPAN,
      `(\\*\\*${label}\\s*:\\*\\*|\\*\\*${label}\\*\\*\\s*:)`,
      `(${WORD_EDGE}${THE}${label}['’]s${WORD_END})`,
      `(${WORD_EDGE}${THE}${label}${WORD_END})`,
    ].join("|"),
    "giu"
  );
  const quotedLead = new RegExp(`^(${label})(\\s*:)`, "iu");
  const bareLabel = new RegExp(`${WORD_EDGE}${label}${WORD_END}`, "giu");

  const restoreLine = (line) => {
    if ((line.match(QUOTE_MARK) ?? []).length % 2 === 1) {
      unrestored += (line.match(bareLabel) ?? []).length;
      return line;
    }
    return line.replace(pattern, (whole, open, inner, close, owner, possessive, bare, offset) => {
      if (open) {
        if (!quotedLead.test(inner)) return whole;
        restored += 1;
        return (
          open + inner.replace(quotedLead, (_, __, colon) => `${pronoun(true)}${colon}`) + close
        );
      }
      if (owner) {
        restored += 1;
        return `**${english ? "You" : stand}:**`;
      }
      const upper = atSentenceStart(line.slice(0, offset));
      if (possessive) {
        if (!english) {
          unrestored += 1;
          return whole;
        }
        restored += 1;
        return pronoun(upper, true);
      }
      restored += 1;
      return pronoun(upper, false);
    });
  };

  const text = String(body ?? "")
    .split("\n")
    .map(restoreLine)
    .join("\n");
  return { text, restored, unrestored };
}

function consolidateActionItems(sections, { stripDuplicatesOnly = false } = {}) {
  const commitments = sections.find((section) => section.name === COMMITMENTS_SECTION);
  if (!commitments || !hasChecklistItem(commitments.body)) {
    return { sections, removedActionItems: 0, dedupedCommitments: 0 };
  }
  const deduped = dedupeChecklist(commitments.body);
  let removedActionItems = 0;
  const moved = [];
  const cleaned = sections.map((section) => {
    if (section.name === COMMITMENTS_SECTION) return { ...section, body: deduped.text };
    if (!ACTION_LIST_SECTIONS.has(section.name)) return section;
    const stripped = stripActionList(section.body, deduped.text, {
      keepUnique: stripDuplicatesOnly,
      commitmentLists: section.name !== "topics",
    });
    removedActionItems += stripped.removed;
    for (const block of stripped.moved) {
      const item = parseChecklistItem(block.split("\n")[0]);
      const already = moved.some((earlier) => isExactDuplicate(parseChecklistItem(earlier), item));
      if (already) removedActionItems += 1;
      else moved.push(block);
    }
    return { ...section, body: stripped.text };
  });
  const result = cleaned.map((section) =>
    section.name === COMMITMENTS_SECTION && moved.length > 0
      ? { ...section, body: `${section.body.trimEnd()}\n${moved.join("\n")}` }
      : section
  );
  return {
    sections: result.filter((section) => section.body.trim() !== ""),
    removedActionItems,
    dedupedCommitments: deduped.removed,
  };
}

module.exports = {
  stripActionList,
  hasChecklistItem,
  dedupeChecklist,
  dropForbiddenSentences,
  dropDuplicateListItems,
  restoreRecorderLabel,
  consolidateActionItems,
};

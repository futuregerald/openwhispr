const {
  ITEM_LINE,
  BOX,
  parseChecklistItem,
  isDuplicateItem,
  isExactDuplicate,
  itemBlockEnd,
  splitRunOn,
} = require("./checklistItems");
const { INSTRUCTION_LEAK_LABELS } = require("./meetingDebriefPrompts");

const ACTION_HEADER =
  /^\s*(?:#{1,6}\s*)?(?:\*\*|__)?(?:action items|next steps)(?:\*\*|__)?\s*:?\s*(?:\*\*|__)?[ \t]*(.*)$/i;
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
const STAMP_PRESENT = /\\?\[\d{1,3}:[0-5]\d(?::[0-5]\d)?\\?\]/;

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const LEAK_NAMES = [...INSTRUCTION_LEAK_LABELS]
  .sort((a, b) => b.length - a.length)
  .map(escapeRegExp)
  .join("|");

const LEAK_FORMS = [
  new RegExp(`\\*\\*(?:${LEAK_NAMES}):?\\*\\*:?[ \\t]*`, "g"),
  new RegExp(`(?<![A-Za-z])(?:${LEAK_NAMES}):[ \\t]+`, "g"),
  new RegExp(`[ \\t]*\\((?:${LEAK_NAMES})\\)`, "g"),
  new RegExp(`(?<![A-Za-z])Per (?:${LEAK_NAMES}),?[ \\t]+`, "g"),
];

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

const ESCAPED_STAMP = /\\\[(\d{1,3}:[0-5]\d(?::[0-5]\d)?)\\\]/g;

const asDashItem = (text) => `- [ ] ${text.replace(ESCAPED_STAMP, "[$1]")}`;

function movedBlock(lines, block) {
  const first = ITEM_LINE.exec(lines[block.start])[1];
  return [asDashItem(first), ...lines.slice(block.start + 1, block.end)].join("\n");
}

function stripActionList(body, commitmentsBody = "") {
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
    for (const candidate of candidates) {
      const item = parseChecklistItem(candidate.text.split("\n")[0]);
      if (known.some((earlier) => isDuplicateItem(earlier, item))) removed += 1;
      else moved.push(candidate.text);
    }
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

const stripLeakLabels = (line) => LEAK_FORMS.reduce((text, form) => text.replace(form, ""), line);

function dropForbiddenSentences(body) {
  const out = [];
  let removed = 0;
  for (const line of String(body ?? "").split("\n")) {
    const prefix = BULLET_PREFIX.exec(line)?.[0] ?? "";
    const sentences = line.slice(prefix.length).split(SENTENCE_BREAK);
    const kept = sentences.filter((sentence) => !isFillerSentence(sentence.trim()));
    removed += sentences.length - kept.length;
    if (kept.length === 0) continue;
    const rebuilt = kept.length === sentences.length ? line : prefix + kept.join(" ");
    const cleaned = stripLeakLabels(rebuilt);
    if (cleaned !== rebuilt) removed += 1;
    out.push(cleaned);
  }
  return { text: removed === 0 ? String(body ?? "") : out.join("\n"), removed };
}

function consolidateActionItems(sections) {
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
    const stripped = stripActionList(section.body, deduped.text);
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
  consolidateActionItems,
};

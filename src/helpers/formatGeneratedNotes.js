const { NOTES_PROMPT_ECHO_LINES } = require("./notesPrompts");
const {
  ITEM_LINE,
  parseChecklistItem,
  isExactDuplicate,
  itemBlockEnd,
  splitRunOn,
} = require("./checklistItems");

const HEADER = /^(?:\*\*)?(?:action items|next steps)(?:\*\*)?:?(?:\*\*)?[ \t]*(.*)$/i;
const BOX = /\\?\[ \\?\]/;
const BOX_GLOBAL = new RegExp(BOX.source, "g");
const BARE_BOX_LINE = new RegExp(`^\\s*${BOX.source}\\s*\\S`);
const FENCE = /^\s*(```|~~~)/;
const LABEL = "**Action items:**";
const LABEL_ROW = /^\*\*action items:\*\*$/i;

const runOnItems = (rest) => {
  if (!new RegExp(`^${BOX.source}`).test(rest)) return null;
  return splitRunOn(rest);
};

const bareItem = (line) => line.replace(new RegExp(`^\\s*${BOX.source}\\s*`), "").trim();

function normaliseGeneratedNotes(text) {
  if (typeof text !== "string" || !text) return text;

  const lines = text.split("\n");
  const out = [];
  let fence = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1];
      else if (fence === fenceMatch[1]) fence = null;
      out.push(line);
      continue;
    }
    const header = fence ? null : HEADER.exec(line);
    if (!header) {
      out.push(line);
      continue;
    }

    const rest = header[1].trim();
    const runOn = rest ? runOnItems(rest) : { items: [], trailing: "" };
    if (runOn === null) {
      out.push(line);
      continue;
    }
    const { items, trailing } = runOn;
    let next = i + 1;
    while (next < lines.length && BARE_BOX_LINE.test(lines[next])) {
      items.push(bareItem(lines[next]));
      next++;
    }
    if (items.length < 2) {
      out.push(line);
      continue;
    }
    if (out.length > 0 && out[out.length - 1].trim()) out.push("");
    out.push(LABEL, ...items.map((item) => `- [ ] ${item}`));
    if (trailing) out.push("", trailing);
    if (next < lines.length && lines[next].trim()) out.push("");
    i = next - 1;
  }

  const joined = out.join("\n");
  try {
    return tidySections(joined);
  } catch {
    return joined;
  }
}

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const ACTION_KEYS = new Set(["action items", "next steps"]);
const COMMITMENTS_KEY = "commitments";
const LABEL_LEVEL = 7;
const CONTENT_HEADING = /^#{1,6}\s+[^:\n]+:\s*\S/;

const headingKey = (text) =>
  text
    .replace(/[*_`:]/g, "")
    .trim()
    .toLowerCase();

const toRows = (text) => {
  let fence = null;
  return text.split("\n").map((line) => {
    const fenceMatch = FENCE.exec(line);
    let code = fence !== null;
    if (fenceMatch) {
      code = true;
      if (!fence) fence = fenceMatch[1];
      else if (fence === fenceMatch[1]) fence = null;
    }
    return { text: line, code };
  });
};

const isBlankRow = (row) => row.text.trim() === "";

const headingOf = (row) => {
  if (row.code) return null;
  const match = HEADING.exec(row.text);
  return match ? { level: match[1].length, key: headingKey(match[2]) } : null;
};

const isItemRow = (row) => !row.code && ITEM_LINE.test(row.text);

function sectionEnd(rows, start, level) {
  for (let i = start + 1; i < rows.length; i++) {
    const heading = headingOf(rows[i]);
    if (heading && heading.level <= level) return i;
  }
  return rows.length;
}

function contentEnd(rows, start) {
  for (let i = start + 1; i < rows.length; i++) {
    if (headingOf(rows[i])) return i;
  }
  return rows.length;
}

function removeRows(rows, from, to) {
  rows.splice(from, to - from);
  if (from > 0 && isBlankRow(rows[from - 1]) && (from >= rows.length || isBlankRow(rows[from]))) {
    rows.splice(from - 1, 1);
  } else if (from === 0) {
    while (rows.length > 0 && isBlankRow(rows[0])) rows.shift();
  }
}

function insertAfterContent(rows, from, to, inserted) {
  let at = to;
  while (at > from + 1 && isBlankRow(rows[at - 1])) at -= 1;
  rows.splice(at, 0, ...inserted);
}

function itemBlocks(rows, from, to) {
  const lines = rows.map((row) => row.text);
  const blocks = [];
  for (let i = from; i < to;) {
    if (!isItemRow(rows[i])) {
      i += 1;
      continue;
    }
    const end = Math.min(itemBlockEnd(lines, i), to);
    blocks.push({ start: i, end });
    i = end;
  }
  return blocks;
}

function actionOccurrences(rows) {
  const found = [];
  rows.forEach((row, start) => {
    const heading = headingOf(row);
    if (heading && (ACTION_KEYS.has(heading.key) || heading.key === COMMITMENTS_KEY)) {
      const end = contentEnd(rows, start);
      if (itemBlocks(rows, start + 1, end).length === 0) return;
      const commitments = heading.key === COMMITMENTS_KEY;
      if (commitments && heading.level !== 2) return;
      found.push({ start, end, level: heading.level, commitments });
      return;
    }
    if (!row.code && LABEL_ROW.test(row.text.trim())) {
      let end = start + 1;
      while (end < rows.length && isItemRow(rows[end])) end++;
      if (end > start + 1) found.push({ start, end, level: LABEL_LEVEL, commitments: false });
    }
  });
  return found;
}

function canonicalOccurrence(occurrences, minFamily = 2) {
  const commitments = occurrences.find((occurrence) => occurrence.commitments);
  if (commitments) return commitments;
  const family = occurrences.filter((occurrence) => !occurrence.commitments);
  if (family.length < minFamily) return null;
  return family.reduce((best, next) => (next.level < best.level ? next : best));
}

const blockText = (rows, block) => rows.slice(block.start, block.end).map((row) => row.text);

function sameChildren(movedLines, presentLines) {
  const present = new Set(presentLines.slice(1).map((line) => line.trim()));
  return movedLines.slice(1).every((line) => line.trim() === "" || present.has(line.trim()));
}

function mergeActionFamily(rows) {
  for (;;) {
    const occurrences = actionOccurrences(rows);
    const canonical = canonicalOccurrence(occurrences);
    if (!canonical) return;
    const other = occurrences
      .filter(
        (occurrence) =>
          occurrence !== canonical &&
          !(occurrence.start >= canonical.start && occurrence.start < canonical.end)
      )
      .pop();
    if (!other) return;
    const present = itemBlocks(rows, canonical.start + 1, canonical.end).map((block) => {
      const lines = blockText(rows, block);
      return { item: parseChecklistItem(lines[0]), lines };
    });
    const blocks = itemBlocks(rows, other.start + 1, other.end);
    const additions = [];
    for (const block of blocks) {
      const lines = blockText(rows, block);
      const item = parseChecklistItem(lines[0]);
      const copy = present.some(
        (earlier) => isExactDuplicate(earlier.item, item) && sameChildren(lines, earlier.lines)
      );
      if (copy) continue;
      present.push({ item, lines });
      additions.push(...rows.slice(block.start, block.end));
    }
    for (const block of [...blocks].reverse()) removeRows(rows, block.start, block.end);
    if (other.level === LABEL_LEVEL) removeRows(rows, other.start, other.start + 1);
    if (additions.length === 0) continue;
    const target = canonicalOccurrence(actionOccurrences(rows), 1);
    if (!target) return;
    const last = itemBlocks(rows, target.start + 1, target.end).pop();
    rows.splice(last.end, 0, ...additions);
  }
}

const LIST_ROW = /^\s*(?:[-*+]|\d+[.)])\s+\S/;

function mergeRepeatedSections(rows) {
  for (;;) {
    const firstAt = new Map();
    let merged = false;
    for (let i = 0; i < rows.length && !merged; i++) {
      const heading = headingOf(rows[i]);
      if (!heading || heading.level !== 2) continue;
      if (!firstAt.has(heading.key)) {
        firstAt.set(heading.key, i);
        continue;
      }
      const first = firstAt.get(heading.key);
      const seen = new Set(rows.slice(first, i).map((row) => row.text));
      const end = sectionEnd(rows, i, 2);
      const body = rows
        .slice(i + 1, end)
        .filter((row) => row.code || !LIST_ROW.test(row.text) || !seen.has(row.text));
      while (body.length > 0 && isBlankRow(body[0])) body.shift();
      while (body.length > 0 && isBlankRow(body[body.length - 1])) body.pop();
      removeRows(rows, i, end);
      if (body.length > 0) insertAfterContent(rows, first, sectionEnd(rows, first, 2), body);
      merged = true;
    }
    if (!merged) return;
  }
}

function dropEmptyHeadings(rows) {
  for (;;) {
    let dropped = false;
    for (let i = 0; i < rows.length && !dropped; i++) {
      const heading = headingOf(rows[i]);
      if (!heading) continue;
      const end = sectionEnd(rows, i, heading.level);
      if (rows.slice(i + 1, end).every(isBlankRow) && !CONTENT_HEADING.test(rows[i].text)) {
        removeRows(rows, i, end);
        dropped = true;
      }
    }
    if (!dropped) return;
  }
}

function tidySections(text) {
  const rows = toRows(text);
  for (let i = rows.length - 1; i >= 0; i--) {
    if (!rows[i].code && NOTES_PROMPT_ECHO_LINES.has(rows[i].text.trim()))
      removeRows(rows, i, i + 1);
  }
  mergeActionFamily(rows);
  mergeRepeatedSections(rows);
  dropEmptyHeadings(rows);
  return rows.map((row) => row.text).join("\n");
}

module.exports = { normaliseGeneratedNotes, BOX };

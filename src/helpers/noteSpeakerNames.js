const { createHash } = require("crypto");
const { resolveSpeakerLabel, PLACEHOLDER_LABEL } = require("./speakerLabel");

const RECORD_VERSION = 1;
const MAX_ENTRIES = 64;
const MAX_ANCHORS = 12;
const ANCHORS_PER_SPEAKER = 3;
const PREFIX_LENGTH = 24;
const MAX_LABEL_LENGTH = 200;
const MAX_REWRITE_CHARS = 256000;
const CJK = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}";
const CJK_CHAR = new RegExp(`[${CJK}]`, "u");
const WORD_CHAR = /[\p{L}\p{N}_]/u;

const COMMON_WORD_LABELS = new Set([
  "Will",
  "Mark",
  "Max",
  "Chase",
  "Bill",
  "Grace",
  "Hope",
  "Frank",
  "Art",
  "Rich",
  "Bob",
  "Pat",
  "Sue",
  "Joy",
  "Faith",
  "Rose",
  "Jack",
  "Dawn",
  "May",
  "June",
  "April",
  "August",
]);

function isCommonWordLabel(label) {
  return COMMON_WORD_LABELS.has(label);
}

function isPlaceholderLabel(label) {
  return PLACEHOLDER_LABEL.test(label);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasCjkEdge(label) {
  const chars = Array.from(label);
  return CJK_CHAR.test(chars[0]) || CJK_CHAR.test(chars[chars.length - 1]);
}

function sanitizeLabel(value) {
  const collapsed = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!collapsed || collapsed.includes("://")) return null;
  let bounded = collapsed.slice(0, MAX_LABEL_LENGTH);
  if (/[\uD800-\uDBFF]$/.test(bounded)) bounded = bounded.slice(0, -1);
  return bounded.trim() || null;
}

function recordLabels(...records) {
  const labels = new Set();
  for (const record of records) {
    for (const entry of record?.names || []) labels.add(entry.label);
  }
  return [...labels];
}

function escapeMarkdown(value) {
  return value.replace(/[`*\\~[\]_<>]/g, (char, index) => {
    if (
      char === "_" &&
      index > 0 &&
      index + 1 < value.length &&
      /\w/.test(value[index - 1]) &&
      /\w/.test(value[index + 1])
    ) {
      return char;
    }
    return `\\${char}`;
  });
}

function normalizeAnchorText(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, PREFIX_LENGTH);
}

function stampOf(segment) {
  return Number.isFinite(segment?.timestamp) ? segment.timestamp : null;
}

function speakerKeyOf(segment) {
  if (segment.speaker) return segment.speaker;
  return segment.source ? `source:${segment.source}` : "unknown";
}

function anchorKey(stamp, prefix) {
  return `${stamp === null ? "null" : stamp}|${prefix}`;
}

function orderedSegments(segments) {
  const usable = [];
  (Array.isArray(segments) ? segments : []).forEach((segment, index) => {
    if (!segment || typeof segment !== "object") return;
    const prefix = normalizeAnchorText(segment.text);
    if (!prefix) return;
    usable.push({ segment, index, stamp: stampOf(segment), prefix });
  });
  usable.sort((a, b) => {
    const left = a.stamp === null ? Infinity : a.stamp;
    const right = b.stamp === null ? Infinity : b.stamp;
    if (left !== right) return left < right ? -1 : 1;
    return a.index - b.index;
  });
  return usable;
}

function mergeAnchors(lists) {
  const seen = new Set();
  const merged = [];
  for (const anchor of lists.flat()) {
    const key = anchorKey(anchor[0], anchor[1]);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(anchor);
  }
  merged.sort((a, b) => {
    const left = a[0] === null ? Infinity : a[0];
    const right = b[0] === null ? Infinity : b[0];
    return left === right ? 0 : left < right ? -1 : 1;
  });
  return merged.slice(0, MAX_ANCHORS);
}

function earliestAnchorsFor(ordered, speakerKeys) {
  const perKey = new Map();
  for (const item of ordered) {
    const key = speakerKeyOf(item.segment);
    if (!speakerKeys.has(key)) continue;
    const list = perKey.get(key) || [];
    if (list.length < ANCHORS_PER_SPEAKER) list.push([item.stamp, item.prefix]);
    perKey.set(key, list);
  }
  return mergeAnchors([...perKey.values()]);
}

function captureSpeakerNames(segments, mappings, youLabel, previous) {
  const groups = new Map();
  for (const item of orderedSegments(segments)) {
    const resolved = resolveSpeakerLabel(item.segment, mappings, youLabel);
    if (resolved.kind === "you" || resolved.kind === "others" || resolved.kind === "unknown") {
      continue;
    }
    const label = sanitizeLabel(resolved.label);
    if (label === null) continue;
    const group = groups.get(label) || { label, perKey: new Map() };
    const key = speakerKeyOf(item.segment);
    const list = group.perKey.get(key) || [];
    if (list.length < ANCHORS_PER_SPEAKER) list.push([item.stamp, item.prefix]);
    group.perKey.set(key, list);
    groups.set(label, group);
  }
  let next = Number.isInteger(previous?.next) && previous.next >= 0 ? previous.next : 0;
  const names = [...groups.values()].slice(0, MAX_ENTRIES).map((group) => ({
    ids: [next++],
    label: group.label,
    anchors: mergeAnchors([...group.perKey.values()]),
  }));
  return { v: RECORD_VERSION, next, names };
}

function planRenames(record, segments, mappings, youLabel) {
  const skipped = {
    stale: 0,
    ambiguous: 0,
    intoRecorder: 0,
    empty: 0,
    intoPlaceholder: 0,
    commonWord: 0,
    cjkEdge: 0,
    unsafe: 0,
    collision: 0,
  };
  const ordered = orderedSegments(segments);
  const items = [];
  for (const entry of record?.names || []) {
    const wanted = new Set(entry.anchors.map((anchor) => anchorKey(anchor[0], anchor[1])));
    const labels = new Map();
    const keys = new Set();
    for (const item of ordered) {
      if (!wanted.has(anchorKey(item.stamp, item.prefix))) continue;
      const resolved = resolveSpeakerLabel(item.segment, mappings, youLabel);
      const clean = {
        kind: resolved.kind,
        raw: resolved.label,
        label: sanitizeLabel(resolved.label),
      };
      labels.set(clean.label ?? `\u0000${clean.raw}`, clean);
      keys.add(speakerKeyOf(item.segment));
    }
    const finish = (status, label) => items.push({ entry, status, label, keys });
    if (labels.size === 0) {
      skipped.stale += 1;
      finish("stale");
      continue;
    }
    if (labels.size > 1) {
      skipped.ambiguous += 1;
      finish("ambiguous");
      continue;
    }
    const [{ label, kind, raw }] = labels.values();
    if (label === null && !String(raw ?? "").trim()) {
      skipped.empty += 1;
      finish("empty");
    } else if (label === null) {
      skipped.unsafe += 1;
      finish("unsafe");
    } else if (kind === "you") {
      skipped.intoRecorder += 1;
      finish("intoRecorder", label);
    } else if (kind === "others" || kind === "unknown") {
      skipped.stale += 1;
      finish("stale");
    } else if (label === entry.label) {
      finish("same", label);
    } else if (kind === "placeholder" && !isPlaceholderLabel(entry.label)) {
      skipped.intoPlaceholder += 1;
      finish("intoPlaceholder", label);
    } else if (isCommonWordLabel(entry.label)) {
      skipped.commonWord += 1;
      finish("commonWord", label);
    } else if (hasCjkEdge(entry.label)) {
      skipped.cjkEdge += 1;
      finish("cjkEdge", label);
    } else {
      finish("rename", label);
    }
  }
  let blockedSome = true;
  while (blockedSome) {
    blockedSome = false;
    for (const item of items) {
      if (item.status !== "rename") continue;
      const holder = items.find(
        (other) =>
          other !== item &&
          other.entry.label === item.label &&
          other.status !== "rename" &&
          other.status !== "same"
      );
      if (!holder) continue;
      item.status = "collision";
      skipped.collision += 1;
      blockedSome = true;
    }
  }
  const pairs = items
    .filter((item) => item.status === "rename")
    .map((item) => ({ from: item.entry.label, to: item.label }));
  return { pairs, items, skipped };
}

function uniteByLabel(names) {
  const byLabel = new Map();
  for (const entry of names) {
    const existing = byLabel.get(entry.label);
    if (!existing) {
      byLabel.set(entry.label, { ids: [...entry.ids], label: entry.label, anchors: entry.anchors });
      continue;
    }
    existing.ids = [...new Set([...existing.ids, ...entry.ids])];
    existing.anchors = mergeAnchors([existing.anchors, entry.anchors]);
  }
  return [...byLabel.values()];
}

function advanceRecord(record, plan, segments, heldFroms = []) {
  const held = new Set(heldFroms);
  const ordered = orderedSegments(segments);
  const names = plan.items.map((item) => {
    const { entry } = item;
    const holds = item.status === "rename" && held.has(entry.label);
    if ((item.status !== "rename" && item.status !== "same") || holds) {
      return { ids: [...entry.ids], label: entry.label, anchors: entry.anchors };
    }
    const anchors = item.keys.size ? earliestAnchorsFor(ordered, item.keys) : entry.anchors;
    return {
      ids: [...entry.ids],
      label: item.status === "rename" ? item.label : entry.label,
      anchors: anchors.length ? anchors : entry.anchors,
    };
  });
  return { v: record.v, next: record.next, names: uniteByLabel(names) };
}

function pairsBetween(olderRecord, currentRecord) {
  const pairs = [];
  const seen = new Set();
  for (const older of olderRecord?.names || []) {
    const current = (currentRecord?.names || []).find((entry) =>
      entry.ids.some((id) => older.ids.includes(id))
    );
    if (!current || current.label === older.label || seen.has(older.label)) continue;
    seen.add(older.label);
    pairs.push({ from: older.label, to: current.label });
  }
  return pairs;
}

function reanchorBySpeakerId(record, oldSegments, newSegments) {
  const oldOrdered = orderedSegments(oldSegments);
  const newOrdered = orderedSegments(newSegments);
  const names = record.names.map((entry) => {
    const wanted = new Set(entry.anchors.map((anchor) => anchorKey(anchor[0], anchor[1])));
    const keys = new Set();
    for (const item of oldOrdered) {
      if (wanted.has(anchorKey(item.stamp, item.prefix))) keys.add(speakerKeyOf(item.segment));
    }
    const anchors = keys.size ? earliestAnchorsFor(newOrdered, keys) : [];
    return {
      ids: [...entry.ids],
      label: entry.label,
      anchors: anchors.length ? anchors : entry.anchors,
    };
  });
  return { v: record.v, next: record.next, names };
}

function validAnchor(anchor) {
  return (
    Array.isArray(anchor) &&
    anchor.length === 2 &&
    (anchor[0] === null || Number.isFinite(anchor[0])) &&
    typeof anchor[1] === "string" &&
    anchor[1].length <= PREFIX_LENGTH
  );
}

function validEntry(entry) {
  return (
    entry &&
    Array.isArray(entry.ids) &&
    entry.ids.length > 0 &&
    entry.ids.every((id) => Number.isInteger(id) && id >= 0) &&
    typeof entry.label === "string" &&
    entry.label.length > 0 &&
    entry.label.length <= MAX_LABEL_LENGTH &&
    Array.isArray(entry.anchors) &&
    entry.anchors.length <= MAX_ANCHORS &&
    entry.anchors.every(validAnchor)
  );
}

function parseRecord(json) {
  let parsed;
  try {
    parsed = typeof json === "string" ? JSON.parse(json) : json;
  } catch {
    return null;
  }
  if (!parsed || parsed.v !== RECORD_VERSION) return null;
  if (!Number.isInteger(parsed.next) || parsed.next < 0) return null;
  if (!Array.isArray(parsed.names) || parsed.names.length > MAX_ENTRIES) return null;
  if (!parsed.names.every(validEntry)) return null;
  const record = {
    v: RECORD_VERSION,
    next: parsed.next,
    names: parsed.names.map((entry) => ({
      ids: [...entry.ids],
      label: entry.label,
      anchors: entry.anchors.map((anchor) => [anchor[0], anchor[1]]),
    })),
  };
  if (typeof parsed.fp === "string" && parsed.fp.length <= 64) record.fp = parsed.fp;
  return record;
}

function sourceFingerprint(transcript, mappings, youLabel) {
  const keys = Object.keys(mappings || {}).sort();
  return createHash("sha1")
    .update(String(transcript ?? ""))
    .update("\u0000")
    .update(JSON.stringify(keys.map((key) => [key, mappings[key]])))
    .update("\u0000")
    .update(String(youLabel ?? ""))
    .digest("hex")
    .slice(0, 16);
}

function lowerBound(values, target) {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (values[mid] < target) low = mid + 1;
    else high = mid;
  }
  return low;
}

function upperBound(values, target) {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (values[mid] <= target) low = mid + 1;
    else high = mid;
  }
  return low;
}

function overlapIndex(ranges) {
  if (ranges.length === 0) return () => false;
  const sorted = [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const starts = [];
  const ends = [];
  for (const [from, to] of sorted) {
    const last = ends.length - 1;
    if (last >= 0 && from < ends[last]) {
      if (to > ends[last]) ends[last] = to;
      continue;
    }
    starts.push(from);
    ends.push(to);
  }
  return (start, end) => {
    const at = lowerBound(starts, end) - 1;
    return at >= 0 && ends[at] > start;
  };
}

function containmentIndex(ranges) {
  if (ranges.length === 0) return () => false;
  const sorted = [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const froms = sorted.map((range) => range[0]);
  const reach = [];
  let best = -Infinity;
  for (const [, to] of sorted) {
    best = Math.max(best, to);
    reach.push(best);
  }
  return (start, end) => {
    const upTo = upperBound(froms, start);
    if (upTo > 0 && reach[upTo - 1] > end) return true;
    const before = lowerBound(froms, start);
    return before > 0 && reach[before - 1] >= end;
  };
}

function fenceRanges(text) {
  const ranges = [];
  const lines = text.split("\n");
  let offset = 0;
  let open = null;
  let close = null;
  lines.forEach((line) => {
    const lineStart = offset;
    const lineEnd = offset + line.length;
    offset = lineEnd + 1;
    if (!open) {
      const match = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (match) {
        open = { char: match[1][0], length: match[1].length, start: lineStart };
        close = new RegExp(`^ {0,3}\\${open.char}{${open.length},}\\s*$`);
      }
      return;
    }
    if (close.test(line)) {
      ranges.push([open.start, lineEnd]);
      open = null;
    }
  });
  if (open) ranges.push([open.start, text.length]);
  return ranges;
}

function backtickRuns(text) {
  const runs = [];
  let index = text.indexOf("`");
  while (index !== -1) {
    let end = index + 1;
    while (text.charCodeAt(end) === 96) end += 1;
    runs.push([index, end]);
    index = text.indexOf("`", end);
  }
  return runs;
}

function blankLineBreaks(text) {
  const starts = [];
  const ends = [];
  let previous = text.indexOf("\n");
  while (previous !== -1) {
    const next = text.indexOf("\n", previous + 1);
    if (next === -1) break;
    if (/^[^\S\n]*$/.test(text.slice(previous + 1, next))) {
      starts.push(previous);
      ends.push(next + 1);
    }
    previous = next;
  }
  return (from, to) => {
    const at = lowerBound(starts, from);
    return at < starts.length && ends[at] <= to;
  };
}

function inlineCodeSpans(text, inFence, labels) {
  const protectedRanges = [];
  const eligible = [];
  const runs = backtickRuns(text).filter(([start]) => !inFence(start, start + 1));
  const byLength = new Map();
  runs.forEach(([start, end], position) => {
    const length = end - start;
    const list = byLength.get(length) || [];
    list.push(position);
    byLength.set(length, list);
  });
  const hasBreak = blankLineBreaks(text);
  let position = 0;
  while (position < runs.length) {
    const [start, runEnd] = runs[position];
    const length = runEnd - start;
    const list = byLength.get(length);
    const next = upperBound(list, position);
    const closer = next < list.length ? list[next] : -1;
    if (closer === -1 || hasBreak(runEnd, runs[closer][0])) {
      position += 1;
      continue;
    }
    const [closeAt, spanEnd] = runs[closer];
    const content =
      closeAt - runEnd <= MAX_LABEL_LENGTH * 4 ? text.slice(runEnd, closeAt).trim() : null;
    if (content !== null && labels.has(content)) eligible.push([start, spanEnd]);
    else protectedRanges.push([start, spanEnd]);
    position = closer + 1;
  }
  return { protectedRanges, eligible };
}

function emailRanges(text) {
  const ranges = [];
  let at = text.indexOf("@");
  while (at !== -1) {
    let left = at;
    while (left > 0 && at - left < 200 && /[A-Za-z0-9._%+-]/.test(text[left - 1])) left -= 1;
    let right = at + 1;
    while (right < text.length && right - at < 255 && /[A-Za-z0-9.-]/.test(text[right])) right += 1;
    const domain = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/.exec(
      text.slice(at + 1, right)
    );
    if (left < at && domain) ranges.push([left, at + 1 + domain[0].length]);
    at = text.indexOf("@", at + 1);
  }
  return ranges;
}

function linkRanges(text) {
  const ranges = [];
  const patterns = [
    [/\]\((?:[^()\n]|\([^()\n]*\))*\)/g, 1],
    [/<[A-Za-z][A-Za-z0-9+.-]{1,31}:[^<>\s]*>/g, 0],
    [/https?:\/\/\S+/g, 0],
    [/(?<![\w.])www\.[^\s<>]+/g, 0],
    [/(?<![\w/])(?:~|\.{1,2})?(?:\/[^\s/<>"'`]+){2,}\/?/g, 0],
    [/(?<!\w)[A-Za-z]:\\[^\s<>"'`]+/g, 0],
  ];
  for (const [pattern, skip] of patterns) {
    for (const match of text.matchAll(pattern)) {
      ranges.push([match.index + skip, match.index + match[0].length]);
    }
  }
  return [...ranges, ...emailRanges(text)];
}

function indentedCodeRanges(text) {
  const ranges = [];
  let offset = 0;
  let afterBlank = true;
  let inBlock = false;
  let inList = false;
  let blockStart = 0;
  let blockEnd = 0;
  for (const line of text.split("\n")) {
    const start = offset;
    const end = offset + line.length;
    offset = end + 1;
    if (line.trim() === "") {
      afterBlank = true;
      continue;
    }
    const indented = /^(?: {4}|\t)/.test(line);
    if (indented && !inList && (afterBlank || inBlock)) {
      if (!inBlock) {
        inBlock = true;
        blockStart = start;
      }
      blockEnd = end;
      afterBlank = false;
      continue;
    }
    if (inBlock) {
      ranges.push([blockStart, blockEnd]);
      inBlock = false;
    }
    if (!indented) inList = /^ {0,3}(?:[-*+]|\d{1,9}[.)])\s/.test(line);
    afterBlank = false;
  }
  if (inBlock) ranges.push([blockStart, blockEnd]);
  return ranges;
}

function quotedRanges(text) {
  const ranges = [];
  let open = -1;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const opensOnly = char === "«" || char === "“";
    const closesOnly = char === "»" || char === "”";
    if (!opensOnly && !closesOnly && char !== '"') continue;
    if (open >= 0) {
      const between = text.slice(open + 1, index);
      if (/\n[^\S\n]*\n/.test(between) || between.split("\n").length > 5) open = -1;
    }
    if (open < 0) {
      if (closesOnly) continue;
      if (char === '"' && /\d/.test(text[index - 1] || "")) continue;
      open = index;
      continue;
    }
    if (opensOnly) {
      open = index;
      continue;
    }
    ranges.push([open, index + 1]);
    open = -1;
  }
  return ranges;
}

function boundaryOk(text, start, end) {
  const before = Array.from(text.slice(Math.max(0, start - 2), start)).pop();
  const after = Array.from(text.slice(end, end + 2))[0];
  const first = Array.from(text.slice(start, start + 2))[0];
  const last = Array.from(text.slice(Math.max(0, end - 2), end)).pop();
  const leftOk =
    !before || !WORD_CHAR.test(before) || CJK_CHAR.test(before) || CJK_CHAR.test(first);
  const rightOk = !after || !WORD_CHAR.test(after) || CJK_CHAR.test(after) || CJK_CHAR.test(last);
  return leftOk && rightOk;
}

function alternativeSource(form) {
  const before = `(?:(?<![\\p{L}\\p{N}_])|(?<=[${CJK}]))`;
  const after = `(?:(?![\\p{L}\\p{N}_])|(?=[${CJK}]))`;
  return `${before}(?:${escapeRegExp(form)})${after}`;
}

function occurrenceRanges(text, names) {
  const ranges = [];
  for (const name of names) {
    let at = text.indexOf(name);
    while (at !== -1) {
      if (boundaryOk(text, at, at + name.length)) ranges.push([at, at + name.length]);
      at = text.indexOf(name, at + 1);
    }
  }
  return ranges;
}

function insideNewName(text, start, form, toForms) {
  for (const to of toForms) {
    let offset = to.indexOf(form);
    while (offset !== -1) {
      const from = start - offset;
      if (from >= 0 && text.startsWith(to, from) && boundaryOk(text, from, from + to.length)) {
        return true;
      }
      offset = to.indexOf(form, offset + 1);
    }
  }
  return false;
}

function rewriteSpeakerNames(text, pairs, options = {}) {
  const input = typeof text === "string" ? text : "";
  const plain = options.plain === true;
  const skipped = {
    protected: 0,
    alreadyNew: 0,
    commonWord: 0,
    intoPlaceholder: 0,
    cjkEdge: 0,
    unsafe: 0,
    tooLarge: 0,
  };
  const usable = [];
  const seenFrom = new Set();
  for (const pair of Array.isArray(pairs) ? pairs : []) {
    if (!pair || !pair.from || !pair.to || pair.from === pair.to || seenFrom.has(pair.from)) {
      continue;
    }
    seenFrom.add(pair.from);
    const to = sanitizeLabel(pair.to);
    if (!isPlaceholderLabel(pair.from) && isPlaceholderLabel(pair.to)) {
      skipped.intoPlaceholder += 1;
    } else if (isCommonWordLabel(pair.from)) {
      skipped.commonWord += 1;
    } else if (hasCjkEdge(pair.from)) {
      skipped.cjkEdge += 1;
    } else if (to === null) {
      skipped.unsafe += 1;
    } else {
      usable.push({ from: pair.from, to });
    }
  }
  const unchanged = { text: input, replaced: 0, skipped, heldFroms: [] };
  if (usable.length === 0) return unchanged;

  const formToPair = new Map();
  for (const pair of usable) {
    const forms = plain ? [pair.from] : [pair.from, escapeMarkdown(pair.from)];
    for (const form of forms) if (!formToPair.has(form)) formToPair.set(form, pair);
  }
  if (![...formToPair.keys()].some((form) => input.includes(form))) return unchanged;

  if (input.length > MAX_REWRITE_CHARS) {
    skipped.tooLarge += 1;
    return { ...unchanged, heldFroms: usable.map((pair) => pair.from) };
  }

  const forms = [...formToPair.keys()].sort((a, b) => b.length - a.length);
  const matcher = new RegExp(forms.map(alternativeSource).join("|"), "gu");

  let blocked = () => false;
  let inEligibleCode = () => false;
  if (!plain) {
    const fences = fenceRanges(input);
    const code = inlineCodeSpans(input, overlapIndex(fences), seenFrom);
    inEligibleCode = overlapIndex(code.eligible);
    blocked = overlapIndex([
      ...fences,
      ...code.protectedRanges,
      ...linkRanges(input),
      ...indentedCodeRanges(input),
    ]);
  }
  const anyName = usable.some((pair) => !isPlaceholderLabel(pair.from));
  const inQuote = anyName ? overlapIndex(quotedRanges(input)) : () => false;
  const protectedNames = (options.protectedNames || []).filter(
    (name) => name && !seenFrom.has(name)
  );
  const insideProtectedName = containmentIndex(occurrenceRanges(input, protectedNames));

  let output = "";
  let cursor = 0;
  let replaced = 0;
  for (const match of input.matchAll(matcher)) {
    const start = match.index;
    const end = start + match[0].length;
    const pair = formToPair.get(match[0]);
    if (!pair) continue;
    const inCode = inEligibleCode(start, end);
    const blockedByQuote = !isPlaceholderLabel(pair.from) && inQuote(start, end);
    if (
      blocked(start, end) ||
      insideProtectedName(start, end) ||
      blockedByQuote ||
      (inCode && pair.to.includes("`"))
    ) {
      skipped.protected += 1;
      continue;
    }
    const toForms = plain ? [pair.to] : [pair.to, escapeMarkdown(pair.to)];
    if (insideNewName(input, start, match[0], toForms)) {
      skipped.alreadyNew += 1;
      continue;
    }
    output += input.slice(cursor, start) + (plain || inCode ? pair.to : escapeMarkdown(pair.to));
    cursor = end;
    replaced += 1;
  }
  if (replaced === 0) return { text: input, replaced: 0, skipped, heldFroms: [] };
  return { text: output + input.slice(cursor), replaced, skipped, heldFroms: [] };
}

function speakerIndependentFingerprint(transcript) {
  if (typeof transcript !== "string") return String(transcript ?? "");
  let parsed;
  try {
    parsed = JSON.parse(transcript);
  } catch {
    return transcript;
  }
  if (!Array.isArray(parsed)) return transcript;
  return JSON.stringify(
    parsed.map((segment) => [segment?.timestamp ?? null, segment?.text ?? null])
  );
}

module.exports = {
  speakerIndependentFingerprint,
  captureSpeakerNames,
  planRenames,
  rewriteSpeakerNames,
  advanceRecord,
  pairsBetween,
  reanchorBySpeakerId,
  parseRecord,
  isCommonWordLabel,
  sanitizeLabel,
  recordLabels,
  sourceFingerprint,
  MAX_REWRITE_CHARS,
  normalizeAnchorText,
  escapeMarkdown,
};

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Every SQL site that reads `notes` either filters to visible notes (not deleted,
// not hidden inside a combined note) or is on this list with the reason it must
// see every row. A new site that forgets the predicate fails here instead of
// leaking hidden originals into a count, a search or an agent's answer.
const ROOT = path.join(__dirname, "..", "..");
const SCAN_DIRS = ["src", "mcp"];
const SKIP_DIRS = new Set([path.join("src", "dist"), path.join("src", "locales")]);
const EXTENSIONS = new Set([".js", ".ts", ".tsx", ".mjs", ".cjs"]);

const ALLOWED = {
  "src/helpers/database.js#FTS_REPAIR": { count: 3, reason: "FTS maintenance covers every row" },
  "src/helpers/database.js#saveNote": { count: 1, reason: "re-reads the row it just wrote" },
  "src/helpers/database.js#getNote": {
    count: 1,
    reason: "raw by-id read; exposing callers check isVisibleNote",
  },
  "src/helpers/database.js#setTranscriptOriginKeepingUpdatedAt": { count: 1, reason: "by id" },
  "src/helpers/database.js#reconcileTranscriptSegments": {
    count: 1,
    reason: "feeds reshredNote, which clears hidden notes' segments",
  },
  "src/helpers/database.js#updateNoteTranscriptKeepingUpdatedAt": { count: 1, reason: "by id" },
  "src/helpers/database.js#updateNote": { count: 1, reason: "by id" },
  "src/helpers/database.js#getRecordingMarks": { count: 1, reason: "by id" },
  "src/helpers/database.js#addRecordingMark": {
    count: 1,
    reason: "by id; a recording note is never hidden",
  },
  "src/helpers/database.js#setNoteCreatedAt": { count: 1, reason: "by id" },
  "src/helpers/database.js#deleteFolder": {
    count: 6,
    reason: "must see hidden members to re-file, delete or restore them",
  },
  "src/helpers/database.js#deleteNote": { count: 1, reason: "by id" },
  "src/helpers/database.js#hiddenSourceIdsOf": { count: 1, reason: "reads hidden rows by design" },
  "src/helpers/database.js#noteIdsWithHiddenSources": {
    count: 1,
    reason: "reads hidden rows by design",
  },
  "src/helpers/database.js#splitFamilyIdsOf": { count: 2, reason: "family walk; callers filter" },
  "src/helpers/database.js#combinedSourcesOf": { count: 1, reason: "titles of hidden sources" },
  "src/helpers/database.js#_deleteRestoringSources": { count: 1, reason: "by id" },
  "src/helpers/database.js#deleteNoteWithOriginals": { count: 1, reason: "by id" },
  "src/helpers/database.js#reconcileCombineMembers": {
    count: 1,
    reason: "reads hidden rows by design",
  },
  "src/helpers/database.js#countCombinedRestoresInFolder": {
    count: 2,
    reason: "counts combined notes whose hidden sources live in other folders",
  },
  "src/helpers/database.js#hiddenNoteIds": {
    count: 1,
    reason: "vector reconcile deletes hidden vectors",
  },
  "src/helpers/database.js#getNoteDetail": {
    count: 1,
    reason: "by id; answers { id, combinedInto } for a hidden note",
  },
  "src/helpers/database.js#_ensureSpeakerNamesRecord": { count: 2, reason: "by id" },
  "src/helpers/database.js#reanchorSpeakerNames": { count: 1, reason: "by id" },
  "src/helpers/database.js#writeRetranscribedTranscript": { count: 1, reason: "by id" },
  "src/helpers/noteSpeakerNameSync.js#_readNote": {
    count: 1,
    reason: "by id; _syncInTransaction answers missing for a hidden row",
  },
  "src/helpers/noteSpeakerNameSync.js#rebaseIncoming": {
    count: 1,
    reason: "by id; writes nothing, and the write it feeds refuses hidden ids",
  },
  "src/helpers/transcriptOriginBackfill.js#readBackupTranscripts": {
    count: 1,
    reason: "reads a backup database by ids already filtered",
  },
  "src/helpers/databaseBackup.js#countNotes": {
    count: 1,
    reason: "backup integrity counts every row",
  },
  "src/helpers/sharedNoteAudio.js#notesSharingAudioPaths": {
    count: 1,
    reason: "hidden sources own their audio, so retention must see them",
  },
  "src/helpers/transcriptSegmentIndex.js#reshredNote": {
    count: 1,
    reason: "by id; clears the index of a hidden note",
  },
  "src/helpers/transcriptSegmentIndex.js#segmentRowsForNote": {
    count: 1,
    reason: "by id; callers already filtered",
  },
};

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const relative = path.relative(ROOT, full);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(relative) || entry.name === "node_modules") continue;
      walk(full, out);
    } else if (EXTENSIONS.has(path.extname(entry.name))) {
      out.push(relative);
    }
  }
  return out;
}

// Blanks out comments (keeping offsets and newlines) and records each string
// literal's span, so a match can be traced to the literal that holds it.
function scanSource(source) {
  const chars = source.split("");
  const strings = [];
  let i = 0;
  while (i < chars.length) {
    const c = chars[i];
    const next = chars[i + 1];
    if (c === "/" && next === "/") {
      while (i < chars.length && chars[i] !== "\n") chars[i++] = " ";
      continue;
    }
    if (c === "/" && next === "*") {
      while (i < chars.length && !(chars[i] === "*" && chars[i + 1] === "/")) {
        if (chars[i] !== "\n") chars[i] = " ";
        i += 1;
      }
      if (i < chars.length) {
        chars[i] = " ";
        chars[i + 1] = " ";
        i += 2;
      }
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const start = i;
      i += 1;
      let depth = 0;
      while (i < chars.length) {
        if (chars[i] === "\\") {
          i += 2;
          continue;
        }
        if (c === "`" && chars[i] === "$" && chars[i + 1] === "{") {
          depth += 1;
          i += 2;
          continue;
        }
        if (c === "`" && depth > 0 && chars[i] === "}") {
          depth -= 1;
          i += 1;
          continue;
        }
        if (chars[i] === c && depth === 0) break;
        if (c !== "`" && chars[i] === "\n") break;
        i += 1;
      }
      strings.push([start, i]);
      i += 1;
      continue;
    }
    i += 1;
  }
  return { text: chars.join(""), strings };
}

const DEFINITION = [
  /^ {0,2}(?:static\s+)?(?:async\s+)?(?!if\b|for\b|while\b|switch\b|catch\b|return\b|function\b)([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{\s*$/,
  /^ {0,2}(?:async\s+)?(?!if\b|for\b|while\b|switch\b)([A-Za-z_$][\w$]*)\($/,
  /^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/,
  /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/,
];

function enclosingName(lines, lineIndex) {
  for (let i = lineIndex; i >= 0; i -= 1) {
    for (const pattern of DEFINITION) {
      const match = pattern.exec(lines[i]);
      if (match) return match[1];
    }
  }
  return "<module>";
}

function findSites() {
  const sites = [];
  const files = SCAN_DIRS.flatMap((dir) => walk(path.join(ROOT, dir), []));
  for (const file of files) {
    const source = fs.readFileSync(path.join(ROOT, file), "utf8");
    const { text, strings } = scanSource(source);
    const lines = text.split("\n");
    for (const match of text.matchAll(/\b(from|join)\s+notes\b(?!_)/gi)) {
      const at = match.index;
      const literal = strings.find(([start, end]) => start < at && at < end);
      const body = literal ? text.slice(literal[0], literal[1] + 1) : "";
      const lineIndex = text.slice(0, at).split("\n").length - 1;
      sites.push({
        file: file.split(path.sep).join("/"),
        line: lineIndex + 1,
        name: enclosingName(lines, lineIndex),
        filtered: body.includes("visibleNoteSql(") || body.includes("VISIBLE_NOTE"),
        inString: Boolean(literal),
      });
    }
  }
  return sites.filter((site) => site.inString);
}

test("every FROM/JOIN notes site filters to visible notes or is allow-listed with its count", () => {
  const sites = findSites();
  const unfiltered = sites.filter((site) => !site.filtered);
  const counts = new Map();
  for (const site of unfiltered) {
    const key = `${site.file}#${site.name}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  const unlisted = unfiltered
    .filter((site) => !ALLOWED[`${site.file}#${site.name}`])
    .map((site) => `${site.file}:${site.line} (${site.name})`);
  assert.deepEqual(unlisted, [], "unfiltered sites that are not allow-listed");

  for (const [key, entry] of Object.entries(ALLOWED)) {
    assert.ok(entry.reason, `${key} needs a reason`);
    assert.ok(counts.has(key), `stale allow-list entry: ${key}`);
    assert.equal(counts.get(key), entry.count, `${key} count changed`);
  }
});

test("the filtered sites cover the plan's list, so the scan is actually finding them", () => {
  const filtered = findSites().filter((site) => site.filtered);
  const names = new Set(filtered.map((site) => `${site.file}#${site.name}`));
  for (const expected of [
    "src/helpers/database.js#getNotes",
    "src/helpers/database.js#searchNotes",
    "src/helpers/database.js#getPendingTranscriptIndexNoteIds",
    "src/helpers/database.js#getSearchIndexStatus",
    "src/helpers/database.js#renameSpeakerProfileEverywhere",
    "src/helpers/database.js#getNotesWithUnmappedSpeakers",
    "src/helpers/peopleResolver.js#activity",
    "src/helpers/noteSpeakerNameSync.js#runStartupPass",
    "src/helpers/reprocessMeetings.js#enqueueMeetingReprocess",
  ]) {
    assert.ok(names.has(expected), expected);
  }
  assert.equal(filtered.length, 26, `found ${filtered.length} filtered sites`);
});

test("getNotesWithUnmappedSpeakers is filtered even though its query never names notes first", () => {
  const source = fs.readFileSync(path.join(ROOT, "src/helpers/database.js"), "utf8");
  const start = source.indexOf("  getNotesWithUnmappedSpeakers() {");
  const end = source.indexOf("\n  }\n", start);
  assert.ok(source.slice(start, end).includes("visibleNoteSql("));
});

test("the scanner sees through comments and string spans", () => {
  const { text, strings } = scanSource(
    'const a = "x"; // FROM notes\nconst b = `FROM notes ${y}`;'
  );
  assert.equal(/FROM notes/.test(text.split("\n")[0]), false);
  assert.equal(strings.length, 2);
});

// @ts-check

const { deriveTimestamps } = require("./transcriptSegmentIndex.js");
const { createdAtAnchorMsOf } = require("./noteCallSplit.js");
const { PLACEHOLDER_LABEL } = require("./speakerLabel.js");
const { i18nMain } = require("./i18nMain");

const STRONG_ORIGINS = new Set(["manual", "agent"]);
const YOU = "you";

const parseSegments = (transcript) => {
  if (typeof transcript !== "string" || !transcript.trim().startsWith("[")) return [];
  try {
    const parsed = JSON.parse(transcript);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const anchorMsOf = (note) =>
  Number.isSafeInteger(note.transcript_origin_ms)
    ? note.transcript_origin_ms
    : createdAtAnchorMsOf(note);

const assertWrote = (result, what) => {
  if (!result || result.success !== true) {
    throw new Error(`combineNotes: ${what} was refused by the database`);
  }
  return result;
};

const isRemappable = (speaker) => typeof speaker === "string" && speaker !== "" && speaker !== YOU;

const absMsOf = (raw, anchorMs) => {
  const { startedAtMs } = deriveTimestamps(raw, anchorMs);
  return startedAtMs == null ? null : Math.round(startedAtMs);
};

/**
 * @param {Array<{ noteId: number, note?: any, segments: any[], anchorMs: number | null }>} sources
 */
function orderCombinedLines(sources) {
  const stamped = sources.map((source, inputIndex) => {
    const stampedLines = source.segments.map((seg, index) => ({
      seg,
      index,
      absMs: absMsOf(seg && seg.timestamp, source.anchorMs),
      absEndMs:
        seg && Number.isFinite(seg.rangeEnd) ? absMsOf(seg.rangeEnd, source.anchorMs) : null,
    }));
    const earliest = Math.min(...stampedLines.map((line) => line.absMs ?? Infinity));
    return { ...source, inputIndex, earliest, lines: stampedLines };
  });
  const ordered = [...stamped]
    .sort((a, b) => a.earliest - b.earliest || a.inputIndex - b.inputIndex)
    .map((source, position) => ({ ...source, k: position + 1 }));
  const lines = ordered
    .flatMap((source) =>
      source.lines.map((line) => ({ ...line, k: source.k, noteId: source.noteId }))
    )
    .sort((a, b) => a.absMs - b.absMs || a.k - b.k || a.index - b.index);
  const originMs = lines.length ? lines[0].absMs : null;
  return { ordered, lines, originMs };
}

const identityOf = (mapping) => {
  if (!mapping) return null;
  if (mapping.profile_id != null) return `profile:${mapping.profile_id}`;
  const name = String(mapping.display_name ?? "")
    .trim()
    .toLowerCase();
  return name ? `name:${name}` : null;
};

/**
 * @param {{
 *   sources: Array<{ k: number, familyKey: string, mappings: any[], embeddings: any[] }>,
 *   lines: Array<{ k: number, seg: any }>,
 *   suffix?: (name: string, occurrence: number) => string,
 * }} input
 */
function remapSpeakers({ sources, lines, suffix = (name, n) => `${name} (${n})` }) {
  const parent = new Map();
  const add = (node) => {
    if (!parent.has(node)) parent.set(node, node);
  };
  const find = (node) => {
    let root = node;
    while (parent.get(root) !== root) root = parent.get(root);
    let walk = node;
    while (parent.get(walk) !== root) {
      const next = parent.get(walk);
      parent.set(walk, root);
      walk = next;
    }
    return root;
  };
  const union = (a, b) => {
    add(a);
    add(b);
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  const sourceByK = new Map(sources.map((source) => [source.k, source]));
  const mappingOf = (k, raw) =>
    (sourceByK.get(k)?.mappings || []).find((row) => row.speaker_id === raw) || null;
  const embeddingOf = (k, raw) =>
    (sourceByK.get(k)?.embeddings || []).find((row) => row.speaker_id === raw) || null;
  const callNode = (k, raw) => `call:${k}:${raw}`;

  const present = new Map();
  for (const { k, seg } of lines) {
    if (!isRemappable(seg && seg.speaker)) continue;
    const node = callNode(k, seg.speaker);
    add(node);
    present.set(node, { k, raw: seg.speaker });
  }

  const families = new Map();
  for (const { k, raw } of present.values()) {
    const key = `${sourceByK.get(k)?.familyKey ?? `call:${k}`}|${raw}`;
    if (!families.has(key)) families.set(key, []);
    families.get(key).push({ k, raw, identity: identityOf(mappingOf(k, raw)) });
  }
  for (const [key, members] of families) {
    const identities = new Set(members.map((m) => m.identity).filter(Boolean));
    if (identities.size <= 1) {
      for (const member of members) union(`family:${key}`, callNode(member.k, member.raw));
    }
    for (const member of members) {
      if (member.identity && member.identity.startsWith("profile:")) {
        union(member.identity, callNode(member.k, member.raw));
      }
    }
  }

  const newIdByRoot = new Map();
  const membersByRoot = new Map();
  for (const { k, seg } of lines) {
    if (!isRemappable(seg && seg.speaker)) continue;
    const root = find(callNode(k, seg.speaker));
    if (!newIdByRoot.has(root)) {
      newIdByRoot.set(root, `speaker_${newIdByRoot.size}`);
      membersByRoot.set(root, []);
    }
    const members = membersByRoot.get(root);
    if (!members.some((m) => m.k === k && m.raw === seg.speaker))
      members.push({ k, raw: seg.speaker });
  }

  const mappingRows = [];
  const embeddingRows = [];
  const nameCounts = new Map();
  for (const [root, newId] of newIdByRoot) {
    const members = membersByRoot.get(root);
    const mappingCandidates = members
      .map((m) => ({ ...m, row: mappingOf(m.k, m.raw) }))
      .filter((m) => m.row)
      .sort(
        (a, b) =>
          Number(STRONG_ORIGINS.has(b.row.origin)) - Number(STRONG_ORIGINS.has(a.row.origin)) ||
          a.k - b.k
      );
    if (mappingCandidates.length) {
      const chosen = { ...mappingCandidates[0].row, speaker_id: newId };
      const name = String(chosen.display_name ?? "").trim();
      const key = name.toLowerCase();
      if (key) {
        const seen = (nameCounts.get(key) || 0) + 1;
        nameCounts.set(key, seen);
        if (seen > 1) chosen.display_name = suffix(name, seen);
      }
      mappingRows.push(chosen);
    }
    const embeddingCandidates = members
      .map((m) => ({ ...m, row: embeddingOf(m.k, m.raw) }))
      .filter((m) => m.row)
      .sort((a, b) => (b.row.speech_s ?? -Infinity) - (a.row.speech_s ?? -Infinity) || a.k - b.k);
    if (embeddingCandidates.length) {
      embeddingRows.push({ ...embeddingCandidates[0].row, speaker_id: newId });
    }
  }

  const speakerOf = (k, raw) => newIdByRoot.get(find(callNode(k, raw)));
  return { speakerOf, mappingRows, embeddingRows };
}

function combinedSegmentsOf(lines, originMs, speakerOf) {
  return lines.map(({ seg, k, noteId, absMs, absEndMs }) => {
    const out = { ...seg, timestamp: (absMs - originMs) / 1000 };
    if (absEndMs != null) out.rangeEnd = (absEndMs - originMs) / 1000;
    if (isRemappable(seg.speaker)) {
      out.speaker = speakerOf(k, seg.speaker);
      if (typeof out.speakerName === "string" && PLACEHOLDER_LABEL.test(out.speakerName.trim())) {
        delete out.speakerName;
        delete out.speakerIsPlaceholder;
      }
    }
    out.sourceNoteId = noteId;
    out.sourceTimestamp = seg.timestamp;
    if (seg.rangeEnd !== undefined) out.sourceRangeEnd = seg.rangeEnd;
    return out;
  });
}

function participantsUnion(notes) {
  const byKey = new Map();
  for (const note of notes) {
    let list = [];
    try {
      list = JSON.parse(note.participants || "[]");
    } catch {
      list = [];
    }
    if (!Array.isArray(list)) continue;
    for (const person of list) {
      if (!person || typeof person !== "object") continue;
      const email = typeof person.email === "string" ? person.email.trim().toLowerCase() : "";
      const name = String(person.displayName || person.name || "")
        .trim()
        .toLowerCase();
      const key = email ? `email:${email}` : name ? `name:${name}` : null;
      if (key && !byKey.has(key)) byKey.set(key, person);
    }
  }
  return byKey.size ? JSON.stringify([...byKey.values()]) : null;
}

function combinedContent(ordered) {
  const blocks = [];
  for (const source of ordered) {
    const text = String(source.note.content ?? "").trim();
    if (!text) continue;
    const heading = i18nMain.t("notes.combine.contentHeading", {
      k: source.k,
      title: source.note.title || i18nMain.t("notes.list.untitledNote"),
    });
    blocks.push(`### ${heading}\n\n${text}`);
  }
  return blocks.join("\n\n");
}

function titleFor(title, notesById) {
  const placeholder = i18nMain.t("notes.list.untitledNote");
  if (title && title.kind === "source" && notesById.has(title.noteId)) {
    return notesById.get(title.noteId).title || placeholder;
  }
  if (title && title.kind === "custom") {
    const text = typeof title.text === "string" ? title.text.trim() : "";
    return text || placeholder;
  }
  return placeholder;
}

const sumOrNull = (values) => {
  const finite = values.filter((value) => Number.isFinite(value));
  return finite.length ? finite.reduce((total, value) => total + value, 0) : null;
};

const copyRows = (db, table, noteId, rows) => {
  for (const row of rows) {
    const columns = Object.keys(row);
    const values = columns.map((column) => (column === "note_id" ? noteId : row[column]));
    db.prepare(
      `INSERT OR REPLACE INTO ${table} (${columns.map((c) => `"${c}"`).join(", ")})
       VALUES (${columns.map(() => "?").join(", ")})`
    ).run(...values);
  }
};

const familyKeyOf = (databaseManager, noteId) =>
  `family:${Math.min(...databaseManager.splitFamilyIdsOf(noteId))}`;

/**
 * @param {{
 *   databaseManager: any,
 *   sourceIds: number[],
 *   title?: { kind: "source", noteId: number } | { kind: "custom", text: string } | { kind: "generate" },
 *   meetingTypeId?: number | null,
 *   folderId?: number | null,
 *   calendarEventId?: string | null,
 *   jobStore?: any,
 *   recordingNoteId?: number | null,
 * }} args
 */
async function combineNotes({
  databaseManager,
  sourceIds,
  title = { kind: "generate" },
  meetingTypeId,
  folderId,
  calendarEventId,
  jobStore = null,
  recordingNoteId = null,
}) {
  const { combineEligibilityOf } = await import("./combineEligibility.js");
  const db = databaseManager.db;
  const ids = [...new Set((Array.isArray(sourceIds) ? sourceIds : []).map(Number))];

  const run = db.transaction(() => {
    const entries = ids.map((id) => ({ id, note: databaseManager.getNote(id) }));
    const eligibility = combineEligibilityOf(entries, {
      recordingNoteId,
      activeJobNoteIds: jobStore ? jobStore.activeJobNoteIds(ids) : new Set(),
      withHiddenSources: databaseManager.noteIdsWithHiddenSources(ids),
      anchorMsOf,
    });
    if (!eligibility.ok)
      return { success: false, reason: "ineligible", problems: eligibility.problems };

    const notes = entries.map((entry) => entry.note);
    const notesById = new Map(notes.map((note) => [note.id, note]));
    const { ordered, lines, originMs } = orderCombinedLines(
      notes.map((note) => ({
        noteId: note.id,
        note,
        segments: parseSegments(note.transcript),
        anchorMs: anchorMsOf(note),
      }))
    );
    if (!Number.isSafeInteger(originMs) || originMs <= 0) {
      return {
        success: false,
        reason: "ineligible",
        problems: [{ noteId: null, reason: "timestamps" }],
      };
    }

    const speakerSources = ordered.map((source) => ({
      k: source.k,
      familyKey: familyKeyOf(databaseManager, source.noteId),
      mappings: db.prepare("SELECT * FROM speaker_mappings WHERE note_id = ?").all(source.noteId),
      embeddings: db
        .prepare("SELECT * FROM note_speaker_embeddings WHERE note_id = ?")
        .all(source.noteId),
    }));
    const { speakerOf, mappingRows, embeddingRows } = remapSpeakers({
      sources: speakerSources,
      lines,
      suffix: (name, occurrence) =>
        i18nMain.t("notes.combine.speakerSuffix", { name, k: occurrence }),
    });

    const first = ordered[0].note;
    const created = assertWrote(
      databaseManager.saveNote(
        titleFor(title, notesById),
        combinedContent(ordered),
        "meeting",
        null,
        sumOrNull(notes.map((note) => note.audio_duration_seconds)),
        folderId === undefined ? first.folder_id : folderId
      ),
      "creating the combined note"
    );
    const combinedNoteId = created.note.id;

    assertWrote(
      databaseManager.updateNote(combinedNoteId, {
        transcript: JSON.stringify(combinedSegmentsOf(lines, originMs, speakerOf)),
        transcript_origin_ms: originMs,
        transcript_origin_source: "combined",
        call_split_dismissed: 1,
        participants: participantsUnion(ordered.map((source) => source.note)),
        meeting_type_id:
          meetingTypeId === undefined ? (first.meeting_type_id ?? null) : meetingTypeId,
        calendar_event_id:
          calendarEventId === undefined ? (first.calendar_event_id ?? null) : calendarEventId,
      }),
      "writing the combined transcript"
    );
    if (first.created_at) {
      assertWrote(
        databaseManager.setNoteCreatedAt(combinedNoteId, first.created_at),
        "dating the combined note"
      );
    }

    copyRows(db, "speaker_mappings", combinedNoteId, mappingRows);
    copyRows(db, "note_speaker_embeddings", combinedNoteId, embeddingRows);

    const orderedIds = ordered.map((source) => source.noteId);
    databaseManager.hideNotesInto(combinedNoteId, orderedIds);
    if (jobStore) jobStore.deleteJobsForNotes(orderedIds);

    databaseManager._reindexTranscriptNow(combinedNoteId);
    for (const id of orderedIds) databaseManager._reindexTranscriptNow(id);

    return { success: true, combinedNoteId, sourceIds: orderedIds };
  });

  return run();
}

module.exports = { combineNotes, remapSpeakers, orderCombinedLines, anchorMsOf };

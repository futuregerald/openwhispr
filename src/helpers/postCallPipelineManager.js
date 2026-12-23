const fs = require("fs");
const { digestGeneratedNotes } = require("./generatedNotesDigest");
const {
  captureSpeakerNames,
  planRenames,
  advanceRecord,
  rewriteSpeakerNames,
  recordLabels,
  parseRecord: parseSpeakerNamesRecord,
  speakerIndependentFingerprint,
} = require("./noteSpeakerNames");
const { normaliseGeneratedNotes } = require("./formatGeneratedNotes");
const { stripRemoteImages } = require("./remoteImageStrip.js");
const { createFenceToken, fenceBlock, redactLabel, redactUntrusted } = require("./promptFence.js");
const { buildTypedNotesPrompt, GENERIC_NOTES_PROMPT, TITLE_PROMPT } = require("./notesPrompts");
const debugLogger = require("./debugLogger");
const { computeTranscriptDiff } = require("./transcriptDiff");
const { retranscribeNoteTranscript } = require("./retranscribeNoteTranscript");
const { i18nMain, SUPPORTED_UI_LANGUAGES } = require("./i18nMain");
const { MainProcessInference } = require("./mainProcessInference");
const { runNoteAction } = require("./noteActionRunner");
const { segmentOffsetsSeconds } = require("./transcriptSegmentIndex");
const { markZeroForNote } = require("./recordingMarks");
const { noteAwaitsSplit } = require("./noteAwaitsSplit");
const { combinedIntoOf } = require("./noteVisibility");
const { formatUserContextBlock, fitUserContextBlock } = require("./userContextBlock.js");
const { resolveSpeaker, buildSpeakerMappings } = require("./transcriptFormatter");
const {
  CHARS_PER_TOKEN,
  MIN_CONTEXT,
  PROMPT_SHARE,
  estimatePromptTokens,
} = require("./llamaContext");
const {
  ANALYSIS_LABELS,
  PROBES,
  SECTIONS,
  buildSectionPrompt,
  debriefSystemPrompt,
  gapsInstruction,
  renderDebriefTranscript,
  resolveRecorderLabel,
  prepareDebriefSegments,
  topicsInstruction,
} = require("./meetingDebriefPrompts");
const { runMeetingDebrief, DEBRIEF_DEFAULT_DEADLINE_MS } = require("./meetingDebriefRunner");
const { planTodoPass, todoPassTiming } = require("./todoPass");
const { isEnglishTranscript } = require("./todoPassPrompts");

const STEP_ORDER = ["retranscribe", "splitCalls", "classify", "title", "notes"];

const isSliceOfSharedRecording = (note) => note != null && note.slice_start_s != null;

const parseTranscriptSegments = (transcript) => {
  if (typeof transcript !== "string" || transcript.trim() === "") return null;
  try {
    const parsed = JSON.parse(transcript);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const sameLineTexts = (before, after) => {
  const left = parseTranscriptSegments(before);
  const right = parseTranscriptSegments(after);
  if (left === null || right === null) return before === after;
  return left.length === right.length && left.every((line, i) => line?.text === right[i]?.text);
};

// STEP_ORDER.indexOf returns -1 for anything unrecognised, and -1 <= 0, so an
// unvalidated fromStep silently ran the ENTIRE pipeline including
// re-transcription -- the most expensive thing the app does, in response to a
// typo. Callers validate first.
function isPipelineStep(step) {
  return STEP_ORDER.includes(step);
}

const TITLE_PLACEHOLDER_KEYS = [
  "notes.list.untitledNote",
  "notes.list.newNote",
  "notes.sidebar.newNote",
];

let cachedTitlePlaceholders = null;

// A note may have been created while the app was in a different language than
// the one running now, so recognising only the current locale's placeholder
// would stop title generation for anyone who ever switched languages — and for
// every non-English user, since the built-in list is English.
function localizedTitlePlaceholders() {
  if (cachedTitlePlaceholders) return cachedTitlePlaceholders;
  const placeholders = new Set();
  for (const lng of SUPPORTED_UI_LANGUAGES) {
    for (const key of TITLE_PLACEHOLDER_KEYS) {
      const label = i18nMain.t(key, { lng });
      if (typeof label === "string" && label.trim()) placeholders.add(label.trim());
    }
  }
  cachedTitlePlaceholders = [...placeholders];
  return cachedTitlePlaceholders;
}

// Must not become a flat number. The title step is fatal to the run
// (`if (titleResult.error) return;`) and a local model refuses a prompt over
// `contextSize * PROMPT_SHARE` -- 1228 tokens at the 2048 floor -- so a fixed
// 6k digest costs the user their notes as well as their title.
const CLOUD_DIGEST_CHARS = 6000;
const LEGACY_DIGEST_CHARS = 2000;
const TRANSCRIPT_FENCE_NOTE = "Lines are 'Speaker: words'.";
const DIGEST_BUDGET_MARGIN = 0.85;
const MIN_DIGEST_CHARS = 1200;
const MAX_ROSTER_NAMES = 8;

const DEBRIEF_TOPICS_SECTION = "topics";

// Only cancellation. Anything else has to leave the user with notes, so it falls
// through to the chunked path, which asks for a quarter of the prompt size and
// often succeeds where the debrief could not. An earlier version also propagated
// the exhausted-retry and spent-deadline codes on the theory that they mean "the
// machine is broken" -- but llama-server reports a deterministic 400 as
// LLAMA_BAD_STATUS, which is classified transient, so a prompt the token
// estimator under-counted (any non-Latin script) burned four attempts and then
// denied the user the path that would have worked.
const DEBRIEF_PROPAGATED_ERROR_CODES = new Set(["LOCAL_INFERENCE_ABORTED"]);

// One budget for the notes step as a whole, so attempting the debrief first can
// never add to the worst case the chunked path already had on its own.
const NOTES_TOTAL_BUDGET_MS = 30 * 60 * 1000;
const NOTES_CHUNKED_RESERVE_MS = 10 * 60 * 1000;
const DEBRIEF_PREFILL_TOKENS_PER_SECOND = 200;
const DEBRIEF_TIME_MARGIN = 1.5;
const DEBRIEF_MIN_REQUEST_TIMEOUT_MS = 5 * 60 * 1000;

function debriefTiming(largestPromptTokens) {
  const prefillMs = (largestPromptTokens / DEBRIEF_PREFILL_TOKENS_PER_SECOND) * 1000;
  const allowanceMs = Math.round(DEBRIEF_TIME_MARGIN * prefillMs);
  const deadlineMs = DEBRIEF_DEFAULT_DEADLINE_MS + allowanceMs;
  return {
    requestTimeoutMs: Math.max(DEBRIEF_MIN_REQUEST_TIMEOUT_MS, allowanceMs),
    deadlineMs,
    affordable: deadlineMs <= NOTES_TOTAL_BUDGET_MS - NOTES_CHUNKED_RESERVE_MS,
  };
}

// `maxTokens` counts real model tokens; `estimatePromptTokens` divides characters
// by 3.6. Measured over 39 real probe answers, this model emits up to 4.67
// characters per generated token, so budgeting a 400-token probe at 400 * 3.6
// under-reserved by about 1,190 tokens across ten of them -- enough that a band
// of transcripts passed this check and then had every section refused, after
// paying for eleven passes. 5.0 leaves headroom above the measured worst case.
const CHARS_PER_GENERATED_TOKEN = 5.0;
const DEBRIEF_WORST_CASE_ANALYSIS = "x".repeat(
  Math.ceil(
    PROBES.reduce((tokens, probe) => tokens + probe.maxTokens, 0) * CHARS_PER_GENERATED_TOKEN +
      ANALYSIS_LABELS.reduce((chars, [label]) => chars + label.length + 2, 0)
  )
);

const DEBRIEF_GAPS_SECTION = "gaps";

function debriefSectionInstructionCandidates(meetingTypeTemplate) {
  return SECTIONS.flatMap((section) => {
    if (section.name === DEBRIEF_TOPICS_SECTION) return [topicsInstruction(meetingTypeTemplate)];
    if (section.name === DEBRIEF_GAPS_SECTION) {
      return [gapsInstruction("interview"), gapsInstruction("other")];
    }
    return [section.instruction];
  });
}

function longestDebriefSectionInstruction(meetingTypeTemplate) {
  return debriefSectionInstructionCandidates(meetingTypeTemplate).reduce((longest, instruction) =>
    instruction.length > longest.length ? instruction : longest
  );
}

const debriefSubStageFor = (phase) =>
  phase === "writing" || phase === "todo" ? "writing" : "analyzing";

class PostCallPipelineManager {
  constructor({
    broadcast,
    databaseManager,
    whisperManager,
    diarizationManager,
    inference,
    convertToWav,
    resolveModelContext = null,
    notesRegenerationScheduler = null,
    speakerNameSync = null,
    onNoteCreated = undefined,
    onNoteReindexed = undefined,
    enqueueChildPipeline = undefined,
    onNotesAwaitSplit = undefined,
  }) {
    this._broadcast = broadcast;
    this._db = databaseManager;
    this._whisper = whisperManager;
    this._diarization = diarizationManager;
    this._inference = inference;
    this._convertToWav = convertToWav;
    this._notesRegenerationScheduler = notesRegenerationScheduler;
    this._speakerNameSync = speakerNameSync;
    this._onNoteCreated = onNoteCreated;
    this._onNoteReindexed = onNoteReindexed;
    this._enqueueChildPipeline = enqueueChildPipeline;
    this._onNotesAwaitSplit = onNotesAwaitSplit;
    // Absent in the tests that construct this manager directly, and absent for
    // any caller with no local model available; both fall back to one call.
    this._resolveModelContext = resolveModelContext;
  }

  async run(noteId, options = {}) {
    const note = this._db.getNote(noteId);
    if (this._isHiddenNote(noteId, note)) return;
    this._emitStatus(noteId, "pipeline", "running");
    if (!note) {
      this._emitStatus(noteId, "retranscribe", "error", "Note not found");
      return;
    }

    const fromIndex = options.fromStep ? STEP_ORDER.indexOf(options.fromStep) : 0;
    let transcript = note.transcript;

    // Step 1: Re-transcribe
    if (fromIndex <= 0) {
      const result = await this._retranscribeStep(noteId, note);
      if (result.error) return;
      if (result.transcript) {
        transcript = result.transcript;
      }
    }

    if (fromIndex <= 1) {
      await this._splitAtMarksStep(noteId);
      await this._detectWeldedCallsStep(noteId);
    }

    // Step 3: Classify meeting type (non-fatal — errors don't halt pipeline)
    if (fromIndex <= 2) {
      try {
        const classifyResult = await this._runStep(noteId, "classify", () =>
          this._classifyMeetingType(noteId, this._transcriptAsOfNow(noteId, transcript))
        );
        if (!classifyResult.error && classifyResult.value) {
          this._db.updateNote(noteId, { meeting_type_id: classifyResult.value });
          this._broadcastNoteUpdate(noteId);
        }
      } catch (err) {
        debugLogger.warn(
          "Pipeline: classify step failed (non-fatal)",
          { noteId, error: err.message },
          "meeting"
        );
        this._emitStatus(noteId, "classify", "error", err.message);
      }
    }

    // Step 4: Generate title
    //
    // Guarded twice on purpose. The first check keeps "reprocess all meetings"
    // from spending one title call per note on the user's own API key only to
    // discard every result; the second closes the race the first cannot, since
    // re-transcription runs for minutes and the user can title the note in that
    // window.
    if (fromIndex <= 3) {
      if (await this._mayGenerateTitle(noteId)) {
        const titleNames = this._captureSpeakerNames(
          noteId,
          this._transcriptAsOfNow(noteId, transcript)
        );
        const titleResult = await this._runStep(noteId, "title", () =>
          this._generateTitle(noteId, this._transcriptAsOfNow(noteId, transcript))
        );
        if (titleResult.error) return;
        if (titleResult.value && (await this._mayGenerateTitle(noteId))) {
          const title = this._titleWithLandedRenames(noteId, titleResult.value, titleNames);
          this._db.updateNote(noteId, { title });
          this._stampGeneratedTitle(noteId, title);
          this._broadcastNoteUpdate(noteId);
        }
      } else {
        this._emitStatus(noteId, "title", "skipped");
      }
    }

    // Step 5: Generate notes
    if (fromIndex <= 4) {
      if (options.allowOverwrite !== true && (await this._notesAwaitSplit(noteId))) {
        this._emitAwaitingSplit(noteId);
      } else {
        const transcriptGeneratedFrom = this._transcriptAsOfNow(noteId, transcript);
        const speakerNames = this._captureSpeakerNames(noteId, transcriptGeneratedFrom);
        const notesResult = await this._runStep(noteId, "notes", () =>
          this._generateNotes(noteId, transcriptGeneratedFrom)
        );
        if (notesResult.error) return;
        if (notesResult.value) {
          this._db.updateNote(noteId, this._generatedNotesUpdate(notesResult.value));
          this._recordGeneratedSpeakerNames(noteId, speakerNames);
          this._broadcastNoteUpdate(noteId);
          this._rescheduleIfTranscriptMovedOn(noteId, transcriptGeneratedFrom);
        }
      }
    }

    this._emitStatus(noteId, "pipeline", "complete");
  }

  _isHiddenNote(noteId, note) {
    if (combinedIntoOf(note) == null) return false;
    debugLogger.info(
      "Pipeline: skipped a note hidden inside a combined note",
      { noteId, combinedInto: combinedIntoOf(note) },
      "meeting"
    );
    return true;
  }

  async runSingleStep(noteId, step, options = {}) {
    const note = this._db.getNote(noteId);
    if (this._isHiddenNote(noteId, note)) return;
    this._emitStatus(noteId, "pipeline", "running");
    if (!note) {
      this._emitStatus(noteId, step, "error", "Note not found");
      return;
    }

    const transcript = note.transcript || note.content;

    if (step === "notes" && options.onlyIfMissing === true && this._hasStoredNotes(note)) {
      debugLogger.info(
        "Pipeline: notes already exist, nothing to write",
        { noteId, reason: "only-if-missing" },
        "meeting"
      );
    } else if (
      step === "notes" &&
      options.allowOverwrite !== true &&
      (await this._notesAwaitSplit(noteId))
    ) {
      this._emitAwaitingSplit(noteId);
    } else if (step === "notes") {
      const speakerNames = this._captureSpeakerNames(noteId, transcript);
      const result = await this._runStep(noteId, "notes", () =>
        this._generateNotes(noteId, transcript)
      );
      if (
        !result.error &&
        result.value &&
        this._storedNotesAreStillMachineGenerated(noteId, options.allowOverwrite !== true)
      ) {
        this._db.updateNote(noteId, this._generatedNotesUpdate(result.value));
        this._recordGeneratedSpeakerNames(noteId, speakerNames);
        this._broadcastNoteUpdate(noteId);
      }
    } else if (step === "classify") {
      const result = await this._runStep(noteId, "classify", () =>
        this._classifyMeetingType(noteId, transcript)
      );
      if (!result.error && result.value) {
        this._db.updateNote(noteId, { meeting_type_id: result.value });
        this._broadcastNoteUpdate(noteId);
      }
    } else if (step === "title") {
      const titleGuarded = options.onlyIfTitleGenerated === true;
      if (titleGuarded && !this._titleStillGenerated(noteId)) {
        this._emitStatus(noteId, "title", "skipped");
        this._emitStatus(noteId, "pipeline", "complete");
        return;
      }
      const titleNames = this._captureSpeakerNames(noteId, transcript);
      const result = await this._runStep(noteId, "title", () =>
        this._generateTitle(noteId, transcript)
      );
      if (!result.error && result.value && (!titleGuarded || this._titleStillGenerated(noteId))) {
        const title = this._titleWithLandedRenames(noteId, result.value, titleNames);
        this._db.updateNote(noteId, { title });
        this._stampGeneratedTitle(noteId, title);
        this._broadcastNoteUpdate(noteId);
      }
    }

    this._emitStatus(noteId, "pipeline", "complete");
  }

  _titleStillGenerated(noteId) {
    const note = this._db.getNote(noteId);
    return (
      note?.title_generated_hash != null &&
      digestGeneratedNotes(note.title ?? "") === note.title_generated_hash
    );
  }

  _hasStoredNotes(note) {
    return Boolean(note && note.enhanced_content && String(note.enhanced_content).trim());
  }

  async _notesAwaitSplit(noteId) {
    try {
      if (!(await noteAwaitsSplit(this._db.getNote(noteId)))) return false;
      return this._db.getNote(noteId)?.call_split_dismissed !== 1;
    } catch (err) {
      debugLogger.warn(
        "Pipeline: could not check whether the recording waits for a split, writing the notes",
        { noteId, error: err.message },
        "meeting"
      );
      return false;
    }
  }

  _emitAwaitingSplit(noteId) {
    this._onNotesAwaitSplit?.(noteId);
    this._broadcast("post-call-pipeline-status", {
      noteId,
      step: "notes",
      status: "skipped",
      reason: "awaiting-split",
    });
    debugLogger.info(
      "Pipeline: notes wait for the recording to be split or kept as one",
      { noteId },
      "meeting"
    );
  }

  // Reads the note itself rather than trusting run()'s snapshot: re-transcription
  // can run for minutes with the large model, so that snapshot is long stale.
  //
  // Any failure answers "no". The database is closed when the app quits, which
  // can land inside a run this long, and an escaping exception would abandon
  // classify and notes with no terminal status — leaving the renderer on a
  // title:complete for a title that was never written.
  async _mayGenerateTitle(noteId) {
    try {
      const { isRegenerableNoteTitle } = await import("./regenerableNoteTitle.js");
      const note = this._db.getNote(noteId);
      if (!note) return false;

      let calendarEventName = null;
      if (note.calendar_event_id) {
        const event = this._db.getCalendarEventById?.(note.calendar_event_id);
        calendarEventName = event?.summary || null;
      }

      return isRegenerableNoteTitle(note.title, localizedTitlePlaceholders(), calendarEventName);
    } catch (err) {
      debugLogger.warn(
        "Pipeline: title guard could not read the note, keeping the existing title",
        { noteId, error: err.message },
        "meeting"
      );
      return false;
    }
  }

  setNotesRegenerationScheduler(scheduler) {
    this._notesRegenerationScheduler = scheduler;
  }

  _rescheduleIfTranscriptMovedOn(noteId, transcriptGeneratedFrom) {
    if (!this._notesRegenerationScheduler) return;
    try {
      if (
        speakerIndependentFingerprint(this._transcriptAsOfNow(noteId, transcriptGeneratedFrom)) ===
        speakerIndependentFingerprint(transcriptGeneratedFrom)
      ) {
        return;
      }
      debugLogger.info(
        "Pipeline: the transcript changed while notes were generating, scheduling a regeneration",
        { noteId },
        "meeting"
      );
      this._notesRegenerationScheduler.schedule(noteId);
    } catch (err) {
      debugLogger.warn(
        "Pipeline: could not compare the transcript after generating notes",
        { noteId, error: err.message },
        "meeting"
      );
    }
  }

  setNoteSpeakerNameSync(speakerNameSync) {
    this._speakerNameSync = speakerNameSync;
  }

  _speakerMappingsFor(noteId) {
    const mappings = {};
    for (const row of this._db.getSpeakerMappings?.(noteId) || []) {
      mappings[row.speaker_id] = row.display_name;
    }
    return mappings;
  }

  _captureSpeakerNames(noteId, transcript) {
    try {
      const segments = parseTranscriptSegments(transcript) || [];
      const previous = parseSpeakerNamesRecord(this._db.getNote(noteId)?.enhanced_speaker_names);
      return captureSpeakerNames(
        segments,
        this._speakerMappingsFor(noteId),
        i18nMain.t("transcript.speaker.you"),
        previous
      );
    } catch (err) {
      debugLogger.warn(
        "Pipeline: could not record the speaker names the notes are written with",
        { noteId, error: err.name },
        "meeting"
      );
      return null;
    }
  }

  _titleWithLandedRenames(noteId, title, snapshot) {
    if (!snapshot) return title;
    try {
      const segments = parseTranscriptSegments(this._db.getNote(noteId)?.transcript) || [];
      const plan = planRenames(
        snapshot,
        segments,
        this._speakerMappingsFor(noteId),
        i18nMain.t("transcript.speaker.you")
      );
      if (plan.pairs.length === 0) return title;
      return rewriteSpeakerNames(title, plan.pairs, {
        plain: true,
        protectedNames: recordLabels(snapshot, advanceRecord(snapshot, plan, segments)),
      }).text;
    } catch (err) {
      debugLogger.warn(
        "Pipeline: could not apply a speaker rename to the generated title",
        { noteId, error: err.name },
        "meeting"
      );
      return title;
    }
  }

  _recordGeneratedSpeakerNames(noteId, record) {
    try {
      this._speakerNameSync?.forgetBases(noteId);
      if (record) this._db.setNoteSpeakerNames?.(noteId, record);
    } catch (err) {
      debugLogger.warn(
        "Pipeline: could not store the speaker names the notes are written with",
        { noteId, error: err.message },
        "meeting"
      );
    }
    this._speakerNameSync?.request(noteId);
  }

  _stampGeneratedTitle(noteId, title) {
    try {
      this._db.setTitleGeneratedHash?.(noteId, digestGeneratedNotes(title));
    } catch (err) {
      debugLogger.warn(
        "Pipeline: could not stamp the generated title",
        { noteId, error: err.message },
        "meeting"
      );
    }
  }

  _generatedNotesUpdate(value) {
    const content = stripRemoteImages(normaliseGeneratedNotes(value));
    return {
      enhanced_content: content,
      enhanced_generated_hash: digestGeneratedNotes(content),
    };
  }

  _storedNotesAreStillMachineGenerated(noteId, requireMachineGenerated) {
    if (!requireMachineGenerated) return true;
    try {
      const stored = this._db.getNote(noteId);
      const content = stored?.enhanced_content;
      if (content == null) return true;
      if (digestGeneratedNotes(content) === stored.enhanced_generated_hash) {
        return true;
      }
      debugLogger.info(
        "Pipeline: keeping the stored notes, they are not the ones this app generated",
        { noteId, reason: "notes-not-machine-generated" },
        "meeting"
      );
      return false;
    } catch (err) {
      debugLogger.warn(
        "Pipeline: could not re-read the notes before writing, keeping the stored ones",
        { noteId, error: err.message },
        "meeting"
      );
      return false;
    }
  }

  async _runStep(noteId, step, fn) {
    this._emitStatus(noteId, step, "running");
    try {
      const value = await fn();
      this._emitStatus(noteId, step, "complete");
      return { value };
    } catch (err) {
      debugLogger.error(`Pipeline step ${step} failed`, { noteId, error: err.message }, "meeting");
      this._emitStatus(noteId, step, "error", err.message);
      return { error: err.message };
    }
  }

  async _splitAtMarksStep(noteId) {
    const stored = this._db.getRecordingMarks && this._db.getRecordingMarks(noteId);
    const marks = stored?.at ?? [];
    if (marks.length === 0) return;

    try {
      const { splitSafetyOf } = await import("./splitSafety.js");
      const note = this._db.getNote(noteId);
      const safety = splitSafetyOf(note);
      if (!safety.ok) {
        debugLogger.warn(
          "Pipeline: recording marks kept, this note's timing cannot be cut safely",
          { noteId, markCount: marks.length, reason: safety.reason },
          "meeting"
        );
        return;
      }

      const zeroMs = markZeroForNote(note, stored.zeros);
      if (zeroMs == null) {
        debugLogger.warn(
          "Pipeline: recording marks kept, the clock their offsets count from was not recorded",
          { noteId, markCount: marks.length },
          "meeting"
        );
        return;
      }

      const offsets = marks.map((at) => (at - zeroMs) / 1000);
      const clockMs = Number.isFinite(note.transcript_origin_ms) ? note.transcript_origin_ms : null;
      const { cutReportAt, cutPositionsForOffsets } = await import("./lineCut.js");
      const { splitNoteCalls } = require("./noteCallSplit.js");
      const cutsExpected = cutPositionsForOffsets(
        parseTranscriptSegments(note.transcript) ?? [],
        offsets,
        clockMs
      ).length;
      const result = await splitNoteCalls({
        databaseManager: this._db,
        noteId,
        reportFor: (segments) =>
          cutReportAt(segments, cutPositionsForOffsets(segments, offsets, clockMs)),
        onNoteCreated: (created) =>
          this._announceMarkCut(noteId, () => this._onNoteCreated?.(created)),
        onNoteChanged: (changed) =>
          this._announceMarkCut(noteId, () => {
            this._broadcast("note-updated", changed);
            this._onNoteReindexed?.(changed);
          }),
      });

      const childNoteIds = result.childNoteIds ?? [];
      for (const childNoteId of childNoteIds) {
        if (this._enqueueChildPipeline) this._enqueueChildPipeline(childNoteId);
      }

      if (childNoteIds.length === cutsExpected) {
        this._db.clearRecordingMarks(noteId);
      }
      debugLogger.info(
        "Pipeline: cut the recording at its marks",
        {
          noteId,
          markCount: marks.length,
          cutsExpected,
          childCount: childNoteIds.length,
          success: result.success,
          reason: result.reason,
        },
        "meeting"
      );
    } catch (err) {
      debugLogger.error(
        "Pipeline step splitCalls failed cutting at marks",
        { noteId, error: err.message },
        "meeting"
      );
    }
  }

  _announceMarkCut(noteId, announce) {
    try {
      announce();
    } catch (err) {
      debugLogger.warn(
        "Pipeline: announcing a cut at marks failed",
        { noteId, error: err.message },
        "meeting"
      );
    }
  }

  /**
   * @param {number} noteId
   * @returns {Promise<number>} how many calls the recording appears to hold
   */
  async _detectWeldedCallsStep(noteId) {
    try {
      const { detectCallBoundaries } = await import("./callBoundaries.js");
      const note = this._db.getNote(noteId);
      const segments = parseTranscriptSegments(note && note.transcript);
      const report = segments ? detectCallBoundaries(segments) : null;
      const boundaryCount = report && !report.refused ? report.boundaries.length : 0;

      if (boundaryCount === 0) {
        this._emitStatus(noteId, "splitCalls", "skipped");
        return 1;
      }

      const callCount = boundaryCount + 1;
      this._broadcast("post-call-pipeline-status", {
        noteId,
        step: "splitCalls",
        status: "complete",
        callCount,
      });
      debugLogger.info(
        "Pipeline: this recording looks like several calls, offering a split",
        { noteId, callCount },
        "meeting"
      );
      return callCount;
    } catch (err) {
      debugLogger.error(
        "Pipeline step splitCalls failed",
        { noteId, error: err.message },
        "meeting"
      );
      this._emitStatus(noteId, "splitCalls", "error", err.message);
      return 1;
    }
  }

  // Re-transcription must never trade a structured, speaker-labelled transcript for a
  // plain-text blob. The shared module either produces segments that preserve the
  // speaker identities or declines, and this step only persists the former.
  async _retranscribeStep(noteId, note) {
    if (isSliceOfSharedRecording(note)) {
      this._broadcast("post-call-pipeline-status", {
        noteId,
        step: "retranscribe",
        status: "skipped",
        reason: "transcript-is-slice",
      });
      return {};
    }

    const hasAudio = [note.system_audio_path, note.mic_audio_path].some(
      (audioPath) => audioPath && fs.existsSync(audioPath)
    );
    if (!hasAudio) {
      this._emitStatus(noteId, "retranscribe", "skipped");
      return {};
    }

    this._emitStatus(noteId, "retranscribe", "running");

    let result;
    try {
      result = await retranscribeNoteTranscript({
        note,
        whisperManager: this._whisper,
        diarizationManager: this._diarization,
        databaseManager: this._db,
        convertToWav: this._convertToWav,
        onSubStage: (subStage) => this._emitSubStage(noteId, "retranscribe", subStage),
        reloadNote: () => this._db.getNote(noteId),
      });
    } catch (err) {
      debugLogger.error(
        "Pipeline step retranscribe failed",
        { noteId, error: err.message },
        "meeting"
      );
      this._emitStatus(noteId, "retranscribe", "error", err.message);
      return { error: err.message };
    }

    if (result.outcome === "model-missing") {
      // Deliberately no "complete" here: the step has not run, and the note must stay
      // pending until the model download drains it.
      this._broadcast("post-call-pipeline-status", {
        noteId,
        step: "retranscribe",
        status: "pending",
      });
      return {};
    }

    if (result.outcome === "preserved") {
      this._db.updateNote(noteId, { retranscribe_outcome: result.reason });
      this._broadcast("post-call-pipeline-status", {
        noteId,
        step: "retranscribe",
        status: "complete",
        preserved: true,
        reason: result.reason,
      });
      this._broadcastNoteUpdate(noteId);
      // The kept transcript still covers every source, so it stays the better input for
      // the title, classification and notes that follow.
      return {};
    }

    const freshNote = this._db.getNote(noteId);
    if (
      isSliceOfSharedRecording(freshNote) ||
      !sameLineTexts(note.transcript, freshNote?.transcript)
    ) {
      debugLogger.info(
        "Re-transcription preserved: the note changed while it ran",
        { noteId },
        "meeting"
      );
      this._broadcast("post-call-pipeline-status", {
        noteId,
        step: "retranscribe",
        status: "complete",
        preserved: true,
        reason: "changed-during-retranscribe",
      });
      return {};
    }

    const previousTranscript = freshNote.transcript;
    this._db.updateNote(noteId, {
      transcript: result.transcript,
      retranscribe_outcome: null,
      transcript_origin_ms: null,
      transcript_origin_source: "unanchored",
    });
    this._db.reanchorSpeakerNames?.(noteId, previousTranscript, result.transcript);

    this._broadcast("post-call-pipeline-status", {
      noteId,
      step: "retranscribe",
      status: "complete",
      diff: computeTranscriptDiff(previousTranscript, result.transcript),
    });
    this._broadcastNoteUpdate(noteId);

    return { transcript: result.transcript };
  }

  async _generateTitle(noteId, transcript) {
    const config = this._getInferenceConfig();
    if (!config) return null;

    const { systemPrompt, budget } = await this._contextAwareBudget(
      config,
      this._buildTitlePrompt(noteId)
    );

    let title;
    try {
      title = await this._inference.processText(this._fencedDigest(noteId, transcript, budget), {
        ...config,
        systemPrompt,
        temperature: 0.3,
      });
    } catch (err) {
      if (err?.code !== "LOCAL_CONTEXT_EXCEEDED") throw err;
      debugLogger.warn(
        "Pipeline: title digest overran the local context, retrying smaller",
        { noteId, budget },
        "meeting"
      );
      title = await this._inference.processText(
        this._fencedDigest(noteId, transcript, LEGACY_DIGEST_CHARS),
        { ...config, systemPrompt, temperature: 0.3 }
      );
    }

    const cleaned = redactLabel(title).replace(/^["']|["']$/g, "");
    return cleaned.length > 0 && cleaned.length < 100 ? cleaned : null;
  }

  _buildTitlePrompt(noteId) {
    const typeName = this._meetingTypeName(noteId);
    return typeName
      ? `${TITLE_PROMPT}\n\nThis meeting has already been classified as "${typeName}". Let that shape the title.`
      : TITLE_PROMPT;
  }

  _meetingTypeName(noteId) {
    try {
      const typeId = this._db.getNote(noteId)?.meeting_type_id;
      if (!typeId) return null;
      return this._db.getMeetingType?.(typeId)?.name || null;
    } catch {
      return null;
    }
  }

  _userContext() {
    try {
      return this._db.getUserContext?.().general || "";
    } catch {
      return "";
    }
  }

  async _contextAwareBudget(config, basePrompt) {
    const plainBudget = await this._digestBudget(config, basePrompt);
    const block = formatUserContextBlock(this._userContext(), "general");
    if (!block) return { systemPrompt: basePrompt, budget: plainBudget };
    const withContext = await this._digestBudget(config, basePrompt + block);
    if (withContext >= MIN_DIGEST_CHARS) {
      return { systemPrompt: basePrompt + block, budget: withContext };
    }
    debugLogger.notice(
      "Pipeline: user context dropped for this call, it would starve the transcript digest",
      { contextChars: block.length, withContext, floor: MIN_DIGEST_CHARS },
      "meeting"
    );
    return { systemPrompt: basePrompt, budget: plainBudget };
  }

  async _digestBudget(config, systemPrompt) {
    const servedLocally =
      MainProcessInference.resolveProvider(config.provider, config.model) === "local";
    if (!servedLocally || !this._resolveModelContext) return CLOUD_DIGEST_CHARS;

    try {
      const { contextSize } = await this._resolveModelContext(config.model);
      const budgetTokens = Math.floor((contextSize || MIN_CONTEXT) * PROMPT_SHARE);
      const available =
        Math.floor(budgetTokens * CHARS_PER_TOKEN * DIGEST_BUDGET_MARGIN) - systemPrompt.length;
      return Math.max(0, Math.min(CLOUD_DIGEST_CHARS, available));
    } catch {
      return LEGACY_DIGEST_CHARS;
    }
  }

  _fencedDigest(noteId, transcript, budgetChars) {
    const token = createFenceToken();
    const frame = { name: "TRANSCRIPT", token, note: TRANSCRIPT_FENCE_NOTE };
    const overhead = fenceBlock({ ...frame, body: "" }).length;
    const digest = this._transcriptDigest(
      noteId,
      transcript,
      Math.max(0, budgetChars - overhead),
      token
    );
    return fenceBlock({ ...frame, body: digest });
  }

  _transcriptDigest(noteId, transcript, budgetChars, fenceToken) {
    const segments = this._transcriptSegments(noteId, transcript);
    const roster = this._participantRoster(segments);
    const rosterLine = roster ? `Participants: ${roster}\n\n` : "";

    const lines =
      segments.length > 0
        ? segments.map((s) => (s.label ? `${s.label}: ${s.text}` : s.text))
        : this._plainTextLines(this._flattenTranscript(noteId, transcript));

    const sampled = this._sampleLines(lines, Math.max(0, budgetChars - rosterLine.length));
    return redactUntrusted(`${rosterLine}${sampled}`, fenceToken).slice(
      0,
      Math.max(0, budgetChars)
    );
  }

  _participantRoster(segments) {
    const seen = [];
    for (const segment of segments) {
      if (segment.label && !seen.includes(segment.label)) seen.push(segment.label);
    }
    if (seen.length === 0) return "";

    const generic = new Set(
      [
        i18nMain.t("transcript.speaker.you"),
        i18nMain.t("transcript.speaker.others"),
        "You",
        "Others",
        "Unknown Speaker",
      ].filter(Boolean)
    );
    const isPlaceholder = (label) => /^Speaker \d+$/.test(label) || generic.has(label);
    const ordered = [...seen.filter((l) => !isPlaceholder(l)), ...seen.filter(isPlaceholder)];
    const shown = ordered.slice(0, MAX_ROSTER_NAMES);
    const rest = ordered.length - shown.length;
    return rest > 0 ? `${shown.join(", ")}, +${rest} others` : shown.join(", ");
  }

  // Sampling is line-granular, so a plain-text transcript needs at least three
  // lines before it has a middle and an end to sample at all. Blank lines are
  // dropped because an empty line would end a window early.
  _plainTextLines(text) {
    const lines = text.split("\n").filter((line) => line.trim());
    if (lines.length >= 3) return lines;

    const sentences = (text.match(/[^.!?]+[.!?]+\s*|[^.!?]+$/g) || [])
      .map((sentence) => sentence.trim())
      .filter(Boolean);
    if (sentences.length >= 3) return sentences;

    const width = Math.max(1, Math.ceil(text.length / 3));
    const windows = [];
    for (let start = 0; start < text.length; start += width) {
      windows.push(text.slice(start, start + width));
    }
    return windows.length > 0 ? windows : lines;
  }

  _sampleLines(lines, budgetChars) {
    const whole = lines.join("\n");
    if (whole.length <= budgetChars) return whole;

    const markers = "[BEGINNING]\n\n\n[MIDDLE]\n\n\n[END]\n".length;
    const share = Math.max(0, Math.floor((budgetChars - markers) / 3));

    // A window claims the lines it used so the next one cannot repeat them.
    // Without this a two-line transcript is sent three times over.
    const claimed = new Set();
    const take = (from, step) => {
      const picked = [];
      let used = 0;
      for (let i = from; i >= 0 && i < lines.length && used < share; i += step) {
        if (claimed.has(i)) break;
        claimed.add(i);
        // Cut inside the line rather than taking it whole: a plain-text
        // transcript with no newlines is ONE line, and letting the first line
        // through unconditionally would spend the entire context on it.
        const line = lines[i].slice(0, share - used);
        if (!line) break;
        picked.push(line);
        used += line.length + 1;
      }
      return step < 0 ? picked.reverse() : picked;
    };

    const beginning = take(0, 1);
    const end = take(lines.length - 1, -1);
    const middle = take(Math.floor(lines.length / 2), 1);

    return (
      `[BEGINNING]\n${beginning.join("\n")}\n\n` +
      `[MIDDLE]\n${middle.join("\n")}\n\n` +
      `[END]\n${end.join("\n")}`
    );
  }

  async _classifyMeetingType(noteId, transcript) {
    // Skip if meeting_type_id is already set (calendar auto-map or user selection)
    const note = this._db.getNote(noteId);
    if (note?.meeting_type_id) {
      debugLogger.info(
        "Pipeline: classify skipped — meeting_type_id already set",
        { noteId, meetingTypeId: note.meeting_type_id },
        "meeting"
      );
      return null;
    }

    const types = this._db.getMeetingTypes();
    if (!types || types.length === 0) return null;

    const text = this._flattenTranscript(noteId, transcript);

    // Try LLM classification first
    const config = this._getInferenceConfig();
    if (config) {
      try {
        const typeList = types.map((t) => `- "${t.name}" (id: ${t.id})`).join("\n");
        const classifyPrompt = `You are a meeting classifier. Given the transcript excerpt below, determine which meeting type it best matches from this list:

${typeList}

Reply with ONLY the numeric id of the best matching meeting type. If none match well, reply with "none".`;

        const { systemPrompt: classifySystemPrompt, budget: classifyBudget } =
          await this._contextAwareBudget(config, classifyPrompt);
        const result = await this._inference.processText(
          this._fencedDigest(noteId, transcript, classifyBudget),
          { ...config, systemPrompt: classifySystemPrompt, temperature: 0 }
        );

        const match = result.trim().match(/^\d+$/);
        const matchedId = match ? parseInt(match[0], 10) : NaN;
        if (!isNaN(matchedId) && types.some((t) => t.id === matchedId)) {
          debugLogger.info(
            "Pipeline: LLM classified meeting type",
            { noteId, meetingTypeId: matchedId },
            "meeting"
          );
          return matchedId;
        }
        debugLogger.info(
          "Pipeline: LLM returned no match or invalid id",
          { noteId, raw: result.trim().slice(0, 50) },
          "meeting"
        );
      } catch (llmErr) {
        debugLogger.warn(
          "Pipeline: LLM classification failed, falling back to keywords",
          { noteId, error: llmErr.message },
          "meeting"
        );
      }
    }

    // Fallback: keyword_rules matching against transcript content
    const lowerText = text.toLowerCase();
    for (const type of types) {
      if (!type.keyword_rules) continue;
      try {
        const keywords = JSON.parse(type.keyword_rules);
        if (
          Array.isArray(keywords) &&
          keywords.some((kw) => lowerText.includes(kw.toLowerCase()))
        ) {
          debugLogger.info(
            "Pipeline: keyword-matched meeting type",
            { noteId, meetingTypeId: type.id, typeName: type.name },
            "meeting"
          );
          return type.id;
        }
      } catch {
        continue;
      }
    }

    debugLogger.info("Pipeline: no meeting type matched", { noteId }, "meeting");
    return null;
  }

  async _generateNotes(noteId, transcript) {
    const config = this._getInferenceConfig();
    if (!config) return null;

    const note = this._db.getNote(noteId);
    const meetingType = note?.meeting_type_id
      ? this._db.getMeetingType(note.meeting_type_id)
      : null;
    let systemPrompt = GENERIC_NOTES_PROMPT;
    if (meetingType?.template) systemPrompt = buildTypedNotesPrompt(meetingType);
    const userContext = this._userContext();

    const text = this._flattenTranscript(noteId, transcript);

    // `resolveProvider` and not `config.provider`: Settings has been observed
    // persisting a model family ("gemma") into the provider field, and a local
    // model down the single-call path is the failure this method exists to fix.
    const servedLocally =
      MainProcessInference.resolveProvider(config.provider, config.model) === "local";

    if (servedLocally && this._resolveModelContext) {
      const startedAt = Date.now();
      const debrief = await this._tryDebrief({
        noteId,
        config,
        transcript,
        meetingTypeTemplate: meetingType?.template || null,
        userContext,
      });
      if (debrief != null) return debrief;
      // Whatever the debrief attempt spent comes out of the chunked path's budget,
      // so trying the better notes first can never make the worst case worse than
      // it was before this existed.
      const remainingMs = Math.max(
        NOTES_CHUNKED_RESERVE_MS,
        NOTES_TOTAL_BUDGET_MS - (Date.now() - startedAt)
      );
      return this._generateNotesInPasses({
        noteId,
        config,
        systemPrompt,
        userContext,
        transcript,
        text,
        deadlineMs: remainingMs,
      });
    }

    // A cloud model has context to spare, so it takes one call — but it no longer
    // takes only the first 8000 characters, which quietly ended every note at
    // about the 25-minute mark.
    return this._inference.processText(
      fenceBlock({
        name: "TRANSCRIPT",
        token: createFenceToken(),
        body: text,
        note: TRANSCRIPT_FENCE_NOTE,
      }),
      {
        ...config,
        systemPrompt:
          systemPrompt + fitUserContextBlock(userContext, "general", { budgetTokens: Infinity }),
      }
    );
  }

  async _tryDebrief({ noteId, config, transcript, meetingTypeTemplate, userContext = "" }) {
    const segments = this._transcriptSegments(noteId, transcript);
    if (segments.length === 0) {
      debugLogger.notice(
        "Pipeline: debrief skipped, the transcript has no speaker segments",
        { noteId },
        "meeting"
      );
      return null;
    }

    if (!resolveRecorderLabel(segments)) {
      debugLogger.notice(
        "Pipeline: debrief skipped, nobody in the transcript is the recorder",
        { noteId, segments: segments.length },
        "meeting"
      );
      return null;
    }

    if (segments.every((segment) => segment.timestamp === 0)) {
      debugLogger.notice(
        "Pipeline: debrief skipped, the transcript carries no timings to cite",
        { noteId, segments: segments.length },
        "meeting"
      );
      return null;
    }

    const prepared = prepareDebriefSegments(segments, i18nMain.t("transcript.speaker.you"), [
      userContext,
      meetingTypeTemplate,
    ]);
    const { segments: debriefSegments, recorderLabel } = prepared;

    const { contextSize, isGpuBackend } = await this._resolveModelContext(config.model);

    // The debrief sends a prompt of up to contextSize * PROMPT_SHARE nineteen
    // times. On CPU a prefill that size takes minutes and overruns llama-server's
    // per-request timeout, which is classified slow, exhausts its two attempts and
    // ends the step in an error -- where the chunked path, which divides its chunk
    // budget by four for exactly this reason (transcriptPassChunker's
    // CPU_CHUNK_DIVISOR), still produces notes.
    if (!isGpuBackend) {
      debugLogger.notice(
        "Pipeline: debrief skipped, a CPU backend cannot afford nineteen full-context prefills",
        { noteId, contextSize },
        "meeting"
      );
      return null;
    }

    const budgetTokens = Math.floor((contextSize || MIN_CONTEXT) * PROMPT_SHARE);
    const sectionTokens = estimatePromptTokens(
      buildSectionPrompt(
        renderDebriefTranscript(debriefSegments),
        DEBRIEF_WORST_CASE_ANALYSIS,
        longestDebriefSectionInstruction(meetingTypeTemplate),
        recorderLabel
      )
    );
    const contextBlock = fitUserContextBlock(userContext, "general", {
      budgetTokens,
      reservedTokens: sectionTokens + estimatePromptTokens(debriefSystemPrompt(recorderLabel)),
    });
    const debriefSystem = debriefSystemPrompt(recorderLabel, contextBlock);
    const largestPromptTokens = sectionTokens + estimatePromptTokens(debriefSystem);
    if (largestPromptTokens > budgetTokens) {
      debugLogger.notice(
        "Pipeline: debrief skipped, its largest prompt does not fit the context",
        { noteId, largestPromptTokens, budgetTokens, contextSize },
        "meeting"
      );
      return null;
    }

    const timing = debriefTiming(largestPromptTokens);
    if (!timing.affordable) {
      debugLogger.notice(
        "Pipeline: debrief skipped, its first prefill would leave the chunked path too little time",
        { noteId, largestPromptTokens, deadlineMs: timing.deadlineMs, contextSize },
        "meeting"
      );
      return null;
    }

    const debriefTranscript = renderDebriefTranscript(debriefSegments);
    const todoTiming = isEnglishTranscript(debriefTranscript)
      ? todoPassTiming(planTodoPass(debriefTranscript, recorderLabel))
      : null;

    let reportedSubStage = null;
    try {
      const result = await runMeetingDebrief({
        infer: (prompt, options) =>
          this._inference.processText(prompt, {
            ...config,
            ...options,
            requestTimeoutMs: options?.requestTimeoutMs ?? timing.requestTimeoutMs,
          }),
        deadlineMs: timing.deadlineMs,
        overallCapMs: NOTES_TOTAL_BUDGET_MS - NOTES_CHUNKED_RESERVE_MS,
        todoBudgetMs: todoTiming?.budgetMs,
        todoRequestTimeoutMs: todoTiming?.requestTimeoutMs,
        prepared,
        meetingTypeTemplate,
        userContextBlock: contextBlock,
        onProgress: ({ phase }) => {
          const subStage = debriefSubStageFor(phase);
          if (subStage === reportedSubStage) return;
          reportedSubStage = subStage;
          this._emitSubStage(noteId, "notes", subStage);
        },
      });

      debugLogger.notice(
        "Pipeline: notes generated as a meeting debrief",
        {
          noteId,
          kind: result.kind,
          calls: result.calls,
          todoPass: result.todoStats,
          skipped: result.skipped,
          failedProbes: result.failedProbes,
          unverifiedQuotes: result.unverifiedQuotes,
          invalidTimestamps: result.invalidTimestamps,
          removedActionItems: result.removedActionItems,
          dedupedCommitments: result.dedupedCommitments,
          reanchoredCitations: result.reanchoredCitations,
          droppedSentences: result.droppedSentences,
          strippedLabels: result.strippedLabels,
          droppedDuplicateItems: result.droppedDuplicateItems,
          normalisedRanges: result.normalisedRanges,
          misattributedQuotes: result.misattributedQuotes,
          restoredRecorderLabels: result.restoredRecorderLabels,
          unrestoredRecorderLabels: result.unrestoredRecorderLabels,
          recorderLabel,
          contextSize,
          largestPromptTokens,
          requestTimeoutMs: timing.requestTimeoutMs,
          deadlineMs: timing.deadlineMs,
        },
        "meeting"
      );
      return result.text;
    } catch (err) {
      if (DEBRIEF_PROPAGATED_ERROR_CODES.has(err?.code)) throw err;
      debugLogger.warn(
        "Pipeline: debrief did not apply, falling back to the chunked path",
        { noteId, code: err?.code || null, error: err.message },
        "meeting"
      );
      return null;
    }
  }

  /**
   * Extracts from each chunk of the transcript, then writes the notes once from
   * everything extracted. A meeting longer than the local model's context is the
   * normal case, not an error.
   */
  async _generateNotesInPasses({
    noteId,
    config,
    systemPrompt,
    userContext = "",
    transcript,
    text,
    deadlineMs,
  }) {
    const { contextSize, isGpuBackend } = await this._resolveModelContext(config.model);
    const segments = this._transcriptSegments(noteId, transcript);

    const result = await runNoteAction({
      systemPrompt,
      userContext,
      segments,
      // Chunking the same text twice would double it into the compose step.
      noteContent: segments.length > 0 ? "" : text,
      contextSize,
      isGpuBackend,
      ...(deadlineMs == null ? {} : { deadlineMs }),
      infer: (prompt, options) => this._inference.processText(prompt, { ...config, ...options }),
    });

    debugLogger.notice(
      "Pipeline: notes generated over multiple passes",
      {
        noteId,
        passes: result.passes,
        partial: result.partial,
        gapCount: result.gapCount,
        contextSize,
      },
      "meeting"
    );

    return result.text;
  }

  /**
   * The transcript as speaker-labelled segments, or an empty array when it is
   * plain text. Segments chunk on speaker turns; plain text can only chunk on
   * sentences.
   */
  _transcriptSegments(noteId, transcript) {
    if (typeof transcript !== "string" || !transcript.startsWith("[")) return [];
    try {
      const parsed = JSON.parse(transcript);
      if (!Array.isArray(parsed)) return [];
      const speakerMappings = buildSpeakerMappings(this._db, noteId);
      const offsets = segmentOffsetsSeconds(parsed, this._transcriptOriginMs(noteId));
      return parsed
        .map((s, index) => ({
          label: redactLabel(resolveSpeaker(s, speakerMappings)),
          text: String(s.text ?? ""),
          timestamp: offsets[index],
          speaker: s.speaker,
          source: s.source,
        }))
        .filter((s) => s.text.trim());
    } catch {
      return [];
    }
  }

  _transcriptOriginMs(noteId) {
    try {
      const origin = this._db.getNote(noteId)?.transcript_origin_ms;
      return Number.isFinite(origin) ? origin : null;
    } catch {
      return null;
    }
  }

  _transcriptAsOfNow(noteId, snapshot) {
    try {
      return this._db.getNote(noteId)?.transcript || snapshot;
    } catch {
      return snapshot;
    }
  }

  _getInferenceConfig() {
    const provider = process.env.NOTE_FORMATTING_PROVIDER;
    const model = process.env.NOTE_FORMATTING_MODEL;
    if (!provider || !model) {
      debugLogger.warn(
        "Pipeline: no noteFormatting provider/model configured, skipping AI step",
        {},
        "meeting"
      );
      return null;
    }
    return { provider, model, temperature: 0.3 };
  }

  _flattenTranscript(noteId, transcript) {
    if (typeof transcript !== "string") return String(transcript);
    if (!transcript.startsWith("[")) return transcript;
    try {
      const segments = JSON.parse(transcript);
      const speakerMappings = buildSpeakerMappings(this._db, noteId);
      return segments
        .map((s) => {
          const speaker = redactLabel(resolveSpeaker(s, speakerMappings));
          return speaker ? `${speaker}: ${s.text}` : s.text;
        })
        .join("\n");
    } catch {
      return transcript;
    }
  }

  _emitStatus(noteId, step, status, error = null) {
    const payload = { noteId, step, status };
    if (error) payload.error = error;
    this._broadcast("post-call-pipeline-status", payload);
  }

  _emitSubStage(noteId, step, subStage) {
    this._broadcast("post-call-pipeline-status", {
      noteId,
      step,
      status: "running",
      subStage,
    });
  }

  _broadcastNoteUpdate(noteId) {
    const note = this._db.getNote(noteId);
    if (note) this._broadcast("note-updated", note);
  }
}

module.exports = {
  PostCallPipelineManager,
  GENERIC_NOTES_PROMPT,
  buildTypedNotesPrompt,
  STEP_ORDER,
  isPipelineStep,
  isSliceOfSharedRecording,
  localizedTitlePlaceholders,
  DEBRIEF_PROPAGATED_ERROR_CODES,
  debriefTiming,
  debriefSectionInstructionCandidates,
  longestDebriefSectionInstruction,
  DEBRIEF_WORST_CASE_ANALYSIS,
};

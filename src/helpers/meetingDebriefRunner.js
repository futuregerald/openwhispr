const {
  PROBES,
  SECTIONS,
  ANALYSIS_LABELS,
  KIND_MAX_TOKENS,
  KIND_TEMPERATURE,
  appliesToKind,
  debriefSystemPrompt,
  buildKindPrompt,
  buildProbePrompt,
  buildSectionPrompt,
  gapsInstruction,
  topicsInstruction,
  renderDebriefTranscript,
  resolveRecorderLabel,
} = require("./meetingDebriefPrompts");
const {
  consolidateActionItems,
  dropForbiddenSentences,
  dropDuplicateListItems,
  restoreRecorderLabel,
} = require("./debriefSectionCleanup");
const {
  runnerError,
  throwIfPastDeadline,
  throwIfAborted,
  runPass,
  SLOW_ATTEMPTS,
  BACKOFF_MS,
} = require("./inferencePassGuards");
const { classifyInferenceError } = require("./inferenceErrorClass");
const { verifyDebriefSection } = require("./meetingDebriefVerify");
const { isEnglishTranscript } = require("./todoPassPrompts");
const {
  runTodoPass,
  planTodoPass,
  todoPassTiming,
  emptyTodoStats,
  renderCommitmentsBody,
  renderCommitmentsAnalysis,
  restoreRowsRecorder,
  TODO_MAX_BUDGET_MS,
} = require("./todoPass");

// 10 minutes, not the 30 the chunk-and-fold runner uses: this pipeline's pass
// count is fixed at 19 rather than growing with the transcript, and the slowest
// of 16 measured runs finished in 149s. It is also the only bound on a machine
// that starts swapping mid-run, because throwIfDegrading cannot be used here --
// across those same 16 healthy runs the worst pass-versus-median ratio was 3.76
// against the guard's threshold of 4, so it would abort healthy runs.
const DEFAULT_DEADLINE_MS = 10 * 60 * 1000;
const UNCLASSIFIED_KIND = "other";
const ABSENT_PROBE_ANSWER = "nothing";
const TOPICS_SECTION = "topics";
const GAPS_SECTION = "gaps";
const EMPTY_SECTION_BODY = "NONE";
const COMMITMENTS_SECTION = "commitments";
const COMMITMENT_PROBE = "p_commit";

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const stripEchoedHeading = (text, heading) =>
  text.replace(
    new RegExp(
      `^\\s*(#+\\s*)?\\**${escapeRegExp(heading.replace(/^#+\s*/, ""))}\\**:?\\s*\\n`,
      "i"
    ),
    ""
  );

const composeAnalysis = (answers) =>
  ANALYSIS_LABELS.map(
    ([label, probeName]) =>
      `${label}:\n${String(answers[probeName] ?? "").trim() || ABSENT_PROBE_ANSWER}`
  ).join("\n\n");

const rethrowIfFatal = (error) => {
  if (classifyInferenceError(error) === "fatal") throw error;
};

const exhaustedBySlowness = (error) =>
  error?.code === "LOCAL_MULTIPASS_FAILED" &&
  classifyInferenceError({ code: error.details?.cause, message: error.message }) === "slow";

const instructionFor = (section, meetingTypeTemplate, kind) => {
  if (section.name === TOPICS_SECTION) return topicsInstruction(meetingTypeTemplate);
  if (section.name === GAPS_SECTION) return gapsInstruction(kind);
  return section.instruction;
};

function passFallbackReason(stats) {
  if (stats.candidates === 0) return null;
  if (stats.judged === 0) return "failed";
  if (stats.truncated) return "truncated";
  if (stats.unjudged > 0) return "unjudged";
  return null;
}

async function runMeetingDebrief({
  infer,
  prepared = null,
  segments: plainSegments = [],
  restoreTo: plainRestoreTo = null,
  meetingTypeTemplate = null,
  userContextBlock = "",
  onProgress = null,
  signal = null,
  // MUST have this default. Without it the first transient failure in production
  // throws `TypeError: sleep is not a function` on the backoff path instead of
  // retrying, and the caller then discards a ~100 s run.
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  deadlineMs = DEFAULT_DEADLINE_MS,
  todoBudgetMs = TODO_MAX_BUDGET_MS,
  todoRequestTimeoutMs = null,
  overallCapMs = null,
  now = () => Date.now(),
}) {
  const startedAt = now();
  const segments = prepared ? prepared.segments : plainSegments;
  const restoreTo = prepared ? prepared.restoreTo : plainRestoreTo;
  const transcript = renderDebriefTranscript(segments);
  if (!transcript) throw runnerError("Nothing to process", "LOCAL_CONTEXT_EXCEEDED");

  const recorderLabel = resolveRecorderLabel(segments);
  const systemPrompt = debriefSystemPrompt(recorderLabel, userContextBlock);
  const isEnglish = isEnglishTranscript(transcript);
  const todoPlan = isEnglish ? planTodoPass(transcript, recorderLabel) : null;
  const todoTiming = todoPlan ? todoPassTiming(todoPlan) : null;
  const oneBatchMs = todoRequestTimeoutMs ?? todoTiming?.requestTimeoutMs ?? null;
  const roomForPassMs =
    overallCapMs == null || oneBatchMs == null
      ? Infinity
      : overallCapMs -
        (now() - startedAt) -
        deadlineMs -
        (SLOW_ATTEMPTS * oneBatchMs + BACKOFF_MS[0]);
  const passBudgetMs = Math.min(todoBudgetMs, roomForPassMs);
  const plannedPassMs = todoTiming ? Math.min(todoTiming.budgetMs, todoBudgetMs) : 0;
  const noRoomForPass =
    Boolean(todoPlan) && todoPlan.candidates > 0 && passBudgetMs < plannedPassMs;
  const runsTodoPass = isEnglish && !noRoomForPass;
  let totalPasses = 1 + PROBES.length + SECTIONS.length + (runsTodoPass ? todoPlan.batches - 2 : 0);
  let donePasses = 0;
  let calls = 0;
  let debriefStartedAt = startedAt;

  const beforePass = (phase) => {
    throwIfAborted(signal);
    throwIfPastDeadline({
      now,
      startedAt: debriefStartedAt,
      deadlineMs,
      currentPass: donePasses,
      totalPasses,
    });
    throwIfPastDeadline({
      now,
      startedAt,
      deadlineMs: overallCapMs,
      currentPass: donePasses,
      totalPasses,
    });
    onProgress?.({ phase, done: donePasses, total: totalPasses });
  };

  const inferPass = (prompt, options) => {
    calls += 1;
    return runPass({ infer, prompt, options, sleep, signal });
  };

  let todo = null;
  let todoRows = [];
  let commitmentsFromPass = false;
  if (noRoomForPass) {
    todo = { rows: [], stats: emptyTodoStats(todoPlan.candidates) };
    todo.stats.unjudged = todoPlan.candidates;
    todo.stats.fallbackReason = "no-room";
  } else if (runsTodoPass) {
    todo = await runTodoPass({
      transcript,
      recorderLabel,
      inferPass,
      now,
      budgetMs: passBudgetMs,
      requestTimeoutMs: oneBatchMs,
      beforeBatch: () => {
        throwIfAborted(signal);
        onProgress?.({ phase: "todo", done: donePasses, total: totalPasses });
      },
      afterBatch: () => {
        donePasses += 1;
      },
    });
    todo.stats.fallbackReason = passFallbackReason(todo.stats);
    commitmentsFromPass = todo.stats.fallbackReason === null;
    if (!commitmentsFromPass) totalPasses += 2;
    todoRows = todo.rows;
    debriefStartedAt = now();
  }

  beforePass("kind");
  let kind = UNCLASSIFIED_KIND;
  try {
    const { text } = await inferPass(buildKindPrompt(transcript, recorderLabel), {
      systemPrompt,
      maxTokens: KIND_MAX_TOKENS,
      temperature: KIND_TEMPERATURE,
    });
    if (text) kind = text;
  } catch (error) {
    rethrowIfFatal(error);
    if (exhaustedBySlowness(error)) throw error;
  }
  donePasses += 1;

  const answers = {};
  if (commitmentsFromPass) {
    const analysisText = renderCommitmentsAnalysis(todoRows);
    if (analysisText) answers[COMMITMENT_PROBE] = analysisText;
  }
  let failedProbes = 0;
  for (const probe of PROBES) {
    if (commitmentsFromPass && probe.name === COMMITMENT_PROBE) continue;
    if (appliesToKind(probe.when, kind)) {
      beforePass("probing");
      const { text } = await inferPass(
        buildProbePrompt(transcript, probe.instruction, recorderLabel, probe.bullets),
        { systemPrompt, maxTokens: probe.maxTokens, temperature: probe.temperature }
      );
      if (text == null) failedProbes += 1;
      else answers[probe.name] = text;
    }
    donePasses += 1;
  }

  const analysis = composeAnalysis(answers);
  const written = [];
  const skipped = [];
  let unverifiedQuotes = 0;
  let invalidTimestamps = 0;
  let reanchoredCitations = 0;
  let droppedSentences = 0;
  let strippedLabels = 0;
  let droppedDuplicateItems = 0;
  let normalisedRanges = 0;
  let misattributedQuotes = 0;
  let restoredRecorderLabels = 0;
  let unrestoredRecorderLabels = 0;

  for (const section of SECTIONS) {
    if (commitmentsFromPass && section.name === COMMITMENTS_SECTION) {
      const rows = restoreTo ? restoreRowsRecorder(todoRows, recorderLabel, restoreTo) : todoRows;
      written.push({
        name: section.name,
        heading: section.heading,
        body: renderCommitmentsBody(rows),
        fromTodoPass: true,
      });
      continue;
    }
    if (appliesToKind(section.when, kind)) {
      beforePass("writing");
      const { text } = await inferPass(
        buildSectionPrompt(
          transcript,
          analysis,
          instructionFor(section, meetingTypeTemplate, kind),
          recorderLabel
        ),
        { systemPrompt, maxTokens: section.maxTokens, temperature: section.temperature }
      );
      const stripped = text == null ? "" : stripEchoedHeading(text, section.heading).trim();
      const verified = verifyDebriefSection(stripped, transcript, userContextBlock, {
        checkAttribution: Boolean(restoreTo),
      });
      unverifiedQuotes += verified.unverifiedQuotes;
      invalidTimestamps += verified.invalidTimestamps;
      reanchoredCitations += verified.reanchoredCitations;
      normalisedRanges += verified.normalisedRanges;
      misattributedQuotes += verified.misattributedQuotes;
      const filtered = dropForbiddenSentences(verified.text.trim(), {
        templateText: meetingTypeTemplate,
      });
      droppedSentences += filtered.droppedSentences;
      strippedLabels += filtered.strippedLabels;
      const restored = restoreTo
        ? restoreRecorderLabel(filtered.text, recorderLabel, restoreTo)
        : { text: filtered.text, restored: 0, unrestored: 0 };
      restoredRecorderLabels += restored.restored;
      unrestoredRecorderLabels += restored.unrestored;
      const deduped = dropDuplicateListItems(restored.text.trim());
      droppedDuplicateItems += deduped.removed;
      const body = deduped.text.trim();
      if (body && body.toUpperCase() !== EMPTY_SECTION_BODY) {
        written.push({ name: section.name, heading: section.heading, body });
      } else {
        skipped.push(section.name);
      }
    }
    donePasses += 1;
  }

  if (written.every((section) => section.fromTodoPass)) {
    // Deliberately not LOCAL_MULTIPASS_FAILED, which the caller propagates. This
    // line is only reachable when every section failed GENUINELY -- a broken
    // server exhausts its retries inside runPass and throws from the first
    // section, never arriving here. A genuine failure is the caller's signal to
    // fall back, so the user still gets notes from the chunked path instead of an
    // error and nothing.
    throw runnerError("Every section of the meeting debrief failed", "LOCAL_DEBRIEF_UNUSABLE", {
      skipped,
    });
  }

  const consolidated = consolidateActionItems(written, {
    stripDuplicatesOnly: commitmentsFromPass,
  });

  return {
    text: consolidated.sections
      .map((section) => `${section.heading}\n\n${section.body}`)
      .join("\n\n"),
    calls,
    skipped,
    failedProbes,
    kind,
    unverifiedQuotes,
    invalidTimestamps,
    reanchoredCitations,
    droppedSentences,
    strippedLabels,
    droppedDuplicateItems,
    normalisedRanges,
    misattributedQuotes,
    restoredRecorderLabels,
    unrestoredRecorderLabels,
    todoStats: todo ? todo.stats : null,
    commitmentsSource: commitmentsFromPass ? "pass" : "legacy",
    removedActionItems: consolidated.removedActionItems,
    dedupedCommitments: consolidated.dedupedCommitments,
  };
}

module.exports = { runMeetingDebrief, DEBRIEF_DEFAULT_DEADLINE_MS: DEFAULT_DEADLINE_MS };

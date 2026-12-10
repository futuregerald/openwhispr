const {
  TODO_BATCH_SIZE,
  TODO_SYSTEM_PROMPT,
  FIRST_PERSON_FUTURE,
  buildTodoCandidates,
  todoSpeakerLabels,
  buildTodoBatchPrompt,
  todoBatchMaxTokens,
  parseTodoAnswer,
  sanitiseTodoText,
} = require("./todoPassPrompts");
const { classifyInferenceError } = require("./inferenceErrorClass");
const { estimatePromptTokens } = require("./llamaContext");
const { restoreRecorderLabel } = require("./debriefSectionCleanup");

const TODO_ANALYSIS_MAX_CHARS = 4500;
const TODO_MAX_BUDGET_MS = 8 * 60 * 1000;
const TODO_MIN_REQUEST_TIMEOUT_MS = 60 * 1000;
const TODO_PREFILL_TOKENS_PER_SECOND = 200;
const TODO_GEN_ALLOWANCE_MS = 10 * 1000;
const TODO_DECODE_TOKENS_PER_SECOND = 10;
const TODO_TIME_MARGIN = 1.5;
const TODO_OWNER_CHARS = 60;
const TODO_WHAT_WORDS = 15;
const TODO_WHAT_CHARS = 120;
const TODO_WHEN_CHARS = 40;
const NONE_MADE = "None made.";

const DEFAULT_DEADLINES = new Set([
  "now",
  "-",
  "none",
  "n/a",
  "not stated",
  "unspecified",
  "after the call",
  "after the meeting",
  "in the future",
]);
const DEADLINE_FILLER = new Set(
  "a an the of in on at to by for and or this that my our".split(" ")
);

const TIME_WORD = new RegExp(
  [
    "\\b(?:today|tonight|tomorrow|yesterday|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\\b",
    "\\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\\b",
    "\\b(?:day|days|date|time|week|weeks|weekend|month|months|year|years|quarter|morning|afternoon|evening|noon|midnight|eod|eow|next|soon|later)\\b",
    "\\d+\\s*(?:am|pm|h|hr|hrs|hours?|mins?|minutes?|days?|weeks?|months?|years?|st|nd|rd|th)\\b",
    "\\bq[1-4]\\b",
  ].join("|"),
  "iu"
);

const labelKey = (label) =>
  String(label ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

const wordsOf = (text) =>
  String(text ?? "")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

function statedDeadline(when, candidate) {
  if (!when) return null;
  const normal = wordsOf(when).join(" ");
  if (
    !normal ||
    DEFAULT_DEADLINES.has(normal) ||
    DEFAULT_DEADLINES.has(String(when).trim().toLowerCase())
  ) {
    return null;
  }
  if (!TIME_WORD.test(normal)) return null;
  const content = wordsOf(when).filter((word) => !DEADLINE_FILLER.has(word));
  if (content.length === 0) return null;
  const said = new Set(wordsOf(`${candidate.line} ${candidate.after ?? ""}`));
  return content.every((word) => said.has(word)) ? when : null;
}

const emptyStats = (candidates) => ({
  candidates,
  batches: 0,
  retried: 0,
  unjudged: 0,
  malformed: 0,
  extraLines: 0,
  ownerFallbacks: 0,
  yes: 0,
  judged: 0,
  truncated: false,
  truncatedReason: null,
  fallbackReason: null,
});

const isResolved = (verdict) => verdict?.kind === "yes" || verdict?.kind === "no";

async function runTodoPass({
  transcript,
  recorderLabel,
  fenceToken,
  inferPass,
  beforeBatch = null,
  afterBatch = null,
  now = () => Date.now(),
  budgetMs = TODO_MAX_BUDGET_MS,
  requestTimeoutMs = null,
}) {
  const candidates = buildTodoCandidates(transcript);
  const stats = emptyStats(candidates.length);
  if (candidates.length === 0) return { rows: [], stats };

  const labels = todoSpeakerLabels(transcript);
  const startedAt = now();
  const verdicts = candidates.map(() => null);
  let stopped = null;

  const send = async (indexes) => {
    const batch = indexes.map((index) => candidates[index]);
    beforeBatch?.();
    const options = {
      systemPrompt: TODO_SYSTEM_PROMPT,
      maxTokens: todoBatchMaxTokens(batch.length),
      temperature: 0,
    };
    if (requestTimeoutMs != null) options.requestTimeoutMs = requestTimeoutMs;
    let text;
    try {
      ({ text } = await inferPass(
        buildTodoBatchPrompt(batch, labels, recorderLabel, fenceToken),
        options
      ));
    } catch (error) {
      if (classifyInferenceError(error) === "fatal") throw error;
      stopped = error?.code || "error";
      return;
    }
    afterBatch?.();
    if (text == null) {
      indexes.forEach((index) => {
        verdicts[index] = { kind: "missing" };
      });
      return;
    }
    const parsed = parseTodoAnswer(
      text,
      batch.length,
      batch.map((candidate) => candidate.windowLabels)
    );
    stats.extraLines += parsed.extraLines;
    parsed.verdicts.forEach((verdict, k) => {
      if (verdict.kind === "malformed") stats.malformed += 1;
      verdicts[indexes[k]] = verdict;
    });
  };

  const totalFirstRoundBatches = Math.ceil(candidates.length / TODO_BATCH_SIZE);

  const round = async (indexes, retry) => {
    for (let start = 0; start < indexes.length; start += TODO_BATCH_SIZE) {
      if (stopped) return;
      if (now() - startedAt >= budgetMs) {
        stopped = "budget";
        return;
      }
      if (!retry) stats.batches += 1;
      await send(indexes.slice(start, start + TODO_BATCH_SIZE));
      if (!retry && !stopped) {
        const batchesDone = stats.batches;
        if (
          batchesDone < totalFirstRoundBatches &&
          ((now() - startedAt) / batchesDone) * totalFirstRoundBatches > budgetMs
        ) {
          stopped = "projected";
          return;
        }
      }
    }
  };

  const all = candidates.map((_, index) => index);
  await round(all, false);
  const unresolved = all.filter((index) => !isResolved(verdicts[index]));
  if (unresolved.length > 0 && !stopped) {
    stats.retried = unresolved.length;
    await round(unresolved, true);
  }

  const rows = [];
  candidates.forEach((candidate, index) => {
    const verdict = verdicts[index];
    if (!isResolved(verdict)) {
      stats.unjudged += 1;
      return;
    }
    stats.judged += 1;
    if (verdict.kind !== "yes") return;
    const fromModel = verdict.owner != null;
    if (!fromModel) stats.ownerFallbacks += 1;
    const owner = fromModel ? verdict.owner : candidate.label;
    stats.yes += 1;
    rows.push({
      stamp: candidate.stamp,
      stampSeconds: candidate.stampSeconds,
      speaker: candidate.label,
      owner,
      ownerSource: fromModel ? "model" : "line-speaker",
      what: verdict.what,
      when: statedDeadline(verdict.when, candidate),
      confidence:
        fromModel &&
        labelKey(owner) === labelKey(candidate.label) &&
        FIRST_PERSON_FUTURE.test(candidate.cueSentence)
          ? "high"
          : "medium",
      line: candidate.line,
      after: candidate.after,
      ordinal: candidate.index,
    });
  });
  stats.truncated = stopped !== null;
  stats.truncatedReason = stopped;
  return { rows, stats };
}

function planTodoPass(transcript, recorderLabel, fenceToken) {
  const candidates = buildTodoCandidates(transcript);
  const labels = todoSpeakerLabels(transcript);
  let batches = 0;
  let promptTokens = 0;
  let largestBatchTokens = 0;
  let largestBatchMaxTokens = 0;
  for (let start = 0; start < candidates.length; start += TODO_BATCH_SIZE) {
    const prompt = buildTodoBatchPrompt(
      candidates.slice(start, start + TODO_BATCH_SIZE),
      labels,
      recorderLabel,
      fenceToken
    );
    const tokens = estimatePromptTokens(prompt) + estimatePromptTokens(TODO_SYSTEM_PROMPT);
    batches += 1;
    promptTokens += tokens;
    largestBatchTokens = Math.max(largestBatchTokens, tokens);
    largestBatchMaxTokens = Math.max(
      largestBatchMaxTokens,
      todoBatchMaxTokens(Math.min(TODO_BATCH_SIZE, candidates.length - start))
    );
  }
  return {
    candidates: candidates.length,
    batches,
    promptTokens,
    largestBatchTokens,
    largestBatchMaxTokens,
  };
}

function todoPassTiming({
  promptTokens,
  batches,
  largestBatchTokens,
  largestBatchMaxTokens = todoBatchMaxTokens(TODO_BATCH_SIZE),
}) {
  const prefillMs = (promptTokens / TODO_PREFILL_TOKENS_PER_SECOND) * 1000;
  const wantedMs = Math.round(TODO_TIME_MARGIN * (prefillMs + batches * TODO_GEN_ALLOWANCE_MS));
  const batchMs = (largestBatchTokens / TODO_PREFILL_TOKENS_PER_SECOND) * 1000;
  const generationMs = (largestBatchMaxTokens / TODO_DECODE_TOKENS_PER_SECOND) * 1000;
  return {
    budgetMs: Math.min(TODO_MAX_BUDGET_MS, wantedMs),
    requestTimeoutMs: Math.max(
      TODO_MIN_REQUEST_TIMEOUT_MS,
      Math.round(TODO_TIME_MARGIN * (2 * batchMs + generationMs))
    ),
  };
}

const CONFIDENCE_RANK = { high: 2, medium: 1 };

function dedupeRows(rows) {
  const best = new Map();
  for (const row of rows) {
    const key = `${labelKey(row.owner)}|${wordsOf(row.what).join(" ")}`;
    const held = best.get(key);
    const better =
      !held ||
      (CONFIDENCE_RANK[row.confidence] ?? 0) > (CONFIDENCE_RANK[held.confidence] ?? 0) ||
      ((CONFIDENCE_RANK[row.confidence] ?? 0) === (CONFIDENCE_RANK[held.confidence] ?? 0) &&
        row.ordinal < held.ordinal);
    if (better) best.set(key, row);
  }
  return [...best.values()].sort((a, b) => a.ordinal - b.ordinal);
}

const cleanRow = (row) => ({
  owner: sanitiseTodoText(row.owner, 0, TODO_OWNER_CHARS),
  what: sanitiseTodoText(row.what, TODO_WHAT_WORDS, TODO_WHAT_CHARS),
  when: sanitiseTodoText(row.when, 0, TODO_WHEN_CHARS),
});

const stampOf = (row) => (/^\d{2,4}:\d{2}$/.test(row.stamp) ? row.stamp : null);

function renderCommitmentsBody(rows) {
  const lines = dedupeRows(rows)
    .map((row) => {
      const { owner, what, when } = cleanRow(row);
      const stamp = stampOf(row);
      if (!owner || !what || !stamp) return null;
      const confidence = row.confidence === "high" ? "High" : "Medium";
      return `- [ ] **${owner}:** ${what}${when ? ` — ${when}` : ""} [${stamp}] — ${confidence}`;
    })
    .filter(Boolean);
  return lines.length > 0 ? lines.join("\n") : NONE_MADE;
}

function renderCommitmentsAnalysis(rows) {
  const lines = [];
  let used = 0;
  for (const row of dedupeRows(rows)) {
    const { owner, what, when } = cleanRow(row);
    const stamp = stampOf(row);
    if (!owner || !what || !stamp) continue;
    const line = `- ${owner}: ${what}${when ? ` — ${when}` : ""} [${stamp}]`;
    const cost = line.length + (lines.length > 0 ? 1 : 0);
    if (used + cost > TODO_ANALYSIS_MAX_CHARS) break;
    lines.push(line);
    used += cost;
  }
  return lines.join("\n");
}

function restoreRowsRecorder(rows, recorderLabel, restoreTo) {
  if (!restoreTo) return rows;
  const recorderKey = labelKey(recorderLabel);
  const restoreText = (text) => restoreRecorderLabel(text ?? "", recorderLabel, restoreTo).text;
  return rows.map((row) => ({
    ...row,
    owner: labelKey(row.owner) === recorderKey ? restoreTo : row.owner,
    speaker: labelKey(row.speaker) === recorderKey ? restoreTo : row.speaker,
    what: restoreText(row.what),
  }));
}

module.exports = {
  runTodoPass,
  emptyTodoStats: emptyStats,
  planTodoPass,
  todoPassTiming,
  renderCommitmentsBody,
  renderCommitmentsAnalysis,
  restoreRowsRecorder,
  dedupeRows,
  TODO_ANALYSIS_MAX_CHARS,
  TODO_MAX_BUDGET_MS,
  TODO_MIN_REQUEST_TIMEOUT_MS,
  NONE_MADE,
};

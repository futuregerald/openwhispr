const { classifyInferenceError } = require("./inferenceErrorClass");
const { SEAM_MAX_TOKENS, evidenceOf, parseSeamAnswer } = require("./splitReviewPrompt.js");

const SEAM_REQUEST_TIMEOUT_MS = 60_000;
const MAX_CONSECUTIVE_FAILURES = 3;
const BUSY = "LOCAL_INFERENCE_BUSY";
const ABORTED = "LOCAL_INFERENCE_ABORTED";

async function resolveReviewModel({ env = process.env, resolveProvider, isModelDownloaded }) {
  const modelId = env.NOTE_FORMATTING_MODEL;
  if (!modelId) return { available: false, reason: "not-configured" };
  if (resolveProvider(env.NOTE_FORMATTING_PROVIDER, modelId) !== "local") {
    return { available: false, reason: "not-local" };
  }
  let downloaded = false;
  try {
    downloaded = await isModelDownloaded(modelId);
  } catch {
    downloaded = false;
  }
  return downloaded ? { available: true, modelId } : { available: false, reason: "not-downloaded" };
}

const seamRank = (left, right) => {
  const a = left.candidate ?? {};
  const b = right.candidate ?? {};
  if (Boolean(a.detected) !== Boolean(b.detected)) return a.detected ? -1 : 1;
  if ((a.gapSeconds ?? 0) !== (b.gapSeconds ?? 0)) return (b.gapSeconds ?? 0) - (a.gapSeconds ?? 0);
  return (b.score ?? 0) - (a.score ?? 0);
};

function orderSeams(seams) {
  return [...(Array.isArray(seams) ? seams : [])].sort(seamRank);
}

function createSplitReviewRun({ reviewId, model, control, seams, infer, signal, onEvent }) {
  const queue = orderSeams(seams);
  const stopped = [];
  let controlState = "pending";
  let draining = null;
  let drainController = null;
  let stopBeforeStart = false;
  let started = false;

  const emit = (event) => onEvent({ reviewId, ...event });
  const modelMayTick = () => controlState === "passed";

  const ask = async (seam, runSignal) => {
    try {
      const answer = await infer(seam.built.prompt, model.modelId, {
        priority: "interactive",
        signal: runSignal,
        systemPrompt: seam.built.systemPrompt,
        maxTokens: SEAM_MAX_TOKENS,
        temperature: 0,
        requestTimeoutMs: SEAM_REQUEST_TIMEOUT_MS,
        disableThinking: true,
      });
      if (runSignal.aborted) return { cancelled: true };
      const parsed = parseSeamAnswer(answer, seam.built.shown, seam.built.token);
      return { ok: true, parsed, evidence: evidenceOf(seam.candidate, parsed) };
    } catch (error) {
      if (runSignal.aborted) return { cancelled: true };
      return { ok: false, error, code: error && error.code };
    }
  };

  const isFatal = (result) =>
    result.code !== ABORTED && classifyInferenceError(result.error) === "fatal";

  const runControl = async (runSignal) => {
    if (!control) {
      controlState = "too-short";
      emit({ control: controlState });
      return { stop: null };
    }
    let result = await ask(control, runSignal);
    if (!result.cancelled && !result.ok && !isFatal(result)) result = await ask(control, runSignal);
    if (result.cancelled) return { stop: "cancelled" };
    if (!result.ok) {
      controlState = "not-run";
      emit({ control: controlState });
      return { stop: isFatal(result) ? "model-unavailable" : null };
    }
    controlState = result.parsed.verdict === "yes" ? "failed" : "passed";
    emit({ control: controlState });
    return { stop: null };
  };

  const finish = (finished) => {
    emit({ finished, control: controlState, controlFailed: controlState === "failed" });
    return { finished, control: controlState };
  };

  const markRestNotChecked = () => {
    while (queue.length > 0) {
      const seam = queue.shift();
      emit({ lineIndex: seam.lineIndex, state: "not-checked", modelMayTick: modelMayTick() });
    }
  };

  const keepForResume = (seam) => {
    if (signal.aborted) return;
    stopped.unshift(seam);
    emit({ lineIndex: seam.lineIndex, state: "not-checked", modelMayTick: modelMayTick() });
  };

  const drain = async (withControl, runSignal) => {
    if (runSignal.aborted) return finish("cancelled");
    if (withControl) {
      const { stop } = await runControl(runSignal);
      if (stop === "cancelled") return finish("cancelled");
      if (stop) {
        markRestNotChecked();
        return finish(stop);
      }
    }

    let consecutive = 0;
    let busySeen = false;
    while (queue.length > 0) {
      if (runSignal.aborted) return finish("cancelled");
      const seam = queue.shift();
      emit({ lineIndex: seam.lineIndex, state: "checking" });
      const result = await ask(seam, runSignal);
      if (result.cancelled) {
        keepForResume(seam);
        return finish("cancelled");
      }

      if (result.ok) {
        consecutive = 0;
        emit({
          lineIndex: seam.lineIndex,
          state: "done",
          verdict: result.parsed.verdict,
          quoteBefore: result.parsed.quoteBefore,
          quoteAfter: result.parsed.quoteAfter,
          title: result.parsed.title,
          evidence: result.evidence,
          modelMayTick: modelMayTick(),
        });
        continue;
      }

      emit({ lineIndex: seam.lineIndex, state: "not-checked", modelMayTick: modelMayTick() });
      if (result.code === BUSY) {
        busySeen = true;
        continue;
      }
      consecutive += 1;
      if (isFatal(result) || consecutive >= MAX_CONSECUTIVE_FAILURES) {
        markRestNotChecked();
        return finish("model-unavailable");
      }
    }
    if (stopped.length > 0) return finish("cancelled");
    return finish(busySeen ? "busy" : "complete");
  };

  const launch = (withControl) => {
    drainController = new AbortController();
    const runSignal = AbortSignal.any([signal, drainController.signal]);
    draining = drain(withControl, runSignal).finally(() => {
      draining = null;
      drainController = null;
    });
    return draining;
  };

  const usable = () => Boolean(model && model.available) && !signal.aborted && started;

  return {
    start() {
      started = true;
      if (!model || !model.available) {
        controlState = "not-run";
        return Promise.resolve(finish("model-unavailable"));
      }
      if (stopBeforeStart) {
        stopped.push(...queue.splice(0));
        return Promise.resolve(finish("cancelled"));
      }
      return launch(true);
    },
    check(seam) {
      if (!usable()) return false;
      const parked = stopped.findIndex((entry) => entry.lineIndex === seam.lineIndex);
      if (parked !== -1) stopped.splice(parked, 1);
      queue.unshift(seam);
      if (!draining) launch(controlState === "pending");
      return true;
    },
    stop() {
      if (signal.aborted) return false;
      if (!started) {
        stopBeforeStart = true;
        return true;
      }
      if (!drainController) return false;
      stopped.push(...queue.splice(0));
      drainController.abort();
      return true;
    },
    resume() {
      if (!usable()) return false;
      if (stopped.length === 0 && controlState !== "pending") return false;
      queue.push(...stopped.splice(0));
      if (!draining) launch(controlState === "pending");
      return true;
    },
    idle() {
      return draining ?? Promise.resolve(null);
    },
  };
}

module.exports = {
  SEAM_REQUEST_TIMEOUT_MS,
  MAX_CONSECUTIVE_FAILURES,
  resolveReviewModel,
  orderSeams,
  createSplitReviewRun,
};

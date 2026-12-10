const test = require("node:test");
const assert = require("node:assert/strict");

const {
  resolveReviewModel,
  createSplitReviewRun,
  orderSeams,
  SEAM_REQUEST_TIMEOUT_MS,
} = require("../../src/helpers/splitReviewRunner.js");
const { buildSeamPrompt, SEAM_SYSTEM_PROMPT } = require("../../src/helpers/splitReviewPrompt.js");

const line = (lineIndex, text) => ({
  lineIndex,
  offsetSeconds: lineIndex * 5,
  label: "Speaker 1",
  text,
});

const seamAt = (lineIndex, { detected = false, gapSeconds = 30, score = 2, reasons = [] } = {}) => {
  const window = {
    before: [line(lineIndex - 1, `seam ${lineIndex} closing words, talk to you later, bye`)],
    after: [line(lineIndex, `seam ${lineIndex} opening words, thanks for joining everyone`)],
  };
  return {
    lineIndex,
    candidate: { lineIndex, detected, gapSeconds, score, reasons },
    built: buildSeamPrompt({ window, gapSeconds }),
  };
};

const YES = (lineIndex) =>
  `VERDICT: yes\nBEFORE: seam ${lineIndex} closing words\nAFTER: seam ${lineIndex} opening words\nTITLE: Call ${lineIndex}`;
const NO = "VERDICT: no\nBEFORE: -\nAFTER: -\nTITLE: -";

const seamOfPrompt = (prompt) => Number(/seam (\d+) closing/.exec(prompt)[1]);

const coded = (code, message = code) => Object.assign(new Error(message), { code });

function harness({ answer = () => NO, seams, control = seamAt(500), model } = {}) {
  const calls = [];
  const events = [];
  const controller = new AbortController();
  let active = 0;
  let maxActive = 0;
  const infer = async (prompt, modelId, options) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    calls.push({ lineIndex: seamOfPrompt(prompt), modelId, options });
    try {
      await new Promise((resolve) => setImmediate(resolve));
      return await answer(seamOfPrompt(prompt), calls.length);
    } finally {
      active -= 1;
    }
  };
  const run = createSplitReviewRun({
    reviewId: "review-1",
    model: model ?? { available: true, modelId: "gemma-test-q4_k_m" },
    control,
    seams: seams ?? [seamAt(10), seamAt(20), seamAt(30)],
    infer,
    signal: controller.signal,
    onEvent: (event) => events.push(event),
  });
  return { run, calls, events, controller, maxActive: () => maxActive };
}

const seamEvents = (events) => events.filter((e) => e.lineIndex !== undefined);
const finishedOf = (events) => events.filter((e) => e.finished);

// ── Choosing the model ──────────────────────────────────────────────────────

test("the review uses the note-formatting model only when it is local and downloaded", async () => {
  const resolveProvider = (provider) => (provider === "gemma" ? "local" : provider);
  const downloaded = async (id) => id === "gemma-4-e4b";
  const env = (provider, model) => ({
    NOTE_FORMATTING_PROVIDER: provider,
    NOTE_FORMATTING_MODEL: model,
  });

  assert.deepEqual(
    await resolveReviewModel({
      env: env("gemma", "gemma-4-e4b"),
      resolveProvider,
      isModelDownloaded: downloaded,
    }),
    { available: true, modelId: "gemma-4-e4b" }
  );
  assert.deepEqual(
    await resolveReviewModel({
      env: env("openai", "gpt-5"),
      resolveProvider,
      isModelDownloaded: downloaded,
    }),
    { available: false, reason: "not-local" }
  );
  assert.deepEqual(
    await resolveReviewModel({
      env: env("gemma", ""),
      resolveProvider,
      isModelDownloaded: downloaded,
    }),
    { available: false, reason: "not-configured" }
  );
  assert.deepEqual(
    await resolveReviewModel({
      env: env("gemma", "gemma-other"),
      resolveProvider,
      isModelDownloaded: downloaded,
    }),
    { available: false, reason: "not-downloaded" }
  );
  assert.deepEqual(
    await resolveReviewModel({
      env: env("gemma", "gemma-4-e4b"),
      resolveProvider,
      isModelDownloaded: async () => {
        throw new Error("disk");
      },
    }),
    { available: false, reason: "not-downloaded" }
  );
});

test("with no local model the run asks the model nothing and says so", async () => {
  const h = harness({ model: { available: false, reason: "not-local" } });

  const summary = await h.run.start();

  assert.equal(h.calls.length, 0);
  assert.equal(summary.finished, "model-unavailable");
  assert.deepEqual(
    finishedOf(h.events).map((e) => e.finished),
    ["model-unavailable"]
  );
  assert.equal(h.run.check(seamAt(40)), false);
  assert.equal(h.calls.length, 0);
});

// ── Order and options ───────────────────────────────────────────────────────

test("the control goes first, then detector cuts, then longer gaps, then higher scores, one at a time", async () => {
  const seams = [
    seamAt(10, { score: 6 }),
    seamAt(20, { gapSeconds: 900 }),
    seamAt(30, { detected: true, gapSeconds: 50 }),
    seamAt(40, { score: 2 }),
    seamAt(50, { detected: true, gapSeconds: 400 }),
  ];
  const h = harness({ seams });

  await h.run.start();

  assert.deepEqual(
    h.calls.map((c) => c.lineIndex),
    [500, 50, 30, 20, 10, 40]
  );
  assert.equal(h.maxActive(), 1);
  assert.deepEqual(
    orderSeams(seams).map((s) => s.lineIndex),
    [50, 30, 20, 10, 40]
  );
});

test("every request is interactive, on the pinned model, with the run's signal and a small answer", async () => {
  const h = harness();

  await h.run.start();

  assert.equal(h.calls.length, 4);
  const signal = h.calls[0].options.signal;
  assert.equal(signal.aborted, false);
  h.controller.abort();
  assert.equal(signal.aborted, true, "cancelling the review aborts the requests' signal");
  for (const call of h.calls) {
    assert.equal(call.modelId, "gemma-test-q4_k_m");
    assert.equal(call.options.priority, "interactive");
    assert.equal(call.options.signal, signal);
    assert.equal(call.options.maxTokens, 120);
    assert.equal(call.options.temperature, 0);
    assert.equal(call.options.systemPrompt, SEAM_SYSTEM_PROMPT);
    assert.equal(call.options.requestTimeoutMs, SEAM_REQUEST_TIMEOUT_MS);
    assert.equal(call.options.disableThinking, true);
  }
});

test("each seam reports checking, then its verified verdict, quotes, title and evidence", async () => {
  const h = harness({ answer: (at) => (at === 20 ? YES(20) : NO), seams: [seamAt(20)] });

  await h.run.start();

  const events = seamEvents(h.events).filter((e) => e.lineIndex === 20);
  assert.deepEqual(
    events.map((e) => e.state),
    ["checking", "done"]
  );
  assert.equal(events[1].verdict, "yes");
  assert.equal(events[1].quoteBefore, "seam 20 closing words");
  assert.equal(events[1].quoteAfter, "seam 20 opening words");
  assert.equal(events[1].title, "Call 20");
  assert.equal(events[1].evidence, true);
  assert.equal(events[1].reviewId, "review-1");
});

// ── The control seam ────────────────────────────────────────────────────────

test("a control answered no lets model verdicts pre-tick", async () => {
  const h = harness({ answer: (at) => (at === 500 ? NO : YES(at)) });

  await h.run.start();

  assert.ok(h.events.some((e) => e.control === "passed"));
  assert.ok(
    seamEvents(h.events)
      .filter((e) => e.state === "done")
      .every((e) => e.modelMayTick === true)
  );
  assert.equal(finishedOf(h.events)[0].controlFailed, false);
});

test("a control the model calls a new call withholds every pre-tick", async () => {
  const h = harness({ answer: (at) => YES(at) });

  await h.run.start();

  assert.ok(h.events.some((e) => e.control === "failed"));
  const done = seamEvents(h.events).filter((e) => e.state === "done");
  assert.equal(done.length, 3);
  assert.ok(done.every((e) => e.verdict === "yes" && e.modelMayTick === false));
  assert.equal(finishedOf(h.events)[0].controlFailed, true);
});

test("a control that could not be checked is retried once, then withholds pre-ticks", async () => {
  let controlTries = 0;
  const h = harness({
    answer: (at) => {
      if (at === 500) {
        controlTries += 1;
        throw coded("LLAMA_REQUEST_TIMEOUT");
      }
      return YES(at);
    },
  });

  await h.run.start();

  assert.equal(controlTries, 2);
  assert.ok(h.events.some((e) => e.control === "not-run"));
  assert.ok(
    seamEvents(h.events)
      .filter((e) => e.state === "done")
      .every((e) => !e.modelMayTick)
  );
});

test("a control that fails once and then answers no still passes", async () => {
  let controlTries = 0;
  const h = harness({
    answer: (at) => {
      if (at === 500 && controlTries++ === 0) throw coded("LLAMA_REQUEST_FAILED");
      return at === 500 ? NO : YES(at);
    },
  });

  await h.run.start();

  assert.ok(h.events.some((e) => e.control === "passed"));
});

test("with no control line there are no model pre-ticks", async () => {
  const h = harness({ control: null, answer: (at) => YES(at) });

  await h.run.start();

  assert.equal(h.calls[0].lineIndex, 10);
  assert.ok(h.events.some((e) => e.control === "too-short"));
  assert.ok(!h.events.some((e) => e.control === "not-run"));
  assert.ok(seamEvents(h.events).every((e) => e.state === "checking" || e.modelMayTick === false));
});

// ── Failures ────────────────────────────────────────────────────────────────

test("a busy model, a timeout and a transient failure leave that seam not checked and the run goes on", async () => {
  const failures = { 10: "LOCAL_INFERENCE_BUSY", 20: "LLAMA_REQUEST_TIMEOUT" };
  const h = harness({
    answer: (at) => {
      if (failures[at]) throw coded(failures[at]);
      return NO;
    },
  });

  await h.run.start();

  const finalStates = Object.fromEntries(
    seamEvents(h.events)
      .filter((e) => e.state !== "checking")
      .map((e) => [e.lineIndex, e.state])
  );
  assert.deepEqual(finalStates, { 10: "not-checked", 20: "not-checked", 30: "done" });
});

test("busy answers never stop the run, and a run held up by contention finishes as busy", async () => {
  const seams = Array.from({ length: 6 }, (_, i) => seamAt(10 * (i + 1)));
  const h = harness({
    seams,
    answer: (at) => {
      if (at !== 500) throw coded("LOCAL_INFERENCE_BUSY");
      return NO;
    },
  });

  const summary = await h.run.start();

  assert.equal(h.calls.length, 7);
  assert.equal(summary.finished, "busy");
});

test("three failures in a row stop the run and mark the rest not checked", async () => {
  const seams = Array.from({ length: 6 }, (_, i) => seamAt(10 * (i + 1)));
  const h = harness({
    seams,
    answer: (at) => {
      if (at !== 500) throw coded("LLAMA_REQUEST_TIMEOUT");
      return NO;
    },
  });

  const summary = await h.run.start();

  assert.equal(h.calls.length, 4);
  assert.equal(summary.finished, "model-unavailable");
  const notChecked = seamEvents(h.events).filter((e) => e.state === "not-checked");
  assert.deepEqual(
    notChecked.map((e) => e.lineIndex).sort((a, b) => a - b),
    [10, 20, 30, 40, 50, 60]
  );
});

test("a success between failures resets the count", async () => {
  const seams = Array.from({ length: 6 }, (_, i) => seamAt(10 * (i + 1)));
  const h = harness({
    seams,
    answer: (at) => {
      if (at === 500 || at === 30 || at === 60) return NO;
      throw coded("LLAMA_REQUEST_FAILED");
    },
  });

  const summary = await h.run.start();

  assert.equal(h.calls.length, 7);
  assert.equal(summary.finished, "complete");
});

test("busy answers do not count toward three failures in a row", async () => {
  const seams = Array.from({ length: 5 }, (_, i) => seamAt(10 * (i + 1)));
  const codes = {
    10: "LLAMA_REQUEST_FAILED",
    20: "LLAMA_REQUEST_FAILED",
    30: "LOCAL_INFERENCE_BUSY",
  };
  const h = harness({
    seams,
    answer: (at) => {
      if (codes[at]) throw coded(codes[at]);
      return NO;
    },
  });

  await h.run.start();

  assert.equal(h.calls.length, 6);
});

test("a fatal error stops the run at once", async () => {
  const h = harness({
    answer: (at) => {
      if (at === 10) throw coded("MODEL_NOT_DOWNLOADED");
      return NO;
    },
  });

  const summary = await h.run.start();

  assert.equal(h.calls.length, 2);
  assert.equal(summary.finished, "model-unavailable");
});

// ── Cancelling ──────────────────────────────────────────────────────────────

test("cancelling sends nothing more and drops the answer in flight", async () => {
  let h;
  h = harness({
    answer: (at) => {
      if (at === 10) h.controller.abort();
      return YES(at);
    },
  });

  const summary = await h.run.start();

  assert.deepEqual(
    h.calls.map((c) => c.lineIndex),
    [500, 10]
  );
  assert.equal(summary.finished, "cancelled");
  assert.ok(!seamEvents(h.events).some((e) => e.lineIndex === 10 && e.state === "done"));
});

test("a seam waiting for the slot that is aborted ends the run as cancelled", async () => {
  let h;
  h = harness({
    answer: (at) => {
      if (at === 20) {
        h.controller.abort();
        throw coded("LOCAL_INFERENCE_ABORTED");
      }
      return NO;
    },
  });

  const summary = await h.run.start();

  assert.equal(summary.finished, "cancelled");
  assert.equal(h.calls.length, 3);
});

// ── Check again ─────────────────────────────────────────────────────────────

test("check again runs one more seam after the run finished, under the same control", async () => {
  const h = harness({ answer: (at) => (at === 500 ? NO : YES(at)) });
  await h.run.start();

  assert.equal(h.run.check(seamAt(70)), true);
  await h.run.idle();

  assert.equal(h.calls[h.calls.length - 1].lineIndex, 70);
  const done = seamEvents(h.events).find((e) => e.lineIndex === 70 && e.state === "done");
  assert.equal(done.modelMayTick, true);
  assert.equal(finishedOf(h.events).length, 2);
  assert.equal(h.calls.filter((c) => c.lineIndex === 500).length, 1);
});

test("check again during a run goes to the front of the queue", async () => {
  let h;
  h = harness({
    answer: (at) => {
      if (at === 10) h.run.check(seamAt(70));
      return NO;
    },
  });

  await h.run.start();

  assert.deepEqual(
    h.calls.map((c) => c.lineIndex),
    [500, 10, 70, 20, 30]
  );
});

test("a cancelled run refuses check again", async () => {
  const h = harness();
  h.controller.abort();

  const summary = await h.run.start();

  assert.equal(summary.finished, "cancelled");
  assert.equal(h.calls.length, 0);
  assert.equal(h.run.check(seamAt(70)), false);
});

// ── Stop and resume ─────────────────────────────────────────────────────────

test("stop ends the run but keeps the session, so check again and resume still work", async () => {
  let h;
  let stopped = false;
  h = harness({
    answer: (at) => {
      if (at === 10 && !stopped) {
        stopped = true;
        h.run.stop();
      }
      return at === 500 ? NO : YES(at);
    },
  });

  const summary = await h.run.start();

  assert.equal(summary.finished, "cancelled");
  assert.deepEqual(
    h.calls.map((c) => c.lineIndex),
    [500, 10]
  );
  assert.ok(!seamEvents(h.events).some((e) => e.lineIndex === 10 && e.state === "done"));

  assert.equal(h.run.check(seamAt(70)), true);
  await h.run.idle();
  const checked = seamEvents(h.events).find((e) => e.lineIndex === 70 && e.state === "done");
  assert.equal(checked.modelMayTick, true);
  assert.equal(
    finishedOf(h.events).at(-1).finished,
    "cancelled",
    "a check again after Stop leaves the run resumable while places are still parked"
  );

  assert.equal(h.run.resume(), true);
  await h.run.idle();

  assert.deepEqual(
    h.calls.map((c) => c.lineIndex),
    [500, 10, 70, 10, 20, 30]
  );
  assert.equal(h.calls.filter((c) => c.lineIndex === 500).length, 1);
  assert.equal(finishedOf(h.events).at(-1).finished, "complete");
});

test("stop during the control lets resume run the control first", async () => {
  let h;
  let controlTries = 0;
  h = harness({
    answer: (at) => {
      if (at === 500 && controlTries++ === 0) h.run.stop();
      return at === 500 ? NO : YES(at);
    },
  });

  await h.run.start();
  assert.equal(h.run.resume(), true);
  await h.run.idle();

  assert.deepEqual(
    h.calls.map((c) => c.lineIndex),
    [500, 500, 10, 20, 30]
  );
  assert.ok(h.events.some((e) => e.control === "passed"));
});

test("a cancelled session refuses resume", async () => {
  const h = harness();
  await h.run.start();
  h.controller.abort();

  assert.equal(h.run.resume(), false);
});

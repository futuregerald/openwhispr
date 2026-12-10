const test = require("node:test");
const assert = require("node:assert/strict");

const { runJob, JOB_KINDS } = require("../../src/helpers/jobDispatch.js");

// The guard that stops a regeneration overwriting hand-edited notes is carried in
// the job payload and honoured in the pipeline. The dispatch table is the only
// thing joining the two, and a typo on either side fails open -- the pipeline
// treats a missing flag as "write unconditionally", which is correct for the
// manual button and catastrophic for the automatic path. So drive the real table.
function capturingPipeline() {
  const calls = [];
  return {
    calls,
    postCallPipelineManager: {
      runSingleStep: async (noteId, step, options) => {
        calls.push({ noteId, step, options });
      },
    },
  };
}

test("an automatic regeneration demands provenance, which is the default", async () => {
  const { calls, postCallPipelineManager } = capturingPipeline();

  await runJob({ postCallPipelineManager }, JOB_KINDS.REGENERATE_NOTES, { noteId: 12 });

  assert.deepEqual(calls, [{ noteId: 12, step: "notes", options: { allowOverwrite: false } }]);
});

test("only the manual button may waive the check, and only explicitly", async () => {
  const { calls, postCallPipelineManager } = capturingPipeline();

  await runJob({ postCallPipelineManager }, JOB_KINDS.REGENERATE_NOTES, {
    noteId: 12,
    allowOverwrite: true,
  });

  assert.deepEqual(calls, [{ noteId: 12, step: "notes", options: { allowOverwrite: true } }]);
});

test("a malformed waiver protects the notes rather than overwriting them", async () => {
  for (const malformed of ["true", 1, {}, null]) {
    const { calls, postCallPipelineManager } = capturingPipeline();

    await runJob({ postCallPipelineManager }, JOB_KINDS.REGENERATE_NOTES, {
      noteId: 12,
      allowOverwrite: malformed,
    });

    assert.equal(
      calls[0].options.allowOverwrite,
      false,
      `${JSON.stringify(malformed)} must not waive the provenance check`
    );
  }
});

test("onlyIfMissing is carried to the pipeline only when it is exactly true", async () => {
  for (const [flag, expected] of [
    [true, { allowOverwrite: false, onlyIfMissing: true }],
    ["true", { allowOverwrite: false }],
    [1, { allowOverwrite: false }],
    [undefined, { allowOverwrite: false }],
  ]) {
    const { calls, postCallPipelineManager } = capturingPipeline();

    await runJob({ postCallPipelineManager }, JOB_KINDS.REGENERATE_NOTES, {
      noteId: 12,
      onlyIfMissing: flag,
    });

    assert.deepEqual(calls[0].options, expected, JSON.stringify(flag));
  }
});

test("a whole-pipeline job carries an explicit reprocess to run() and nothing else", async () => {
  const calls = [];
  const postCallPipelineManager = {
    run: async (noteId, options) => calls.push({ noteId, options }),
  };

  await runJob({ postCallPipelineManager }, JOB_KINDS.POST_CALL_PIPELINE, { noteId: 3 });
  await runJob({ postCallPipelineManager }, JOB_KINDS.POST_CALL_PIPELINE, {
    noteId: 3,
    fromStep: "retranscribe",
    allowOverwrite: true,
  });
  await runJob({ postCallPipelineManager }, JOB_KINDS.POST_CALL_PIPELINE, {
    noteId: 3,
    fromStep: "notes",
    allowOverwrite: "true",
  });

  assert.deepEqual(calls, [
    { noteId: 3, options: {} },
    { noteId: 3, options: { fromStep: "retranscribe", allowOverwrite: true } },
    { noteId: 3, options: { fromStep: "notes" } },
  ]);
});

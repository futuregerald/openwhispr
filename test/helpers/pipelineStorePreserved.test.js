const test = require("node:test");
const assert = require("node:assert/strict");

// handlePipelineStatus destructures a fixed field set and deletes the note's entry on
// pipeline:complete — so a "preserved" flag would be dropped, then erased, and the user
// would never learn their transcript was kept rather than upgraded.
async function loadStore() {
  const mod = await import("../../src/stores/postCallPipelineStore.ts");
  mod.usePostCallPipelineStore.setState({ activePipelines: {} });
  return mod;
}

test("a preserved outcome is carried through and survives pipeline completion", async () => {
  const { handlePipelineStatus, usePostCallPipelineStore, selectPipelineForNote } =
    await loadStore();

  handlePipelineStatus({ noteId: 3, step: "retranscribe", status: "running" });
  handlePipelineStatus({
    noteId: 3,
    step: "retranscribe",
    status: "complete",
    preserved: true,
    reason: "incomplete-source-coverage",
  });
  handlePipelineStatus({ noteId: 3, step: "pipeline", status: "complete" });

  const state = selectPipelineForNote(usePostCallPipelineStore.getState(), 3);
  assert.equal(state?.preservedReason, "incomplete-source-coverage");
});

test("an ordinary pipeline still clears itself on completion", async () => {
  const { handlePipelineStatus, usePostCallPipelineStore, selectPipelineForNote } =
    await loadStore();

  handlePipelineStatus({ noteId: 4, step: "retranscribe", status: "complete" });
  handlePipelineStatus({ noteId: 4, step: "pipeline", status: "complete" });

  assert.equal(selectPipelineForNote(usePostCallPipelineStore.getState(), 4), null);
});

test("a later step does not erase an earlier preserved reason", async () => {
  const { handlePipelineStatus, usePostCallPipelineStore, selectPipelineForNote } =
    await loadStore();

  handlePipelineStatus({
    noteId: 5,
    step: "retranscribe",
    status: "complete",
    preserved: true,
    reason: "no-segments",
  });
  handlePipelineStatus({ noteId: 5, step: "title", status: "running" });
  handlePipelineStatus({ noteId: 5, step: "notes", status: "complete" });

  const state = selectPipelineForNote(usePostCallPipelineStore.getState(), 5);
  assert.equal(state?.preservedReason, "no-segments");
});

function finishPreservedRun(store, noteId, reason = "no-segments") {
  const { handlePipelineStatus } = store;
  handlePipelineStatus({ noteId, step: "pipeline", status: "running" });
  handlePipelineStatus({ noteId, step: "retranscribe", status: "running" });
  handlePipelineStatus({
    noteId,
    step: "retranscribe",
    status: "running",
    subStage: "transcribing",
  });
  handlePipelineStatus({
    noteId,
    step: "retranscribe",
    status: "complete",
    preserved: true,
    reason,
  });
  handlePipelineStatus({ noteId, step: "classify", status: "complete" });
  handlePipelineStatus({ noteId, step: "title", status: "complete" });
  handlePipelineStatus({ noteId, step: "notes", status: "complete" });
  handlePipelineStatus({ noteId, step: "pipeline", status: "complete" });
}

function failRun(store, noteId) {
  const { handlePipelineStatus } = store;
  handlePipelineStatus({ noteId, step: "pipeline", status: "running" });
  handlePipelineStatus({ noteId, step: "retranscribe", status: "complete" });
  handlePipelineStatus({ noteId, step: "title", status: "running" });
  handlePipelineStatus({ noteId, step: "title", status: "error", error: "model crashed" });
}

test("a finished preserved entry alone leaves nothing for the indicator", async () => {
  const store = await loadStore();
  finishPreservedRun(store, 3);

  const state = store.usePostCallPipelineStore.getState();
  assert.equal(store.selectAnyActivePipeline(state), null);
  assert.equal(store.selectActivePipelineCount(state), 0);
  assert.equal(store.selectPipelineForNote(state, 3)?.preservedReason, "no-segments");
  assert.equal(store.isFinishedPipeline(store.selectPipelineForNote(state, 3)), true);
});

test("the screenshot state shows no bar: finished and failed entries are not queued work", async () => {
  const store = await loadStore();
  finishPreservedRun(store, 1);
  finishPreservedRun(store, 2, "incomplete-source-coverage");
  failRun(store, 3);
  failRun(store, 4);
  finishPreservedRun(store, 5);

  const state = store.usePostCallPipelineStore.getState();
  assert.equal(store.selectActivePipelineCount(state), 0);
  assert.equal(store.selectAnyActivePipeline(state)?.currentStatus, "error");
});

test("finished and error entries are not counted; in-flight ones are", async () => {
  const store = await loadStore();
  finishPreservedRun(store, 1);
  failRun(store, 2);
  store.handlePipelineStatus({ noteId: 3, step: "pipeline", status: "running" });
  store.handlePipelineStatus({ noteId: 3, step: "title", status: "running" });

  assert.equal(store.selectActivePipelineCount(store.usePostCallPipelineStore.getState()), 1);
});

test("a running entry is shown ahead of earlier error and finished entries", async () => {
  const store = await loadStore();
  failRun(store, 1);
  finishPreservedRun(store, 2);
  store.handlePipelineStatus({ noteId: 9, step: "pipeline", status: "running" });
  store.handlePipelineStatus({ noteId: 9, step: "notes", status: "running" });

  const shown = store.selectAnyActivePipeline(store.usePostCallPipelineStore.getState());
  assert.equal(shown?.noteId, 9);
});

test("a running entry is shown ahead of an earlier queued entry", async () => {
  const store = await loadStore();
  store.handlePipelineStatus({ noteId: 1, step: "pipeline", status: "running" });
  store.handlePipelineStatus({ noteId: 1, step: "retranscribe", status: "pending" });
  store.handlePipelineStatus({ noteId: 2, step: "pipeline", status: "running" });
  store.handlePipelineStatus({ noteId: 2, step: "notes", status: "running" });

  const shown = store.selectAnyActivePipeline(store.usePostCallPipelineStore.getState());
  assert.equal(shown?.noteId, 2);
});

test("a queued entry is shown ahead of an error entry", async () => {
  const store = await loadStore();
  failRun(store, 1);
  store.handlePipelineStatus({ noteId: 2, step: "pipeline", status: "running" });
  store.handlePipelineStatus({ noteId: 2, step: "retranscribe", status: "pending" });

  const shown = store.selectAnyActivePipeline(store.usePostCallPipelineStore.getState());
  assert.equal(shown?.noteId, 2);
  assert.equal(shown?.currentStatus, "pending");
});

test("a lone error entry is still shown and is not counted", async () => {
  const store = await loadStore();
  failRun(store, 7);

  const state = store.usePostCallPipelineStore.getState();
  assert.equal(store.selectAnyActivePipeline(state)?.noteId, 7);
  assert.equal(store.selectActivePipelineCount(state), 0);
});

test("a retry after a fatal error starts a fresh clock and clears the old state", async () => {
  const store = await loadStore();
  const realNow = Date.now;
  try {
    Date.now = () => 1000;
    store.handlePipelineStatus({ noteId: 6, step: "pipeline", status: "running" });
    store.handlePipelineStatus({
      noteId: 6,
      step: "retranscribe",
      status: "complete",
      preserved: true,
      reason: "no-segments",
    });
    store.handlePipelineStatus({ noteId: 6, step: "title", status: "error", error: "boom" });

    Date.now = () => 5000;
    store.handlePipelineStatus({ noteId: 6, step: "pipeline", status: "running" });
  } finally {
    Date.now = realNow;
  }

  const entry = store.selectPipelineForNote(store.usePostCallPipelineStore.getState(), 6);
  assert.equal(entry?.startedAt, 5000);
  assert.equal(entry?.preservedReason, null);
  assert.equal(entry?.error, null);
  assert.equal(entry?.diff, null);
  assert.deepEqual(entry?.steps, { pipeline: "running" });
});

test("a retry on a finished preserved entry does not inherit its clock or notice", async () => {
  const store = await loadStore();
  const realNow = Date.now;
  try {
    Date.now = () => 1000;
    finishPreservedRun(store, 8);
    Date.now = () => 9000;
    store.handlePipelineStatus({ noteId: 8, step: "pipeline", status: "running" });
    store.handlePipelineStatus({ noteId: 8, step: "retranscribe", status: "running" });
  } finally {
    Date.now = realNow;
  }

  const state = store.usePostCallPipelineStore.getState();
  const entry = store.selectPipelineForNote(state, 8);
  assert.equal(entry?.startedAt, 9000);
  assert.equal(entry?.preservedReason, null);
  assert.equal(store.selectAnyActivePipeline(state)?.noteId, 8);
});

test("a non-fatal error mid-run does not erase the preserved notice", async () => {
  const store = await loadStore();
  const { handlePipelineStatus } = store;
  handlePipelineStatus({ noteId: 5, step: "pipeline", status: "running" });
  handlePipelineStatus({
    noteId: 5,
    step: "retranscribe",
    status: "complete",
    preserved: true,
    reason: "no-segments",
  });
  handlePipelineStatus({ noteId: 5, step: "classify", status: "error", error: "x" });
  handlePipelineStatus({ noteId: 5, step: "title", status: "running" });
  handlePipelineStatus({ noteId: 5, step: "pipeline", status: "complete" });

  const entry = store.selectPipelineForNote(store.usePostCallPipelineStore.getState(), 5);
  assert.equal(entry?.preservedReason, "no-segments");
});

test("forgetPipeline drops only the deleted note's entry", async () => {
  const store = await loadStore();
  finishPreservedRun(store, 1);
  failRun(store, 2);

  store.forgetPipeline(1);

  const state = store.usePostCallPipelineStore.getState();
  assert.equal(store.selectPipelineForNote(state, 1), null);
  assert.notEqual(store.selectPipelineForNote(state, 2), null);
});

test("forgetPipeline on an unknown note changes nothing", async () => {
  const store = await loadStore();
  failRun(store, 2);
  const before = store.usePostCallPipelineStore.getState().activePipelines;

  store.forgetPipeline(99);

  assert.equal(store.usePostCallPipelineStore.getState().activePipelines, before);
});

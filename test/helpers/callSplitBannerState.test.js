const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../src/helpers/callSplitBannerState.js");

const note = (extra = {}) => ({ call_split_dismissed: 0, enhanced_content: null, ...extra });
const cuts = (...contentBacked) => contentBacked.map((value) => ({ contentBacked: value }));
const enabled = { kind: "enabled" };

const state = async (overrides = {}) => {
  const { callSplitBannerState } = await load();
  return callSplitBannerState({
    note: note(),
    callCount: 2,
    cuts: cuts(true),
    entry: enabled,
    ...overrides,
  });
};

test("a dismissed note and a single call show no banner", async () => {
  assert.equal((await state({ note: note({ call_split_dismissed: 1 }) })).visible, false);
  assert.equal((await state({ callCount: 1, cuts: [] })).visible, false);
});

test("a cue-backed boundary on a note with no notes is the waiting banner", async () => {
  const result = await state();

  assert.equal(result.visible, true);
  assert.equal(result.waiting, true);
  assert.equal(result.disabledReason, null);
});

test("a gap-only boundary is offered, but the notes are not waiting", async () => {
  const result = await state({ cuts: cuts(false) });

  assert.equal(result.visible, true);
  assert.equal(result.waiting, false);
});

test("notes that already exist make it the ordinary banner, however the boundary reads", async () => {
  const result = await state({ note: note({ enhanced_content: "## Notes" }) });

  assert.equal(result.visible, true);
  assert.equal(result.waiting, false);
});

test("the banner's Split follows the same entry state as the header Split…", async () => {
  assert.equal((await state({ entry: enabled })).disabledReason, null);
  assert.equal(
    (await state({ entry: { kind: "disabled", reason: "transcript-not-ready" } })).disabledReason,
    "transcript-not-ready"
  );
  assert.equal(
    (await state({ entry: { kind: "disabled", reason: "unsafe" } })).disabledReason,
    "unsafe"
  );
  assert.equal((await state({ entry: { kind: "hidden" } })).disabledReason, "transcript-not-ready");
});

// ── The Split… entry points ─────────────────────────────────────────────────

const meeting = (extra = {}) => ({
  note_type: "meeting",
  transcript: JSON.stringify([
    { text: "a", timestamp: 0 },
    { text: "b", timestamp: 10 },
  ]),
  transcript_origin_ms: null,
  ...extra,
});

const entry = async (overrides = {}) => {
  const { splitEntryState } = await load();
  return splitEntryState({ note: meeting(), isRecording: false, pipeline: null, ...overrides });
};

test("the Split… entry is offered on a meeting note with a transcript", async () => {
  assert.deepEqual(await entry(), { kind: "enabled" });
});

test("the Split… entry is hidden while recording, on a non-meeting note and with no transcript", async () => {
  assert.deepEqual(await entry({ isRecording: true }), { kind: "hidden" });
  assert.deepEqual(await entry({ note: meeting({ note_type: "personal" }) }), { kind: "hidden" });
  assert.deepEqual(await entry({ note: meeting({ transcript: "" }) }), { kind: "hidden" });
});

test("the Split… entry waits for the transcript while the pipeline is at or before splitting", async () => {
  for (const pipeline of [
    { currentStep: "pipeline", currentStatus: "running" },
    { currentStep: "retranscribe", currentStatus: "running" },
    { currentStep: "retranscribe", currentStatus: "complete" },
    { currentStep: "splitCalls", currentStatus: "running" },
  ]) {
    assert.deepEqual(
      await entry({ pipeline }),
      { kind: "disabled", reason: "transcript-not-ready" },
      JSON.stringify(pipeline)
    );
  }
});

test("the Split… entry stays open while the pipeline writes notes, and after it failed", async () => {
  for (const pipeline of [
    { currentStep: "notes", currentStatus: "running" },
    { currentStep: "title", currentStatus: "running" },
    { currentStep: "splitCalls", currentStatus: "skipped" },
    { currentStep: "retranscribe", currentStatus: "error" },
    { currentStep: "pipeline", currentStatus: "complete" },
  ]) {
    assert.deepEqual(await entry({ pipeline }), { kind: "enabled" }, JSON.stringify(pipeline));
  }
});

test("the Split… entry is disabled with a reason when the timing cannot be split", async () => {
  const pending = meeting({
    transcript: JSON.stringify([
      { text: "a", timestamp: 1790870467607 },
      { text: "b", timestamp: 1790870477607 },
    ]),
  });
  const negative = meeting({
    transcript: JSON.stringify([
      { text: "a", timestamp: -5 },
      { text: "b", timestamp: 10 },
    ]),
  });

  assert.deepEqual(await entry({ note: pending }), {
    kind: "disabled",
    reason: "transcript-not-ready",
  });
  assert.deepEqual(await entry({ note: negative }), { kind: "disabled", reason: "unsafe" });
});

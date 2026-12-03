const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../src/helpers/callSplitBannerState.js");

const note = (extra = {}) => ({ call_split_dismissed: 0, enhanced_content: null, ...extra });
const cuts = (...contentBacked) => contentBacked.map((value) => ({ contentBacked: value }));
const safe = { ok: true };

const state = async (overrides = {}) => {
  const { callSplitBannerState } = await load();
  return callSplitBannerState({
    note: note(),
    callCount: 2,
    cuts: cuts(true),
    pipelineRunning: false,
    safety: safe,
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

test("a running pipeline disables Split with a reason the banner can show", async () => {
  const result = await state({ pipelineRunning: true });

  assert.equal(result.disabledReason, "transcript-not-ready");
});

test("timing that is not anchored yet reads as the transcript not being ready", async () => {
  const result = await state({ safety: { ok: false, reason: "pending" } });

  assert.equal(result.disabledReason, "transcript-not-ready");
});

test("timing that cannot be cut reliably says so", async () => {
  const result = await state({ safety: { ok: false, reason: "missing-timestamps" } });

  assert.equal(result.disabledReason, "unsafe");
});

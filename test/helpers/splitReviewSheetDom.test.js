const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  pretendToBeVisual: true,
  url: "http://localhost/",
});
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLButtonElement",
  "Node",
  "Element",
  "MutationObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "KeyboardEvent",
  "MouseEvent",
  "FocusEvent",
  "Event",
  "CustomEvent",
  "DocumentFragment",
  "NodeFilter",
  "HTMLDivElement",
  "HTMLLabelElement",
]) {
  if (dom.window[key] === undefined) continue;
  Object.defineProperty(globalThis, key, {
    value: dom.window[key],
    configurable: true,
    writable: true,
  });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { register } = require("tsx/cjs/api");
register();

const React = require("react");
const { createRoot } = require("react-dom/client");
const { act } = React;
globalThis.React = React;
const SplitReviewSheet = require("../../src/components/notes/SplitReviewSheet.tsx").default;

test.after(() => dom.window.close());

// An invented 60-line, two-call transcript; every line has its own timestamp.
const transcriptLines = (edit = {}) =>
  Array.from({ length: 60 }, (_, i) => ({
    id: `l${i}`,
    speaker: i < 30 ? "speaker_0" : "speaker_1",
    text: edit[i] ?? `Line ${i} about the quarterly roadmap`,
    timestamp: i < 30 ? i * 20 : 900 + i * 20,
  }));

const noteWith = (lines, extra = {}) => ({
  id: 41,
  title: "Morning calls",
  note_type: "meeting",
  transcript: JSON.stringify(lines),
  transcript_origin_ms: null,
  ...extra,
});

const candidate = (lineIndex, extra = {}) => ({
  position: lineIndex,
  lineIndex,
  text: `Line ${lineIndex} about the quarterly roadmap`,
  atSeconds: lineIndex * 20,
  atMs: null,
  gapSeconds: 300,
  reasons: ["long-gap"],
  score: 3,
  detected: false,
  contentBacked: false,
  window: null,
  ...extra,
});

function fakeApi({
  candidates = [candidate(30, { detected: true }), candidate(45)],
  startExtra = {},
  startFails = null,
} = {}) {
  const api = {
    starts: [],
    cancels: [],
    stops: [],
    resumes: [],
    splits: [],
    checks: [],
    listeners: new Set(),
    nextId: 0,
    resolveStart: null,
    holdStart: false,
    emit(event) {
      for (const listener of api.listeners) listener(event);
    },
    splitReviewStart: (noteId) => {
      api.nextId += 1;
      const reviewId = `r${api.nextId}`;
      api.starts.push({ noteId, reviewId });
      if (startFails === "throw") return Promise.reject(new Error("ipc gone"));
      if (startFails) return Promise.resolve({ success: false, reason: startFails });
      const result = {
        success: true,
        reviewId,
        candidates,
        modelAvailable: true,
        control: null,
        ...startExtra,
      };
      if (!api.holdStart) return Promise.resolve(result);
      return new Promise((resolve) => {
        api.resolveStart = () => resolve(result);
      });
    },
    splitReviewCancel: (reviewId) => {
      api.cancels.push(reviewId);
      return Promise.resolve({ success: true });
    },
    splitReviewStop: (reviewId) => {
      api.stops.push(reviewId);
      return Promise.resolve({ success: true });
    },
    splitReviewResume: (reviewId) => {
      api.resumes.push(reviewId);
      return Promise.resolve({ success: true });
    },
    splitReviewCheck: (reviewId, lineIndex) => {
      api.checks.push({ reviewId, lineIndex });
      return Promise.resolve({ success: true, window: null });
    },
    onSplitReviewProgress: (listener) => {
      api.listeners.add(listener);
      return () => api.listeners.delete(listener);
    },
    splitNoteCalls: (noteId, cuts, options) => {
      api.splits.push({ noteId, cuts, options, cancelsBefore: [...api.cancels] });
      return Promise.resolve({ success: true, parentNoteId: noteId, childNoteIds: [99] });
    },
  };
  dom.window.electronAPI = api;
  return api;
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

async function mount({ note, open = true, api }) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  const finished = [];
  const props = {
    open,
    onOpenChange: () => {},
    note,
    displaySegments: JSON.parse(note.transcript),
    splitBlockedReason: null,
    onSplitFinished: (result) => finished.push(result),
  };
  const render = async (overrides = {}) => {
    Object.assign(props, overrides);
    props.displaySegments = JSON.parse(props.note.transcript);
    await act(async () => {
      root.render(React.createElement(SplitReviewSheet, { ...props }));
    });
    await settle();
  };
  await render();
  return {
    api,
    finished,
    render,
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

const $ = (selector) => dom.window.document.body.querySelector(selector);
const checkbox = (lineIndex) => $(`li[data-line-index="${lineIndex}"] input[type="checkbox"]`);
const click = (element) =>
  act(async () => {
    element.click();
  });

const yesFor = (reviewId, lineIndex) => ({
  reviewId,
  lineIndex,
  state: "done",
  verdict: "yes",
  quoteBefore: "the quarterly roadmap",
  quoteAfter: "the quarterly roadmap",
  title: "Planning call",
  evidence: true,
  modelMayTick: true,
});

test("opening the sheet starts a review for its note", async () => {
  const api = fakeApi();
  const h = await mount({ note: noteWith(transcriptLines()), api });

  assert.deepEqual(api.starts, [{ noteId: 41, reviewId: "r1" }]);
  assert.equal(checkbox(30).checked, true);
  assert.equal(checkbox(45).checked, false);
  await h.unmount();
});

const verdictOf = (lineIndex) =>
  $(`li[data-line-index="${lineIndex}"] [data-verdict]`).getAttribute("data-verdict");

test("verdicts show only for progress of the review the sheet started", async () => {
  const api = fakeApi();
  const h = await mount({ note: noteWith(transcriptLines()), api });

  await act(async () => api.emit(yesFor("someone-else", 45)));
  assert.equal(verdictOf(45), "queued");

  await act(async () => api.emit(yesFor("r1", 45)));
  assert.equal(verdictOf(45), "yes");
  await h.unmount();
});

test("a verified yes after a passed control shows the verdict and quotes but never ticks the box", async () => {
  const api = fakeApi();
  const h = await mount({ note: noteWith(transcriptLines()), api });

  await act(async () => api.emit({ reviewId: "r1", control: "passed" }));
  await act(async () => api.emit(yesFor("r1", 45)));

  assert.equal(checkbox(45).checked, false);
  assert.equal(verdictOf(45), "yes");
  assert.ok($('li[data-line-index="45"]').textContent.includes("notes.splitReview.quotesLabel"));
  assert.equal(checkbox(30).checked, true);
  await h.unmount();
});

test("closing the sheet cancels its review, and so does unmounting it", async () => {
  const api = fakeApi();
  const h = await mount({ note: noteWith(transcriptLines()), api });

  await h.render({ open: false });
  assert.deepEqual(api.cancels, ["r1"]);

  await h.render({ open: true });
  assert.equal(api.starts.length, 2);
  await h.unmount();
  assert.deepEqual(api.cancels, ["r1", "r2"]);
});

test("verdicts from a cancelled review never apply to the next one", async () => {
  const api = fakeApi();
  const h = await mount({ note: noteWith(transcriptLines()), api });
  await h.render({ open: false });
  await h.render({ open: true });

  await act(async () => api.emit(yesFor("r1", 45)));

  assert.equal(verdictOf(45), "queued");
  assert.equal(checkbox(45).checked, false);
  await h.unmount();
});

test("progress that arrives before the start call returns is still applied", async () => {
  const api = fakeApi();
  api.holdStart = true;
  const h = await mount({ note: noteWith(transcriptLines()), api });

  await act(async () => api.emit(yesFor("r1", 45)));
  await act(async () => api.resolveStart());
  await settle();

  assert.equal(verdictOf(45), "yes");
  assert.equal(checkbox(45).checked, false);
  await h.unmount();
});

test("a box the user touched is never changed by a later verdict", async () => {
  const api = fakeApi();
  const h = await mount({ note: noteWith(transcriptLines()), api });

  await click(checkbox(30));
  await act(async () => api.emit(yesFor("r1", 30)));

  assert.equal(checkbox(30).checked, false);
  await h.unmount();
});

test("split freezes the ticked cuts, and the payload is that snapshot even if verdicts arrive", async () => {
  const api = fakeApi();
  const h = await mount({ note: noteWith(transcriptLines()), api });

  await click($('[data-action="review-split"]'));
  const listed = [...dom.window.document.body.querySelectorAll("[data-confirm-line]")].map((el) =>
    Number(el.getAttribute("data-confirm-line"))
  );
  assert.deepEqual(listed, [30]);

  await act(async () => api.emit(yesFor("r1", 45)));
  const after = [...dom.window.document.body.querySelectorAll("[data-confirm-line]")].map((el) =>
    Number(el.getAttribute("data-confirm-line"))
  );
  assert.deepEqual(after, [30]);

  await click($('[data-action="confirm-split"]'));
  await settle();

  assert.equal(api.splits.length, 1);
  assert.deepEqual(api.splits[0].cuts, [
    { lineIndex: 30, expectedText: "Line 30 about the quarterly roadmap", title: "" },
  ]);
  assert.deepEqual(api.splits[0].options, { firstTitle: "" });
  assert.ok(api.splits[0].cancelsBefore.includes("r1"));
  assert.equal(h.finished[0].success, true);
  await h.unmount();
});

test("a detector cut the user unticked is listed as kept as one in the confirm view", async () => {
  const api = fakeApi();
  const h = await mount({ note: noteWith(transcriptLines()), api });

  await click(checkbox(30));
  await click(checkbox(45));
  await click($('[data-action="review-split"]'));

  assert.ok($('[data-kept-line="30"]'));
  assert.ok($('[data-confirm-line="45"]'));
  await h.unmount();
});

test("a changed transcript cancels the review and disables Split", async () => {
  const api = fakeApi();
  const lines = transcriptLines();
  const h = await mount({ note: noteWith(lines), api });

  await h.render({ note: noteWith(transcriptLines({ 12: "an edited line" })) });

  assert.deepEqual(api.cancels, ["r1"]);
  assert.equal($('[data-action="review-split"]').disabled, true);
  assert.ok($('[data-action="review-again"]'));
  await h.unmount();
});

test("renaming a speaker keeps the review", async () => {
  const api = fakeApi();
  const lines = transcriptLines();
  const h = await mount({ note: noteWith(lines), api });

  await h.render({
    note: noteWith(lines.map((line) => ({ ...line, speakerName: "Avery" }))),
  });

  assert.deepEqual(api.cancels, []);
  assert.equal($('[data-action="review-split"]').disabled, false);
  await h.unmount();
});

test("Split is disabled with a reason while the pipeline holds the note", async () => {
  const api = fakeApi();
  const h = await mount({ note: noteWith(transcriptLines()), api });

  await h.render({ splitBlockedReason: "transcript-not-ready" });

  assert.equal($('[data-action="review-split"]').disabled, true);
  await h.unmount();
});

test("a picked line becomes a ticked row that can be checked with the AI", async () => {
  const api = fakeApi();
  const h = await mount({ note: noteWith(transcriptLines()), api });

  await click($('[data-action="add-cut"]'));
  assert.equal($('[data-pick-line="30"]'), null);
  await click($('[data-pick-line="10"]'));

  assert.equal(checkbox(10).checked, true);
  const checkButton = [
    ...dom.window.document.body.querySelectorAll(`li[data-line-index="10"] button`),
  ].find((button) => button.textContent === "notes.splitReview.checkWithAi");
  assert.ok(checkButton);
  await click(checkButton);
  await settle();
  assert.deepEqual(api.checks, [{ reviewId: "r1", lineIndex: 10 }]);
  await h.unmount();
});

const bodyText = () => dom.window.document.body.textContent;

test("a start overtaken by a transcript change does not leave the sheet loading", async () => {
  const api = fakeApi();
  api.holdStart = true;
  const h = await mount({ note: noteWith(transcriptLines()), api });
  assert.ok(bodyText().includes("notes.splitReview.loading"));

  await h.render({ note: noteWith(transcriptLines({ 12: "an edited line" })) });
  await act(async () => api.resolveStart());
  await settle();

  assert.ok(!bodyText().includes("notes.splitReview.loading"));
  assert.ok($('[data-action="review-again"]'));
  await h.unmount();
});

test("while the review is starting the sheet does not say the AI is unavailable", async () => {
  const api = fakeApi();
  api.holdStart = true;
  const h = await mount({ note: noteWith(transcriptLines()), api });

  assert.ok(bodyText().includes("notes.splitReview.loading"));
  assert.ok(!bodyText().includes("notes.splitReview.noModel"));
  assert.ok(!bodyText().includes("notes.splitReview.noCandidates"));
  await act(async () => api.resolveStart());
  await h.unmount();
});

for (const [label, startFails] of [
  ["is refused", "note-not-found"],
  ["throws", "throw"],
]) {
  test(`a start that ${label} says it failed and offers to try again`, async () => {
    const api = fakeApi({ startFails });
    const h = await mount({ note: noteWith(transcriptLines()), api });

    assert.ok(bodyText().includes("notes.splitReview.startFailed"));
    assert.ok(!bodyText().includes("notes.splitReview.noModel"));
    assert.ok(!bodyText().includes("notes.splitReview.noCandidates"));
    assert.ok(!bodyText().includes("notes.splitReview.loading"));
    await click($('[data-action="review-again"]'));
    assert.equal(api.starts.length, 2);
    await h.unmount();
  });
}

test("a run the model stopped answering says so", async () => {
  const api = fakeApi();
  const h = await mount({ note: noteWith(transcriptLines()), api });

  await act(async () =>
    api.emit({ reviewId: "r1", finished: "model-unavailable", control: "passed" })
  );

  assert.ok(bodyText().includes("notes.splitReview.modelStopped"));
  assert.ok(!bodyText().includes("notes.splitReview.noModel"));
  await h.unmount();
});

test("a recording too short for a self-check says so, not that the check failed", async () => {
  const api = fakeApi();
  const h = await mount({ note: noteWith(transcriptLines()), api });

  await act(async () => api.emit({ reviewId: "r1", control: "too-short" }));

  assert.ok(bodyText().includes("notes.splitReview.controlTooShort"));
  assert.ok(!bodyText().includes("notes.splitReview.controlNotRun"));
  await h.unmount();
});

test("a line added by hand is timed on the same clock as the review's own rows", async () => {
  const clockMs = Date.UTC(2026, 0, 5, 9, 0, 0);
  const api = fakeApi({ startExtra: { clockMs } });
  const h = await mount({ note: noteWith(transcriptLines(), { transcript_origin_ms: null }), api });

  await click($('[data-action="add-cut"]'));
  await click($('[data-pick-line="10"]'));

  assert.equal(
    $('li[data-line-index="10"]').getAttribute("data-at-ms"),
    String(clockMs + 200 * 1000)
  );
  await h.unmount();
});

test("Stop keeps the review, so a row can be checked again and the rest resumed", async () => {
  const api = fakeApi();
  const h = await mount({ note: noteWith(transcriptLines()), api });
  await act(async () => api.emit({ reviewId: "r1", lineIndex: 30, state: "checking" }));

  await click($('[data-action="stop-review"]'));
  await act(async () => api.emit({ reviewId: "r1", finished: "cancelled", control: "passed" }));

  assert.deepEqual(api.stops, ["r1"]);
  assert.deepEqual(api.cancels, []);
  const again = [
    ...dom.window.document.body.querySelectorAll('li[data-line-index="30"] button'),
  ].find((b) => b.textContent === "notes.splitReview.checkAgain");
  assert.ok(again, "check again is offered after Stop");
  await click(again);
  await settle();
  assert.deepEqual(api.checks, [{ reviewId: "r1", lineIndex: 30 }]);

  await click($('[data-action="resume-review"]'));
  await settle();
  assert.deepEqual(api.resumes, ["r1"]);
  assert.ok($('[data-action="stop-review"]'), "the resumed run can be stopped again");
  await h.unmount();
});

test("the confirm view says a blank first title will be written again", async () => {
  const api = fakeApi({ startExtra: { titleRegenerates: true } });
  const h = await mount({ note: noteWith(transcriptLines()), api });

  await click($('[data-action="review-split"]'));

  assert.ok(bodyText().includes("notes.splitReview.confirmFirstRegenerated"));
  await h.unmount();
});

test("the confirm view names the old title when it will be kept", async () => {
  const api = fakeApi({ startExtra: { titleRegenerates: false } });
  const h = await mount({ note: noteWith(transcriptLines()), api });

  await click($('[data-action="review-split"]'));

  assert.ok(!bodyText().includes("notes.splitReview.confirmFirstRegenerated"));
  await h.unmount();
});

test("progress counts only the places the AI was asked about", async () => {
  const api = fakeApi();
  const h = await mount({ note: noteWith(transcriptLines()), api });

  await click($('[data-action="add-cut"]'));
  await click($('[data-pick-line="10"]'));
  await act(async () => api.emit(yesFor("r1", 30)));

  assert.equal($("[data-progress]").getAttribute("data-progress"), "1/2");
  await h.unmount();
});

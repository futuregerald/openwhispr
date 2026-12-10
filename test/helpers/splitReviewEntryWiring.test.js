const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");
const { JSDOM } = require("jsdom");

// Mounts the real notes view (list, editor, banner, sheet) in jsdom and drives the
// three ways into the split review. Only window.electronAPI is faked.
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
  "localStorage",
]) {
  if (dom.window[key] === undefined) continue;
  Object.defineProperty(globalThis, key, {
    value: dom.window[key],
    configurable: true,
    writable: true,
  });
}
const Inert = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
globalThis.ResizeObserver = dom.window.ResizeObserver = Inert;
globalThis.IntersectionObserver = dom.window.IntersectionObserver = Inert;
dom.window.matchMedia = globalThis.matchMedia = () => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
});
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
dom.window.localStorage.setItem("notesOnboardingComplete", "true");
dom.window.localStorage.setItem("chatAgentProvider", "local");

const SRC = path.join(__dirname, "..", "..", "src");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function resolveAlias(request, ...rest) {
  if (request.startsWith("@/")) {
    return originalResolve.call(this, path.join(SRC, request.slice(2)), ...rest);
  }
  return originalResolve.call(this, request, ...rest);
};
for (const ext of [".svg", ".png", ".jpg", ".css", ".mp3", ".wav"]) {
  require.extensions[ext] = (module, filename) => {
    module.exports = filename;
  };
}

// Invented two-call transcript.
const lines = Array.from({ length: 60 }, (_, i) => ({
  id: `l${i}`,
  speaker: i < 30 ? "speaker_0" : "speaker_1",
  text: `Line ${i} about the garden plan`,
  timestamp: i < 30 ? i * 20 : 900 + i * 20,
}));
const meeting = (id, title) => ({
  id,
  title,
  content: "",
  note_type: "meeting",
  transcript: JSON.stringify(lines),
  created_at: "2026-01-01 10:00:00",
  updated_at: "2026-01-01 10:00:00",
  folder_id: 1,
});

const api = {
  starts: [],
  notes: [meeting(41, "Alpha sync"), meeting(42, "Beta sync")],
  getNotes: async () => api.notes,
  getFolders: async () => [{ id: 1, name: "Personal", is_default: 1 }],
  getFolderNoteCounts: async () => [],
  scanNoteCallBoundaries: async () => ({
    success: true,
    callCount: 2,
    cuts: [{ lineIndex: 30, contentBacked: false }],
  }),
  splitReviewStart: async (noteId) => {
    api.starts.push(noteId);
    return {
      success: true,
      reviewId: `r${api.starts.length}`,
      candidates: [],
      modelAvailable: true,
      clockMs: null,
    };
  },
};
dom.window.electronAPI = new Proxy(api, {
  get: (target, key) => {
    if (key in target) return target[key];
    if (String(key).startsWith("on")) return () => () => {};
    return () => Promise.resolve(undefined);
  },
});

require("tsx/cjs/api").register();
const React = require("react");
const { createRoot } = require("react-dom/client");
const { act } = React;
globalThis.React = React;
const PersonalNotesView = require("../../src/components/notes/PersonalNotesView.tsx").default;
const { ToastProvider } = require("../../src/components/ui/Toast.tsx");
const { useMeetingRecordingStore } = require("../../src/stores/meetingRecordingStore.ts");
const {
  usePostCallPipelineStore,
  handlePipelineStatus,
} = require("../../src/stores/postCallPipelineStore.ts");
const { setActiveNoteId } = require("../../src/stores/noteStore.ts");

test.after(() => {
  dom.window.dispatchEvent(new dom.window.Event("beforeunload"));
  dom.window.close();
});

const doc = dom.window.document;
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
const click = async (element) => {
  await act(async () => element.click());
  await settle();
};

async function mountView(t) {
  api.starts.length = 0;
  usePostCallPipelineStore.setState({ activePipelines: {} });
  useMeetingRecordingStore.setState({ isRecording: false, recordingNoteId: null });
  await act(async () => setActiveNoteId(null));
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(React.createElement(ToastProvider, null, React.createElement(PersonalNotesView)));
  });
  await settle();
  const unmount = async () => {
    if (!host.isConnected) return;
    await act(async () => root.unmount());
    host.remove();
  };
  t.after(unmount);
  return unmount;
}

const rowOf = (title) =>
  [...doc.querySelectorAll("button")].find((b) => b.querySelector("p")?.textContent === title);
const openMenuOf = async (title) => {
  const trigger = rowOf(title).querySelector("[aria-haspopup=menu]");
  await act(async () => {
    trigger.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await settle();
};
const closeMenu = async () => {
  await act(async () => {
    doc.activeElement?.dispatchEvent(
      new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
  });
  await settle();
};
const sheetOpen = () => Boolean(doc.querySelector('[role="dialog"]'));
const cancelSheet = async () => {
  const cancel = [...doc.querySelectorAll('[role="dialog"] button')].find(
    (b) => b.textContent === "Cancel"
  );
  await click(cancel);
};

test("Split… in the list opens the sheet once; going to another note and back does not reopen it", async (t) => {
  const unmount = await mountView(t);

  await openMenuOf("Alpha sync");
  await click(doc.querySelector('[data-action="split-note"]'));
  assert.deepEqual(api.starts, [41]);
  assert.equal(sheetOpen(), true);

  await cancelSheet();
  assert.equal(sheetOpen(), false);
  await click(rowOf("Beta sync"));
  await click(rowOf("Alpha sync"));

  assert.deepEqual(api.starts, [41]);
  assert.equal(sheetOpen(), false);

  await openMenuOf("Alpha sync");
  await click(doc.querySelector('[data-action="split-note"]'));
  assert.deepEqual(api.starts, [41, 41], "asking again from the list opens it again");
  await cancelSheet();
  await unmount();
});

test("the header Split… and the banner open the same sheet", async (t) => {
  const unmount = await mountView(t);
  await click(rowOf("Alpha sync"));

  await click(doc.querySelector('[data-action="open-split-review"]'));
  assert.deepEqual(api.starts, [41]);
  await cancelSheet();

  await click(doc.querySelector('[data-action="banner-split"]'));
  assert.deepEqual(api.starts, [41, 41]);
  assert.equal(doc.querySelectorAll('[role="dialog"]').length, 1);
  await cancelSheet();
  await unmount();
});

test("the list offers no Split… for the note being recorded", async (t) => {
  const unmount = await mountView(t);
  await act(async () =>
    useMeetingRecordingStore.setState({ isRecording: true, recordingNoteId: 41 })
  );
  await settle();

  await openMenuOf("Alpha sync");
  assert.equal(doc.querySelector('[data-action="split-note"]'), null);
  await closeMenu();

  await openMenuOf("Beta sync");
  assert.ok(doc.querySelector('[data-action="split-note"]'));
  await closeMenu();
  await unmount();
});

test("the header and the banner agree while the pipeline runs", async (t) => {
  const unmount = await mountView(t);
  await click(rowOf("Alpha sync"));
  const header = () => doc.querySelector('[data-action="open-split-review"]');
  const banner = () => doc.querySelector('[data-action="banner-split"]');

  await act(async () => {
    handlePipelineStatus({ noteId: 41, step: "pipeline", status: "running" });
    handlePipelineStatus({ noteId: 41, step: "notes", status: "running" });
  });
  await settle();
  assert.equal(header().disabled, false, "the review may run while notes are written");
  assert.equal(banner().disabled, header().disabled);

  await act(async () => {
    handlePipelineStatus({ noteId: 41, step: "retranscribe", status: "running" });
  });
  await settle();
  assert.equal(header().disabled, true, "the transcript is being rewritten");
  assert.equal(banner().disabled, header().disabled);
  await unmount();
});

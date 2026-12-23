const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");
const { JSDOM } = require("jsdom");

// Mounts the real notes view in jsdom and drives the combine entry points:
// selection, the dialog, the delete dialog, the chip and the dividers. Only window.electronAPI is faked.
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

// Invented calls; no real call content.
const callLines = (speaker, label) =>
  Array.from({ length: 4 }, (_, i) => ({
    text: `${label} ${i} about the allotment rota`,
    source: "system",
    speaker,
    timestamp: i * 15,
  }));
const meeting = (id, title, createdAt, extra = {}) => ({
  id,
  title,
  content: "",
  note_type: "meeting",
  transcript: JSON.stringify(callLines("speaker_0", title)),
  created_at: createdAt,
  updated_at: createdAt,
  folder_id: 1,
  transcript_origin_ms: Date.UTC(2026, 10, 12, 9, 0, 0),
  transcript_origin_source: "audio:system",
  ...extra,
});
const combinedTranscript = JSON.stringify([
  {
    text: "Rota first",
    source: "system",
    speaker: "speaker_0",
    timestamp: 0,
    sourceNoteId: 91,
    sourceTimestamp: 0,
  },
  {
    text: "Rota second",
    source: "system",
    speaker: "speaker_0",
    timestamp: 10,
    sourceNoteId: 91,
    sourceTimestamp: 10,
  },
  {
    text: "Later one",
    source: "system",
    speaker: "speaker_1",
    timestamp: 900,
    sourceNoteId: 92,
    sourceTimestamp: 0,
  },
  {
    text: "Later two",
    source: "system",
    speaker: "speaker_1",
    timestamp: 915,
    sourceNoteId: 92,
    sourceTimestamp: 15,
  },
]);

const events = [];
const api = {
  notes: [],
  combinePayloads: [],
  deletes: [],
  audioRequests: [],
  getNotes: async (noteType) =>
    noteType === "meeting" ? api.notes.filter((n) => n.note_type === "meeting") : api.notes,
  getNote: async (id) => api.notes.find((n) => n.id === id) ?? null,
  getFolders: async () => [{ id: 1, name: "Personal", is_default: 1 }],
  getFolderNoteCounts: async () => [],
  getMeetingTypes: async () => [],
  checkCombineEligibility: async () => ({ ok: true }),
  updateNote: async (id, fields) => {
    events.push(`update:start:${id}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
    events.push(`update:end:${id}`);
    return { success: true, note: { ...api.notes.find((n) => n.id === id), ...fields } };
  },
  combineNotes: async (payload) => {
    events.push("combine");
    api.combinePayloads.push(payload);
    return { success: true, combinedNoteId: 99, sourceIds: payload.sourceIds };
  },
  getCombinedSources: async (noteId) => ({
    success: true,
    noteId,
    isCombined: true,
    sources: [
      { id: 91, title: "Rota", ordinal: 1, created_at: "2026-11-12 09:00:00" },
      { id: 92, title: "Rota again", ordinal: 2, created_at: "2026-11-12 09:15:00" },
    ],
    canSeparate: true,
    separateBlocked: null,
    deleteOptions: {
      hiddenSourceCount: 2,
      options: ["restore", "delete"],
      defaultOption: "restore",
      survivorId: null,
    },
  }),
  deleteNote: async (id, options) => {
    api.deletes.push({ id, options });
    return { success: true };
  },
  getNoteAudioPaths: async (noteId, sourceNoteId) => {
    api.audioRequests.push([noteId, sourceNoteId]);
    return { micPath: null, systemPath: null, micUrl: null, systemUrl: null };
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
const { usePostCallPipelineStore } = require("../../src/stores/postCallPipelineStore.ts");
const { setActiveNoteId } = require("../../src/stores/noteStore.ts");
const noteStore = require("../../src/stores/noteStore.ts");

test.after(() => {
  dom.window.dispatchEvent(new dom.window.Event("beforeunload"));
  dom.window.close();
});

const doc = dom.window.document;
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
const click = async (element, init = {}) => {
  await act(async () => {
    element.dispatchEvent(
      new dom.window.MouseEvent("click", { bubbles: true, cancelable: true, ...init })
    );
  });
  await settle();
};

async function mountView(t, notes) {
  api.notes = notes;
  api.combinePayloads.length = 0;
  api.deletes.length = 0;
  api.audioRequests.length = 0;
  events.length = 0;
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
  await act(async () => {
    await noteStore.initializeNotes(null, 50, null);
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

const rowOf = (id) => doc.querySelector(`[data-note-row="${id}"]`);
const selectedIds = () =>
  [...doc.querySelectorAll('[data-selected="true"]')].map((row) => Number(row.dataset.noteRow));
const bar = () => doc.querySelector("[data-selection-bar]");
const openMenuOf = async (id) => {
  const trigger = rowOf(id).querySelector("[aria-haspopup=menu]");
  await act(async () => {
    trigger.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await settle();
};
const threeMeetings = () => [
  meeting(41, "Rota planning", "2026-11-12 11:00:00"),
  meeting(42, "Rota planning again", "2026-11-12 10:00:00"),
  meeting(43, "Seed order", "2026-11-12 09:00:00"),
];

test("Ctrl-click toggles, Shift-click selects a range, Esc clears, a plain click opens", async (t) => {
  const unmount = await mountView(t, threeMeetings());
  const openTitle = () => String(doc.querySelector("[contenteditable]")?.textContent ?? "");
  await click(rowOf(42));
  assert.equal(openTitle(), "Rota planning again");

  await click(rowOf(41), { ctrlKey: true });
  await click(rowOf(43), { ctrlKey: true });
  assert.deepEqual(selectedIds().sort(), [41, 43]);
  assert.equal(openTitle(), "Rota planning again", "a modifier click opens nothing");
  await click(rowOf(43), { ctrlKey: true });
  assert.deepEqual(selectedIds(), [41]);
  await click(rowOf(41), { ctrlKey: true });
  await click(rowOf(41), { ctrlKey: true });

  await click(rowOf(43), { shiftKey: true });
  assert.deepEqual(selectedIds().sort(), [41, 42, 43]);
  assert.match(bar().textContent, /3 selected/);

  await act(async () => {
    dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape" }));
  });
  await settle();
  assert.deepEqual(selectedIds(), []);
  assert.equal(bar(), null);

  await click(rowOf(41), { ctrlKey: true });
  await click(rowOf(43));
  assert.deepEqual(selectedIds(), [], "a plain click clears the selection");
  assert.equal(openTitle(), "Seed order", "and opens the note");
  await unmount();
});

test("the bar's Combine opens the dialog with exactly the selected notes, and submits them", async (t) => {
  const unmount = await mountView(t, threeMeetings());
  await click(rowOf(41), { ctrlKey: true });
  await click(rowOf(42), { ctrlKey: true });

  await click(doc.querySelector('[data-action="combine-selected"]'));
  const dialog = doc.querySelector('[data-dialog="combine-calls"]');
  assert.ok(dialog, "the dialog opens");
  const listed = [...dialog.querySelectorAll("[data-combine-call]")].map((el) =>
    Number(el.dataset.combineCall)
  );
  assert.deepEqual(listed, [42, 41], "listed in time order");

  await click(dialog.querySelector('[data-action="submit-combine"]'));
  assert.deepEqual(api.combinePayloads.length, 1);
  assert.deepEqual(api.combinePayloads[0].sourceIds.sort(), [41, 42]);
  assert.deepEqual(api.combinePayloads[0].title, { kind: "source", noteId: 42 });
  assert.equal(doc.querySelector('[data-dialog="combine-calls"]'), null);
  assert.ok(doc.querySelector('[data-action="undo-combine"]'), "the toast offers Undo");
  await unmount();
});

test("the bar refuses a selection that includes a non-meeting note", async (t) => {
  const unmount = await mountView(t, [
    ...threeMeetings(),
    { ...meeting(44, "Shopping list", "2026-11-12 08:00:00"), note_type: "personal" },
  ]);
  await click(rowOf(41), { ctrlKey: true });
  await click(rowOf(44), { ctrlKey: true });
  assert.equal(doc.querySelector('[data-action="combine-selected"]').disabled, true);
  assert.match(bar().textContent, /Only meeting notes can be combined/);
  await unmount();
});

test("Combine with… in the menu seeds the selection with that note", async (t) => {
  const unmount = await mountView(t, threeMeetings());
  await openMenuOf(42);
  await click(doc.querySelector('[data-action="combine-with"]'));
  assert.deepEqual(selectedIds(), [42]);
  assert.match(bar().textContent, /1 selected/);
  await unmount();
});

test("a pending title edit is written before the combine and never after it", async (t) => {
  const unmount = await mountView(t, threeMeetings());
  await click(rowOf(41));
  const title = doc.querySelector("[contenteditable]");
  await act(async () => {
    title.textContent = "Rota planning, edited";
    title.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
  await click(rowOf(41), { ctrlKey: true });
  await click(rowOf(42), { ctrlKey: true });
  await click(doc.querySelector('[data-action="combine-selected"]'));
  await click(doc.querySelector('[data-action="submit-combine"]'));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1200));
  });

  assert.deepEqual(events, ["update:start:41", "update:end:41", "combine"]);
  await unmount();
});

test("deleting a combined note opens the originals dialog and sends the choice", async (t) => {
  const unmount = await mountView(t, [
    meeting(99, "Rota (combined)", "2026-11-12 09:00:00", {
      transcript: combinedTranscript,
      transcript_origin_source: "combined",
    }),
    ...threeMeetings(),
  ]);
  await openMenuOf(99);
  const remove = [...doc.querySelectorAll('[role="menuitem"]')].find(
    (item) => item.textContent === "Delete"
  );
  await click(remove);
  const dialog = doc.querySelector('[data-dialog="combine-delete"]');
  assert.ok(dialog);
  const options = [...dialog.querySelectorAll("[data-delete-option]")].map(
    (input) => input.dataset.deleteOption
  );
  assert.deepEqual(options, ["restore", "delete"]);
  assert.equal(dialog.querySelector('[data-delete-option="restore"]').checked, true);

  await click(dialog.querySelector('[data-delete-option="delete"]'));
  await click(dialog.querySelector('[data-action="confirm-combined-delete"]'));
  assert.deepEqual(api.deletes, [{ id: 99, options: { originals: "delete" } }]);
  await unmount();
});

test("a combined note shows its chip, call dividers in the transcript, and auditions from its calls", async (t) => {
  const unmount = await mountView(t, [
    meeting(99, "Rota (combined)", "2026-11-12 09:00:00", {
      transcript: combinedTranscript,
      transcript_origin_source: "combined",
    }),
  ]);
  await click(rowOf(99));
  const chip = doc.querySelector('[data-action="combined-chip"]');
  assert.ok(chip);
  assert.match(chip.textContent, /Combined from 2 calls/);

  await click(doc.querySelector('[data-segment-value="transcript"]'));
  const dividers = [...doc.querySelectorAll("[data-combined-divider]")];
  assert.deepEqual(
    dividers.map((el) => Number(el.dataset.combinedDivider)),
    [0, 2]
  );
  assert.match(dividers[1].textContent, /Call 2 · Rota again/);
  await unmount();
});

test("SpeakerPanel auditions each speaker from the call it speaks most in, at that call's own time", async (t) => {
  const played = [];
  class FakeAudio {
    constructor() {
      this.listeners = {};
      this.currentTime = 0;
      this.duration = 1200;
      played.push(this);
    }
    addEventListener(type, fn) {
      (this.listeners[type] = this.listeners[type] || []).push(fn);
    }
    set src(value) {
      this._src = value;
      setTimeout(() => (this.listeners.loadedmetadata || []).forEach((fn) => fn()), 0);
    }
    get src() {
      return this._src;
    }
    play() {
      return Promise.resolve();
    }
    pause() {}
  }
  const previousAudio = globalThis.Audio;
  globalThis.Audio = FakeAudio;
  dom.window.Audio = FakeAudio;
  const previousPaths = api.getNoteAudioPaths;
  api.getNoteAudioPaths = async (noteId, sourceNoteId) => {
    api.audioRequests.push([noteId, sourceNoteId]);
    return {
      micPath: null,
      systemPath: `/tmp/call-${sourceNoteId}.opus`,
      micUrl: null,
      systemUrl: `media://call-${sourceNoteId}`,
    };
  };
  t.after(() => {
    globalThis.Audio = previousAudio;
    api.getNoteAudioPaths = previousPaths;
  });
  api.audioRequests.length = 0;

  const SpeakerPanel = require("../../src/components/notes/SpeakerPanel.tsx").default;
  const { parseTranscriptSegments } = require("../../src/helpers/transcriptSpeakerState.js");
  const segments = parseTranscriptSegments(combinedTranscript).map((s, i) => ({
    ...s,
    id: `s${i}`,
  }));
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  t.after(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  await act(async () => {
    root.render(
      React.createElement(SpeakerPanel, {
        noteId: 99,
        segments,
        onFilterSpeaker: () => {},
        activeSpeakerFilter: null,
        onMapSpeaker: () => {},
        onMergeSpeakers: () => {},
      })
    );
  });
  await settle();
  await settle();

  assert.deepEqual(api.audioRequests.map(([noteId, source]) => [noteId, source]).sort(), [
    [99, 91],
    [99, 92],
  ]);
  const playButtons = [...host.querySelectorAll("button")].filter(
    (b) => b.querySelector("svg") && b.closest("[class*='rounded-md border']")
  );
  const enabled = playButtons.filter((b) => !b.disabled);
  assert.equal(enabled.length, 2, "both speakers have a cue in their own call");
  const probes = played.length;
  await click(enabled[1]);
  const element = played.slice(probes).find((audio) => audio.src === "media://call-92");
  assert.ok(element, "speaker_1 plays the second call's track");
  assert.equal(
    element.currentTime,
    0,
    "seeked by sourceTimestamp, not the combined offset of 900 s"
  );
});

const test = require("node:test");
const assert = require("node:assert/strict");
const { JOB_KINDS, runJob } = require("../../src/helpers/jobDispatch.js");
const { digestGeneratedNotes } = require("../../src/helpers/generatedNotesDigest.js");

// The job a split enqueues for a parent whose title the machine wrote. It runs
// later, so the user may have typed a title by then; that title must survive.
const SEGMENTS = Array.from({ length: 12 }, (_, i) => ({
  text: `Turn ${i}: we walked through the onboarding checklist for the new office.`,
  speaker: `speaker_${i % 2}`,
  source: "system",
  timestamp: i * 20,
}));

function harness({
  title = "Generated title",
  hash = digestGeneratedNotes("Generated title"),
} = {}) {
  const stored = {
    id: 1,
    transcript: JSON.stringify(SEGMENTS),
    title,
    title_generated_hash: hash,
    system_audio_path: null,
    mic_audio_path: null,
    meeting_type_id: null,
    audio_duration_seconds: 240,
  };
  const titleWrites = [];
  const modelCalls = [];
  const databaseManager = {
    getNote: () => ({ ...stored }),
    updateNote: (_id, updates) => {
      if ("title" in updates) titleWrites.push(updates.title);
      Object.assign(stored, updates);
      return { success: true };
    },
    setTitleGeneratedHash: (_id, value) => {
      stored.title_generated_hash = value;
    },
    getSpeakerMappings: () => [],
    getMeetingType: () => null,
    getMeetingTypes: () => [],
  };
  const inference = {
    processText: async (text, opts) => {
      modelCalls.push(opts);
      if (harness.duringModel) harness.duringModel(stored);
      return "Office onboarding";
    },
  };
  return { stored, titleWrites, modelCalls, databaseManager, inference };
}

async function runRegenerateTitle(h) {
  const { PostCallPipelineManager } = await import("../../src/helpers/postCallPipelineManager.js");
  const manager = new PostCallPipelineManager({
    broadcast: () => {},
    databaseManager: h.databaseManager,
    whisperManager: { getModelPath: () => null },
    diarizationManager: { isAvailable: () => false },
    inference: h.inference,
    convertToWav: async () => {},
  });
  process.env.NOTE_FORMATTING_PROVIDER = "openai";
  process.env.NOTE_FORMATTING_MODEL = "gpt-5.5";
  try {
    await runJob({ postCallPipelineManager: manager }, JOB_KINDS.REGENERATE_TITLE, { noteId: 1 });
  } finally {
    delete process.env.NOTE_FORMATTING_PROVIDER;
    delete process.env.NOTE_FORMATTING_MODEL;
    harness.duringModel = null;
  }
}

test("a title that is still the machine's is written again", async () => {
  const h = harness();

  await runRegenerateTitle(h);

  assert.deepEqual(h.titleWrites, ["Office onboarding"]);
});

test("a title the user typed before the job ran is left alone, and the model is not asked", async () => {
  const h = harness({ title: "My own title" });

  await runRegenerateTitle(h);

  assert.deepEqual(h.titleWrites, []);
  assert.equal(h.modelCalls.length, 0);
});

test("a title the user types while the model is writing one is left alone", async () => {
  const h = harness();
  harness.duringModel = (stored) => {
    stored.title = "Typed meanwhile";
  };

  await runRegenerateTitle(h);

  assert.equal(h.modelCalls.length, 1);
  assert.deepEqual(h.titleWrites, []);
  assert.equal(h.stored.title, "Typed meanwhile");
});

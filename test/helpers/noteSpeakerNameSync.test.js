const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { requireSqlite } = require("../support/sqlite.js");

let userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "openwhispr-name-sync-"));
const originalLoad = Module._load;

Module._load = function patchedLoad(request, parent, isMain) {
  if (request === "electron") {
    return {
      app: {
        getPath: () => userDataDir,
        getAppPath: () => process.cwd(),
        isReady: () => false,
      },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

process.env.NODE_ENV = "test";

const DatabaseManager = require("../../src/helpers/database.js");
const NoteSpeakerNameSync = require("../../src/helpers/noteSpeakerNameSync.js");
const { digestGeneratedNotes } = require("../../src/helpers/generatedNotesDigest.js");
const { captureSpeakerNames, parseRecord } = require("../../src/helpers/noteSpeakerNames.js");

const digest = digestGeneratedNotes;

const TRANSCRIPT = [
  { text: "hello from the first speaker", timestamp: 1, speaker: "speaker_0" },
  { text: "and a reply from the second", timestamp: 2, speaker: "speaker_1" },
  { text: "third voice joins in now", timestamp: 3, speaker: "speaker_2" },
];

function createFixture() {
  requireSqlite();
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "openwhispr-name-sync-"));
  const dbm = new DatabaseManager();
  const announced = [];
  const sync = new NoteSpeakerNameSync({
    databaseManager: dbm,
    notifyNoteChanged: (note) => announced.push(note.id),
    youLabel: () => "You",
  });
  return { dbm, sync, announced };
}

function seedNote(
  dbm,
  {
    enhanced,
    title = "Sync",
    generated = true,
    titleGenerated = false,
    transcript = TRANSCRIPT,
  } = {}
) {
  const { note } = dbm.saveNote(title, "", "meeting");
  dbm.db
    .prepare(
      `UPDATE notes SET transcript = ?, enhanced_content = ?, enhanced_generated_hash = ?,
              title_generated_hash = ?, enhanced_speaker_names = ? WHERE id = ?`
    )
    .run(
      JSON.stringify(transcript),
      enhanced,
      generated ? digest(enhanced) : "stale",
      titleGenerated ? digest(title) : null,
      JSON.stringify(captureSpeakerNames(transcript, {}, "You")),
      note.id
    );
  dbm.db.prepare("UPDATE notes SET updated_at = '2020-01-01 00:00:00' WHERE id = ?").run(note.id);
  return note.id;
}

const row = (dbm, id) => dbm.db.prepare("SELECT * FROM notes WHERE id = ?").get(id);
const rename = (dbm, id, speaker, name) => dbm.renameNoteSpeaker(id, speaker, name);

test("a rename updates the notes without any model call, edited or not", () => {
  const { dbm, sync, announced } = createFixture();
  const generated = seedNote(dbm, { enhanced: "Speaker 2 agreed with Speaker 1." });
  const edited = seedNote(dbm, { enhanced: "My edit: Speaker 2 agreed.", generated: false });
  for (const id of [generated, edited]) rename(dbm, id, "speaker_1", "Anselm");
  for (const id of [generated, edited]) assert.equal(sync.sync(id).status, "synced");
  assert.equal(row(dbm, generated).enhanced_content, "Anselm agreed with Speaker 1.");
  assert.equal(row(dbm, edited).enhanced_content, "My edit: Anselm agreed.");
  assert.deepEqual(announced, [generated, edited]);
});

test("the generated hash advances only when the notes matched it before the rewrite", () => {
  const { dbm, sync } = createFixture();
  const generated = seedNote(dbm, { enhanced: "Speaker 2 agreed." });
  const edited = seedNote(dbm, { enhanced: "Speaker 2 agreed.", generated: false });
  for (const id of [generated, edited]) rename(dbm, id, "speaker_1", "Anselm");
  for (const id of [generated, edited]) sync.sync(id);
  assert.equal(row(dbm, generated).enhanced_generated_hash, digest("Anselm agreed."));
  assert.equal(row(dbm, edited).enhanced_generated_hash, "stale");
});

test("updated_at is untouched by a sync", () => {
  const { dbm, sync } = createFixture();
  const id = seedNote(dbm, { enhanced: "Speaker 2 agreed." });
  rename(dbm, id, "speaker_1", "Anselm");
  sync.sync(id);
  assert.equal(row(dbm, id).updated_at, "2020-01-01 00:00:00");
});

test("an AI-written title follows the rename and a typed title does not", () => {
  const { dbm, sync } = createFixture();
  const aiTitle = seedNote(dbm, {
    enhanced: "Speaker 2.",
    title: "Call with Speaker 2",
    titleGenerated: true,
  });
  const typed = seedNote(dbm, { enhanced: "Speaker 2.", title: "Call with Speaker 2" });
  for (const id of [aiTitle, typed]) rename(dbm, id, "speaker_1", "Anselm");
  for (const id of [aiTitle, typed]) sync.sync(id);
  assert.equal(row(dbm, aiTitle).title, "Call with Anselm");
  assert.equal(row(dbm, aiTitle).title_generated_hash, digest("Call with Anselm"));
  assert.equal(row(dbm, typed).title, "Call with Speaker 2");
});

test("a title edited after it was generated is left alone", () => {
  const { dbm, sync } = createFixture();
  const id = seedNote(dbm, {
    enhanced: "Speaker 2.",
    title: "Call with Speaker 2",
    titleGenerated: true,
  });
  dbm.db.prepare("UPDATE notes SET title = 'My Speaker 2 chat' WHERE id = ?").run(id);
  rename(dbm, id, "speaker_1", "Anselm");
  sync.sync(id);
  assert.equal(row(dbm, id).title, "My Speaker 2 chat");
});

test("a title is never escaped", () => {
  const { dbm, sync } = createFixture();
  const id = seedNote(dbm, { enhanced: "x", title: "Call with Speaker 2", titleGenerated: true });
  rename(dbm, id, "speaker_1", "A*B");
  sync.sync(id);
  assert.equal(row(dbm, id).title, "Call with A*B");
});

test("syncing twice equals syncing once", () => {
  const { dbm, sync } = createFixture();
  const id = seedNote(dbm, { enhanced: "Speaker 2 and Speaker 3 agreed." });
  rename(dbm, id, "speaker_1", "Anselm");
  sync.sync(id);
  const once = row(dbm, id);
  assert.equal(sync.sync(id).status, "no-pairs");
  assert.deepEqual(row(dbm, id), once);
});

test("a note without a record is never written", () => {
  const { dbm, sync } = createFixture();
  const id = seedNote(dbm, { enhanced: "Speaker 2." });
  dbm.db.prepare("UPDATE notes SET enhanced_speaker_names = NULL WHERE id = ?").run(id);
  const before = row(dbm, id);
  assert.equal(sync.sync(id).status, "no-record");
  assert.deepEqual(row(dbm, id), before);
});

test("a deleted or missing note is skipped", () => {
  const { dbm, sync } = createFixture();
  const id = seedNote(dbm, { enhanced: "Speaker 2." });
  dbm.db.prepare("UPDATE notes SET deleted_at = '2020-01-01' WHERE id = ?").run(id);
  assert.equal(sync.sync(id).status, "missing");
  assert.equal(sync.sync(9999).status, "missing");
});

test("a rename that is skipped as stale writes nothing to the notes", () => {
  const { dbm, sync } = createFixture();
  const id = seedNote(dbm, { enhanced: "Speaker 2." });
  const retranscribed = [
    { text: "completely new words", timestamp: 77, speaker: "speaker_1", speakerName: "Anselm" },
  ];
  dbm.db
    .prepare("UPDATE notes SET transcript = ? WHERE id = ?")
    .run(JSON.stringify(retranscribed), id);
  const result = sync.sync(id);
  assert.equal(row(dbm, id).enhanced_content, "Speaker 2.");
  assert.equal(result.skipped.stale >= 1, true);
});

test("a longer name belonging to another speaker is not rewritten", () => {
  const { dbm, sync } = createFixture();
  const transcript = [
    { text: "first words here", timestamp: 1, speaker: "speaker_0", speakerName: "Anselm" },
    { text: "second words here", timestamp: 2, speaker: "speaker_1", speakerName: "Anselm Dupont" },
  ];
  const id = seedNote(dbm, { enhanced: "Anselm Dupont met Anselm.", transcript });
  rename(dbm, id, "speaker_0", "Bruno");
  sync.sync(id);
  assert.equal(row(dbm, id).enhanced_content, "Anselm Dupont met Bruno.");
});

test("a compare-and-swap miss writes nothing and reports a conflict", () => {
  const { dbm, sync } = createFixture();
  const id = seedNote(dbm, { enhanced: "Speaker 2." });
  rename(dbm, id, "speaker_1", "Anselm");
  const original = dbm.applySpeakerNameSync.bind(dbm);
  dbm.applySpeakerNameSync = (noteId, update) => {
    dbm.db.prepare("UPDATE notes SET enhanced_content = 'user typed' WHERE id = ?").run(noteId);
    return original(noteId, update);
  };
  assert.equal(sync.sync(id).status, "conflict");
  assert.equal(row(dbm, id).enhanced_content, "user typed");
});

test("requests drain five notes per tick and coalesce repeats", () => {
  const { dbm } = createFixture();
  const ticks = [];
  const synced = [];
  const sync = new NoteSpeakerNameSync({
    databaseManager: dbm,
    schedule: (fn) => ticks.push(fn),
  });
  sync.sync = (id) => {
    synced.push(id);
    return { status: "noop" };
  };
  for (let id = 1; id <= 12; id += 1) sync.request(id);
  sync.request(3);
  assert.equal(ticks.length, 1);
  ticks.shift()();
  assert.deepEqual(synced, [1, 2, 3, 4, 5]);
  ticks.shift()();
  assert.deepEqual(synced, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  ticks.shift()();
  assert.equal(synced.length, 12);
  assert.equal(ticks.length, 0);
  sync.request(1);
  assert.equal(ticks.length, 1);
});

test("one note failing does not stop the rest of the batch", () => {
  const { dbm } = createFixture();
  const ticks = [];
  const synced = [];
  const sync = new NoteSpeakerNameSync({ databaseManager: dbm, schedule: (fn) => ticks.push(fn) });
  sync.sync = (id) => {
    if (id === 1) throw new Error("boom");
    synced.push(id);
    return { status: "noop" };
  };
  sync.request(1);
  sync.request(2);
  ticks.shift()();
  assert.deepEqual(synced, [2]);
});

test("the drain stops cleanly when the database has closed", () => {
  const { dbm } = createFixture();
  const ticks = [];
  const sync = new NoteSpeakerNameSync({ databaseManager: dbm, schedule: (fn) => ticks.push(fn) });
  let called = 0;
  sync.sync = () => {
    called += 1;
    return { status: "noop" };
  };
  sync.request(1);
  dbm.db.close();
  dbm.db = null;
  ticks.shift()();
  assert.equal(called, 0);
  assert.equal(ticks.length, 0);
});

test("the real listener path renames a note after a profile-wide rename", async () => {
  const { dbm, announced } = createFixture();
  const sync = new NoteSpeakerNameSync({
    databaseManager: dbm,
    notifyNoteChanged: (note) => announced.push(note.id),
  });
  dbm.onSpeakerLabelsChanged((id) => sync.request(id));
  const id = seedNote(dbm, { enhanced: "Speaker 2 agreed." });
  rename(dbm, id, "speaker_1", "Anselm");
  for (let attempt = 0; attempt < 500; attempt += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    if (!dbm._pendingLabelEmits.size && !sync._draining) break;
  }
  assert.equal(row(dbm, id).enhanced_content, "Anselm agreed.");
});

test("the startup pass fixes a note a rename missed, and a second pass skips every settled note", () => {
  const { dbm } = createFixture();
  const missed = seedNote(dbm, { enhanced: "Speaker 2 agreed." });
  const settled = seedNote(dbm, { enhanced: "Speaker 3 agreed." });
  dbm.db
    .prepare("UPDATE notes SET transcript = ? WHERE id = ?")
    .run(
      JSON.stringify(
        TRANSCRIPT.map((s) => (s.speaker === "speaker_1" ? { ...s, speakerName: "Anselm" } : s))
      ),
      missed
    );
  const ticks = [];
  const scheduled = new NoteSpeakerNameSync({
    databaseManager: dbm,
    schedule: () => assert.fail("the startup pass must be paced, not scheduled as a burst"),
    pace: (fn) => ticks.push(fn),
  });
  assert.equal(scheduled.runStartupPass(), 2);
  while (ticks.length) ticks.shift()();
  assert.equal(row(dbm, missed).enhanced_content, "Anselm agreed.");
  assert.equal(row(dbm, settled).enhanced_content, "Speaker 3 agreed.");

  const calls = [];
  const again = new NoteSpeakerNameSync({
    databaseManager: dbm,
    pace: (fn) => ticks.push(fn),
  });
  const realSync = again.sync.bind(again);
  again.sync = (id, options) => {
    calls.push(id);
    return realSync(id, options);
  };
  again.runStartupPass();
  while (ticks.length) ticks.shift()();
  assert.deepEqual(calls, [], "notes whose names and transcript are unchanged are not re-synced");
});

test("the startup pass handles one small batch per paced tick", () => {
  const { dbm } = createFixture();
  for (let n = 0; n < 7; n += 1) seedNote(dbm, { enhanced: "Speaker 2 agreed." });
  const ticks = [];
  const sync = new NoteSpeakerNameSync({
    databaseManager: dbm,
    batchSize: 3,
    pace: (fn) => ticks.push(fn),
  });
  const synced = [];
  sync.sync = (id) => {
    synced.push(id);
    return { status: "noop" };
  };
  sync.runStartupPass();
  assert.equal(ticks.length, 1);
  ticks.shift()();
  assert.equal(synced.length, 3);
  assert.equal(ticks.length, 1);
  ticks.shift()();
  ticks.shift()();
  assert.equal(synced.length, 7);
  assert.equal(ticks.length, 0);
});

test("a changed transcript or mapping since the last settle makes the startup pass sync again", () => {
  const { dbm } = createFixture();
  const id = seedNote(dbm, { enhanced: "Speaker 2 agreed." });
  const ticks = [];
  const make = () =>
    new NoteSpeakerNameSync({ databaseManager: dbm, pace: (fn) => ticks.push(fn) });
  const run = (sync) => {
    sync.runStartupPass();
    while (ticks.length) ticks.shift()();
  };
  run(make());
  rename(dbm, id, "speaker_1", "Anselm");
  const sync = make();
  const calls = [];
  const real = sync.sync.bind(sync);
  sync.sync = (noteId, options) => {
    calls.push(noteId);
    return real(noteId, options);
  };
  run(sync);
  assert.deepEqual(calls, [id]);
  assert.equal(row(dbm, id).enhanced_content, "Anselm agreed.");
});

function scenarioAfterSwap() {
  const fixture = createFixture();
  const { dbm, sync } = fixture;
  const id = seedNote(dbm, { enhanced: "Speaker 1 asked, Speaker 2 answered." });
  const baseContent = row(dbm, id).enhanced_content;
  const baseDigest = digest(baseContent);
  rename(dbm, id, "speaker_0", "Speaker 2");
  rename(dbm, id, "speaker_1", "Speaker 1");
  sync.sync(id);
  return { ...fixture, id, baseContent, baseDigest };
}

test("the swap itself is applied in one pass", () => {
  const { dbm, id } = scenarioAfterSwap();
  assert.equal(row(dbm, id).enhanced_content, "Speaker 2 asked, Speaker 1 answered.");
});

test("a save based on the current content is never rewritten", () => {
  const { dbm, sync, id } = scenarioAfterSwap();
  const current = row(dbm, id).enhanced_content;
  const out = sync.rebaseIncoming(id, `${current} plus Speaker 1`, digest(current));
  assert.equal(out.content, `${current} plus Speaker 1`);
  assert.equal(out.rebased, false);
});

test("a stale save after a swap gets the swap exactly once", () => {
  const { sync, id, baseContent, baseDigest } = scenarioAfterSwap();
  const out = sync.rebaseIncoming(id, `${baseContent} Speaker 1 added this.`, baseDigest);
  assert.equal(out.content, "Speaker 2 asked, Speaker 1 answered. Speaker 2 added this.");
  assert.equal(out.rebased, true);
});

test("an unknown or absent base leaves the save as sent", () => {
  const { sync, id, baseContent } = scenarioAfterSwap();
  assert.equal(sync.rebaseIncoming(id, baseContent, digest("something else")).content, baseContent);
  assert.equal(sync.rebaseIncoming(id, baseContent, undefined).content, baseContent);
  assert.equal(sync.rebaseIncoming(id, baseContent, "").rebased, false);
});

test("content reverted to a pre-rewrite text is treated as fresh", () => {
  const { dbm, sync, id, baseContent, baseDigest } = scenarioAfterSwap();
  dbm.db.prepare("UPDATE notes SET enhanced_content = ? WHERE id = ?").run(baseContent, id);
  const out = sync.rebaseIncoming(id, `${baseContent} edit`, baseDigest);
  assert.equal(out.rebased, false);
});

test("a stale save across Speaker 2 to Alan to Anselm gets Speaker 2 to Anselm", () => {
  const { dbm, sync } = createFixture();
  const id = seedNote(dbm, { enhanced: "Speaker 2 spoke." });
  const base = row(dbm, id).enhanced_content;
  rename(dbm, id, "speaker_1", "Alan");
  sync.sync(id);
  rename(dbm, id, "speaker_1", "Anselm");
  sync.sync(id);
  const out = sync.rebaseIncoming(id, `${base} Speaker 2 again.`, digest(base));
  assert.equal(out.content, "Anselm spoke. Anselm again.");
});

test("a rebased save keeps its base, so the next keystroke is rebased again", () => {
  const { sync, id, baseContent, baseDigest } = scenarioAfterSwap();
  const first = sync.rebaseIncoming(id, `${baseContent} one`, baseDigest);
  const second = sync.rebaseIncoming(id, `${baseContent} one two`, baseDigest);
  assert.equal(first.rebased && second.rebased, true);
});

test("remembered bases are capped per note and across notes", () => {
  const { dbm, sync } = createFixture();
  const id = seedNote(dbm, { enhanced: "Speaker 2." });
  const names = ["Ann", "Bea", "Cyd", "Dee", "Eve", "Fay", "Gus", "Hal", "Ivy", "Jon"];
  for (const name of names) {
    rename(dbm, id, "speaker_1", name);
    sync.sync(id);
  }
  assert.equal(sync.basesFor(id).length, 8);
  for (let n = 0; n < 250; n += 1)
    sync._rememberBase(1000 + n, { digest: "d", record: { names: [] } });
  assert.ok(sync._bases.size <= 200);
});

test("forgetting bases stops a stale save from being rebased", () => {
  const { sync, id, baseContent, baseDigest } = scenarioAfterSwap();
  sync.forgetBases(id);
  assert.equal(sync.rebaseIncoming(id, baseContent, baseDigest).rebased, false);
});

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = [
  "Anselm",
  "Dana",
  "Priya",
  "Tomas",
  "Marguerite",
  "Kofi",
  "Ines",
  "Yusuf",
  "Leila",
  "Oskar",
  "Joaquin Mercer",
  "Joaquin",
  "Jay Patel",
  "Jay",
  "J. Patel",
];

function runScenario(seed) {
  const rand = mulberry(seed);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const { dbm, sync } = createFixture();
  const transcript = [0, 1, 2, 3].map((k) => ({
    text: `unique words spoken by speaker number ${k}`,
    timestamp: k + 1,
    speaker: `speaker_${k}`,
  }));
  const initialLabels = [0, 1, 2, 3].map((k) => `Speaker ${k + 1}`);
  const initialTokens = [
    { s: 0 },
    { f: " asked and " },
    { s: 1 },
    { f: " answered while " },
    { s: 2 },
    { f: " and " },
    { s: 3 },
    { f: " listened." },
  ];
  const render = (tokens, labels) =>
    tokens.map((t) => (t.f !== undefined ? t.f : labels[t.s])).join("");
  const id = seedNote(dbm, { enhanced: render(initialTokens, initialLabels), transcript });

  const isPlaceholder = (label) => /^Speaker \d+$/.test(label);
  const owner = [0, 1, 2, 3];
  const labelOfId = [...initialLabels];
  const used = new Set();
  const targets = () => owner.map((o) => labelOfId[o]);
  const textLabel = [...initialLabels];
  let shown = [...initialLabels];
  let serverTokens = initialTokens;
  let base = {
    tokens: initialTokens,
    labels: [...initialLabels],
    content: render(initialTokens, initialLabels),
  };

  const liveIds = () => [...new Set(owner)];
  const applyRename = () => {
    const k = pick(liveIds());
    const free = NAMES.filter((n) => !used.has(n));
    if (!free.length) return;
    const name = pick(free);
    used.add(name);
    rename(dbm, id, `speaker_${k}`, name);
    labelOfId[k] = name;
  };
  const applySwap = () => {
    const live = liveIds();
    if (live.length < 2) return;
    const a = pick(live);
    const b = pick(live.filter((x) => x !== a));
    const la = labelOfId[a];
    const lb = labelOfId[b];
    rename(dbm, id, `speaker_${a}`, lb);
    rename(dbm, id, `speaker_${b}`, la);
    labelOfId[a] = lb;
    labelOfId[b] = la;
  };
  const applyRestore = () => {
    const k = pick(liveIds());
    const placeholder = `Speaker ${k + 1}`;
    if (isPlaceholder(labelOfId[k])) return;
    if (liveIds().some((other) => labelOfId[other] === placeholder)) return;
    used.delete(labelOfId[k]);
    rename(dbm, id, `speaker_${k}`, placeholder);
    labelOfId[k] = placeholder;
  };
  const applyFold = () => {
    const live = liveIds();
    if (live.length < 2) return;
    const primary = pick(live);
    const target = pick(live.filter((x) => x !== primary));
    if (!isPlaceholder(labelOfId[target]) && isPlaceholder(labelOfId[primary])) return;
    const stored = JSON.parse(row(dbm, id).transcript);
    const next = stored.map((s) =>
      s.speaker === `speaker_${target}`
        ? {
            ...s,
            speaker: `speaker_${primary}`,
            speakerName: labelOfId[primary],
            speakerIsPlaceholder: false,
          }
        : s
    );
    dbm.updateNote(id, { transcript: JSON.stringify(next) });
    for (let i = 0; i < 4; i += 1) if (owner[i] === target) owner[i] = primary;
  };
  const settleModel = () => {
    const want = targets();
    const status = want.map((target, k) => {
      if (target === textLabel[k]) return "same";
      if (isPlaceholder(target) && !isPlaceholder(textLabel[k])) return "skip";
      return "move";
    });
    let blockedMore = true;
    while (blockedMore) {
      blockedMore = false;
      for (let k = 0; k < 4; k += 1) {
        if (status[k] !== "move") continue;
        const holder = [0, 1, 2, 3].some(
          (j) => j !== k && textLabel[j] === want[k] && status[j] !== "move" && status[j] !== "same"
        );
        if (holder) {
          status[k] = "skip";
          blockedMore = true;
        }
      }
    }
    for (let k = 0; k < 4; k += 1) if (status[k] === "move") textLabel[k] = want[k];
  };
  const syncNow = () => {
    sync.sync(id);
    settleModel();
    shown = [...textLabel];
  };
  const clientSave = () => {
    const token = { s: Math.floor(rand() * 4) };
    const tokens = [...base.tokens, { f: " also " }, token];
    const sent = render(tokens, base.labels);
    const out = sync.rebaseIncoming(id, sent, digest(base.content));
    dbm.db
      .prepare("UPDATE notes SET enhanced_content = ?, enhanced_generated_hash = NULL WHERE id = ?")
      .run(out.content, id);
    if (!out.rebased) sync.forgetBases(id);
    serverTokens = tokens;
    if (out.content === sent) base = { tokens, labels: [...shown], content: out.content };
  };

  const steps = 4 + Math.floor(rand() * 8);
  for (let step = 0; step < steps; step += 1) {
    const op = rand();
    if (op < 0.3) applyRename();
    else if (op < 0.42) applySwap();
    else if (op < 0.5) applyRestore();
    else if (op < 0.58) applyFold();
    else if (op < 0.8) syncNow();
    else clientSave();
  }
  syncNow();
  const final = row(dbm, id).enhanced_content;
  assert.equal(final, render(serverTokens, textLabel), `seed ${seed}`);
  syncNow();
  assert.equal(row(dbm, id).enhanced_content, final, `seed ${seed} idempotent`);
  assert.ok(parseRecord(row(dbm, id).enhanced_speaker_names));
}

test("stateful property: random renames, swaps, restores, merges, syncs and stale saves follow the model", () => {
  for (let seed = 1; seed <= 600; seed += 1) runScenario(seed);
});

test("a transcript text edit refreshes the anchors on a normal sync but not on the startup pass", () => {
  const { dbm, sync } = createFixture();
  const lines = [
    { text: "first line of speaker two", timestamp: 1, speaker: "speaker_1" },
    { text: "second line of speaker two", timestamp: 2, speaker: "speaker_1" },
  ];
  const id = seedNote(dbm, { enhanced: "Speaker 2.", transcript: lines });
  const anchorsOf = () => JSON.stringify(parseRecord(row(dbm, id).enhanced_speaker_names).names);
  const before = anchorsOf();
  const edited = [lines[0], { ...lines[1], text: "totally different words here" }];
  dbm.db.prepare("UPDATE notes SET transcript = ? WHERE id = ?").run(JSON.stringify(edited), id);
  sync.sync(id, { refreshAnchors: false });
  assert.equal(anchorsOf(), before);
  assert.equal(sync.sync(id).status, "no-pairs");
  assert.notEqual(anchorsOf(), before);
});

const named = (speaker, name, text, timestamp) => ({ text, timestamp, speaker, speakerName: name });

test("C1: a name that shortens to the first word of itself is rewritten in the notes", () => {
  const { dbm, sync } = createFixture();
  const transcript = [
    named("speaker_0", "Joaquin Mercer", "first words here", 1),
    named("speaker_1", "Anselm", "second words here", 2),
  ];
  const id = seedNote(dbm, { enhanced: "Joaquin Mercer agreed with Anselm.", transcript });
  rename(dbm, id, "speaker_0", "Joaquin");
  assert.equal(sync.sync(id).status, "synced");
  assert.equal(row(dbm, id).enhanced_content, "Joaquin agreed with Anselm.");
  assert.equal(
    parseRecord(row(dbm, id).enhanced_speaker_names).names.find((n) => n.label === "Joaquin")?.label,
    "Joaquin"
  );
});

test("C1: Jay Patel to J. Patel is rewritten even though a separate speaker is called Jay", () => {
  const { dbm, sync } = createFixture();
  const transcript = [
    named("speaker_0", "Jay Patel", "first words here", 1),
    named("speaker_1", "Jay", "second words here", 2),
  ];
  const id = seedNote(dbm, { enhanced: "Jay Patel met Jay.", transcript });
  rename(dbm, id, "speaker_0", "J. Patel");
  sync.sync(id);
  assert.equal(row(dbm, id).enhanced_content, "J. Patel met Jay.");
});

test("C1: a rewrite that was skipped does not advance the record, so a later sync retries it", () => {
  const { dbm, sync } = createFixture();
  const id = seedNote(dbm, { enhanced: `Speaker 2 agreed. ${"x".repeat(256100)}` });
  rename(dbm, id, "speaker_1", "Anselm");
  const first = sync.sync(id);
  assert.equal(first.skipped.tooLarge, 1);
  assert.equal(first.status, "deferred");
  assert.equal(row(dbm, id).enhanced_content.startsWith("Speaker 2 agreed."), true);
  assert.equal(
    parseRecord(row(dbm, id).enhanced_speaker_names).names.some((n) => n.label === "Speaker 2"),
    true
  );
  dbm.db.prepare("UPDATE notes SET enhanced_content = ? WHERE id = ?").run("Speaker 2 agreed.", id);
  assert.equal(sync.sync(id).status, "synced");
  assert.equal(row(dbm, id).enhanced_content, "Anselm agreed.");
});

test("C1: a swap held by the size cap leaves both labels, never half a swap", () => {
  const { dbm, sync } = createFixture();
  const id = seedNote(dbm, {
    enhanced: `Speaker 1 asked, Speaker 2 answered. ${"x".repeat(256100)}`,
    title: "Speaker 1 and Speaker 2",
    titleGenerated: true,
  });
  rename(dbm, id, "speaker_0", "Speaker 2");
  rename(dbm, id, "speaker_1", "Speaker 1");
  assert.equal(sync.sync(id).status, "deferred");
  assert.equal(row(dbm, id).title, "Speaker 1 and Speaker 2");
  assert.deepEqual(
    parseRecord(row(dbm, id).enhanced_speaker_names)
      .names.map((n) => n.label)
      .sort(),
    ["Speaker 1", "Speaker 2", "Speaker 3"]
  );
});

test("a note over the size cap is logged by length only", () => {
  const { dbm, sync } = createFixture();
  const debugLogger = require("../../src/helpers/debugLogger.js");
  const seen = [];
  const original = debugLogger.warn;
  debugLogger.warn = (message, meta) => seen.push({ message, meta });
  try {
    const id = seedNote(dbm, { enhanced: `Speaker 2 secret-body ${"x".repeat(256100)}` });
    rename(dbm, id, "speaker_1", "Anselm");
    sync.sync(id);
  } finally {
    debugLogger.warn = original;
  }
  const entry = seen.find((e) => e.meta && e.meta.length > 256000);
  assert.ok(entry, "the oversize skip must be logged with its length");
  assert.equal(JSON.stringify(seen).includes("secret-body"), false);
});

test("I2: naming the real person what a removed wrong voice id was called never merges two people", () => {
  const { dbm, sync } = createFixture();
  const transcript = [
    named("speaker_0", "Dana", "first words here", 1),
    { text: "second words here", timestamp: 2, speaker: "speaker_1" },
  ];
  const id = seedNote(dbm, { enhanced: "Dana asked and Speaker 2 answered.", transcript });
  dbm.db
    .prepare("UPDATE notes SET transcript = ? WHERE id = ?")
    .run(
      JSON.stringify([
        { text: "first words here", timestamp: 1, speaker: "speaker_0" },
        named("speaker_1", "Dana", "second words here", 2),
      ]),
      id
    );
  const result = sync.sync(id);
  assert.equal(row(dbm, id).enhanced_content, "Dana asked and Speaker 2 answered.");
  assert.equal(result.skipped.collision, 1);
  assert.equal(
    parseRecord(row(dbm, id).enhanced_speaker_names).names.length,
    2,
    "two people stay two entries"
  );
});

test("coalescing keeps an anchor refresh when either request asked for one", () => {
  const { dbm } = createFixture();
  const run = (first, second) => {
    const ticks = [];
    const seen = [];
    const sync = new NoteSpeakerNameSync({
      databaseManager: dbm,
      schedule: (fn) => ticks.push(fn),
    });
    sync.sync = (id, options) => {
      seen.push(options.refreshAnchors);
      return { status: "noop" };
    };
    sync.request(1, { refreshAnchors: first });
    sync.request(1, { refreshAnchors: second });
    ticks.shift()();
    return seen;
  };
  assert.deepEqual(run(false, true), [true]);
  assert.deepEqual(run(true, false), [true]);
  assert.deepEqual(run(false, false), [false]);
});

test("a drain tick looks at one batch of the queue, not a copy of all of it", () => {
  const { dbm } = createFixture();
  let visited = 0;
  class CountingMap extends Map {
    *[Symbol.iterator]() {
      for (const entry of super[Symbol.iterator]()) {
        visited += 1;
        yield entry;
      }
    }
    entries() {
      return this[Symbol.iterator]();
    }
  }
  const ticks = [];
  const sync = new NoteSpeakerNameSync({ databaseManager: dbm, schedule: (fn) => ticks.push(fn) });
  sync._pending = new CountingMap();
  sync.sync = () => ({ status: "noop" });
  for (let id = 1; id <= 2000; id += 1) sync.request(id);
  visited = 0;
  ticks.shift()();
  assert.ok(visited <= 6, `visited ${visited} queue entries in one tick`);
});

test("a write that carries no base is rebased when it still holds an old name", () => {
  const { dbm, sync } = createFixture();
  const id = seedNote(dbm, { enhanced: "Speaker 2 spoke." });
  rename(dbm, id, "speaker_1", "Anselm");
  sync.sync(id);
  const stale = sync.rebaseIncoming(id, "Speaker 2 spoke. Speaker 2 again.", undefined);
  assert.equal(stale.content, "Anselm spoke. Anselm again.");
  assert.equal(stale.rebased, true);
  const fresh = sync.rebaseIncoming(id, "Anselm spoke. Anselm again.", undefined);
  assert.equal(fresh.rebased, false);
  const unrelated = sync.rebaseIncoming(id, "Nothing about names.", undefined);
  assert.equal(unrelated.rebased, false);
});

test("a write that carries no base after a swap is left alone, since both names are still current", () => {
  const { sync, id, baseContent } = scenarioAfterSwap();
  assert.equal(sync.rebaseIncoming(id, baseContent, undefined).rebased, false);
});

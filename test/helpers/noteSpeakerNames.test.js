const test = require("node:test");
const assert = require("node:assert/strict");

const {
  captureSpeakerNames,
  planRenames,
  rewriteSpeakerNames,
  advanceRecord,
  pairsBetween,
  reanchorBySpeakerId,
  parseRecord,
  isCommonWordLabel,
  speakerIndependentFingerprint,
  sourceFingerprint,
} = require("../../src/helpers/noteSpeakerNames.js");

const YOU = "You";
const seg = (timestamp, text, speaker, extra = {}) => ({ timestamp, text, speaker, ...extra });
const pair = (from, to) => ({ from, to });
const rw = (text, pairs, options) => rewriteSpeakerNames(text, pairs, options).text;

test("capture records placeholders and names, and leaves out the recorder, others and unknowns", () => {
  const segments = [
    seg(1, "hello there", "you"),
    seg(2, "morning all", "speaker_1"),
    seg(3, "thanks everyone", "speaker_2", { speakerName: "Anselm" }),
    { timestamp: 4, text: "from the room", source: "system" },
    { timestamp: 5, text: "no idea who", source: "other" },
  ];
  const record = captureSpeakerNames(segments, {}, YOU);
  assert.deepEqual(
    record.names.map((n) => n.label),
    ["Speaker 2", "Anselm"]
  );
});

test("capture includes the recorder only when it has a real name", () => {
  const segments = [seg(1, "hello there", "you"), seg(2, "hi", "speaker_0")];
  assert.deepEqual(
    captureSpeakerNames(segments, { you: "Gerald" }, YOU).names.map((n) => n.label),
    ["Gerald", "Speaker 1"]
  );
  assert.deepEqual(
    captureSpeakerNames(segments, {}, YOU).names.map((n) => n.label),
    ["Speaker 1"]
  );
});

test("capture never records the debrief's Recorder stand-in, which is not a stored label", () => {
  const segments = [seg(1, "hello there", "you"), seg(2, "hi", "speaker_0")];
  const record = captureSpeakerNames(segments, {}, YOU);
  assert.ok(!JSON.stringify(record).includes("Recorder"));
});

test("capture anchors the three earliest segments by timestamp even when the input is out of order", () => {
  const segments = [
    seg(50, "later one", "speaker_0"),
    seg(10, "first   words", "speaker_0"),
    seg(30, "third", "speaker_0"),
    seg(20, "Second Line", "speaker_0"),
  ];
  const [entry] = captureSpeakerNames(segments, {}, YOU).names;
  assert.deepEqual(entry.anchors, [
    [10, "first words"],
    [20, "second line"],
    [30, "third"],
  ]);
});

test("capture truncates the anchor text to 24 characters", () => {
  const [entry] = captureSpeakerNames(
    [seg(1, "abcdefghijklmnopqrstuvwxyz0123456789", "speaker_0")],
    {},
    YOU
  ).names;
  assert.equal(entry.anchors[0][1], "abcdefghijklmnopqrstuvwx");
});

test("two speaker ids sharing one label become one entry with united anchors", () => {
  const segments = [
    seg(1, "from cluster a", "speaker_0", { speakerName: "Anselm" }),
    seg(2, "from cluster b", "speaker_3", { speakerName: "Anselm" }),
  ];
  const record = captureSpeakerNames(segments, {}, YOU);
  assert.equal(record.names.length, 1);
  assert.equal(record.names[0].anchors.length, 2);
});

test("an entry never carries more than twelve anchors", () => {
  const segments = [];
  for (let id = 0; id < 8; id += 1) {
    for (let n = 0; n < 3; n += 1) {
      segments.push(seg(id * 10 + n, `line ${id} ${n}`, `speaker_${id}`, { speakerName: "Anselm" }));
    }
  }
  const [entry] = captureSpeakerNames(segments, {}, YOU).names;
  assert.equal(entry.anchors.length, 12);
});

test("a name spoken in a segment's text never becomes an entry", () => {
  const record = captureSpeakerNames(
    [seg(1, "hi I introduced myself as Jay", "speaker_2")],
    {},
    YOU
  );
  assert.deepEqual(
    record.names.map((n) => n.label),
    ["Speaker 3"]
  );
});

test("entry ids continue from the previous record", () => {
  const first = captureSpeakerNames([seg(1, "hi", "speaker_0")], {}, YOU);
  const second = captureSpeakerNames([seg(1, "hi", "speaker_0")], {}, YOU, first);
  assert.ok(second.names[0].ids[0] >= first.next);
  assert.equal(second.next, second.names[0].ids[0] + 1);
});

test("a mapped speaker is recorded under the mapped label", () => {
  const record = captureSpeakerNames([seg(1, "hi", "speaker_0")], { speaker_0: "Priya" }, YOU);
  assert.equal(record.names[0].label, "Priya");
});

const recordFor = (segments, mappings = {}) => captureSpeakerNames(segments, mappings, YOU);

test("planning a rename of a placeholder to a name yields one pair", () => {
  const segments = [seg(1, "hello", "speaker_1")];
  const record = recordFor(segments);
  const renamed = [seg(1, "hello", "speaker_1", { speakerName: "Anselm" })];
  const plan = planRenames(record, renamed, {}, YOU);
  assert.deepEqual(plan.pairs, [pair("Speaker 2", "Anselm")]);
});

test("planning through a mapping row renames too", () => {
  const segments = [seg(1, "hello", "speaker_1")];
  const plan = planRenames(recordFor(segments), segments, { speaker_1: "Anselm" }, YOU);
  assert.deepEqual(plan.pairs, [pair("Speaker 2", "Anselm")]);
});

test("a swap yields both pairs", () => {
  const segments = [seg(1, "a line", "speaker_0"), seg(2, "b line", "speaker_1")];
  const plan = planRenames(
    recordFor(segments),
    segments,
    { speaker_0: "Speaker 2", speaker_1: "Speaker 1" },
    YOU
  );
  assert.deepEqual(plan.pairs, [pair("Speaker 1", "Speaker 2"), pair("Speaker 2", "Speaker 1")]);
});

test("an entry whose anchored lines no longer exist is stale and not renamed", () => {
  const record = recordFor([seg(1, "hello", "speaker_1")]);
  const plan = planRenames(record, [seg(99, "totally different", "speaker_1")], {}, YOU);
  assert.deepEqual(plan.pairs, []);
  assert.equal(plan.skipped.stale, 1);
});

test("two clusters that shared a label and now disagree are ambiguous and not renamed", () => {
  const before = [
    seg(1, "from cluster a", "speaker_0", { speakerName: "Anselm" }),
    seg(2, "from cluster b", "speaker_3", { speakerName: "Anselm" }),
  ];
  const record = recordFor(before);
  const plan = planRenames(record, before, { speaker_3: "Bruno" }, YOU);
  assert.deepEqual(plan.pairs, []);
  assert.equal(plan.skipped.ambiguous, 1);
});

test("a merge into the unnamed recorder is not rewritten into the localised You", () => {
  const before = [seg(1, "hello", "speaker_1"), seg(2, "me", "you")];
  const record = recordFor(before);
  const after = [seg(1, "hello", "you"), seg(2, "me", "you")];
  const plan = planRenames(record, after, {}, YOU);
  assert.deepEqual(plan.pairs, []);
  assert.equal(plan.skipped.intoRecorder, 1);
});

test("a speakerName of You on a folded segment counts as the unnamed recorder", () => {
  const before = [seg(1, "hello", "speaker_1")];
  const after = [seg(1, "hello", "you", { speakerName: "You" })];
  const plan = planRenames(recordFor(before), after, {}, YOU);
  assert.deepEqual(plan.pairs, []);
  assert.equal(plan.skipped.intoRecorder, 1);
});

test("a merge into a recorder who has a real name renames", () => {
  const before = [seg(1, "hello", "speaker_1"), seg(2, "me", "you")];
  const record = recordFor(before, { you: "Gerald" });
  const after = [seg(1, "hello", "you"), seg(2, "me", "you")];
  const plan = planRenames(record, after, { you: "Gerald" }, YOU);
  assert.deepEqual(plan.pairs, [pair("Speaker 2", "Gerald")]);
});

test("folding into a named primary renames the folded speaker's label", () => {
  const before = [
    seg(1, "alpha", "speaker_0", { speakerName: "Anselm" }),
    seg(2, "beta", "speaker_1"),
  ];
  const record = recordFor(before);
  const after = [
    seg(1, "alpha", "speaker_0", { speakerName: "Anselm" }),
    seg(2, "beta", "speaker_0", { speakerName: "Anselm" }),
  ];
  const plan = planRenames(record, after, {}, YOU);
  assert.deepEqual(plan.pairs, [pair("Speaker 2", "Anselm")]);
});

test("a name that falls back to a placeholder is skipped and counted", () => {
  const before = [seg(1, "hello", "speaker_1", { speakerName: "Anselm" })];
  const record = recordFor(before);
  const plan = planRenames(record, [seg(1, "hello", "speaker_1")], {}, YOU);
  assert.deepEqual(plan.pairs, []);
  assert.equal(plan.skipped.intoPlaceholder, 1);
});

test("renaming from a capitalised common word is skipped and counted", () => {
  const before = [seg(1, "hello", "speaker_1", { speakerName: "Will" })];
  const record = recordFor(before);
  const plan = planRenames(
    record,
    [seg(1, "hello", "speaker_1", { speakerName: "Wilhelm" })],
    {},
    YOU
  );
  assert.deepEqual(plan.pairs, []);
  assert.equal(plan.skipped.commonWord, 1);
  assert.ok(isCommonWordLabel("Will"));
  assert.ok(isCommonWordLabel("May"));
  assert.ok(!isCommonWordLabel("Anselm"));
  assert.ok(!isCommonWordLabel("Speaker 2"));
});

test("an unchanged label plans nothing", () => {
  const segments = [seg(1, "hello", "speaker_1")];
  const plan = planRenames(recordFor(segments), segments, {}, YOU);
  assert.deepEqual(plan.pairs, []);
});

test("rewrite replaces a whole-word label and nothing else", () => {
  assert.equal(
    rw("Speaker 2 agreed with speaker 2 and Speakers 2", [pair("Speaker 2", "Anselm")]),
    "Anselm agreed with speaker 2 and Speakers 2"
  );
});

test("Speaker 1 never touches Speaker 10", () => {
  assert.equal(
    rw("Speaker 10 and Speaker 1.", [pair("Speaker 1", "Dana")]),
    "Speaker 10 and Dana."
  );
});

test("a preceding letter or underscore blocks a match", () => {
  assert.equal(rw("xAnselm _Anselm Anselm", [pair("Anselm", "Bruno")]), "xAnselm _Anselm Bruno");
});

test("a possessive keeps its suffix", () => {
  assert.equal(rw("Anselm's plan", [pair("Anselm", "Bruno")]), "Bruno's plan");
});

test("case matters", () => {
  assert.equal(rw("anselm ANSELM Anselm", [pair("Anselm", "Bruno")]), "anselm ANSELM Bruno");
});

test("a swap is applied in one pass", () => {
  assert.equal(
    rw("Speaker 1 said Speaker 2 was wrong", [
      pair("Speaker 1", "Speaker 2"),
      pair("Speaker 2", "Speaker 1"),
    ]),
    "Speaker 2 said Speaker 1 was wrong"
  );
});

test("an escaped form in the note matches, and the inserted name is escaped", () => {
  assert.equal(rw("\\_Bob\\_ said", [pair("_Bob_", "Dana")]), "Dana said");
  assert.equal(rw("Speaker 2 said", [pair("Speaker 2", "A*B")]), "A\\*B said");
});

test("an inserted underscore inside a word stays plain, as the editor stores it", () => {
  assert.equal(rw("Speaker 2 said", [pair("Speaker 2", "a_b")]), "a_b said");
  assert.equal(rw("Speaker 2 said", [pair("Speaker 2", "_ab")]), "\\_ab said");
});

test("inline code and fences are left alone", () => {
  const text = "ran `Anselm --flag` then\n```\nAnselm here\n```\nAnselm";
  assert.equal(
    rw(text, [pair("Anselm", "Bruno")]),
    "ran `Anselm --flag` then\n```\nAnselm here\n```\nBruno"
  );
});

test("a tilde fence and an unclosed fence protect to the end", () => {
  assert.equal(rw("~~~\nAnselm\n~~~\nAnselm", [pair("Anselm", "B")]), "~~~\nAnselm\n~~~\nB");
  assert.equal(rw("Anselm\n```\nAnselm", [pair("Anselm", "B")]), "B\n```\nAnselm");
});

test("inline code whose whole content is a label is rewritten", () => {
  assert.equal(rw("`Speaker 2`: yes", [pair("Speaker 2", "Anselm")]), "`Anselm`: yes");
});

test("link destinations and bare urls are left alone, link text is not", () => {
  assert.equal(
    rw("[Anselm](https://x.test/Anselm) https://x.test/Anselm <https://x.test/Anselm> Anselm", [
      pair("Anselm", "Bruno"),
    ]),
    "[Bruno](https://x.test/Anselm) https://x.test/Anselm <https://x.test/Anselm> Bruno"
  );
});

test("a name inside quotes is left alone but a placeholder inside quotes is rewritten", () => {
  assert.equal(
    rw('He said "ask Anselm" and “ask Anselm” then Anselm', [pair("Anselm", "Bruno")]),
    'He said "ask Anselm" and “ask Anselm” then Bruno'
  );
  assert.equal(
    rw('He said "Speaker 2 did it"', [pair("Speaker 2", "Anselm")]),
    'He said "Anselm did it"'
  );
});

test("an inch mark after a digit does not open a quote", () => {
  assert.equal(
    rw('a 6" pipe, Anselm, 8" more', [pair("Anselm", "Bruno")]),
    'a 6" pipe, Bruno, 8" more'
  );
});

test("an unbalanced quote does not protect the rest of the note", () => {
  assert.equal(
    rw('He said "hello\n\nAnselm left', [pair("Anselm", "Bruno")]),
    'He said "hello\n\nBruno left'
  );
});

test("extending a name leaves an existing extended name alone", () => {
  assert.equal(
    rw("Anselm and Anselm Dupont", [pair("Anselm", "Anselm Dupont")]),
    "Anselm Dupont and Anselm Dupont"
  );
});

test("adding a first name in front of a surname leaves the full name alone", () => {
  assert.equal(
    rw("Dupont and Anselm Dupont", [pair("Dupont", "Anselm Dupont")]),
    "Anselm Dupont and Anselm Dupont"
  );
});

test("the already-new skip still renames a label that only starts like the new name", () => {
  assert.equal(rw("Anselm Dupontelli", [pair("Anselm", "Anselm Dupont")]), "Anselm Dupont Dupontelli");
});

test("a longer name belonging to another entry is protected", () => {
  assert.equal(
    rw("Anselm Dupont and Anselm", [pair("Anselm", "Bruno")], { protectedNames: ["Anselm Dupont"] }),
    "Anselm Dupont and Bruno"
  );
});

test("a protected name that is itself being renamed is not protected", () => {
  assert.equal(
    rw("Anselm Dupont and Anselm", [pair("Anselm", "Bruno"), pair("Anselm Dupont", "Carla")], {
      protectedNames: ["Anselm Dupont"],
    }),
    "Carla and Bruno"
  );
});

test("the parenthetical after a label is kept verbatim", () => {
  assert.equal(
    rw("Speaker 3 (introduced themselves as Jay)", [pair("Speaker 3", "Jay")]),
    "Jay (introduced themselves as Jay)"
  );
});

test("a following CJK character does not block a match", () => {
  assert.equal(rw("Anselm说得对", [pair("Anselm", "Bruno")]), "Bruno说得对");
  assert.equal(rw("我同意Anselm的看法", [pair("Anselm", "Bruno")]), "我同意Bruno的看法");
  assert.equal(rw("Anselm说, Anselmé", [pair("Anselm", "Bruno")]), "Bruno说, Anselmé");
});

test("a CJK label is skipped rather than cut out of a longer word", () => {
  assert.equal(rw("小明说好", [pair("小明", "Dana")]), "小明说好");
});

test("no pairs, or no label present, returns the identical string", () => {
  const text = "nothing to see here";
  assert.equal(rewriteSpeakerNames(text, []).text, text);
  assert.equal(rewriteSpeakerNames(text, [pair("Anselm", "B")]).text, text);
  assert.equal(rewriteSpeakerNames(text, [pair("Anselm", "B")]).replaced, 0);
});

test("pairs that rename a name to a placeholder, or from a common word, are skipped and counted", () => {
  const into = rewriteSpeakerNames("Anselm spoke", [pair("Anselm", "Speaker 2")]);
  assert.equal(into.text, "Anselm spoke");
  assert.equal(into.skipped.intoPlaceholder, 1);
  const common = rewriteSpeakerNames("Will spoke, will agree", [pair("Will", "Wilhelm")]);
  assert.equal(common.text, "Will spoke, will agree");
  assert.equal(common.skipped.commonWord, 1);
});

test("plain mode leaves titles unescaped and does not treat code or links specially", () => {
  assert.equal(
    rw("Sync with Speaker 2", [pair("Speaker 2", "A*B")], { plain: true }),
    "Sync with A*B"
  );
});

test("a to-name containing a backtick is not inserted into inline code", () => {
  assert.equal(rw("`Anselm`", [pair("Anselm", "a`b")]), "`Anselm`");
});

test("rewrite counts replacements and what it skipped", () => {
  const out = rewriteSpeakerNames('Anselm "Anselm" `x Anselm`', [pair("Anselm", "B")]);
  assert.equal(out.replaced, 1);
  assert.equal(out.skipped.protected, 2);
});

function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const FROMS = [
  "Speaker 1",
  "Speaker 2",
  "Anselm",
  "Dana",
  "Joaquin Mercer",
  "Jay Patel",
  "张伟",
  "アラン",
];
const TOS = ["Jordan Lee", "Priya", "Marguerite", "Tomás", "Speaker 9"];
const FORCED_TO = { "Joaquin Mercer": "Joaquin", "Jay Patel": "J. Patel" };
const WORDS = ["so", "we", "agreed", "the", "plan", "and", "then", "left", "ok"];
const NEAR = [
  "Speaker 10",
  "Speaker 21",
  "Speakers 2",
  "speaker 2",
  "Anselme",
  "xAnselm",
  "ANSELM",
  "Danaé",
  "Kofi",
  "Anselm Dupont",
  "Joaquin",
  "Jay",
  "Jay Patelson",
  "张伟明",
  "アランドロン",
];
const isPlaceholderFrom = (from) => /^Speaker \d+$/.test(from);
const isCjkEdgeFrom = (from) =>
  /^[\p{Script=Han}\p{Script=Katakana}]|[\p{Script=Han}\p{Script=Katakana}]$/u.test(from);

function generate(rand) {
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const nPairs = 1 + Math.floor(rand() * 3);
  const froms = [];
  while (froms.length < nPairs) {
    const f = pick(FROMS);
    if (!froms.includes(f)) froms.push(f);
  }
  const pairs = froms.map((from) => {
    if (FORCED_TO[from]) return { from, to: FORCED_TO[from] };
    const to = pick(isPlaceholderFrom(from) ? TOS : TOS.slice(0, 4));
    return { from, to };
  });
  const byFrom = new Map(pairs.map((p) => [p.from, p.to]));
  const parts = [];
  const emit = (inp, out = inp) => parts.push({ inp, out });
  const lab = (from, eligible) =>
    emit(from, eligible && byFrom.has(from) && !isCjkEdgeFrom(from) ? byFrom.get(from) : from);
  const isName = (from) => !isPlaceholderFrom(from);
  const count = 3 + Math.floor(rand() * 12);
  for (let i = 0; i < count; i += 1) {
    const kind = Math.floor(rand() * 11);
    const from = pick(FROMS);
    if (kind === 0 || kind === 1) lab(from, true);
    else if (kind === 2) {
      lab(from, true);
      emit("'s");
    } else if (kind === 3) emit(pick(NEAR));
    else if (kind === 4) {
      emit("`");
      lab(from, true);
      emit("`");
    } else if (kind === 5) {
      emit("`run ");
      emit(from);
      emit(" --x`");
    } else if (kind === 6) {
      emit("\n```\nlog ");
      emit(from);
      emit("\n```\n");
    } else if (kind === 7) {
      emit("[");
      lab(from, true);
      emit("](https://e.test/");
      emit(from.replace(" ", "-"));
      emit(")");
    } else if (kind === 8) {
      emit("“say ");
      lab(from, !isName(from));
      emit("”");
    } else if (kind === 9) emit('6" pipe');
    else emit(pick(WORDS));
    emit(pick([" ", " ", "\n", ", ", ". "]));
  }
  return { pairs, parts };
}

const PROTECTED = { protectedNames: ["Anselm Dupont", "Joaquin", "Jay"] };

test("P1 locality: output equals the input with exactly the eligible label tokens replaced", () => {
  const rand = prng(20261202);
  for (let i = 0; i < 500; i += 1) {
    const { pairs, parts } = generate(rand);
    const input = parts.map((p) => p.inp).join("");
    const expected = parts.map((p) => p.out).join("");
    assert.equal(rw(input, pairs, PROTECTED), expected, JSON.stringify({ input, pairs }));
  }
});

test("P2 idempotence: rewriting twice equals rewriting once", () => {
  const rand = prng(7);
  for (let i = 0; i < 500; i += 1) {
    const { pairs, parts } = generate(rand);
    const input = parts.map((p) => p.inp).join("");
    const once = rw(input, pairs, PROTECTED);
    assert.equal(rw(once, pairs, PROTECTED), once, JSON.stringify({ input, pairs }));
  }
});

test("P3: text without any from is returned identical", () => {
  const rand = prng(99);
  for (let i = 0; i < 500; i += 1) {
    const text = Array.from({ length: 8 }, () => WORDS[Math.floor(rand() * WORDS.length)]).join(
      " "
    );
    assert.equal(
      rewriteSpeakerNames(text, [pair("Anselm", "B"), pair("Speaker 3", "C")]).text,
      text
    );
  }
});

test("advancing a record applies renames and keeps untouched entries", () => {
  const before = [seg(1, "alpha", "speaker_0"), seg(2, "beta", "speaker_1")];
  const record = recordFor(before);
  const after = [
    seg(1, "alpha", "speaker_0", { speakerName: "Anselm" }),
    seg(2, "beta", "speaker_1"),
  ];
  const plan = planRenames(record, after, {}, YOU);
  const next = advanceRecord(record, plan, after);
  assert.deepEqual(
    next.names.map((n) => n.label),
    ["Anselm", "Speaker 2"]
  );
  assert.deepEqual(planRenames(next, after, {}, YOU).pairs, []);
});

test("entries that come to share a label are united", () => {
  const before = [
    seg(1, "alpha", "speaker_0", { speakerName: "Anselm" }),
    seg(2, "beta", "speaker_1"),
  ];
  const record = recordFor(before);
  const after = [
    seg(1, "alpha", "speaker_0", { speakerName: "Anselm" }),
    seg(2, "beta", "speaker_0", { speakerName: "Anselm" }),
  ];
  const next = advanceRecord(record, planRenames(record, after, {}, YOU), after);
  assert.equal(next.names.length, 1);
  assert.deepEqual([...next.names[0].ids].sort(), [...record.names.flatMap((n) => n.ids)].sort());
  assert.equal(next.names[0].anchors.length, 2);
});

test("advancing re-anchors an entry after the transcript text of an anchored line was edited", () => {
  const before = [
    seg(1, "alpha", "speaker_0"),
    seg(2, "beta", "speaker_0"),
    seg(3, "gamma", "speaker_0"),
  ];
  const record = recordFor(before);
  const edited = [
    seg(1, "alpha", "speaker_0"),
    seg(2, "beta CHANGED", "speaker_0"),
    seg(3, "gamma", "speaker_0"),
  ];
  const next = advanceRecord(record, planRenames(record, edited, {}, YOU), edited);
  assert.deepEqual(
    next.names[0].anchors.map((a) => a[1]),
    ["alpha", "beta changed", "gamma"]
  );
});

test("an entry that could not be planned keeps its old anchors and label", () => {
  const before = [seg(1, "alpha", "speaker_0")];
  const record = recordFor(before);
  const gone = [seg(9, "different", "speaker_0")];
  const next = advanceRecord(record, planRenames(record, gone, {}, YOU), gone);
  assert.deepEqual(next, record);
});

test("pairsBetween composes a chained rename", () => {
  const original = recordFor([seg(1, "alpha", "speaker_1")]);
  const steps = [
    [seg(1, "alpha", "speaker_1", { speakerName: "Alan" })],
    [seg(1, "alpha", "speaker_1", { speakerName: "Anselm" })],
  ];
  let current = original;
  for (const segments of steps) {
    current = advanceRecord(current, planRenames(current, segments, {}, YOU), segments);
  }
  assert.deepEqual(pairsBetween(original, current), [pair("Speaker 2", "Anselm")]);
});

test("pairsBetween over a swap gives both pairs", () => {
  const original = recordFor([seg(1, "a", "speaker_0"), seg(2, "b", "speaker_1")]);
  const swapped = [
    seg(1, "a", "speaker_0", { speakerName: "Speaker 2" }),
    seg(2, "b", "speaker_1", { speakerName: "Speaker 1" }),
  ];
  const current = advanceRecord(original, planRenames(original, swapped, {}, YOU), swapped);
  assert.deepEqual(pairsBetween(original, current), [
    pair("Speaker 1", "Speaker 2"),
    pair("Speaker 2", "Speaker 1"),
  ]);
});

test("pairsBetween over a union maps each older label to the united one", () => {
  const original = recordFor([seg(1, "a", "speaker_0"), seg(2, "b", "speaker_1")]);
  const merged = [
    seg(1, "a", "speaker_0", { speakerName: "Anselm" }),
    seg(2, "b", "speaker_0", { speakerName: "Anselm" }),
  ];
  const current = advanceRecord(original, planRenames(original, merged, {}, YOU), merged);
  assert.deepEqual(pairsBetween(original, current), [
    pair("Speaker 1", "Anselm"),
    pair("Speaker 2", "Anselm"),
  ]);
});

test("reanchoring by speaker id follows the id onto new segments and keeps the label", () => {
  const old = [seg(1, "old words", "speaker_1")];
  const record = recordFor(old);
  const fresh = [seg(7, "new words one", "speaker_1"), seg(9, "new words two", "speaker_1")];
  const next = reanchorBySpeakerId(record, old, fresh);
  assert.equal(next.names[0].label, "Speaker 2");
  assert.deepEqual(
    next.names[0].anchors.map((a) => a[0]),
    [7, 9]
  );
  const afterRename = [seg(7, "new words one", "speaker_1", { speakerName: "Anselm" })];
  assert.deepEqual(planRenames(next, afterRename, {}, YOU).pairs, [pair("Speaker 2", "Anselm")]);
});

test("reanchoring when the id vanished keeps the old anchors, so the entry goes stale", () => {
  const old = [seg(1, "old words", "speaker_1")];
  const record = recordFor(old);
  const fresh = [seg(7, "new words", "speaker_4")];
  const next = reanchorBySpeakerId(record, old, fresh);
  assert.deepEqual(next.names[0].anchors, record.names[0].anchors);
  const plan = planRenames(next, [seg(7, "new words", "speaker_4", { speakerName: "Z" })], {}, YOU);
  assert.equal(plan.skipped.stale, 1);
});

test("parseRecord accepts a captured record and rejects malformed ones", () => {
  const record = recordFor([seg(1, "hello", "speaker_0")]);
  assert.deepEqual(parseRecord(JSON.stringify(record)), record);
  assert.equal(parseRecord(null), null);
  assert.equal(parseRecord("not json"), null);
  assert.equal(parseRecord(JSON.stringify({ ...record, v: 2 })), null);
  assert.equal(
    parseRecord(JSON.stringify({ v: 1, next: 1, names: [{ ids: [0], label: 5, anchors: [] }] })),
    null
  );
  assert.equal(
    parseRecord(
      JSON.stringify({ v: 1, next: 1, names: [{ ids: [0], label: "x".repeat(201), anchors: [] }] })
    ),
    null
  );
  assert.equal(
    parseRecord(
      JSON.stringify({
        v: 1,
        next: 1,
        names: [{ ids: [0], label: "A", anchors: [[1, "y".repeat(25)]] }],
      })
    ),
    null
  );
  const many = Array.from({ length: 65 }, (_, i) => ({ ids: [i], label: `L${i}`, anchors: [] }));
  assert.equal(parseRecord(JSON.stringify({ v: 1, next: 65, names: many })), null);
});

test("the speaker-independent fingerprint ignores who spoke but not what or when", () => {
  const base = JSON.stringify([{ timestamp: 1, text: "hi", speaker: "speaker_0" }]);
  const renamed = JSON.stringify([
    { timestamp: 1, text: "hi", speaker: "speaker_3", speakerName: "Anselm" },
  ]);
  const edited = JSON.stringify([{ timestamp: 1, text: "hi!", speaker: "speaker_0" }]);
  const moved = JSON.stringify([{ timestamp: 2, text: "hi", speaker: "speaker_0" }]);
  assert.equal(speakerIndependentFingerprint(base), speakerIndependentFingerprint(renamed));
  assert.notEqual(speakerIndependentFingerprint(base), speakerIndependentFingerprint(edited));
  assert.notEqual(speakerIndependentFingerprint(base), speakerIndependentFingerprint(moved));
  assert.equal(speakerIndependentFingerprint("plain text"), "plain text");
  assert.equal(speakerIndependentFingerprint(null), "");
});

test("C1: a protected label inside the matched name never blocks the match", () => {
  assert.equal(
    rw("Joaquin Mercer spoke, then Joaquin Mercer left", [pair("Joaquin Mercer", "Joaquin")], {
      protectedNames: ["Joaquin"],
    }),
    "Joaquin spoke, then Joaquin left"
  );
  assert.equal(
    rw("Jay Patel met Jay", [pair("Jay Patel", "J. Patel")], { protectedNames: ["Jay"] }),
    "J. Patel met Jay"
  );
});

test("C1: a protected label that contains the match still blocks it", () => {
  assert.equal(
    rw("Anselm Dupont and Anselm", [pair("Anselm", "Bruno")], { protectedNames: ["Anselm Dupont"] }),
    "Anselm Dupont and Bruno"
  );
  assert.equal(
    rw("Dr Anselm and Anselm", [pair("Anselm", "Bruno")], {
      protectedNames: ["Dr Anselm", "Dr Anselm"],
    }),
    "Dr Anselm and Bruno"
  );
});

test("C1: a protected label overlapping only part of a match does not block it", () => {
  assert.equal(
    rw("Anselm Dupont", [pair("Anselm Dupont", "Carla")], { protectedNames: ["Dupont Lee"] }),
    "Carla"
  );
});

test("I2: a name another entry still holds is never merged into", () => {
  const before = [
    seg(1, "alpha words", "speaker_0", { speakerName: "Dana" }),
    seg(2, "beta words", "speaker_1"),
  ];
  const record = recordFor(before);
  const after = [
    seg(1, "alpha words", "speaker_0"),
    seg(2, "beta words", "speaker_1", { speakerName: "Dana" }),
  ];
  const plan = planRenames(record, after, {}, YOU);
  assert.deepEqual(plan.pairs, []);
  assert.equal(plan.skipped.intoPlaceholder, 1);
  assert.equal(plan.skipped.collision, 1);
  const next = advanceRecord(record, plan, after);
  assert.deepEqual(
    next.names.map((n) => n.label),
    ["Dana", "Speaker 2"]
  );
});

test("I2: a swap and a fold still plan, because the other entry is moving or is the same", () => {
  const segments = [seg(1, "a line", "speaker_0"), seg(2, "b line", "speaker_1")];
  const swap = planRenames(
    recordFor(segments),
    segments,
    { speaker_0: "Speaker 2", speaker_1: "Speaker 1" },
    YOU
  );
  assert.equal(swap.pairs.length, 2);
  assert.equal(swap.skipped.collision, 0);
});

test("I2: a collision cascades when the blocker's own rename is blocked", () => {
  const before = [
    seg(1, "one words", "speaker_0", { speakerName: "Dana" }),
    seg(2, "two words", "speaker_1", { speakerName: "Eve" }),
    seg(3, "three words", "speaker_2"),
  ];
  const record = recordFor(before);
  const after = [
    seg(1, "one words", "speaker_0", { speakerName: "Eve" }),
    seg(2, "two words", "speaker_1"),
    seg(3, "three words", "speaker_2", { speakerName: "Dana" }),
  ];
  const plan = planRenames(record, after, {}, YOU);
  assert.deepEqual(plan.pairs, []);
  assert.equal(plan.skipped.collision >= 1, true);
});

test("I3: a name whose edge is CJK is never renamed, so it cannot be cut out of a longer word", () => {
  for (const [from, text] of [
    ["张伟", "张伟明说好"],
    ["アラン", "アランドロン"],
    ["明张伟", "张伟明"],
  ]) {
    const out = rewriteSpeakerNames(text, [pair(from, "Dana")]);
    assert.equal(out.text, text);
    assert.equal(out.skipped.cjkEdge, 1);
  }
  const before = [seg(1, "hello", "speaker_1", { speakerName: "张伟" })];
  const plan = planRenames(
    recordFor(before),
    [seg(1, "hello", "speaker_1", { speakerName: "Dana" })],
    {},
    YOU
  );
  assert.deepEqual(plan.pairs, []);
  assert.equal(plan.skipped.cjkEdge, 1);
});

test("I3: CJK text after or before a Latin name keeps working, and a Latin name with a CJK middle is fine", () => {
  assert.equal(rw("Anselm说得对", [pair("Anselm", "Bruno")]), "Bruno说得对");
  assert.equal(rw("我同意Anselm", [pair("Anselm", "Bruno")]), "我同意Bruno");
  assert.equal(rw("A张B said", [pair("A张B", "Bruno")]), "Bruno said");
});

function adversarialBudget(run) {
  const started = process.hrtime.bigint();
  const result = run();
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  return { result, elapsedMs };
}

test("SEC: increasing backtick runs finish inside the budget", () => {
  let text = "";
  for (let length = 1; text.length < 200000; length += 1) text += `${"`".repeat(length)} Anselm `;
  const { result, elapsedMs } = adversarialBudget(() =>
    rewriteSpeakerNames(text, [pair("Anselm", "Bruno")])
  );
  assert.ok(result.replaced > 0);
  assert.ok(elapsedMs < 500, `took ${elapsedMs}ms`);
});

test("SEC: many quotes and protected labels finish inside the budget", () => {
  const text = '"Anselm Dupont Anselm `x` “Anselm ”\n'.repeat(6000);
  const { elapsedMs } = adversarialBudget(() =>
    rewriteSpeakerNames(text, [pair("Anselm", "Bruno")], { protectedNames: ["Anselm Dupont"] })
  );
  assert.ok(elapsedMs < 500, `took ${elapsedMs}ms`);
});

test("SEC: many links, fences and blank lines finish inside the budget", () => {
  const text = "[a](http://x.test/Anselm) Anselm\n\n```\nAnselm\n```\n\n`one\n\n`two Anselm\n".repeat(
    3000
  );
  const { elapsedMs } = adversarialBudget(() =>
    rewriteSpeakerNames(text, [pair("Anselm", "Bruno")], { protectedNames: ["Anselm Dupont"] })
  );
  assert.ok(elapsedMs < 500, `took ${elapsedMs}ms`);
});

test("SEC: text over the size cap is left alone, counted and its pairs reported as held", () => {
  const text = `Anselm ${"x".repeat(256001)}`;
  const out = rewriteSpeakerNames(text, [pair("Anselm", "Bruno"), pair("Dana", "Eve")]);
  assert.equal(out.text, text);
  assert.equal(out.replaced, 0);
  assert.equal(out.skipped.tooLarge, 1);
  assert.deepEqual([...out.heldFroms].sort(), ["Anselm", "Dana"]);
  const fits = `Anselm ${"x".repeat(255000)}`;
  assert.equal(rewriteSpeakerNames(fits, [pair("Anselm", "Bruno")]).replaced, 1);
});

test("SEC: spans, fences and quotes behave as before after the range rework", () => {
  const text = '``a`` Anselm ``Anselm`` `x\n\n`Anselm` "Anselm" Anselm\n```\nAnselm\n```\nAnselm';
  assert.equal(
    rw(text, [pair("Anselm", "B")]),
    '``a`` B ``B`` `x\n\n`B` "Anselm" B\n```\nAnselm\n```\nB'
  );
});

test("labels are collapsed, bounded and checked when captured", () => {
  const segments = [
    seg(1, "one", "speaker_0", { speakerName: "Dana\n  Lee" }),
    seg(2, "two", "speaker_1", { speakerName: "see http://evil.test/x" }),
    seg(3, "three", "speaker_2", { speakerName: "L".repeat(500) }),
    seg(4, "four", "speaker_3", { speakerName: "   " }),
  ];
  const record = captureSpeakerNames(segments, {}, YOU);
  assert.deepEqual(
    record.names.map((n) => n.label),
    ["Dana Lee", "L".repeat(200), "Speaker 4"]
  );
  assert.ok(parseRecord(JSON.stringify(record)));
});

test("a label resolved at plan time is sanitised the same way as at capture", () => {
  const long = "L".repeat(500);
  const before = [seg(1, "hello", "speaker_1", { speakerName: long })];
  const record = recordFor(before);
  assert.deepEqual(planRenames(record, before, {}, YOU).pairs, []);
  const renamed = [seg(1, "hello", "speaker_1", { speakerName: "Dana\n Lee" })];
  assert.deepEqual(planRenames(record, renamed, {}, YOU).pairs, [
    pair("L".repeat(200), "Dana Lee"),
  ]);
  const unsafe = [seg(1, "hello", "speaker_1", { speakerName: "go://x" })];
  const plan = planRenames(record, unsafe, {}, YOU);
  assert.deepEqual(plan.pairs, []);
  assert.equal(plan.skipped.unsafe, 1);
});

test("an inserted name has angle brackets escaped and unsafe names are never inserted", () => {
  assert.equal(rw("Speaker 2 said", [pair("Speaker 2", "<b>x</b>")]), "\\<b\\>x\\</b\\> said");
  assert.equal(
    rw("Speaker 2 said", [pair("Speaker 2", "<b>x</b>")], { plain: true }),
    "<b>x</b> said"
  );
  const unsafe = rewriteSpeakerNames("Speaker 2 said", [pair("Speaker 2", "a https://x.test b")]);
  assert.equal(unsafe.text, "Speaker 2 said");
  assert.equal(unsafe.skipped.unsafe, 1);
  assert.equal(rw("Speaker 2 said", [pair("Speaker 2", "Dana\nLee")]), "Dana Lee said");
});

test("e-mail addresses, www links, file paths and indented code are left alone", () => {
  const pairs = [pair("Anselm", "Bruno")];
  assert.equal(rw("Anselm.Dupont@x.test or Anselm", pairs), "Anselm.Dupont@x.test or Bruno");
  assert.equal(rw("ask Anselm@x.test then Anselm", pairs), "ask Anselm@x.test then Bruno");
  assert.equal(rw("see www.x.test/Anselm and Anselm", pairs), "see www.x.test/Anselm and Bruno");
  assert.equal(
    rw("in /Users/Anselm/notes.md and Anselm", pairs),
    "in /Users/Anselm/notes.md and Bruno"
  );
  assert.equal(rw("in ~/Anselm/x and Anselm", pairs), "in ~/Anselm/x and Bruno");
  assert.equal(rw("in C:\\Users\\Anselm\\x and Anselm", pairs), "in C:\\Users\\Anselm\\x and Bruno");
  assert.equal(rw("and/or Anselm/Dana", pairs), "and/or Bruno/Dana");
  assert.equal(
    rw("intro\n\n    Anselm = 1\n    Anselm = 2\n\nAnselm", pairs),
    "intro\n\n    Anselm = 1\n    Anselm = 2\n\nBruno"
  );
  assert.equal(rw("- item\n\n    Anselm in a list\n", pairs), "- item\n\n    Bruno in a list\n");
  assert.equal(rw("para\n    Anselm continues", pairs), "para\n    Bruno continues");
});

test("SEC: long runs that resemble e-mails, paths and links finish inside the budget", () => {
  const shapes = [
    `${"a".repeat(120000)} Anselm ${"@a".repeat(30000)}`,
    `${"/a".repeat(60000)} Anselm ${"](a".repeat(30000)}`,
    `${"    x\n\n".repeat(20000)}Anselm ${"www.".repeat(20000)}`,
    `${"a@b".repeat(40000)} Anselm ${"~/".repeat(40000)}`,
  ];
  for (const text of shapes) {
    const { elapsedMs } = adversarialBudget(() =>
      rewriteSpeakerNames(text, [pair("Anselm", "Bruno")])
    );
    assert.ok(elapsedMs < 500, `took ${elapsedMs}ms for ${text.slice(0, 20)}`);
  }
});

test("the source fingerprint moves with the transcript, a mapping or the recorder label, and a record keeps it", () => {
  const base = sourceFingerprint("[]", { speaker_0: "A" }, "You");
  assert.equal(base, sourceFingerprint("[]", { speaker_0: "A" }, "You"));
  assert.notEqual(base, sourceFingerprint("[ ]", { speaker_0: "A" }, "You"));
  assert.notEqual(base, sourceFingerprint("[]", { speaker_0: "B" }, "You"));
  assert.notEqual(base, sourceFingerprint("[]", { speaker_0: "A", speaker_1: "C" }, "You"));
  assert.notEqual(base, sourceFingerprint("[]", { speaker_0: "A" }, "Toi"));
  const record = { ...recordFor([seg(1, "hello", "speaker_0")]), fp: base };
  assert.equal(parseRecord(JSON.stringify(record)).fp, base);
  assert.equal(parseRecord(JSON.stringify({ ...record, fp: 5 })).fp, undefined);
});

const { renderCommitmentsBody } = require("../../src/helpers/todoPass.js");

const commitmentRow = (overrides) => ({
  stamp: "00:02",
  stampSeconds: 2,
  speaker: "Speaker 2",
  owner: "Speaker 2",
  ownerSource: "model",
  what: "send the pricing",
  when: null,
  confidence: "high",
  line: "",
  after: null,
  ordinal: 0,
  ...overrides,
});

test("the record taken before notes are written covers every owner the to-do pass can write", () => {
  const segments = [
    seg(1, "hello", "you"),
    seg(2, "I'll send the pricing", "speaker_1"),
    seg(3, "and I'll tell Speaker 2 about it", "speaker_0"),
  ];
  const record = recordFor(segments);
  const body = renderCommitmentsBody([
    commitmentRow(),
    commitmentRow({
      ordinal: 1,
      stamp: "00:03",
      speaker: "Speaker 1",
      owner: "Speaker 1",
      what: "tell Speaker 2 about the pricing",
    }),
  ]);
  const written = new Set(record.names.map((entry) => entry.label));
  for (const owner of ["Speaker 1", "Speaker 2"]) assert.ok(written.has(owner), owner);

  const plan = planRenames(record, segments, { speaker_1: "Priya", speaker_0: "Arjun" }, YOU);
  const renamed = rw(body, plan.pairs);
  assert.equal(
    renamed,
    [
      "- [ ] **Priya:** send the pricing [00:02] — High",
      "- [ ] **Arjun:** tell Priya about the pricing [00:03] — High",
    ].join("\n")
  );
});

test("an action the model put in quotation marks is still renamed because the render strips them", () => {
  const body = renderCommitmentsBody([commitmentRow({ what: '"ask Speaker 2 for the numbers"' })]);
  assert.equal(
    rw(body, [pair("Speaker 2", "Priya")]),
    "- [ ] **Priya:** ask Priya for the numbers [00:02] — High"
  );
});

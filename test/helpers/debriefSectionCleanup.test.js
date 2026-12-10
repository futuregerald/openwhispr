const test = require("node:test");
const EMPTY_ITEM_LINE = /^\s*(?:[-*+]|\d+[.)])(?:\s*\[[ xX]\])?\s*$/m;
const assert = require("node:assert/strict");

const {
  stripActionList,
  hasChecklistItem,
  dedupeChecklist,
  dropForbiddenSentences,
  dropDuplicateListItems,
  restoreRecorderLabel,
  consolidateActionItems,
} = require("../../src/helpers/debriefSectionCleanup");
const { SECTIONS, INSTRUCTION_LEAK_LABELS } = require("../../src/helpers/meetingDebriefPrompts");

const NOTE_169_TOPICS =
  "### Next steps\nThe ticket and the bed layout were the open items.\n\n" +
  "Action Items: \\[ \\] Speaker 4 to draw up and post the seed swap ticket \\[10:23\\]. " +
  "\\[ \\] Speaker 2 to review the bed layout from Odile \\[13:59\\]. " +
  "\\[ \\] Speaker 1 to pin the rota on the shed \\[02:50\\].\n" +
  "My read: the meeting was mostly alignment.";

const COMMITMENTS_169 = [
  "- [ ] **Speaker 4:** Speaker 4 to draw up and post the seed swap ticket [10:23]",
  "- [ ] **Speaker 2:** Speaker 2 to review the bed layout from Odile [13:59]",
  "- [ ] **Speaker 1:** Speaker 1 to pin the rota on the shed [02:50]",
].join("\n");

test("strips the run-on Action Items form when Commitments already holds every item", () => {
  const { text, removed, moved } = stripActionList(NOTE_169_TOPICS, COMMITMENTS_169);
  assert.equal(removed, 3);
  assert.deepEqual(moved, []);
  assert.equal(
    text,
    "### Next steps\nThe ticket and the bed layout were the open items.\n\nMy read: the meeting was mostly alignment."
  );
});

test("an item Commitments does not hold is moved, not deleted", () => {
  const body =
    "### Next steps\nAction Items: [ ] **Dana:** send the deck [ ] **Anselm:** review the data structure Odile sent\nAfter.";
  const result = stripActionList(body, "- [ ] **Dana:** send the deck");
  assert.equal(result.removed, 1);
  assert.deepEqual(result.moved, ["- [ ] **Anselm:** review the data structure Odile sent"]);
  assert.equal(result.text, "### Next steps\nAfter.");
});

test("a run-on list keeps trailing prose after the last item", () => {
  const result = stripActionList(
    "Action Items: [ ] a [ ] b **My read:** it slipped.",
    "- [ ] a\n- [ ] b"
  );
  assert.equal(result.text, "**My read:** it slipped.");
  assert.equal(result.removed, 2);
});

test("a run-on list with an owner on its last item keeps trailing prose", () => {
  const result = stripActionList(
    "Action Items: [ ] **Dana:** send the deck **My read:** fine.",
    "- [ ] **Dana:** send the deck"
  );
  assert.equal(result.text, "**My read:** fine.");
});

test("the Action Items label is matched whatever its case", () => {
  for (const header of ["ACTION ITEMS:", "action items:", "Action items:"]) {
    assert.equal(stripActionList(`${header} [ ] a [ ] b`, "- [ ] a\n- [ ] b").removed, 2);
  }
});

test("strips a heading followed by dash items that Commitments holds", () => {
  const { text, removed } = stripActionList(
    "Some prose.\n\n### Action Items\n- [ ] **Dana:** send the deck\n- [ ] **You:** reply\n\nMy read: fine.",
    "- [ ] **Dana:** send the deck\n- [ ] **You:** reply"
  );
  assert.equal(removed, 2);
  assert.equal(text, "Some prose.\n\nMy read: fine.");
});

test("an item's indented children leave with it, or move with it", () => {
  const body =
    "### Action Items\n- [ ] **Dana:** send the deck\n  - before Friday\n- [ ] **You:** reply";
  const result = stripActionList(body, "- [ ] **You:** reply");
  assert.deepEqual(result.moved, ["- [ ] **Dana:** send the deck\n  - before Friday"]);
  assert.equal(result.removed, 1);
  assert.equal(result.text, "");
});

test("strips a bold header followed by bare and escaped items", () => {
  assert.equal(
    stripActionList(
      "**Next steps:**\n[ ] a thing\n\\[ \\] another thing\nAfter.",
      "- [ ] a thing\n- [ ] another thing"
    ).text,
    "After."
  );
});

test("tolerates a blank line between the header and its items", () => {
  assert.equal(
    stripActionList("## Action Items\n\n- [ ] a\n\n- [ ] b\n\nTail.", "- [ ] a\n- [ ] b").text,
    "Tail."
  );
});

test("prose that merely starts with the words is not a list", () => {
  const prose =
    "Next steps for the migration were discussed at length.\n\nAction items: nobody owns them.";
  assert.deepEqual(stripActionList(prose, "- [ ] x"), { text: prose, removed: 0, moved: [] });
});

test("a header with no checkbox item under it is left alone", () => {
  const body = "### Action Items\n1. call Dana\n2. send the deck";
  assert.deepEqual(stripActionList(body, "- [ ] x"), { text: body, removed: 0, moved: [] });
});

test("a header whose remainder is prose is left alone even if a box follows later", () => {
  const body = "Next steps for the migration: [ ] a [ ] b";
  assert.equal(stripActionList(body, "- [ ] a").removed, 0);
});

test("a fenced list is not touched", () => {
  const body = "```\nAction Items: [ ] a [ ] b\n```";
  assert.deepEqual(stripActionList(body, "- [ ] a\n- [ ] b"), {
    text: body,
    removed: 0,
    moved: [],
  });
});

test("hasChecklistItem needs at least one real checkbox item", () => {
  assert.equal(hasChecklistItem("None made."), false);
  assert.equal(hasChecklistItem("- [ ] **X:** y"), true);
  assert.equal(hasChecklistItem("Action Items: [ ] a [ ] b"), false);
  assert.equal(hasChecklistItem("\\[ \\] escaped"), true);
});

const TICKET = "draw up and post the seed swap ticket";

test("dedupe: an identical commitment with no citation is removed (rule i)", () => {
  const { text, removed } = dedupeChecklist(
    `- [ ] **Speaker 4:** ${TICKET} — today — High\n- [ ] **Speaker 4:** ${TICKET} — today — High\n- [ ] **Anselm:** review the data structure [13:59]`
  );
  assert.equal(removed, 1);
  assert.equal(
    text,
    `- [ ] **Speaker 4:** ${TICKET} — today — High\n- [ ] **Anselm:** review the data structure [13:59]`
  );
});

test("dedupe: two distinct commitments sharing one stamp both stay", () => {
  const body =
    "- [ ] **Speaker 4:** draw up and post the seed swap ticket [10:23] — High\n- [ ] **Speaker 4:** present the spring planting plan on Thursday this week [10:23] — Medium";
  assert.deepEqual(dedupeChecklist(body), { text: body, removed: 0 });
});

test("dedupe: the same long text with two different owners both stays", () => {
  const body =
    "- [ ] **Anselm:** review the data structure Odile sent over and report back — Thursday\n- [ ] **Lowell:** review the data structure Odile sent over and report back — Thursday";
  assert.deepEqual(dedupeChecklist(body), { text: body, removed: 0 });
});

test("dedupe: same owner and a shared stamp alone do not make two items duplicates", () => {
  const body =
    "- [ ] **Anselm:** review the data structure from Odile [13:59]\n- [ ] **Anselm:** review the data structure [13:59] by Thursday";
  assert.equal(dedupeChecklist(body).removed, 0);
});

test("dedupe: items that differ only by a name are different commitments", () => {
  const acme = "- [ ] **Dana:** send the revised contract to Acme before the Thursday review call";
  const globex =
    "- [ ] **Dana:** send the revised contract to Globex before the Thursday review call";
  assert.equal(dedupeChecklist(`${acme}\n${globex}`).removed, 0);
  const kyle = "- [ ] email Odo the contract";
  const kate = "- [ ] email Oda the contract";
  assert.equal(dedupeChecklist(`${kyle}\n${kate}`).removed, 0);
});

test("dedupe: same owner and stamp but a different deck are both kept", () => {
  const body =
    "- [ ] **Dana:** send the retro deck [12:00]\n- [ ] **Dana:** send the budget deck [12:00]";
  assert.equal(dedupeChecklist(body).removed, 0);
});

test("dedupe: a different number or quarter makes a different commitment", () => {
  const body =
    "- [ ] **Dana:** send the board the revised forecast for Q3 with the new numbers attached\n- [ ] **Dana:** send the board the revised forecast for Q4 with the new numbers attached";
  assert.equal(dedupeChecklist(body).removed, 0);
});

test("dedupe leaves non-item lines and prose where they are", () => {
  const body = `Intro line.\n- [ ] **A:** ${TICKET}\nNote.\n- [ ] **A:** ${TICKET}`;
  assert.equal(dedupeChecklist(body).text, `Intro line.\n- [ ] **A:** ${TICKET}\nNote.`);
});

test("forbidden filler: the real filler sentences from notes 190 and 189 are removed", () => {
  const body = [
    "- Dana committed to the date [12:00].",
    "- There were no questions announced that were never asked.",
    "You should note that there were no questions announced but never asked.",
    "The call went long. There were no outcomes listed in the analysis notes that were not already stated as business results.",
  ].join("\n");
  const { text, droppedSentences, strippedLabels } = dropForbiddenSentences(body);
  assert.equal(droppedSentences, 3);
  assert.equal(strippedLabels, 0);
  assert.equal(text, "- Dana committed to the date [12:00].\nThe call went long.");
});

test("forbidden filler: a mid-sentence mention about real content is kept", () => {
  const body = "Dana said there were no questions about pricing from the board.";
  assert.deepEqual(dropForbiddenSentences(body), {
    text: body,
    droppedSentences: 0,
    strippedLabels: 0,
  });
});

test("a real observation that starts like the filler, or carries a citation, is kept", () => {
  for (const body of [
    "There were no questions from the board about the budget cut, which is unusual [12:00].",
    "There were no questions from the board about the budget cut, which is unusual.",
    "There were no outcomes from the vendor trial that anyone could point to.",
    "Dana asked for the analysis notes from the Q3 review",
    "The team shared the analysis notes with Sam.",
  ]) {
    assert.deepEqual(
      dropForbiddenSentences(body),
      { text: body, droppedSentences: 0, strippedLabels: 0 },
      body
    );
  }
});

test("a leaked label is stripped from the line, never the line", () => {
  const cases = [
    [
      "**Lean:** Lean hire (VERDICT) — would change if the references fail.",
      "**Lean:** Lean hire — would change if the references fail.",
    ],
    ["- **RISKS:** vendor may walk [12:00]", "- vendor may walk [12:00]"],
    [
      "- Per UNASKED the pricing question was never raised.",
      "- the pricing question was never raised.",
    ],
    ["- MISSING: nobody owns the rollout", "- nobody owns the rollout"],
  ];
  for (const [input, expected] of cases) {
    const result = dropForbiddenSentences(input);
    assert.equal(result.text, expected, input);
    assert.equal(result.strippedLabels, 1);
    assert.equal(result.droppedSentences, 0);
  }
});

test("a leaked label inside running prose is left rather than deleting the sentence", () => {
  const body = "The DRIVER of the call was Dana.";
  assert.deepEqual(dropForbiddenSentences(body), {
    text: body,
    droppedSentences: 0,
    strippedLabels: 0,
  });
});

test("lower-case words that happen to be label names are kept", () => {
  const body = "- The style of the call was relaxed and the purpose was clear.";
  assert.equal(dropForbiddenSentences(body).strippedLabels, 0);
});

test("every shouted word in a section instruction is on the leak list or a known emphasis word", () => {
  const known = new Set(INSTRUCTION_LEAK_LABELS.concat(["EVERY", "NONE", "NOT"]));
  const shouted = new Set();
  for (const section of SECTIONS) {
    for (const word of section.instruction.match(/\b[A-Z][A-Z&]{3,}\b/g) || []) shouted.add(word);
  }
  const unknown = [...shouted].filter((word) => !known.has(word));
  assert.deepEqual(unknown, [], "an instruction pseudo-label can leak into the notes unlisted");
});

test("consolidate: a Commitments checklist removes the matching copy in Topics and dedupes itself", () => {
  const sections = [
    { name: "topics", heading: "## Topics", body: NOTE_169_TOPICS },
    {
      name: "commitments",
      heading: "## Commitments",
      body: `${COMMITMENTS_169}\n${COMMITMENTS_169.split("\n")[0]}`,
    },
  ];
  const result = consolidateActionItems(sections);
  assert.equal(result.removedActionItems, 3);
  assert.equal(result.dedupedCommitments, 1);
  assert.ok(!/Action Items/.test(result.sections[0].body));
  assert.equal(result.sections[1].body.match(/\[ \]/g).length, 3);
});

test("consolidate: an action in Topics that Commitments misses is appended to Commitments", () => {
  const sections = [
    {
      name: "topics",
      heading: "## Topics",
      body: "### Review\nAction Items: [ ] **Anselm:** review the data structure [13:59]",
    },
    { name: "commitments", heading: "## Commitments", body: "- [ ] **Dana:** send the deck" },
  ];
  const result = consolidateActionItems(sections);
  const commitments = result.sections.find((s) => s.name === "commitments").body;
  assert.equal(
    commitments,
    "- [ ] **Dana:** send the deck\n- [ ] **Anselm:** review the data structure [13:59]"
  );
  assert.equal(result.removedActionItems, 0);
});

test("consolidate: Recommendations are never stripped", () => {
  const body = "Next steps:\n- [ ] **A:** a\n- [ ] **B:** b";
  const sections = [
    { name: "recommendations", heading: "## Recommendations", body },
    { name: "commitments", heading: "## Commitments", body: "- [ ] **A:** a" },
  ];
  assert.equal(consolidateActionItems(sections).sections[0].body, body);
});

test("consolidate: Topics keeps its list when Commitments says None made", () => {
  const sections = [
    { name: "topics", heading: "## Topics", body: NOTE_169_TOPICS },
    { name: "commitments", heading: "## Commitments", body: "None made." },
  ];
  const result = consolidateActionItems(sections);
  assert.equal(result.removedActionItems, 0);
  assert.equal(result.sections[0].body, NOTE_169_TOPICS);
});

test("consolidate: Topics keeps its list when there is no Commitments section", () => {
  const sections = [{ name: "topics", heading: "## Topics", body: NOTE_169_TOPICS }];
  assert.equal(consolidateActionItems(sections).sections[0].body, NOTE_169_TOPICS);
});

test("consolidate: a Gaps section that was only a duplicated action list is dropped, a distinct one survives", () => {
  const sections = [
    { name: "gaps", heading: "## Gaps", body: "Next steps:\n- [ ] **A:** a\n- [ ] **B:** b" },
    { name: "commitments", heading: "## Commitments", body: "- [ ] **A:** a" },
  ];
  const result = consolidateActionItems(sections);
  assert.deepEqual(
    result.sections.map((s) => s.name),
    ["commitments"]
  );
  assert.ok(result.sections[0].body.includes("- [ ] **B:** b"));
});

test("filler wording that cites a moment is real information and is kept", () => {
  const body = "There were no questions announced that were never asked [12:00].";
  assert.deepEqual(dropForbiddenSentences(body), {
    text: body,
    droppedSentences: 0,
    strippedLabels: 0,
  });
});

test("dedupe: an identical item that carries indented detail is kept", () => {
  const body = "- [ ] **Dana:** send the retro\n- [ ] **Dana:** send the retro\n  - before Friday";
  assert.deepEqual(dedupeChecklist(body), { text: body, removed: 0 });
});

const fs = require("node:fs");
const path = require("node:path");

const DYNAMICS_189 = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, "..", "fixtures", "note-quality", "a2-baseline-excerpts.json"),
    "utf8"
  )
)["189-r1-dynamics"];

test("189 r1 Dynamics: title-case and Candid bold lead-ins are stripped, the text is kept", () => {
  const lines = DYNAMICS_189.split("\n");
  assert.equal(lines.length, 8);
  const result = dropForbiddenSentences(DYNAMICS_189);
  assert.equal(result.strippedLabels, 8);
  assert.equal(result.droppedSentences, 0);
  const out = result.text.split("\n");
  assert.equal(out.length, 8);
  out.forEach((line, i) => {
    assert.ok(line.startsWith("- "), line);
    assert.ok(!line.includes("**"), line);
    const kept = lines[i].replace(/^- \*\*[A-Za-z]+:\*\*\s*/, "");
    assert.equal(line, `- ${kept}`);
  });
  assert.ok(out[0].startsWith("- Speaker 2 drove the discussion"));
});

test("leading bold labels match in any case, with or without a bullet, and the multi-word variants", () => {
  const cases = [
    ["- **driver:** Dana set the pace.", "- Dana set the pace."],
    ["**CANDID:** a remark", "a remark"],
    ["1. **Candid**: a remark", "1. a remark"],
    ["  * **Unasked items:** the budget", "  * the budget"],
    ["- **Missing outcomes:** nobody said", "- nobody said"],
    ["- **Unasked Topics:** pricing", "- pricing"],
    ["- **Missing Outcome:** no commitment [22:09].", "- no commitment [22:09]."],
    ["- **UNASKED ITEM:** the budget", "- the budget"],
    ["* **Unasked topic**: pricing", "* pricing"],
  ];
  for (const [input, expected] of cases) {
    const result = dropForbiddenSentences(input);
    assert.equal(result.text, expected, input);
    assert.equal(result.strippedLabels, 1, input);
  }
});

test("a lower-case label word in prose, or after other text, is untouched", () => {
  for (const body of [
    "The driver of the delay was a missing permit.",
    "- Some candid feedback came up [12:00].",
    "- Dana said **driver:** is not a word we use.",
    "- [ ] **Other:** x",
    "- [ ] **Priorities:** x",
  ]) {
    assert.deepEqual(dropForbiddenSentences(body), {
      text: body,
      droppedSentences: 0,
      strippedLabels: 0,
    });
  }
});

test("stripped labels and dropped sentences are counted apart", () => {
  const result = dropForbiddenSentences(
    "- **Driver:** Dana set the pace.\n- There were no questions announced that were never asked."
  );
  assert.equal(result.strippedLabels, 1);
  assert.equal(result.droppedSentences, 1);
  assert.equal(result.text, "- Dana set the pace.");
});

test("restore: the owner form returns to the placeholder, in bold", () => {
  const result = restoreRecorderLabel(
    "- [ ] **Recorder:** send the doc [10:23]",
    "Recorder",
    "You"
  );
  assert.equal(result.text, "- [ ] **You:** send the doc [10:23]");
  assert.equal(result.restored, 1);
  assert.equal(
    restoreRecorderLabel("- [ ] **Recorder**: send it", "Recorder", "Du").text,
    "- [ ] **Du:** send it"
  );
});

test("restore: a bare Recorder outside quotes becomes the placeholder, inside quotes it is kept", () => {
  const result = restoreRecorderLabel(
    'Recorder said "the Recorder app is open" and then Recorder left.',
    "Recorder",
    "You"
  );
  assert.equal(result.text, 'You said "the Recorder app is open" and then you left.');
  assert.equal(result.restored, 2);
  assert.equal(result.unrestored, 0);
});

test("restore: Recorder's becomes your in English and is left and counted elsewhere", () => {
  assert.equal(
    restoreRecorderLabel("Recorder's plan [01:00]", "Recorder", "You").text,
    "Your plan [01:00]"
  );
  assert.equal(restoreRecorderLabel("Recorder’s plan", "Recorder", "you").text, "Your plan");
  const german = restoreRecorderLabel("Recorder's Plan", "Recorder", "Du");
  assert.equal(german.text, "Recorder's Plan");
  assert.equal(german.unrestored, 1);
  assert.equal(german.restored, 0);
});

test("restore: words that merely contain the label, and other labels, are untouched", () => {
  const body = "Recorders and prerecorder notes; Note taker.";
  const result = restoreRecorderLabel(body, "Recorder", "You");
  assert.equal(result.text, body);
  assert.equal(result.restored, 0);
});

test("restore: it works for the Note taker fallback label", () => {
  assert.equal(
    restoreRecorderLabel("- [ ] **Note taker:** call Dana", "Note taker", "You").text,
    "- [ ] **You:** call Dana"
  );
  assert.equal(restoreRecorderLabel("Note taker's call", "Note taker", "You").text, "Your call");
});

test("restore: a Recorder owner item dedupes against the Commitments owner once restored", () => {
  const sections = [
    {
      name: "topics",
      heading: "## Topics",
      body: restoreRecorderLabel("- [ ] **Recorder:** send the doc [10:23]", "Recorder", "You")
        .text,
    },
    { name: "commitments", heading: "## Commitments", body: "- [ ] **You:** send the doc [10:23]" },
  ];
  const result = consolidateActionItems(sections);
  const commitments = result.sections.find((s) => s.name === "commitments").body;
  assert.equal(commitments.split("\n").filter((l) => l.includes("send the doc")).length, 1);
  assert.ok(commitments.includes("**You:**"));
});

const restoreText = (body, placeholder = "You") =>
  restoreRecorderLabel(body, "Recorder", placeholder).text;

test("restore: the replacement follows its position, you mid-sentence and You at a start", () => {
  const cases = [
    ["Dana and Recorder agreed", "Dana and you agreed"],
    ["Speaker 1 asked Recorder", "Speaker 1 asked you"],
    ["Dana noted the Recorder said", "Dana noted you said"],
    ["the Recorder said", "You said"],
    ["The Recorder said", "You said"],
    ["- Recorder's plan slipped", "- Your plan slipped"],
    ["**Recorder's take:**", "**Your take:**"],
    ["### Recorder", "### You"],
    ["Dana noted the recorder asked", "Dana noted you asked"],
    ["Dana left. Recorder stayed", "Dana left. You stayed"],
    ["Dana left and the Recorder's plan slipped", "Dana left and your plan slipped"],
    ["and Recorder said", "and you said"],
    ["Dana wrote **Recorder's** call", "Dana wrote **your** call"],
    ["Dana and **Recorder** agreed", "Dana and **you** agreed"],
    ["Dana left. **Recorder** stayed", "Dana left. **You** stayed"],
    ["**Recorder** stayed", "**You** stayed"],
    ["- **Recorder** stayed", "- **You** stayed"],
    ["- [ ] **Recorder** to send it", "- [ ] **You** to send it"],
    ["## **Recorder** notes", "## **You** notes"],
    ["- [ ] Recorder to send it", "- [ ] You to send it"],
  ];
  for (const [input, expected] of cases) assert.equal(restoreText(input), expected, input);
});

test("restore: capitalisation by position applies to a non-English placeholder", () => {
  assert.equal(restoreText("Dana und Recorder", "Du"), "Dana und du");
  assert.equal(restoreText("Recorder sagte", "du"), "Du sagte");
});

test("restore: a lower-case the-recorder phrase is consumed whole and counted", () => {
  const result = restoreRecorderLabel("Dana thanked the recorder.", "Recorder", "You");
  assert.equal(result.text, "Dana thanked you.");
  assert.equal(result.restored, 1);
});

test("restore: a quoted label at the quote's start followed by a colon is restored", () => {
  const result = restoreRecorderLabel(
    'Dana quoted "Recorder: I will send it" and "the Recorder app".',
    "Recorder",
    "You"
  );
  assert.equal(result.text, 'Dana quoted "You: I will send it" and "the Recorder app".');
  assert.equal(result.restored, 1);
});

test("restore: a line with an odd number of quote marks is left as it is and counted", () => {
  const body = 'Dana said "Recorder left and Recorder agreed';
  const result = restoreRecorderLabel(body, "Recorder", "You");
  assert.equal(result.text, body);
  assert.equal(result.restored, 0);
  assert.equal(result.unrestored, 2);
  assert.equal(restoreText('"a" ok\nRecorder spoke "b'), '"a" ok\nRecorder spoke "b');
  assert.equal(restoreText('"a" ok\nRecorder spoke'), '"a" ok\nYou spoke');
});

test("leaked label: a bold label alone on its line is kept", () => {
  for (const body of ["**Driver:**", "- **Driver:**  ", "- **Candid**"]) {
    assert.deepEqual(dropForbiddenSentences(body), {
      text: body,
      droppedSentences: 0,
      strippedLabels: 0,
    });
  }
});

test("leaked label: a label the meeting-type template bolds is never stripped", () => {
  const template = "## Format\n- **Risks:** what could go wrong\n- **Lean:** the verdict";
  const body = "- **Risks:** vendor may walk [12:00]\n- **Driver:** Dana set the pace.";
  const result = dropForbiddenSentences(body, { templateText: template });
  assert.equal(result.text, "- **Risks:** vendor may walk [12:00]\n- Dana set the pace.");
  assert.equal(result.strippedLabels, 1);
  assert.equal(dropForbiddenSentences(body).strippedLabels, 2);
});

test("leaked label: a bold-italic lead is stripped cleanly", () => {
  assert.equal(dropForbiddenSentences("***Driver:*** Dana led").text, "Dana led");
  assert.equal(dropForbiddenSentences("- ***Driver:*** Dana led").text, "- Dana led");
});

test("filler wording that cites a four-digit-minute moment is kept, and an escaped stamp is unescaped on a move", () => {
  const body = "There were no questions announced that were never asked [1012:34].";
  assert.equal(dropForbiddenSentences(body).droppedSentences, 0);
  const moved = stripActionList("Action items: [ ] **A:** a \\[1012:34\\]").moved;
  assert.deepEqual(moved, ["- [ ] **A:** a [1012:34]"]);
});

const EMPTY_ITEM = /^\s*([-*+]|\d+[.)])\s*$/;

const NESTED_LABEL_SECTIONS = {
  "169-r1":
    "- **Unasked items:** No question was promised early and then left unasked.\n" +
    "- **Missing outcomes:** The meeting noted a tradition of driving to the coast [00:33], but no business result was stated.\n" +
    "- **Topics needing follow-up:**\n" +
    "    - **Bed leads:** There is a noted lack of agreed jobs [05:01].\n" +
    "    - **Compost and watering rota:** No plan was reached [18:37].\n" +
    "- **Risks:**\n" +
    "    - **Spring planting delays:** The unclear input could impact their calendar [03:38].",
  "189-r1":
    "- **Unasked Topics:** No question was trailed and then dropped.\n" +
    "- **Missing Outcomes:**\n" +
    "    - The outcome of the seed pricing discussion was that Bram paid a price [12:00].\n" +
    "    - Speaker 2 detailed a conversation with Fernhill [14:10].\n" +
    "- **Risks:**\n" +
    "    - There is a risk of a frost [15:20].",
  "190-r1":
    "- **Unasked items:** Nobody said they would raise a question and then failed to.\n" +
    "- **Missing outcomes:**\n" +
    "    - Speaker 1 mentioned a past conversation about a tool shed [01:00].\n" +
    "- **Risks:**\n" +
    "    - The discussion highlighted that sign-ups lack detail [20:00].",
};

test("a label-only parent bullet keeps its label above the nested children", () => {
  for (const [name, section] of Object.entries(NESTED_LABEL_SECTIONS)) {
    const { text } = dropForbiddenSentences(section);
    assert.match(text, /^- \*\*(Missing outcomes|Risks|Topics needing follow-up):\*\*$/im, name);
  }
});

test("no stripping path leaves an empty list item, nested or not", () => {
  const extra = [
    "- **Risks:** (VERDICT)\n  - vendor may walk [12:00]",
    "- (RISKS)\n  - vendor may walk [12:00]",
    "1. **Missing:** **Unasked:**\n   - nobody owns it [01:00]",
    "- **Risks:** (VERDICT)\n- next item [01:00]",
    "- (RISKS)",
  ];
  for (const section of [...Object.values(NESTED_LABEL_SECTIONS), ...extra]) {
    const { text } = dropForbiddenSentences(section);
    for (const line of text.split("\n")) {
      assert.doesNotMatch(
        line,
        EMPTY_ITEM,
        `${JSON.stringify(line)} in ${JSON.stringify(section)}`
      );
    }
  }
});

test("a label that would strip to nothing is kept when it heads children and dropped when it does not", () => {
  const parent = dropForbiddenSentences("- **Risks:** (VERDICT)\n  - vendor may walk [12:00]");
  assert.equal(parent.text, "- **Risks:** (VERDICT)\n  - vendor may walk [12:00]");
  assert.equal(parent.strippedLabels, 0);
  const childless = dropForbiddenSentences("- first [01:00]\n- (RISKS)\n- last [02:00]");
  assert.equal(childless.text, "- first [01:00]\n- last [02:00]");
  assert.equal(childless.strippedLabels, 1);
});

test("cleanup: a stripped checkbox or numbered label never leaves an empty item", () => {
  const forbidden = "(RISKS)";
  const template = "## Notes\n- (RISKS)";
  for (const line of ["- [ ] (RISKS)", "1. (RISKS)", "2) (RISKS)", "- [x] (RISKS)"]) {
    const dropped = dropForbiddenSentences(`Keep\n${line}\nAfter`, { templateText: template });
    assert.doesNotMatch(dropped.text, EMPTY_ITEM_LINE, line);
    assert.equal(dropped.text, "Keep\nAfter", line);
  }
  const heads = dropForbiddenSentences("- [ ] (RISKS)\n  - child", { templateText: template });
  assert.equal(heads.text, "- [ ] (RISKS)\n  - child");
  assert.ok(forbidden);
});

test("invariant: no verifier or cleanup path leaves an empty list item", () => {
  const { verifyDebriefSection } = require("../../src/helpers/meetingDebriefVerify");
  const transcript = "[00:42] Dana: We shipped it in March.";
  const template = "## Notes\n- (RISKS)";
  const fixtures = [
    "Keep\n- [99:59]\n1. [99:59]\n2) [99:59]\n- [ ] [99:59]\n* [x] [99:59]\n+ [X] [99:59]",
    "Keep\n- [ ] (RISKS)\n1. (RISKS)\n2) (RISKS)\n- [x] (RISKS)\n* (RISKS)",
    "Keep\n- [ ] Recorder\n1. Recorder",
  ];
  const paths = [
    (text) => verifyDebriefSection(text, transcript).text,
    (text) => dropForbiddenSentences(text, { templateText: template }).text,
    (text) => dropForbiddenSentences(text).text,
    (text) => restoreRecorderLabel(text, "Recorder", "You").text,
    (text) => dedupeChecklist(text).text,
    (text) => stripActionList(text, "").text ?? stripActionList(text, ""),
    (text) =>
      dropForbiddenSentences(verifyDebriefSection(text, transcript).text, {
        templateText: template,
      }).text,
  ];
  for (const fixture of fixtures) {
    for (const run of paths) {
      const out = String(run(fixture));
      assert.doesNotMatch(out, EMPTY_ITEM_LINE, `${run}\n${out}`);
    }
  }
});

const COMMITMENTS_190 = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, "..", "fixtures", "note-quality", "a2-baseline-excerpts.json"),
    "utf8"
  )
)["190-r1-commitments-m2"];

test("190 r1 Commitments: exact repeated lines collapse to the first, near-duplicates stay", () => {
  const lines = COMMITMENTS_190.split("\n");
  assert.equal(lines.length, 9);
  const result = dropDuplicateListItems(COMMITMENTS_190);
  assert.equal(result.removed, 2);
  assert.deepEqual(result.text.split("\n"), lines.slice(0, 7));
});

test("duplicate list items: whitespace is normalised and identical children go with the item", () => {
  const body = [
    "- **Dana:** ship it [01:00]",
    "  - because   of the date",
    "- Other [02:00]",
    "- **Dana:**   ship it [01:00]",
    "    - because of the date",
    "- **Dana:** ship it [01:00]",
    "  - a different reason",
  ].join("\n");
  const result = dropDuplicateListItems(body);
  assert.equal(result.removed, 1);
  assert.equal(
    result.text,
    [
      "- **Dana:** ship it [01:00]",
      "  - because   of the date",
      "- Other [02:00]",
      "- **Dana:** ship it [01:00]",
      "  - a different reason",
    ].join("\n")
  );
});

test("duplicate list items: prose, near-duplicates and fenced lines are untouched", () => {
  for (const body of [
    "Same line.\nSame line.",
    "- a [01:00]\n- a [01:01]",
    "- a\n- a.",
    "```\n- a\n- a\n```",
    "- \n- ",
    "- [ ] a [01:00]\n- [ ] a [01:00]",
  ]) {
    assert.deepEqual(dropDuplicateListItems(body), { text: body, removed: 0 }, body);
  }
});

test("duplicate list items: the same item under different headings or sub-heads is kept", () => {
  for (const body of [
    "### Pricing\n- **Decisions:** None\n### Hiring\n- **Decisions:** None",
    "**Pricing**\n- None stated.\n\n**Hiring**\n- None stated.",
    "Pricing:\n- None stated.\nHiring:\n- None stated.",
  ]) {
    assert.deepEqual(dropDuplicateListItems(body), { text: body, removed: 0 }, body);
  }
});

test("duplicate list items: a repeat inside one list still goes after a blank line", () => {
  const result = dropDuplicateListItems("### A\n- x\n\n- x\n- y");
  assert.equal(result.removed, 1);
  assert.equal(result.text, "### A\n- x\n\n- y");
});

test("duplicate list items: checkbox items keep their children and are never compared", () => {
  for (const body of [
    "- [ ] **Dana:** send deck\n  - due Friday\n- [ ] **Lee:** send budget\n  - due Friday",
    "- [x] done\n- [x] done",
    "- [X] done\n- [X] done",
    "- [ ] a\n  - due Friday\n- [ ] b\n  - due Friday\n- [x] c\n  - note\n- [x] d\n  - note",
  ]) {
    assert.deepEqual(dropDuplicateListItems(body), { text: body, removed: 0 }, body);
  }
});

test("duplicate list items: a nested item and a top-level item with the same text are both kept", () => {
  const body = "  - X\n- X";
  assert.deepEqual(dropDuplicateListItems(body), { text: body, removed: 0 });
});

const COMMITMENT_ROWS = [
  "- [ ] **Dana:** send the pricing to the team — after this call [01:00] — High",
  "- [ ] **You:** check with legal [02:10] — High",
].join("\n");

const stripOnly = (sections) => consolidateActionItems(sections, { stripDuplicatesOnly: true });
const bodyOf = (result, name) => result.sections.find((s) => s.name === name).body;

test("strip-only: a list in Topics loses the commitment the pass holds and keeps the rest in place", () => {
  const topics = [
    "### Pricing",
    "Dana will send it.",
    "",
    "Action items:",
    "- [ ] **Dana:** send the pricing to the team [01:00] — Medium",
    "- [ ] **Dana:** book the review room for Tuesday [03:20]",
    "",
    "My read: fine.",
  ].join("\n");
  const result = stripOnly([
    { name: "topics", heading: "## Topics", body: topics },
    { name: "commitments", heading: "## Commitments", body: COMMITMENT_ROWS },
  ]);
  assert.equal(
    bodyOf(result, "topics"),
    [
      "### Pricing",
      "Dana will send it.",
      "",
      "Action items:",
      "- [ ] **Dana:** book the review room for Tuesday [03:20]",
      "",
      "My read: fine.",
    ].join("\n")
  );
  assert.equal(bodyOf(result, "commitments"), COMMITMENT_ROWS);
  assert.equal(result.removedActionItems, 1);
});

test("strip-only: a run-on list keeps only what the pass does not hold, as list items", () => {
  const topics =
    "### Pricing\nAction Items: \\[ \\] **Dana:** send the pricing to the team \\[01:00\\] — Medium. \\[ \\] **Dana:** book the review room \\[03:20\\].";
  const result = stripOnly([
    { name: "topics", heading: "## Topics", body: topics },
    { name: "commitments", heading: "## Commitments", body: COMMITMENT_ROWS },
  ]);
  const kept = bodyOf(result, "topics");
  assert.ok(kept.includes("book the review room"));
  assert.ok(!kept.includes("send the pricing"));
  assert.ok(kept.includes("- [ ] **Dana:** book the review room [03:20]"));
  assert.equal(bodyOf(result, "commitments"), COMMITMENT_ROWS);
});

test("strip-only: a list made only of duplicates disappears with its header", () => {
  const topics = [
    "### Pricing",
    "Action items:",
    "- [ ] **Dana:** send the pricing to the team — Friday [01:00]",
    "- [ ] **You:** check with legal [02:10] — Low",
  ].join("\n");
  const result = stripOnly([
    { name: "topics", heading: "## Topics", body: topics },
    { name: "commitments", heading: "## Commitments", body: COMMITMENT_ROWS },
  ]);
  assert.equal(bodyOf(result, "topics"), "### Pricing");
  assert.equal(result.removedActionItems, 2);
});

test("strip-only: the same rule applies to TL;DR and Gaps and never moves anything", () => {
  const list = [
    "Next steps:",
    "- [ ] **Dana:** forward the pricing to the team [01:00]",
    "- [ ] **Anselm:** review the data [05:00]",
  ].join("\n");
  const result = stripOnly([
    { name: "tldr", heading: "## TL;DR", body: list },
    { name: "gaps", heading: "## Gaps & Risks", body: list },
    { name: "commitments", heading: "## Commitments", body: COMMITMENT_ROWS },
  ]);
  for (const name of ["tldr", "gaps"]) {
    assert.ok(bodyOf(result, name).includes("review the data"));
    assert.ok(!bodyOf(result, name).includes("forward the pricing to the team"));
  }
  assert.equal(bodyOf(result, "commitments"), COMMITMENT_ROWS);
});

test("strip-only: with nothing to strip every section comes back untouched", () => {
  const topics = "### Pricing\nAction items:\n- [ ] **Anselm:** review the data [05:00]";
  const sections = [
    { name: "topics", heading: "## Topics", body: topics },
    { name: "commitments", heading: "## Commitments", body: COMMITMENT_ROWS },
  ];
  const result = stripOnly(sections);
  assert.equal(bodyOf(result, "topics"), topics);
  assert.equal(result.removedActionItems, 0);
});

test("without strip-only the same Topics item is still moved into Commitments", () => {
  const topics = "### Pricing\nAction items:\n- [ ] **Anselm:** review the data [05:00]";
  const result = consolidateActionItems([
    { name: "topics", heading: "## Topics", body: topics },
    { name: "commitments", heading: "## Commitments", body: COMMITMENT_ROWS },
  ]);
  assert.ok(bodyOf(result, "commitments").includes("review the data"));
});

test("the legacy path moves an item that shares an owner and a stamp with a commitment instead of deleting it", () => {
  const commitments = "- [ ] **Dana:** send the pricing [01:00]";
  const body = "### Pricing\nAction Items: [ ] **Dana:** send the pricing sheet [01:00]\nAfter.";
  const legacy = stripActionList(body, commitments);
  assert.equal(legacy.removed, 0);
  assert.deepEqual(legacy.moved, ["- [ ] **Dana:** send the pricing sheet [01:00]"]);
  const strip = stripActionList(body, commitments, { keepUnique: true });
  assert.equal(strip.removed, 1);
  assert.deepEqual(strip.moved, []);
});

test("strip-only never leaves an empty Action items header behind", () => {
  const commitments = "- [ ] **Dana:** send the pricing [01:00]";
  const body =
    "### Pricing\nAction Items: [ ] **Dana:** send the pricing [01:00] **Decisions:** none made.";
  const out = stripActionList(body, commitments, { keepUnique: true });
  assert.equal(out.removed, 1);
  assert.doesNotMatch(out.text, /Action Items:\s*(\n|$)/);
  assert.ok(out.text.includes("**Decisions:** none made."));
});

const PASS_ROWS = [
  "- [ ] **You:** discuss the pricing with Dorian [104:29] — High",
  "- [ ] **You:** Conversation with Orrin to clear scope [103:55]",
].join("\n");

test("strip-only: a Gaps Commitments sub-list that restates the pass rows disappears with its header", () => {
  const gaps = [
    "- No owner was named for the rollout [90:00].",
    "- **Commitments:**",
    "    - **You:** You committed to discuss the pricing with Dorian [104:29].",
    "    - **You:** You committed to discuss the pricing with Dorian [104:29].",
    "    - Conversation with Orrin to clear scope [103:55].",
    "    - Conversation with Orrin to clear scope [103:55].",
  ].join("\n");
  const result = stripOnly([
    { name: "gaps", heading: "## Gaps & Risks", body: gaps },
    { name: "commitments", heading: "## Commitments", body: PASS_ROWS },
  ]);
  assert.equal(bodyOf(result, "gaps"), "- No owner was named for the rollout [90:00].");
  assert.equal(bodyOf(result, "commitments"), PASS_ROWS);
});

test("strip-only: a Commitments sub-list keeps the item the pass does not hold and collapses its repeats", () => {
  const gaps = [
    "- **Commitments:**",
    "    - **You:** You committed to discuss the pricing with Dorian [104:29].",
    "    - Renew the Halvard licence before March [110:05].",
    "    - Renew the Halvard licence before March [110:05].",
  ].join("\n");
  const result = stripOnly([
    { name: "gaps", heading: "## Gaps & Risks", body: gaps },
    { name: "commitments", heading: "## Commitments", body: PASS_ROWS },
  ]);
  assert.equal(
    bodyOf(result, "gaps"),
    ["- **Commitments:**", "    - Renew the Halvard licence before March [110:05]."].join("\n")
  );
});

test("strip-only: a bold Commitments made label in TL;DR is treated the same way", () => {
  const tldr = [
    "Short summary.",
    "",
    "**Commitments made:**",
    "- **You:** You committed to discuss the pricing with Dorian [104:29].",
  ].join("\n");
  const result = stripOnly([
    { name: "tldr", heading: "## TL;DR", body: tldr },
    { name: "commitments", heading: "## Commitments", body: PASS_ROWS },
  ]);
  assert.equal(bodyOf(result, "tldr"), "Short summary.");
});

test("legacy mode leaves a Gaps Commitments sub-list alone", () => {
  const gaps = [
    "- **Commitments:**",
    "    - **You:** You committed to discuss the pricing with Dorian [104:29].",
    "    - **You:** You committed to discuss the pricing with Dorian [104:29].",
  ].join("\n");
  const result = consolidateActionItems([
    { name: "gaps", heading: "## Gaps & Risks", body: gaps },
    { name: "commitments", heading: "## Commitments", body: PASS_ROWS },
  ]);
  assert.equal(bodyOf(result, "gaps"), gaps);
});

test("strip-only: a Commitments label in Topics is not treated as an action list", () => {
  const topics = [
    "### Pricing",
    "- **Commitments:**",
    "    - **You:** You committed to discuss the pricing with Dorian [104:29].",
  ].join("\n");
  const result = stripOnly([
    { name: "topics", heading: "## Topics", body: topics },
    { name: "commitments", heading: "## Commitments", body: PASS_ROWS },
  ]);
  assert.equal(bodyOf(result, "topics"), topics);
});

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  stripActionList,
  hasChecklistItem,
  dedupeChecklist,
  dropForbiddenSentences,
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
    "### Next steps\nAction Items: [ ] **Dana:** send the deck [ ] **Alain:** review the data structure Odile sent\nAfter.";
  const result = stripActionList(body, "- [ ] **Dana:** send the deck");
  assert.equal(result.removed, 1);
  assert.deepEqual(result.moved, ["- [ ] **Alain:** review the data structure Odile sent"]);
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
    `- [ ] **Speaker 4:** ${TICKET} — today — High\n- [ ] **Speaker 4:** ${TICKET} — today — High\n- [ ] **Alain:** review the data structure [13:59]`
  );
  assert.equal(removed, 1);
  assert.equal(
    text,
    `- [ ] **Speaker 4:** ${TICKET} — today — High\n- [ ] **Alain:** review the data structure [13:59]`
  );
});

test("dedupe: two distinct commitments sharing one stamp both stay", () => {
  const body =
    "- [ ] **Speaker 4:** draw up and post the seed swap ticket [10:23] — High\n- [ ] **Speaker 4:** present the spring planting plan on Thursday this week [10:23] — Medium";
  assert.deepEqual(dedupeChecklist(body), { text: body, removed: 0 });
});

test("dedupe: the same long text with two different owners both stays", () => {
  const body =
    "- [ ] **Alain:** review the data structure Odile sent over and report back — Thursday\n- [ ] **Lowell:** review the data structure Odile sent over and report back — Thursday";
  assert.deepEqual(dedupeChecklist(body), { text: body, removed: 0 });
});

test("dedupe: same owner and a shared stamp alone do not make two items duplicates", () => {
  const body =
    "- [ ] **Alain:** review the data structure from Odile [13:59]\n- [ ] **Alain:** review the data structure [13:59] by Thursday";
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
  const { text, removed } = dropForbiddenSentences(body);
  assert.equal(removed, 3);
  assert.equal(text, "- Dana committed to the date [12:00].\nThe call went long.");
});

test("forbidden filler: a mid-sentence mention about real content is kept", () => {
  const body = "Dana said there were no questions about pricing from the board.";
  assert.deepEqual(dropForbiddenSentences(body), { text: body, removed: 0 });
});

test("a real observation that starts like the filler, or carries a citation, is kept", () => {
  for (const body of [
    "There were no questions from the board about the budget cut, which is unusual [12:00].",
    "There were no questions from the board about the budget cut, which is unusual.",
    "There were no outcomes from the vendor trial that anyone could point to.",
    "Dana asked for the analysis notes from the Q3 review",
    "The team shared the analysis notes with Sam.",
  ]) {
    assert.deepEqual(dropForbiddenSentences(body), { text: body, removed: 0 }, body);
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
    assert.equal(result.removed, 1);
  }
});

test("a leaked label inside running prose is left rather than deleting the sentence", () => {
  const body = "The DRIVER of the call was Dana.";
  assert.deepEqual(dropForbiddenSentences(body), { text: body, removed: 0 });
});

test("lower-case words that happen to be label names are kept", () => {
  const body = "- The style of the call was relaxed and the purpose was clear.";
  assert.equal(dropForbiddenSentences(body).removed, 0);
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
      body: "### Review\nAction Items: [ ] **Alain:** review the data structure [13:59]",
    },
    { name: "commitments", heading: "## Commitments", body: "- [ ] **Dana:** send the deck" },
  ];
  const result = consolidateActionItems(sections);
  const commitments = result.sections.find((s) => s.name === "commitments").body;
  assert.equal(
    commitments,
    "- [ ] **Dana:** send the deck\n- [ ] **Alain:** review the data structure [13:59]"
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
  assert.deepEqual(dropForbiddenSentences(body), { text: body, removed: 0 });
});

test("dedupe: an identical item that carries indented detail is kept", () => {
  const body = "- [ ] **Dana:** send the retro\n- [ ] **Dana:** send the retro\n  - before Friday";
  assert.deepEqual(dedupeChecklist(body), { text: body, removed: 0 });
});

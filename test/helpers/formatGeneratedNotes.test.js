const test = require("node:test");
const assert = require("node:assert/strict");

const { normaliseGeneratedNotes } = require("../../src/helpers/formatGeneratedNotes");

const NOTE_190_RUN_ON =
  "Action Items: [ ] Speaker 1 to send the seed list to Odile and Wren. [ ] You to book the shed for another work day next week.";

test("explodes a run-on checkbox line into a labelled checklist", () => {
  assert.equal(
    normaliseGeneratedNotes(NOTE_190_RUN_ON),
    "**Action items:**\n- [ ] Speaker 1 to send the seed list to Odile and Wren.\n- [ ] You to book the shed for another work day next week."
  );
});

test("explodes a header line followed by bare checkbox lines", () => {
  assert.equal(
    normaliseGeneratedNotes("Action Items:\n[ ] a\n[ ] b\n\nMy read: fine."),
    "**Action items:**\n- [ ] a\n- [ ] b\n\nMy read: fine."
  );
});

test("accepts Next Steps and a bolded header", () => {
  assert.equal(
    normaliseGeneratedNotes("**Next Steps:** [ ] a [ ] b"),
    "**Action items:**\n- [ ] a\n- [ ] b"
  );
});

test("keeps the surrounding Topics prose in place", () => {
  const input = `Some prose.\n\n${NOTE_190_RUN_ON}\nMy read: it went well.`;
  const output = normaliseGeneratedNotes(input);
  assert.ok(output.startsWith("Some prose.\n\n**Action items:**\n- [ ] Speaker 1"));
  assert.ok(output.endsWith("next week.\n\nMy read: it went well."));
});

test("separates the checklist from prose on both sides so neither merges into it", () => {
  const output = normaliseGeneratedNotes(`Some prose.\n${NOTE_190_RUN_ON}\nMy read: it went well.`);
  assert.equal(
    output,
    "Some prose.\n\n**Action items:**\n- [ ] Speaker 1 to send the seed list to Odile and Wren.\n- [ ] You to book the shed for another work day next week.\n\nMy read: it went well."
  );
  assert.equal(normaliseGeneratedNotes(output), output);
});

test("never emits a heading", () => {
  const output = normaliseGeneratedNotes(`${NOTE_190_RUN_ON}\nAction Items:\n[ ] a\n[ ] b`);
  assert.doesNotMatch(output, /^#/m);
});

test("a single checkbox is not a run and is left alone", () => {
  const input = "Action Items: [ ] only one";
  assert.equal(normaliseGeneratedNotes(input), input);
});

test("clean input is byte-identical", () => {
  const clean = [
    "## Commitments",
    "- [ ] **Dana:** send the deck — Friday — High, she said so",
    "- [ ] **You:** reply to Odile",
    "",
    "**Action items:**",
    "- [ ] a",
    "- [ ] b",
    "",
    "Action Items:",
    "- [ ] already a list",
    "- [ ] second",
    "",
    "> Action Items: [ ] quoted [ ] text",
    "She said Action Items: [ ] x [ ] y mid-sentence.",
  ].join("\n");
  assert.equal(normaliseGeneratedNotes(clean), clean);
});

test("fenced code is left alone", () => {
  const fenced = "```\nAction Items: [ ] a [ ] b\n```";
  assert.equal(normaliseGeneratedNotes(fenced), fenced);
});

test("empty and non-string input pass through", () => {
  assert.equal(normaliseGeneratedNotes(""), "");
  assert.equal(normaliseGeneratedNotes(null), null);
  assert.equal(normaliseGeneratedNotes(undefined), undefined);
});

test("normalising is idempotent", () => {
  const once = normaliseGeneratedNotes(NOTE_190_RUN_ON);
  assert.equal(normaliseGeneratedNotes(once), once);
});

test("the stored hash covers the normalised text, so the note still reads as machine-generated", () => {
  const { PostCallPipelineManager } = require("../../src/helpers/postCallPipelineManager");
  const { digestGeneratedNotes } = require("../../src/helpers/generatedNotesDigest");
  const update = PostCallPipelineManager.prototype._generatedNotesUpdate.call(
    null,
    `## Topics\n${NOTE_190_RUN_ON}`
  );
  assert.match(update.enhanced_content, /\*\*Action items:\*\*\n- \[ \] Speaker 1/);
  assert.equal(update.enhanced_generated_hash, digestGeneratedNotes(update.enhanced_content));
  assert.notEqual(
    update.enhanced_generated_hash,
    digestGeneratedNotes(`## Topics\n${NOTE_190_RUN_ON}`)
  );
});

const { NOTES_PROMPT_ECHO_LINES } = require("../../src/helpers/notesPrompts");

const ECHO_LINE =
  "Use checkboxes. Attribute to the responsible person. Include deadlines if mentioned.";

const NOTE_157_CHUNKED = [
  "## TL;DR",
  "- **Beds:** the group agreed the raised beds need an outside soil test.",
  "",
  "## Action Items",
  ECHO_LINE,
  "- [ ] **Unspecified:** Reach out to Odo about the soil test",
  "- [ ] **Bram:** Define the goals for the new bed rota",
  "- [ ] **Bram:** Draft the bed rota proposal for the plot holders",
  "- [ ] **Speaker 3:** Review the water rights with the allotment board",
  "- [ ] **Speaker 3:** Write down the tool rules for every bed",
  "- [ ] **You:** Schedule the follow-up call with the other group",
  "- [ ] **Unspecified:** Share the seed list with the bed leads",
  "",
  "## Decisions & Open Items",
  "- **Decided:** An outside test of the soil in every bed is necessary",
  "",
  "## Action Items",
  ECHO_LINE,
  "- [ ] **Unspecified:** Reach out to Odo about the test of the soil",
  "- [ ] **Bram:** Define goals for the new bed rota",
  "- [ ] **Bram:** Draft the bed rota proposal for the plot holders and helpers",
  "- [ ] **Speaker 3:** Review the water rights with the allotment board",
  "- [ ] **Speaker 3:** Write down the tool rules for every bed",
  "- [ ] **You:** Schedule the follow-up call with the other group",
  "- [ ] **Unspecified:** Share the list of seeds with the bed leads",
  "",
  "## Key Takeaways",
  "The two recordings were hours apart.",
].join("\n");

const itemCount = (text) => (text.match(/^- \[ \]/gm) || []).length;

test("a chunked note that repeats Action Items keeps one section, drops only exact copies, and no echo line", () => {
  const output = normaliseGeneratedNotes(NOTE_157_CHUNKED);
  assert.equal(output.match(/^## Action Items$/gm).length, 1);
  assert.equal(itemCount(output), 11);
  assert.ok(output.includes("**Bram:** Define goals for the new bed rota"));
  assert.ok(!output.includes(ECHO_LINE));
  assert.ok(output.includes("## Decisions & Open Items"));
  assert.ok(output.includes("## Key Takeaways\nThe two recordings were hours apart."));
  assert.equal(normaliseGeneratedNotes(output), output, "merging must be idempotent");
});

test("an Action Items copy that holds a genuinely new item contributes only that item", () => {
  const input = [
    "## Action Items",
    "- [ ] **Dana:** send the retro deck to the whole group",
    "",
    "## Action Items",
    "- [ ] **Dana:** send the retro deck to the whole group",
    "- [ ] **Sam:** book the room for the offsite",
  ].join("\n");
  assert.equal(
    normaliseGeneratedNotes(input),
    [
      "## Action Items",
      "- [ ] **Dana:** send the retro deck to the whole group",
      "- [ ] **Sam:** book the room for the offsite",
    ].join("\n")
  );
});

test("a heading-level Action Items under Topics merges into the ## section, which wins on fewest #", () => {
  const input = [
    "## Topics Covered",
    "### Migration",
    "It slipped.",
    "### Action Items",
    "- [ ] **Dana:** send the retro",
    "",
    "## Action Items",
    "- [ ] **Dana:** send the retro",
    "- [ ] **You:** reply to Odile",
  ].join("\n");
  const output = normaliseGeneratedNotes(input);
  assert.ok(!output.includes("### Action Items"));
  assert.ok(output.includes("### Migration\nIt slipped."));
  assert.equal(itemCount(output), 2);
});

test("## Commitments is canonical: a Topics ### Action Items copy never wins", () => {
  const input = [
    "## Topics",
    "### Next steps",
    "- [ ] Speaker 4 to draw up and post the seed swap ticket",
    "",
    "## Commitments",
    "- [ ] **Speaker 4:** draw up and post the seed swap ticket [10:23] — High",
    "- [ ] **Anselm:** review the data structure [13:59] — Medium",
  ].join("\n");
  const output = normaliseGeneratedNotes(input);
  assert.equal(
    output,
    [
      "## Commitments",
      "- [ ] **Speaker 4:** draw up and post the seed swap ticket [10:23] — High",
      "- [ ] **Anselm:** review the data structure [13:59] — Medium",
      "- [ ] Speaker 4 to draw up and post the seed swap ticket",
    ].join("\n"),
    "a near copy is not provably a copy, so it is kept, in Commitments"
  );
});

test("the label block the line pass builds merges into Commitments when it holds checkboxes", () => {
  const input = [
    "## Topics",
    "Some prose.",
    "Action Items: [ ] **Dana:** send the retro — Friday [00:42]. [ ] **You:** reply to Odile [01:35].",
    "My read: fine.",
    "",
    "## Commitments",
    "- [ ] **Dana:** send the retro — Friday [00:42]",
    "- [ ] **You:** reply to Odile [01:35]",
  ].join("\n");
  const output = normaliseGeneratedNotes(input);
  assert.ok(!output.includes("**Action items:**"));
  assert.ok(output.includes("Some prose.\n\nMy read: fine."));
  assert.equal(itemCount(output), 2);
});

test("a Commitments section that says None made does not pull Topics' list in", () => {
  const input = [
    "## Topics",
    "Action Items: [ ] **Dana:** send the retro [ ] **You:** reply to Odile",
    "",
    "## Commitments",
    "None made.",
  ].join("\n");
  const output = normaliseGeneratedNotes(input);
  assert.ok(output.includes("**Action items:**"));
  assert.ok(output.includes("## Commitments\nNone made."));
});

test("other repeated ## headings keep the lines the second copy added", () => {
  const input = [
    "## Key Takeaways",
    "The call was productive.",
    "",
    "## Key Takeaways",
    "The call was productive.",
    "Nobody owns the audit.",
    "",
    "## Next",
    "Tail.",
  ].join("\n");
  assert.equal(
    normaliseGeneratedNotes(input),
    [
      "## Key Takeaways",
      "The call was productive.",
      "The call was productive.",
      "Nobody owns the audit.",
      "",
      "## Next",
      "Tail.",
    ].join("\n")
  );
});

test("repeated ### headings are left alone", () => {
  const input = "## A\n### Notes\none\n### Notes\ntwo";
  assert.equal(normaliseGeneratedNotes(input), input);
});

test("an empty heading is dropped, whatever follows it", () => {
  assert.equal(
    normaliseGeneratedNotes("## Summary\nBody.\n\n## Key Takeaways\n\n## Next\nTail."),
    "## Summary\nBody.\n\n## Next\nTail."
  );
  assert.equal(
    normaliseGeneratedNotes("## Summary\nBody.\n\n## Key Takeaways\n"),
    "## Summary\nBody."
  );
  assert.equal(
    normaliseGeneratedNotes("## Topics\n### Empty\n\n## Next\nTail."),
    "## Next\nTail.",
    "a heading whose only content was an empty subheading is empty too"
  );
});

test("a heading that holds only subsections is not empty", () => {
  const input = "## Topics\n### One\ntext";
  assert.equal(normaliseGeneratedNotes(input), input);
});

test("only a line equal to a skeleton line is dropped, not one that resembles it", () => {
  const resembles = "Use checkboxes for the signup form, and attribute to the responsible person.";
  const input = `## Notes\n${resembles}\n${ECHO_LINE}\nDone.`;
  assert.equal(normaliseGeneratedNotes(input), `## Notes\n${resembles}\nDone.`);
  assert.ok(NOTES_PROMPT_ECHO_LINES.has(ECHO_LINE));
});

test("headings and echo lines inside a fence are left alone", () => {
  const fenced = `\`\`\`\n## A\n\n## A\n${ECHO_LINE}\n\`\`\``;
  assert.equal(normaliseGeneratedNotes(fenced), fenced);
});

test("the stored hash covers the merged chunked note", () => {
  const { PostCallPipelineManager } = require("../../src/helpers/postCallPipelineManager");
  const { digestGeneratedNotes } = require("../../src/helpers/generatedNotesDigest");
  const update = PostCallPipelineManager.prototype._generatedNotesUpdate.call(
    null,
    NOTE_157_CHUNKED
  );
  assert.equal(update.enhanced_content.match(/^## Action Items$/gm).length, 1);
  assert.equal(update.enhanced_generated_hash, digestGeneratedNotes(update.enhanced_content));
});

test("only a level-2 Commitments section is canonical for the action family", () => {
  const input = [
    "## Topics",
    "### Commitments",
    "- [ ] **Dana:** send the retro",
    "",
    "## Action Items",
    "- [ ] **Sam:** book the room",
  ].join("\n");
  assert.equal(normaliseGeneratedNotes(input), input);
});

test("moving an action item leaves the prose and intro lines of its section where they were", () => {
  const input = [
    "## Topics",
    "### Next steps",
    "Dana and Sam agreed the migration resumes Monday; budget is open.",
    "- [ ] **Dana:** send the retro",
    "  - before Friday",
    "",
    "## Commitments",
    "- [ ] **Sam:** book the room",
  ].join("\n");
  assert.equal(
    normaliseGeneratedNotes(input),
    [
      "## Topics",
      "### Next steps",
      "Dana and Sam agreed the migration resumes Monday; budget is open.",
      "",
      "## Commitments",
      "- [ ] **Sam:** book the room",
      "- [ ] **Dana:** send the retro",
      "  - before Friday",
    ].join("\n")
  );
});

test("items that differ by a name or an owner are not merged away", () => {
  for (const [moving, present] of [
    ["- [ ] email Odo the contract", "- [ ] email Oda the contract"],
    ["- [ ] Dana to send the retro deck", "- [ ] **Sam:** send the retro deck"],
    ["- [ ] **Dana:** send the retro deck", "- [ ] **Dana:** send the budget deck"],
  ]) {
    const input = `## Topics\n### Next steps\n${moving}\n\n## Commitments\n${present}`;
    const output = normaliseGeneratedNotes(input);
    assert.ok(output.includes(moving), moving);
    assert.ok(output.includes(present), present);
  }
});

test("an exact copy of a Commitments item is the only kind that is dropped", () => {
  const input =
    "## Topics\n### Next steps\n- [ ] **Dana:** Send the retro deck.\n\n## Commitments\n- [ ] **Dana:** send the retro deck";
  assert.equal(
    normaliseGeneratedNotes(input),
    "## Commitments\n- [ ] **Dana:** send the retro deck"
  );
});

test("a level-1 Next Steps heading before Commitments does not throw", () => {
  const input =
    "# Next Steps\n- [ ] **Dana:** send the retro\n\n## Commitments\n- [ ] **Sam:** book the room";
  assert.equal(
    normaliseGeneratedNotes(input),
    "# Next Steps\n\n## Commitments\n- [ ] **Sam:** book the room\n- [ ] **Dana:** send the retro"
  );
});

test("a failure in the tidy pass returns the line-normalised text, never nothing", () => {
  const original = NOTES_PROMPT_ECHO_LINES.has;
  NOTES_PROMPT_ECHO_LINES.has = () => {
    throw new Error("boom");
  };
  try {
    assert.equal(
      normaliseGeneratedNotes("## A\nbody\n\nAction Items: [ ] a [ ] b"),
      "## A\nbody\n\n**Action items:**\n- [ ] a\n- [ ] b"
    );
  } finally {
    NOTES_PROMPT_ECHO_LINES.has = original;
  }
});

test("a repeated ## section moves its body verbatim, blank lines and label lines included", () => {
  const input = ["## Notes", "A", "", "## Notes", "B", "", "C", "", "## Next", "Tail."].join("\n");
  assert.equal(
    normaliseGeneratedNotes(input),
    ["## Notes", "A", "B", "", "C", "", "## Next", "Tail."].join("\n")
  );
  const labelled = [
    "## Topic",
    "**Decisions made:** None",
    "**Open questions:** x",
    "",
    "## Topic",
    "**Decisions made:** None",
    "**Open questions:** y",
  ].join("\n");
  assert.equal(
    normaliseGeneratedNotes(labelled),
    [
      "## Topic",
      "**Decisions made:** None",
      "**Open questions:** x",
      "**Decisions made:** None",
      "**Open questions:** y",
    ].join("\n")
  );
});

test("a repeated ## section drops only list items that are exactly equal", () => {
  const input = "## A\n- x\n- close one\n\n## A\n- x\n- close one!\n- y";
  assert.equal(normaliseGeneratedNotes(input), "## A\n- x\n- close one\n- close one!\n- y");
});

test("a heading that carries content is kept even with nothing under it", () => {
  const input = "## Summary\nBody.\n\n### Decision: go with vendor A\n\n## Next\nTail.";
  assert.equal(normaliseGeneratedNotes(input), input);
});

test("the label block is recognised whatever its case", () => {
  const input =
    "## Topics\nProse.\n**ACTION ITEMS:**\n- [ ] **Dana:** send the retro\n\n## Commitments\n- [ ] **Sam:** book the room";
  const output = normaliseGeneratedNotes(input);
  assert.ok(!/ACTION ITEMS/i.test(output));
  assert.ok(output.includes("- [ ] **Dana:** send the retro"));
});

test("a run-on list keeps prose that trails its last item", () => {
  assert.equal(
    normaliseGeneratedNotes("Action Items: [ ] a [ ] b **My read:** it slipped."),
    "**Action items:**\n- [ ] a\n- [ ] b\n\n**My read:** it slipped."
  );
});

test("an item that matches in text but carries different detail is moved, not dropped", () => {
  const input = [
    "## Topics",
    "### Next steps",
    "- [ ] **Dana:** send the retro",
    "  - before Friday",
    "",
    "## Commitments",
    "- [ ] **Dana:** send the retro",
  ].join("\n");
  assert.equal(
    normaliseGeneratedNotes(input),
    [
      "## Commitments",
      "- [ ] **Dana:** send the retro",
      "- [ ] **Dana:** send the retro",
      "  - before Friday",
    ].join("\n")
  );
});

test("a run-on Action Items label under Commitments keeps every item", () => {
  const input =
    "## Commitments\nAction Items: [ ] **Dana:** send the deck [ ] **Sam:** book the room";
  const output = normaliseGeneratedNotes(input);
  assert.match(output, /send the deck/);
  assert.match(output, /book the room/);
  assert.equal(itemCount(output), 2);
  assert.equal(normaliseGeneratedNotes(output), output);
});

test("a run-on Action Items label under Action Items keeps every item", () => {
  const input =
    "## Action Items\nAction Items: [ ] **Dana:** send the deck [ ] **Sam:** book the room";
  const output = normaliseGeneratedNotes(input);
  assert.match(output, /send the deck/);
  assert.match(output, /book the room/);
  assert.equal(itemCount(output), 2);
  assert.equal(normaliseGeneratedNotes(output), output);
});

test("a label block nested in the canonical section keeps its items", () => {
  const input = "## Commitments\n- [ ] one\n\n**Action items:**\n- [ ] two\n- [ ] three";
  const output = normaliseGeneratedNotes(input);
  assert.equal(itemCount(output), 3);
  assert.equal(normaliseGeneratedNotes(output), output);
});

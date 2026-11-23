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

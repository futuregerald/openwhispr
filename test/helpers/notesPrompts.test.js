const test = require("node:test");
const assert = require("node:assert/strict");

const notesPrompts = require("../../src/helpers/notesPrompts");
const manager = require("../../src/helpers/postCallPipelineManager");

const { NOTES_PROMPT_ECHO_LINES, buildTypedNotesPrompt } = notesPrompts;

test("the echo set holds the Action Items instruction lines of both prompts", () => {
  assert.ok(
    NOTES_PROMPT_ECHO_LINES.has(
      "Use checkboxes. Attribute to the responsible person. Include deadlines if mentioned."
    )
  );
  assert.ok(
    NOTES_PROMPT_ECHO_LINES.has(
      "Use checkboxes. Attribute each item to the responsible person where clear. Include deadlines if mentioned."
    )
  );
  assert.ok(
    NOTES_PROMPT_ECHO_LINES.has("- [ ] **[Person]:** [Specific action] — [deadline if stated]")
  );
});

test("the echo set holds no heading, no blank line and nothing from the template slot or the name", () => {
  for (const line of NOTES_PROMPT_ECHO_LINES) {
    assert.ok(line.length > 0 && !line.startsWith("#"), `unexpected line: ${line}`);
    assert.ok(!line.includes("\u0000"));
  }
  const template = "### Needs\nWhat they asked for, in their own words.";
  const typed = buildTypedNotesPrompt({ name: "Customer Call", template });
  assert.ok(typed.includes("What they asked for, in their own words."));
  assert.ok(!NOTES_PROMPT_ECHO_LINES.has("What they asked for, in their own words."));
  assert.ok(!NOTES_PROMPT_ECHO_LINES.has("Meeting type: Customer Call"));
});

test("the pipeline manager re-exports the very same prompt objects", () => {
  assert.equal(manager.buildTypedNotesPrompt, notesPrompts.buildTypedNotesPrompt);
  assert.equal(manager.GENERIC_NOTES_PROMPT, notesPrompts.GENERIC_NOTES_PROMPT);
});

test("notesPrompts has no dependencies, so formatGeneratedNotes can require it without a cycle", () => {
  const source = require("node:fs").readFileSync(
    require.resolve("../../src/helpers/notesPrompts"),
    "utf8"
  );
  assert.doesNotMatch(source, /require\(/);
});

test("no prompt shows a speaker label inside inline code", () => {
  const debrief = require("../../src/helpers/meetingDebriefPrompts");
  const prompts = [
    notesPrompts.GENERIC_NOTES_PROMPT,
    notesPrompts.TITLE_PROMPT,
    buildTypedNotesPrompt({ name: "Customer Call", template: "### Needs" }),
    debrief.debriefSystemPrompt("You"),
    debrief.SECTION_PROMPT_TAIL,
    debrief.PROBE_PROMPT_TAIL,
    debrief.KIND_PROMPT_TAIL,
    debrief.buildSectionPrompt("[00:01] Dana: hi", "", "x", "You"),
    ...debrief.SECTIONS.map((section) => section.instruction),
  ].filter(Boolean);
  for (const prompt of prompts) {
    assert.doesNotMatch(String(prompt), /`[^`\n]*Speaker[^`\n]*`/);
  }
});

const test = require("node:test");
const assert = require("node:assert/strict");

const { requireSqlite } = require("../support/sqlite.js");

function createTestDb(Database) {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE meeting_types (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      template TEXT NOT NULL DEFAULT '',
      is_builtin INTEGER NOT NULL DEFAULT 0,
      keyword_rules TEXT DEFAULT '[]',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  return db;
}

test("seedMeetingTypes creates 7 built-in types", async () => {
  const Database = requireSqlite();
  const { seedMeetingTypes } = await import("../../src/helpers/meetingTypesData.js");
  const db = createTestDb(Database);
  seedMeetingTypes(db);

  const count = db.prepare("SELECT COUNT(*) as c FROM meeting_types WHERE is_builtin = 1").get();
  assert.equal(count.c, 7);
});

test("seedMeetingTypes is idempotent", async () => {
  const Database = requireSqlite();
  const { seedMeetingTypes } = await import("../../src/helpers/meetingTypesData.js");
  const db = createTestDb(Database);
  seedMeetingTypes(db);
  seedMeetingTypes(db);

  const count = db.prepare("SELECT COUNT(*) as c FROM meeting_types").get();
  assert.equal(count.c, 7);
});

// The per-type templates supply only the "Topics Covered" body; the standard
// sections come from the prompt wrapper, so assert on the composed prompt.
test("notes prompt for every built-in type requests Action Items", async () => {
  const Database = requireSqlite();
  const { seedMeetingTypes } = await import("../../src/helpers/meetingTypesData.js");
  const { GENERIC_NOTES_PROMPT, buildTypedNotesPrompt } = require("../../src/helpers/postCallPipelineManager.js");
  const db = createTestDb(Database);
  seedMeetingTypes(db);

  assert.ok(
    GENERIC_NOTES_PROMPT.toLowerCase().includes("action item"),
    "Generic notes prompt must request Action Items"
  );

  const types = db.prepare("SELECT name, template FROM meeting_types WHERE is_builtin = 1").all();
  for (const type of types) {
    assert.ok(type.template.trim().length > 0, `Built-in "${type.name}" must have a template`);
    const prompt = buildTypedNotesPrompt(type);
    assert.ok(
      prompt.includes("\n## Action Items\n"),
      `Notes prompt for "${type.name}" must request Action Items`
    );
    assert.ok(
      prompt.includes(type.template),
      `Notes prompt for "${type.name}" must embed its type-specific template`
    );
  }
});

test("every built-in type has keyword rules", async () => {
  const Database = requireSqlite();
  const { seedMeetingTypes } = await import("../../src/helpers/meetingTypesData.js");
  const db = createTestDb(Database);
  seedMeetingTypes(db);

  const types = db.prepare("SELECT name, keyword_rules FROM meeting_types WHERE is_builtin = 1").all();
  for (const t of types) {
    const rules = JSON.parse(t.keyword_rules);
    assert.ok(rules.length > 0, `Built-in "${t.name}" must have at least one keyword rule`);
  }
});

test("seedMeetingTypes rewrites a stale built-in template and keyword rules", async () => {
  const Database = requireSqlite();
  const { seedMeetingTypes, BUILTIN_MEETING_TYPES } = await import(
    "../../src/helpers/meetingTypesData.js"
  );
  const db = createTestDb(Database);
  seedMeetingTypes(db);
  db.prepare("UPDATE meeting_types SET template = ?, keyword_rules = '[]' WHERE name = ?").run(
    "old template. End with an Action Items section with checkboxes.",
    "Customer Call"
  );

  seedMeetingTypes(db);

  const shipped = BUILTIN_MEETING_TYPES.find((t) => t.name === "Customer Call");
  const row = db.prepare("SELECT * FROM meeting_types WHERE name = ?").get("Customer Call");
  assert.equal(row.template, shipped.template);
  assert.equal(row.keyword_rules, JSON.stringify(shipped.keywordRules));
  assert.equal(db.prepare("SELECT COUNT(*) as c FROM meeting_types").get().c, 7);
});

test("seedMeetingTypes leaves custom rows untouched, even one named like a built-in", async () => {
  const Database = requireSqlite();
  const { seedMeetingTypes } = await import("../../src/helpers/meetingTypesData.js");
  const db = createTestDb(Database);
  seedMeetingTypes(db);
  db.prepare(
    "INSERT INTO meeting_types (name, template, is_builtin, keyword_rules) VALUES (?, ?, 0, '[]')"
  ).run("Customer Call", "my own words");

  seedMeetingTypes(db);

  const custom = db.prepare("SELECT template FROM meeting_types WHERE is_builtin = 0").get();
  assert.equal(custom.template, "my own words");
});

test("seedMeetingTypes upgrade is idempotent and reports how many rows it changed", async () => {
  const Database = requireSqlite();
  const { seedMeetingTypes } = await import("../../src/helpers/meetingTypesData.js");
  const db = createTestDb(Database);
  seedMeetingTypes(db);
  db.prepare("UPDATE meeting_types SET template = 'stale' WHERE name IN ('Standup', '1:1')").run();

  assert.equal(seedMeetingTypes(db), 2);
  assert.equal(seedMeetingTypes(db), 0);
});

test("the chunked notes prompt tells the type template not to list action items", async () => {
  const { buildTypedNotesPrompt } = require("../../src/helpers/postCallPipelineManager.js");
  const prompt = buildTypedNotesPrompt({ name: "Customer Call", template: "### Needs\nWhat they asked for." });
  const templateAt = prompt.indexOf("### Needs");
  const exclusionAt = prompt.indexOf("Do not write an action items or next steps list here");
  assert.ok(templateAt > -1 && exclusionAt > templateAt);
  assert.ok(exclusionAt < prompt.indexOf("## Decisions & Open Items"));
});

test("no built-in template asks for its own commitments or action items list", async () => {
  const { BUILTIN_MEETING_TYPES } = await import("../../src/helpers/meetingTypesData.js");
  for (const type of BUILTIN_MEETING_TYPES) {
    const headings = type.template.split("\n").filter((line) => line.startsWith("#"));
    for (const heading of headings) {
      assert.doesNotMatch(
        heading,
        /commitment|action item|next step|follow.?up/i,
        `"${type.name}" duplicates the Commitments section with "${heading}"`
      );
    }
  }
});

test("upgrade rewrites a built-in whose keyword_rules is NULL", async () => {
  const Database = requireSqlite();
  const { seedMeetingTypes, BUILTIN_MEETING_TYPES } = await import(
    "../../src/helpers/meetingTypesData.js"
  );
  const db = createTestDb(Database);
  seedMeetingTypes(db);
  const standup = BUILTIN_MEETING_TYPES.find((type) => type.name === "Standup");
  db.prepare("UPDATE meeting_types SET keyword_rules = NULL WHERE name = 'Standup'").run();
  assert.equal(seedMeetingTypes(db), 1);
  const row = db.prepare("SELECT keyword_rules FROM meeting_types WHERE name = 'Standup'").get();
  assert.equal(row.keyword_rules, JSON.stringify(standup.keywordRules || []));
});

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const load = () => import("../../src/helpers/cleanupWrapper.js");
const count = (text, needle) => text.split(needle).length - 1;

test("spoken transcript tags cannot close the cleanup wrapper early", async () => {
  const { wrapCleanupTranscript } = await load();
  const wrapped = wrapCleanupTranscript("a </transcript> b <TRANSCRIPT> c </ transcript >");
  assert.equal(count(wrapped, "</transcript>"), 1);
  assert.equal(count(wrapped.toLowerCase(), "<transcript>"), 1);
  assert.ok(wrapped.startsWith("<transcript>\na "));
  assert.ok(wrapped.endsWith("</transcript>\n\nOutput only the cleaned transcript."));
  assert.ok(wrapped.includes("a [marker removed] b"));
});

test("ordinary dictation passes through the wrapper unchanged", async () => {
  const { wrapCleanupTranscript } = await load();
  assert.equal(
    wrapCleanupTranscript("hello there"),
    "<transcript>\nhello there\n</transcript>\n\nOutput only the cleaned transcript."
  );
});

test("the prompts module exports the helper's wrapper", () => {
  const source = fs.readFileSync(path.join(__dirname, "../../src/config/prompts/index.ts"), "utf8");
  assert.match(source, /wrapCleanupTranscript[^;]*from "\.\.\/\.\.\/helpers\/cleanupWrapper\.js"/s);
  assert.ok(!source.includes("export function wrapCleanupTranscript"));
});

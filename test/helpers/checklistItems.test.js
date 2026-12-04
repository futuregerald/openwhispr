const test = require("node:test");
const assert = require("node:assert/strict");

const {
  parseChecklistItem,
  isDuplicateItem,
  isExactDuplicate,
  jaccard,
} = require("../../src/helpers/checklistItems");

test("parses a dash item with a bold owner and citations", () => {
  const item = parseChecklistItem(
    "- [ ] **Speaker 4:** draw up and post the seed swap ticket [10:23] [10:30]"
  );
  assert.equal(item.owner, "speaker 4");
  assert.deepEqual([...item.stamps].sort(), ["10:23", "10:30"]);
  assert.ok(item.tokens.has("ticket"));
  assert.ok(!item.tokens.has("10"), "citations are not part of the action text");
  assert.ok(!item.tokens.has("speaker"), "the owner is not part of the action text");
});

test("parses the bare and the editor-escaped forms, and rejects non-items", () => {
  assert.ok(parseChecklistItem("[ ] a thing"));
  assert.ok(parseChecklistItem("\\[ \\] a thing \\[10:23\\]").stamps.has("10:23"));
  assert.equal(parseChecklistItem("- plain bullet"), null);
  assert.equal(parseChecklistItem("- [x] done thing"), null);
  assert.equal(parseChecklistItem("None made."), null);
});

test("an owner is only read from a bold prefix", () => {
  assert.equal(parseChecklistItem("- [ ] Speaker 2 to review the data").owner, null);
  assert.equal(parseChecklistItem("- [ ] **Alain**: review it").owner, "alain");
});

test("jaccard is over token sets", () => {
  assert.equal(jaccard(new Set(["a", "b"]), new Set(["a", "b"])), 1);
  assert.equal(jaccard(new Set(["a", "b"]), new Set(["c", "d"])), 0);
  assert.equal(jaccard(new Set(), new Set()), 0);
});

test("two stated, different owners are never duplicates, whatever the text", () => {
  const text = "review the data structure Odile sent over and report back to the whole team";
  const a = parseChecklistItem(`- [ ] **Alain:** ${text}`);
  const b = parseChecklistItem(`- [ ] **Tess:** ${text}`);
  assert.equal(isDuplicateItem(a, b), false);
});

test("identical text is a duplicate even when only one side names an owner", () => {
  const a = parseChecklistItem("- [ ] **Speaker 4:** draw up and post the seed swap ticket");
  const b = parseChecklistItem("- [ ] draw up and post the seed swap ticket");
  assert.equal(isDuplicateItem(a, b), true);
});

test("a shared owner and citation do not lower the bar", () => {
  const a = parseChecklistItem("- [ ] **Alain:** review the data structure from Odile [13:59]");
  const b = parseChecklistItem("- [ ] **Alain:** review the data structure [13:59] by Thursday");
  assert.equal(isDuplicateItem(a, b), false);
});

test("differing capitalised words, numbers and date words block a duplicate", () => {
  const base = "send the signed contract over to the legal team so they can file it";
  const pairs = [
    [`${base} Acme`, `${base} Globex`],
    [`${base} on Monday`, `${base} on Friday`],
    [`${base} 2024`, `${base} 2025`],
    [`${base} by Q3`, `${base} by Q4`],
  ];
  for (const [x, y] of pairs) {
    assert.equal(
      isDuplicateItem(parseChecklistItem(`- [ ] ${x}`), parseChecklistItem(`- [ ] ${y}`)),
      false,
      `${x} / ${y}`
    );
  }
});

test("exact duplicates ignore case, punctuation and citations only", () => {
  const a = parseChecklistItem("- [ ] **Dana:** Send the retro deck. [12:00]");
  const b = parseChecklistItem("- [ ] send the retro deck");
  assert.equal(isExactDuplicate(a, b), true);
  const c = parseChecklistItem("- [ ] **Sam:** send the retro deck");
  assert.equal(isExactDuplicate(a, c), false);
  assert.equal(isExactDuplicate(parseChecklistItem("- [ ] Dana to send the retro deck"), c), false);
});

test("a marked word on only one side blocks a duplicate in either order", () => {
  const base = "send the signed contract over to the legal team so they can file it";
  const plain = parseChecklistItem(`- [ ] ${base}`);
  const named = parseChecklistItem(`- [ ] ${base} Acme`);
  assert.equal(isDuplicateItem(plain, named), false);
  assert.equal(isDuplicateItem(named, plain), false);
  const unmarked = parseChecklistItem(`- [ ] ${base} soon`);
  assert.equal(isDuplicateItem(plain, unmarked), true);
});

test("a citation with four-digit minutes is read", () => {
  const item = parseChecklistItem("- [ ] **You:** send the doc [1012:34]");
  assert.deepEqual([...item.stamps], ["1012:34"]);
});

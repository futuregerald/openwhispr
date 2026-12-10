const test = require("node:test");
const assert = require("node:assert/strict");

const {
  parseChecklistItem,
  isDuplicateItem,
  isExactDuplicate,
  isCrossSectionDuplicate,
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
  assert.equal(parseChecklistItem("- [ ] **Anselm**: review it").owner, "anselm");
});

test("jaccard is over token sets", () => {
  assert.equal(jaccard(new Set(["a", "b"]), new Set(["a", "b"])), 1);
  assert.equal(jaccard(new Set(["a", "b"]), new Set(["c", "d"])), 0);
  assert.equal(jaccard(new Set(), new Set()), 0);
});

test("two stated, different owners are never duplicates, whatever the text", () => {
  const text = "review the data structure Odile sent over and report back to the whole team";
  const a = parseChecklistItem(`- [ ] **Anselm:** ${text}`);
  const b = parseChecklistItem(`- [ ] **Tess:** ${text}`);
  assert.equal(isDuplicateItem(a, b), false);
});

test("identical text is a duplicate even when only one side names an owner", () => {
  const a = parseChecklistItem("- [ ] **Speaker 4:** draw up and post the seed swap ticket");
  const b = parseChecklistItem("- [ ] draw up and post the seed swap ticket");
  assert.equal(isDuplicateItem(a, b), true);
});

test("a shared owner and citation do not lower the bar", () => {
  const a = parseChecklistItem("- [ ] **Anselm:** review the data structure from Odile [13:59]");
  const b = parseChecklistItem("- [ ] **Anselm:** review the data structure [13:59] by Thursday");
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

const item = (line) => parseChecklistItem(line);

test("cross-section matching ignores the deadline and the confidence the item carries", () => {
  const a = item("- [ ] **Speaker 4:** set up the product ticket — next week — High [10:23]");
  const b = item("- [ ] **Speaker 4:** set up the product ticket [10:40] — Low (a guess)");
  assert.equal(isDuplicateItem(a, b), false, "the ordinary matcher is thrown by the extra words");
  assert.equal(isCrossSectionDuplicate(a, b), true);
});

test("cross-section matching treats the same owner at the same stamp as one commitment", () => {
  const a = item("- [ ] **Dana:** send the pricing deck [12:04] — High");
  const b = item("- [ ] **Dana:** forward the pricing deck over to them [12:04]");
  assert.equal(isCrossSectionDuplicate(a, b), true);
});

test("cross-section matching keeps apart different owners, different actions and different names", () => {
  const owner = item("- [ ] **Dana:** send the pricing deck [12:04]");
  assert.equal(
    isCrossSectionDuplicate(owner, item("- [ ] **Anselm:** send the pricing deck [12:04]")),
    false
  );
  assert.equal(
    isCrossSectionDuplicate(owner, item("- [ ] **Dana:** book the review room [13:10]")),
    false
  );
  assert.equal(
    isCrossSectionDuplicate(
      item("- [ ] **Dana:** send the invoice to Acme [12:04]"),
      item("- [ ] **Dana:** send the invoice to Beta [14:20]")
    ),
    false
  );
});

test("cross-section matching needs a shared stamp from two owners that are both known", () => {
  const a = item("- [ ] send the pricing deck [12:04]");
  const b = item("- [ ] **Dana:** forward the pricing deck over to them [12:04]");
  assert.equal(isCrossSectionDuplicate(a, b), false);
});

test("same owner and same stamp are duplicates only when the action words overlap", () => {
  const pass = parseChecklistItem("- [ ] **Dana:** send the pricing to the team [01:00] — High");
  const other = parseChecklistItem("- [ ] **Dana:** book the review room for Tuesday [01:00]");
  const same = parseChecklistItem("- [ ] **Dana:** send the pricing sheet [01:00]");
  const looser = parseChecklistItem("- [ ] **Dana:** the pricing team question [01:00]");
  assert.equal(isCrossSectionDuplicate(pass, other), false);
  assert.equal(isCrossSectionDuplicate(pass, same), true);
  assert.equal(isCrossSectionDuplicate(pass, looser), true);
});

test("a shared stopword alone does not make a same-owner same-stamp pair duplicates", () => {
  const a = parseChecklistItem("- [ ] **Dana:** send it to the team [01:00]");
  const b = parseChecklistItem("- [ ] **Dana:** book a room for the review [01:00]");
  assert.equal(isCrossSectionDuplicate(a, b), false);
});

test("a stopword-only overlap is not a duplicate", () => {
  const a = parseChecklistItem("- [ ] **Dana:** to the pricing [01:00]");
  const b = parseChecklistItem("- [ ] **Dana:** to the budget [01:00]");
  assert.equal(isCrossSectionDuplicate(a, b), false);
});

test("pronoun and preposition overlap alone is not a duplicate", () => {
  assert.equal(
    isCrossSectionDuplicate(
      item("- [ ] **Dana:** send it to them [01:00]"),
      item("- [ ] **Dana:** walk them through it [01:00]")
    ),
    false
  );
});

test("one shared content word with a low content Jaccard is not a duplicate", () => {
  assert.equal(
    isCrossSectionDuplicate(
      item("- [ ] **Dana:** send the contract [05:00]"),
      item("- [ ] **Dana:** ask legal to review the contract [05:00]")
    ),
    false
  );
});

test("two shared content words at the same stamp are a duplicate", () => {
  assert.equal(
    isCrossSectionDuplicate(
      item("- [ ] **Dana:** send the pricing sheet to the team [01:00]"),
      item("- [ ] **Dana:** the pricing team question [01:00]")
    ),
    true
  );
});

test("a content Jaccard of 0.5 is a duplicate even with one shared word", () => {
  assert.equal(
    isCrossSectionDuplicate(
      item("- [ ] **Dana:** pricing review [01:00]"),
      item("- [ ] **Dana:** pricing [01:00]")
    ),
    true
  );
});

test("the restated sub-list shape still dedupes", () => {
  assert.equal(
    isCrossSectionDuplicate(
      item("- [ ] **You:** You committed to discuss the pricing with Dorian [104:29]"),
      item("- [ ] **You:** discuss the pricing with Dorian [104:29]")
    ),
    true
  );
});

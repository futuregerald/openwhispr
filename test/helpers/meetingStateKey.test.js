const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../src/helpers/meetingStateKey.js");

const meeting = (id, extra = {}) => ({
  id,
  note_type: "meeting",
  call_split_dismissed: 0,
  enhanced_content: null,
  transcript: JSON.stringify([{ speaker: "speaker_0", text: "hello", timestamp: 1 }]),
  ...extra,
});

test("the key changes when the speaker ids behind a boundary are merged", async () => {
  const { meetingStateKeyOf } = await load();
  const before = meeting(7, {
    transcript: JSON.stringify([
      { speaker: "speaker_0", text: "bye", timestamp: 1 },
      { speaker: "speaker_1", text: "hi", timestamp: 900 },
    ]),
  });
  const merged = meeting(7, {
    transcript: JSON.stringify([
      { speaker: "speaker_0", text: "bye", timestamp: 1 },
      { speaker: "speaker_0", text: "hi", timestamp: 900 },
    ]),
  });

  assert.notEqual(meetingStateKeyOf([before]), meetingStateKeyOf([merged]));
});

test("the key is stable while nothing the list state depends on changes", async () => {
  const { meetingStateKeyOf } = await load();

  assert.equal(
    meetingStateKeyOf([meeting(1), meeting(2)]),
    meetingStateKeyOf([meeting(1), meeting(2)])
  );
});

test("the key still moves with the dismissal flag and the presence of notes", async () => {
  const { meetingStateKeyOf } = await load();
  const base = meetingStateKeyOf([meeting(1)]);

  assert.notEqual(base, meetingStateKeyOf([meeting(1, { call_split_dismissed: 1 })]));
  assert.notEqual(base, meetingStateKeyOf([meeting(1, { enhanced_content: "## Notes" })]));
});

test("only meetings are keyed, and their ids come back out of the key", async () => {
  const { meetingStateKeyOf, meetingIdsOfKey } = await load();
  const key = meetingStateKeyOf([meeting(4), { id: 5, note_type: "personal" }, meeting(6)]);

  assert.deepEqual(meetingIdsOfKey(key), [4, 6]);
  assert.deepEqual(meetingIdsOfKey(""), []);
});

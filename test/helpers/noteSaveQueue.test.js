const test = require("node:test");
const assert = require("node:assert/strict");

const { createNoteSaveQueue } = require("../../src/helpers/noteSaveQueue");

function harness() {
  const writes = [];
  let nextId = 1;
  const pending = new Map();
  const timers = {
    setTimeout(fn) {
      const id = nextId++;
      pending.set(id, fn);
      return id;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
  };
  const queue = createNoteSaveQueue({
    write: (noteId, fields) => {
      writes.push([noteId, fields]);
      return Promise.resolve();
    },
    delayMs: 1000,
    timers,
  });
  const fire = () => {
    for (const [id, fn] of [...pending]) {
      pending.delete(id);
      fn();
    }
  };
  return { queue, writes, fire, pending };
}

test("a scheduled save is written to its own note after the delay", () => {
  const { queue, writes, fire } = harness();
  queue.schedule(1, { title: "t" });
  assert.deepEqual(writes, []);
  fire();
  assert.deepEqual(writes, [[1, { title: "t" }]]);
  assert.equal(queue.hasPending(1), false);
});

test("fields for the same note merge and the latest value wins", () => {
  const { queue, writes, fire } = harness();
  queue.schedule(1, { title: "a" });
  queue.schedule(1, { enhanced_content: "n" });
  queue.schedule(1, { title: "b" });
  fire();
  assert.deepEqual(writes, [[1, { title: "b", enhanced_content: "n" }]]);
});

test("scheduling for B while A is pending writes A's own fields to A first", () => {
  const { queue, writes, fire } = harness();
  queue.schedule(1, { enhanced_content: "A notes" });
  queue.schedule(2, { enhanced_content: "B notes" });
  assert.deepEqual(writes, [[1, { enhanced_content: "A notes" }]]);
  fire();
  assert.deepEqual(writes, [
    [1, { enhanced_content: "A notes" }],
    [2, { enhanced_content: "B notes" }],
  ]);
});

test("flush writes the captured note id immediately and clears the timer", () => {
  const { queue, writes, pending } = harness();
  queue.schedule(1, { content: "x" });
  queue.flush();
  assert.deepEqual(writes, [[1, { content: "x" }]]);
  assert.equal(pending.size, 0);
  queue.flush();
  assert.equal(writes.length, 1);
});

test("cancel for a note drops only that note's pending save", () => {
  const { queue, writes, fire } = harness();
  queue.schedule(1, { title: "a" });
  queue.cancel(1);
  fire();
  assert.deepEqual(writes, []);
});

test("deleting another note keeps this note's pending save", () => {
  const { queue, writes, fire } = harness();
  queue.schedule(1, { title: "a" });
  queue.cancel(3);
  assert.equal(queue.hasPending(1), true);
  fire();
  assert.deepEqual(writes, [[1, { title: "a" }]]);
});

test("hasPending is per note", () => {
  const { queue } = harness();
  queue.schedule(1, { title: "a" });
  assert.equal(queue.hasPending(1), true);
  assert.equal(queue.hasPending(2), false);
});

test("a failed write does not stop later saves", async () => {
  const writes = [];
  const errors = [];
  let calls = 0;
  const queue = createNoteSaveQueue({
    write: (noteId, fields) => {
      calls++;
      writes.push([noteId, fields]);
      return calls === 1 ? Promise.reject(new Error("boom")) : Promise.resolve();
    },
    delayMs: 1000,
    timers: { setTimeout: (fn) => fn, clearTimeout() {} },
    onError: (err) => errors.push(err.message),
  });
  queue.schedule(1, { title: "a" });
  queue.flush();
  await new Promise((r) => setImmediate(r));
  queue.schedule(2, { title: "b" });
  queue.flush();
  assert.deepEqual(writes, [
    [1, { title: "a" }],
    [2, { title: "b" }],
  ]);
  assert.deepEqual(errors, ["boom"]);
});

test("a synchronous throw from write is contained", () => {
  const queue = createNoteSaveQueue({
    write: () => {
      throw new Error("sync");
    },
    delayMs: 1000,
    timers: { setTimeout: (fn) => fn, clearTimeout() {} },
  });
  queue.schedule(1, { title: "a" });
  assert.doesNotThrow(() => queue.flush());
  assert.equal(queue.hasPending(1), false);
});

test("flush returns a promise that settles only after the pending write has finished", async () => {
  let finishWrite;
  const order = [];
  const queue = createNoteSaveQueue({
    write: () =>
      new Promise((resolve) => {
        finishWrite = () => {
          order.push("written");
          resolve();
        };
      }),
    delayMs: 1000,
    timers: { setTimeout: () => 1, clearTimeout: () => {} },
  });
  queue.schedule(7, { title: "Draft" });

  const flushed = queue.flush().then(() => order.push("flushed"));
  await Promise.resolve();
  assert.deepEqual(order, []);
  finishWrite();
  await flushed;
  assert.deepEqual(order, ["written", "flushed"]);
});

test("flush with nothing pending resolves at once, and a failed write still settles it", async () => {
  const errors = [];
  const queue = createNoteSaveQueue({
    write: () => Promise.reject(new Error("disk full")),
    delayMs: 1000,
    timers: { setTimeout: () => 1, clearTimeout: () => {} },
    onError: (error) => errors.push(error.message),
  });
  assert.equal(await queue.flush(), undefined);
  queue.schedule(3, { content: "x" });
  await queue.flush();
  assert.deepEqual(errors, ["disk full"]);
});

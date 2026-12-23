const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const Module = require("node:module");

// Same in-process homedir redirect as cliBridgeRoutes.test.js, so the bridge's
// token file lands in a temp directory and never touches the real one.
const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "openwhispr-combine-bridge-home-"));
const previousLoad = Module._load;
Module._load = function patchedLoad(request, ...rest) {
  if (request === "os") return { ...os, homedir: () => homeDir };
  return previousLoad.call(this, request, ...rest);
};

const { setupIpc, seedMeeting, flushImmediates } = require("../support/combineHarness.js");
const CliBridge = require("../../src/helpers/cliBridge.js");

const T0 = Date.UTC(2026, 10, 8, 9, 0, 0);

async function withBridge(ipcHandlers, run) {
  const bridge = new CliBridge(ipcHandlers);
  await bridge.start();
  try {
    const { port, token } = JSON.parse(fs.readFileSync(CliBridge.getBridgeFilePath(), "utf8"));
    const request = (method, routePath, body) =>
      new Promise((resolve, reject) => {
        const payload = body ? JSON.stringify(body) : null;
        const req = http.request(
          {
            host: "127.0.0.1",
            port,
            path: routePath,
            method,
            agent: false,
            headers: {
              Authorization: `Bearer ${token}`,
              ...(payload
                ? {
                    "Content-Type": "application/json",
                    "Content-Length": Buffer.byteLength(payload),
                  }
                : {}),
            },
          },
          (res) => {
            let text = "";
            res.on("data", (chunk) => {
              text += chunk;
            });
            res.on("end", () =>
              resolve({ status: res.statusCode, json: text ? JSON.parse(text) : null })
            );
          }
        );
        req.on("error", reject);
        if (payload) req.write(payload);
        req.end();
      });
    await run(request);
  } finally {
    await bridge.stop();
  }
}

async function combinedLibrary() {
  const ctx = setupIpc();
  const a = seedMeeting(ctx.databaseManager, {
    title: "Pond survey",
    originMs: T0,
    segments: [
      {
        text: "The heron nest is near the reeds",
        source: "system",
        speaker: "speaker_0",
        timestamp: 0,
      },
      {
        text: "Count the newts by the sluice",
        source: "system",
        speaker: "speaker_1",
        timestamp: 20,
      },
    ],
  });
  const b = seedMeeting(ctx.databaseManager, {
    title: "Pond survey part two",
    originMs: T0 + 900_000,
  });
  const result = await ctx.invoke("combine-notes", {
    sourceIds: [a, b],
    title: { kind: "source", noteId: a },
  });
  await flushImmediates();
  return { ctx, a, b, combinedId: result.combinedNoteId };
}

test("reading a hidden note answers 200 with where it went", async () => {
  const { ctx, a, combinedId } = await combinedLibrary();
  await withBridge(ctx.handlers, async (request) => {
    for (const route of [`/v1/notes/${a}`, `/v1/notes/${a}/detail`]) {
      const response = await request("GET", route);
      assert.equal(response.status, 200, route);
      assert.deepEqual(response.json.data, { id: a, combinedInto: combinedId }, route);
    }
  });
});

test("writing to a hidden note answers 409 combined_note_hidden and changes nothing", async () => {
  const { ctx, a, combinedId } = await combinedLibrary();
  const before = ctx.databaseManager.getNote(a);
  await withBridge(ctx.handlers, async (request) => {
    const patch = await request("PATCH", `/v1/notes/${a}`, { title: "Overwritten" });
    const del = await request("DELETE", `/v1/notes/${a}`);
    const rename = await request("POST", "/v1/speakers/rename", {
      note_id: a,
      speaker_id: "speaker_0",
      display_name: "Wren",
    });
    for (const response of [patch, del, rename]) {
      assert.equal(response.status, 409);
      assert.equal(response.json.error.code, "combined_note_hidden");
      assert.ok(response.json.error.message.includes(String(combinedId)));
    }
  });
  assert.deepEqual(ctx.databaseManager.getNote(a), before);
});

test("list, search, semantic search and transcript search never return a hidden id", async () => {
  const { ctx, a, b, combinedId } = await combinedLibrary();
  await withBridge(ctx.handlers, async (request) => {
    const ids = async (route) =>
      (await request("GET", route)).json.data.map((row) => row.id ?? row.note_id);
    assert.deepEqual(await ids("/v1/notes/list"), [combinedId]);
    assert.deepEqual(await ids("/v1/notes/search?q=pond"), [combinedId]);
    assert.deepEqual(await ids("/v1/notes/semantic-search?q=pond"), [combinedId]);
    assert.deepEqual(await ids("/v1/transcripts/search?q=heron"), [combinedId]);
    const summaries = await ids("/v1/notes/summaries");
    assert.equal(summaries.includes(a) || summaries.includes(b), false);
  });
});

test("the health route still advertises mcp 3", async () => {
  const { ctx } = await combinedLibrary();
  await withBridge(ctx.handlers, async (request) => {
    assert.equal((await request("GET", "/v1/health")).json.data.mcp, 3);
  });
});

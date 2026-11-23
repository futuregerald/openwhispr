const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const LlamaServerManager = require("../../src/helpers/llamaServer");
const { buildServerArgs } = require("../../src/helpers/llamaServer");
const debugLogger = require("../../src/helpers/debugLogger");

// Every local inference in the app — dictation cleanup, the dictation agent, the
// chat agent, note actions, titles, classification, notes — goes through this one
// server, and an unknown flag makes llama-server exit at startup. So the set of
// flags is pinned here rather than read off the diff.

const base = {
  modelPath: "/models/gemma.gguf",
  port: 8221,
  threads: 4,
  contextSize: 32768,
};

const BASE_ARGS = [
  "--model",
  "/models/gemma.gguf",
  "--host",
  "127.0.0.1",
  "--port",
  "8221",
  "--threads",
  "4",
  "--ctx-size",
  "32768",
  "--jinja",
];

const PLATFORMS = ["darwin", "win32", "linux"];

// macOS has no second binary to fall back to, so `_startWithTunedFlagsFallback`
// retries a failed start with these dropped. Without the escape hatch a model
// whose Metal flash-attention path is unsupported would take down every local
// inference in the app, not merely the debrief the flags exist for.
test("the tuned cache flags can be dropped for a retry", () => {
  const base = {
    modelPath: "/m.gguf",
    port: 8221,
    threads: 4,
    contextSize: 32768,
    platform: "darwin",
    gpu: true,
  };
  const tuned = buildServerArgs(base);
  const plain = buildServerArgs({ ...base, tunedCache: false });

  for (const flag of ["-fa", "-ctk", "-ctv"]) {
    assert.ok(tuned.includes(flag), `tuned args must carry ${flag}`);
    assert.ok(!plain.includes(flag), `the retry must drop ${flag}`);
  }
  assert.deepStrictEqual(
    plain,
    tuned.slice(0, tuned.length - 6),
    "dropping the tuned flags must change nothing else"
  );
  assert.ok(plain.includes("--n-gpu-layers"), "the retry keeps Metal offload");
});

test("darwin gets flash attention and a quantised KV cache, as adjacent pairs", () => {
  const args = buildServerArgs({ ...base, platform: "darwin", gpu: true });

  for (const [flag, value] of [
    ["-fa", "on"],
    ["-ctk", "q8_0"],
    ["-ctv", "q8_0"],
  ]) {
    const at = args.indexOf(flag);
    assert.notEqual(at, -1, `${flag} missing`);
    assert.equal(args[at + 1], value, `${flag} value`);
  }
});

test("no other platform gets them — those binaries were never measured here", () => {
  for (const platform of ["win32", "linux"]) {
    for (const gpu of [true, false]) {
      const args = buildServerArgs({ ...base, platform, gpu });
      for (const flag of ["-fa", "-ctk", "-ctv"]) {
        assert.equal(args.includes(flag), false, `${platform} gpu=${gpu} passed ${flag}`);
      }
    }
  }
});

test("the base args are byte-identical to what shipped, and GPU layers follow `gpu`", () => {
  for (const platform of PLATFORMS) {
    for (const gpu of [true, false]) {
      const args = buildServerArgs({ ...base, platform, gpu });
      assert.deepStrictEqual(args.slice(0, 11), BASE_ARGS, `${platform} gpu=${gpu}`);

      const at = args.indexOf("--n-gpu-layers");
      if (gpu) {
        assert.equal(at, 11, `${platform}: GPU layers must follow the base args`);
        assert.equal(args[at + 1], "99");
      } else {
        assert.equal(at, -1, `${platform}: GPU layers passed without gpu`);
      }
    }
  }
});

// The three flags the experiment used and this app rejects, with the reasons, so
// that re-adding one means first disagreeing with a measurement:
//
//   --parallel 1 buys no context — the server already reports n_ctx 32768 per
//   slot with 4 auto slots — and it would hurt. llama-server routes a request to
//   the slot whose prompt best matches it, so with four slots an interleaved
//   dictation cleanup lands in a different slot and the debrief's ~9.4k-token
//   prefix stays resident. With one slot it cannot, so the prefix is evicted and
//   re-prefilled (~11 s) on every interleaving. It also turns kv_unified off.
//
//   --ctx-checkpoints 8 is a 4x cut below the default of 32, adopted by the
//   experiment while tuning Gemma 12B for memory. No measured upside on E4B.
test("no flag this plan rejected reaches the server, on any platform", () => {
  for (const platform of PLATFORMS) {
    for (const gpu of [true, false]) {
      const args = buildServerArgs({ ...base, platform, gpu });
      for (const flag of ["--parallel", "-np", "--ctx-checkpoints", "-ctxcp", "-cram"]) {
        assert.equal(args.includes(flag), false, `${platform} gpu=${gpu} passed ${flag}`);
      }
    }
  }
});

// --cache-ram was left at its 8192 MiB default while the cached prefix was ~9.4k
// tokens. Correct pricing gives Gemma 131072 on darwin, and one long call's
// prefix is then ~68k tokens, ~600 MB at q8_0: the default would hold more than a
// dozen on a machine already deep in swap. 2048 keeps the one that restores the
// debrief's prefix after an interleaved dictation, and bounds the rest. Only the
// darwin binary (b9763) was measured to accept the flag.
test("darwin bounds the host prompt cache; other platforms pass nothing", () => {
  for (const tunedCache of [true, false]) {
    const args = buildServerArgs({ ...base, platform: "darwin", gpu: true, tunedCache });
    const at = args.indexOf("--cache-ram");
    assert.notEqual(at, -1, `tunedCache=${tunedCache}: --cache-ram missing`);
    assert.equal(args[at + 1], "2048");
  }
  for (const platform of ["win32", "linux"]) {
    assert.equal(buildServerArgs({ ...base, platform, gpu: true }).includes("--cache-ram"), false);
  }
});

const { resolveServerContexts } = require("../../src/helpers/llamaServer");

const GEMMA_REAL_HEADER = {
  contextLength: 131072,
  blockCount: 42,
  headCountKv: 2,
  headCount: 8,
  embeddingLength: 2560,
  keyLength: 512,
  valueLength: 512,
  keyLengthSwa: 256,
  valueLengthSwa: 256,
  slidingWindow: 512,
  swaLayerCount: 20,
  kvLayerCount: 24,
};
const LOGGED_MACHINE = {
  totalMemBytes: 25769803776,
  modelFileBytes: 5405168384,
  availableMemBytes: 4.5 * 1000 ** 3,
};

test("darwin prices the tuned start at q8_0 and the untuned retry at f16", () => {
  const { tuned, untuned } = resolveServerContexts({
    gguf: GEMMA_REAL_HEADER,
    ...LOGGED_MACHINE,
    platform: "darwin",
  });

  assert.equal(tuned.contextSize, 131072);
  assert.equal(untuned.contextSize, 32768, "the retry may run without flash attention, at f16");
});

test("other platforms price f16 without flash attention, because they pass neither -ctk nor -fa", () => {
  for (const platform of ["win32", "linux"]) {
    const { tuned, untuned } = resolveServerContexts({
      gguf: GEMMA_REAL_HEADER,
      ...LOGGED_MACHINE,
      platform,
    });
    assert.equal(tuned.contextSize, untuned.contextSize, platform);
    assert.equal(tuned.contextSize, 32768, platform);
  }
});

function fallbackHarness({ rejectTuned }) {
  const manager = new LlamaServerManager();
  const started = [];
  manager._startWithBinary = async (_binary, args) => {
    started.push(args);
    if (rejectTuned && args.includes("-ctk")) throw new Error("unsupported cache type");
  };
  manager._buildEnv = () => ({});
  manager._killCurrentProcess = async () => {};
  manager.findAvailablePort = async () => 8222;
  return { manager, started };
}

const ctxOf = (args) => Number(args[args.indexOf("--ctx-size") + 1]);

test("the untuned retry starts at the f16-priced context and records it", async () => {
  const originalWarn = debugLogger.warn;
  debugLogger.warn = () => {};
  try {
    const { manager, started } = fallbackHarness({ rejectTuned: true });
    await manager._startWithTunedFlagsFallback("/bin/llama-server", {
      ...base,
      platform: "darwin",
      contextSize: 131072,
      fallbackContextSize: 65536,
    });

    assert.equal(started.length, 2);
    assert.equal(ctxOf(started[0]), 131072);
    assert.equal(ctxOf(started[1]), 65536, "the retry kept the q8_0-priced context");
    assert.equal(manager.contextSize, 65536, "chunk planning would read the wrong context");
  } finally {
    debugLogger.warn = originalWarn;
  }
});

test("a tuned start that succeeds keeps the q8_0-priced context", async () => {
  const { manager, started } = fallbackHarness({ rejectTuned: false });
  await manager._startWithTunedFlagsFallback("/bin/llama-server", {
    ...base,
    platform: "darwin",
    contextSize: 131072,
    fallbackContextSize: 65536,
  });

  assert.equal(started.length, 1);
  assert.equal(manager.contextSize, 131072);
});

// --- cache_prompt and the cache-hit log -------------------------------------
// The debrief pipeline is only affordable because every call after the first
// reuses the prefill. `cache_prompt` is what buys that, and cache_n is the only
// way to see from a log that it stopped working.

async function withServer(handler, run) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run(server.address().port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function completion(timings) {
  const payload = { choices: [{ message: { content: "answer" } }] };
  if (timings) payload.timings = timings;
  return JSON.stringify(payload);
}

async function inferAgainst(responseBody) {
  const seen = { body: null, notices: [] };
  const originalNotice = debugLogger.notice;
  debugLogger.notice = (message, meta) => {
    seen.notices.push({ message, meta });
  };

  try {
    await withServer(
      (req, res) => {
        let raw = "";
        req.on("data", (chunk) => {
          raw += chunk;
        });
        req.on("end", () => {
          seen.body = JSON.parse(raw);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(responseBody);
        });
      },
      async (port) => {
        const manager = new LlamaServerManager();
        manager.port = port;
        manager.ready = true;
        manager.process = {};
        manager.contextSize = 32768;

        seen.text = await manager.inference([{ role: "user", content: "hello" }]);
        manager.clearIdleTimer();
      }
    );
  } finally {
    debugLogger.notice = originalNotice;
  }

  return seen;
}

test("the prompt cache is asked for explicitly, not left to llama.cpp's default", async () => {
  const seen = await inferAgainst(completion({ cache_n: 7442, prompt_n: 61 }));

  assert.equal(seen.body.cache_prompt, true);
});

test("the cache hit is logged, so an evicted prefix is visible in the debug log", async () => {
  const seen = await inferAgainst(completion({ cache_n: 7442, prompt_n: 61 }));

  const notice = seen.notices.find((n) => n.message === "Local inference finished");
  assert.ok(notice, "no completion notice was logged");
  assert.equal(notice.meta.cachedPromptTokens, 7442);
  assert.equal(notice.meta.promptTokens, 61);
});

test("a response without timings still logs and still resolves", async () => {
  for (const body of [completion(null), completion({})]) {
    const seen = await inferAgainst(body);

    assert.equal(seen.text, "answer");
    const notice = seen.notices.find((n) => n.message === "Local inference finished");
    assert.ok(notice, "no completion notice was logged");
    assert.equal(notice.meta.cachedPromptTokens, null);
    assert.equal(notice.meta.promptTokens, null);
  }
});

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (file) => fs.readFileSync(path.join(__dirname, "../..", file), "utf8");
const loadRegistry = () => import("../../src/services/tools/ToolRegistry.ts");
const loadSearchTool = () => import("../../src/services/tools/webSearchTool.ts");
const loadBroker = () => import("../../src/helpers/toolConfirmation.js");

const fakeTimers = () => {
  const timers = [];
  return {
    setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length - 1;
    },
    clearTimer: (id) => {
      if (timers[id]) timers[id].cleared = true;
    },
    fire: (index = 0) => {
      if (!timers[index].cleared) timers[index].fn();
    },
    timers,
  };
};

const setup = async (broker) => {
  const { ToolRegistry } = await loadRegistry();
  const { webSearchTool } = await loadSearchTool();
  const searches = [];
  globalThis.window = {
    electronAPI: {
      agentWebSearch: async (query) => {
        searches.push(query);
        return { success: true, results: [{ title: "t", url: "https://example.test", text: "x" }] };
      },
    },
  };
  const registry = new ToolRegistry();
  registry.register(webSearchTool);
  registry.register({
    name: "list_folders",
    description: "d",
    parameters: { type: "object", properties: {} },
    readOnly: true,
    execute: async () => ({ success: true, data: ["a"], displayText: "ok" }),
  });
  const confirmationRef = {
    current: (request) => broker.request(request.toolCallId, request.abortSignal),
  };
  const tools = registry.toAISDKFormat({ confirmationRef });
  return { tools, searches, confirmationRef };
};

test("web_search waits for Allow and then searches", async () => {
  const { createToolConfirmations } = await loadBroker();
  const broker = createToolConfirmations();
  const { tools, searches } = await setup(broker);
  const run = tools.web_search.execute(
    { query: "quarterly forecast" },
    { toolCallId: "call-1", abortSignal: new AbortController().signal }
  );
  await Promise.resolve();
  assert.deepEqual(searches, []);
  assert.ok(broker.getPendingIds().includes("call-1"));
  assert.equal(broker.decide("call-1", true), true);
  const result = await run;
  assert.deepEqual(searches, ["quarterly forecast"]);
  assert.ok(Array.isArray(result.data));
  assert.deepEqual(broker.getPendingIds(), []);
});

test("Deny returns user declined and never searches", async () => {
  const { createToolConfirmations } = await loadBroker();
  const broker = createToolConfirmations();
  const { tools, searches } = await setup(broker);
  const run = tools.web_search.execute(
    { query: "q" },
    { toolCallId: "call-2", abortSignal: new AbortController().signal }
  );
  broker.decide("call-2", false);
  assert.deepEqual(await run, { error: "user declined" });
  assert.deepEqual(searches, []);
});

test("abort rejects the wait and a late Allow is ignored", async () => {
  const { createToolConfirmations } = await loadBroker();
  const broker = createToolConfirmations();
  const { tools, searches } = await setup(broker);
  const controller = new AbortController();
  const run = tools.web_search.execute(
    { query: "q" },
    { toolCallId: "call-3", abortSignal: controller.signal }
  );
  controller.abort();
  await assert.rejects(run);
  assert.equal(broker.decide("call-3", true), false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(searches, []);
  assert.deepEqual(broker.getPendingIds(), []);
});

test("an already aborted signal rejects without leaving a pending request", async () => {
  const { createToolConfirmations } = await loadBroker();
  const broker = createToolConfirmations();
  const { tools } = await setup(broker);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    tools.web_search.execute(
      { query: "q" },
      { toolCallId: "call-4", abortSignal: controller.signal }
    )
  );
  assert.deepEqual(broker.getPendingIds(), []);
});

test("the timeout denies and a later Allow is ignored", async () => {
  const { createToolConfirmations } = await loadBroker();
  const timers = fakeTimers();
  const broker = createToolConfirmations({ timeoutMs: 5000, ...timers });
  const { tools, searches } = await setup(broker);
  const run = tools.web_search.execute(
    { query: "q" },
    { toolCallId: "call-5", abortSignal: new AbortController().signal }
  );
  assert.equal(timers.timers[0].ms, 5000);
  timers.fire();
  assert.deepEqual(await run, { error: "user declined" });
  assert.equal(broker.decide("call-5", true), false);
  assert.deepEqual(searches, []);
});

test("an Allow clears the timeout", async () => {
  const { createToolConfirmations } = await loadBroker();
  const timers = fakeTimers();
  const broker = createToolConfirmations({ timeoutMs: 5000, ...timers });
  const { tools } = await setup(broker);
  const run = tools.web_search.execute(
    { query: "q" },
    { toolCallId: "call-6", abortSignal: new AbortController().signal }
  );
  broker.decide("call-6", true);
  await run;
  assert.equal(timers.timers[0].cleared, true);
});

test("with no confirmation handler wired, web_search is denied rather than allowed", async () => {
  const { createToolConfirmations } = await loadBroker();
  const { tools, searches, confirmationRef } = await setup(createToolConfirmations());
  confirmationRef.current = null;
  assert.deepEqual(await tools.web_search.execute({ query: "q" }, { toolCallId: "call-7" }), {
    error: "user declined",
  });
  assert.deepEqual(searches, []);
});

test("the handler is read from the ref at call time, so a cached registry follows it", async () => {
  const { createToolConfirmations } = await loadBroker();
  const { tools, searches, confirmationRef } = await setup(createToolConfirmations());
  const seen = [];
  confirmationRef.current = async (request) => {
    seen.push(request);
    return true;
  };
  await tools.web_search.execute({ query: "q" }, { toolCallId: "call-8" });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].toolCallId, "call-8");
  assert.equal(seen[0].name, "web_search");
  assert.deepEqual(seen[0].args, { query: "q" });
  assert.deepEqual(searches, ["q"]);
});

test("tools that do not require confirmation never ask", async () => {
  const { createToolConfirmations } = await loadBroker();
  const broker = createToolConfirmations();
  const { tools } = await setup(broker);
  const result = await tools.list_folders.execute({}, { toolCallId: "call-9" });
  assert.deepEqual(result.data, ["a"]);
  assert.deepEqual(broker.getPendingIds(), []);
});

test("a fresh broker, as after a reload, has nothing pending", async () => {
  const { createToolConfirmations, toolConfirmations } = await loadBroker();
  assert.deepEqual(createToolConfirmations().getPendingIds(), []);
  assert.equal(toolConfirmations.decide("call-from-a-previous-session", true), false);
});

test("buttons are live only for an executing call the broker is holding", async () => {
  const { isAwaitingDecision } = await loadBroker();
  assert.equal(isAwaitingDecision("executing", "a", ["a"]), true);
  assert.equal(isAwaitingDecision("executing", "a", []), false);
  assert.equal(isAwaitingDecision("completed", "a", ["a"]), false);
  assert.equal(isAwaitingDecision("error", "a", ["a"]), false);
});

test("subscribers are told when the pending set changes", async () => {
  const { createToolConfirmations } = await loadBroker();
  const broker = createToolConfirmations();
  let calls = 0;
  const off = broker.subscribe(() => {
    calls += 1;
  });
  const waiting = broker.request("a", new AbortController().signal);
  assert.equal(calls, 1);
  broker.decide("a", true);
  await waiting;
  assert.equal(calls, 2);
  off();
  const second = broker.request("b", new AbortController().signal);
  assert.equal(calls, 2);
  broker.decide("b", false);
  await second;
});

test("the chat hook and ChatMessage are wired to the broker", () => {
  const hook = read("src/components/chat/useChatStreaming.ts");
  assert.match(hook, /confirmationRef/);
  assert.match(hook, /toAISDKFormat\(\{ confirmationRef, fenceToken \}\)/);
  const message = read("src/components/chat/ChatMessage.tsx");
  assert.match(message, /toolConfirmations/);
  assert.match(message, /getPendingIds/);
  assert.match(message, /isAwaitingDecision\(toolCall\.status, toolCall\.id, pendingIds\)/);
  assert.match(message, /decide\(toolCall\.id, true, position\)/);
  assert.match(message, /decide\(toolCall\.id, false, position\)/);
});

test("the confirmation strings exist in all ten locales", () => {
  const locales = ["de", "en", "es", "fr", "it", "ja", "pt", "ru", "zh-CN", "zh-TW"];
  for (const locale of locales) {
    const tools = JSON.parse(read(`src/locales/${locale}/translation.json`)).agentMode.tools;
    for (const key of [
      "webSearchConfirmPrompt",
      "webSearchAllow",
      "webSearchDeny",
      "webSearchDeclined",
    ]) {
      assert.ok(typeof tools[key] === "string" && tools[key].length > 0, `${locale}.${key}`);
    }
    assert.match(tools.webSearchConfirmPrompt, /\{\{query\}\}/, locale);
  }
});

test("displayQuery strips bidi controls and zero-width characters and nothing else", async () => {
  const { displayQuery } = await loadBroker();
  const hidden = [
    ...Array.from({ length: 5 }, (_, i) => 0x202a + i),
    ...Array.from({ length: 4 }, (_, i) => 0x2066 + i),
    0x200b,
    0x200c,
    0x200d,
    0xfeff,
    0x200e,
    0x200f,
    0x2060,
    0x061c,
    0x00ad,
    0x180e,
    0x2061,
    0x2062,
    0x2063,
    0x2064,
    0xe0000,
    0xe0041,
    0xe007f,
  ];
  for (const code of hidden) {
    const ch = String.fromCodePoint(code);
    assert.equal(displayQuery(`a${ch}b`), "ab", code.toString(16));
  }
  assert.equal(displayQuery("plain query, ünïcode 日本語 ‘x’"), "plain query, ünïcode 日本語 ‘x’");
  assert.equal(displayQuery("evil‮txt.exe"), "eviltxt.exe");
  assert.equal(displayQuery(undefined), "");
  assert.equal(displayQuery(42), "");
});

test("ChatMessage shows the whole sanitised query, wrapped, expandable and with a title", () => {
  const message = read("src/components/chat/ChatMessage.tsx");
  assert.match(message, /displayQuery\(/);
  assert.match(message, /title=\{query\}/);
  assert.match(message, /setQueryExpanded/);
  const prompt = message.slice(message.indexOf("awaitingConfirmation ? ("));
  assert.ok(!/truncate/.test(prompt.slice(0, prompt.indexOf(") : isExecuting"))));
});

test("two web_search calls sharing one id are allowed and denied independently", async () => {
  const { createToolConfirmations } = await loadBroker();
  const broker = createToolConfirmations();
  const { tools, searches } = await setup(broker);
  const signal = new AbortController().signal;
  const first = tools.web_search.execute(
    { query: "first" },
    { toolCallId: "call_0", abortSignal: signal }
  );
  const second = tools.web_search.execute(
    { query: "second" },
    { toolCallId: "call_0", abortSignal: signal }
  );
  await Promise.resolve();
  assert.deepEqual(broker.getPendingIds(), ["call_0", "call_0"]);
  assert.equal(broker.decide("call_0", true, 1), true);
  const secondResult = await second;
  assert.ok(Array.isArray(secondResult.data));
  assert.deepEqual(searches, ["second"]);
  assert.deepEqual(broker.getPendingIds(), ["call_0"]);
  assert.equal(broker.decide("call_0", false, 0), true);
  assert.deepEqual(await first, { error: "user declined" });
  assert.deepEqual(searches, ["second"]);
  assert.deepEqual(broker.getPendingIds(), []);
});

test("deciding a shared id without a position answers only the oldest request", async () => {
  const { createToolConfirmations } = await loadBroker();
  const broker = createToolConfirmations();
  const first = broker.request("call_0");
  const second = broker.request("call_0");
  assert.equal(broker.decide("call_0", true), true);
  assert.equal(await first, true);
  assert.deepEqual(broker.getPendingIds(), ["call_0"]);
  assert.equal(broker.decide("call_0", false, 3), false);
  assert.equal(broker.decide("call_0", false), true);
  assert.equal(await second, false);
});

test("aborting one of two requests with the same id leaves the other pending", async () => {
  const { createToolConfirmations } = await loadBroker();
  const broker = createToolConfirmations();
  const controller = new AbortController();
  const first = broker.request("call_0", controller.signal);
  const second = broker.request("call_0");
  controller.abort();
  await assert.rejects(first);
  assert.deepEqual(broker.getPendingIds(), ["call_0"]);
  broker.decide("call_0", true);
  assert.equal(await second, true);
});

test("a web_search with no tool call id gets a unique generated one and still works", async () => {
  const { createToolConfirmations } = await loadBroker();
  const broker = createToolConfirmations();
  const { tools, searches } = await setup(broker);
  const seen = [];
  const run = (query, context) => tools.web_search.execute({ query }, context);
  const a = run("a", {});
  const b = run("b", undefined);
  await Promise.resolve();
  const ids = broker.getPendingIds();
  assert.equal(ids.length, 2);
  assert.ok(ids.every((id) => typeof id === "string" && id.length > 0));
  assert.notEqual(ids[0], ids[1]);
  seen.push(broker.decide(ids[0], true), broker.decide(ids[1], true));
  assert.deepEqual(seen, [true, true]);
  await Promise.all([a, b]);
  assert.deepEqual(searches.sort(), ["a", "b"]);
});

test("each row answers its own request: position among awaiting rows with its id", () => {
  const message = read("src/components/chat/ChatMessage.tsx");
  assert.match(message, /toolConfirmations\.decide\(toolCall\.id, true, position\)/);
  assert.match(message, /toolConfirmations\.decide\(toolCall\.id, false, position\)/);
  const hook = read("src/components/chat/useChatStreaming.ts");
  assert.match(
    hook,
    /findIndex\(\s*\(tc\) => tc\.id === chunk\.callId && tc\.status === "executing"/
  );
});

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (file) => fs.readFileSync(path.join(__dirname, "../..", file), "utf8");
const loadBroker = () => import("../../src/helpers/toolConfirmation.js");

test("stopping the reply declines a search still awaiting an answer and marks an allowed one stopped", async () => {
  const { settleStoppedSearches } = await loadBroker();
  const calls = [
    { id: "a", name: "web_search", arguments: "{}", status: "executing" },
    { id: "b", name: "web_search", arguments: "{}", status: "completed", result: "3 results" },
    { id: "c", name: "get_note", arguments: "{}", status: "executing" },
    { id: "d", name: "web_search", arguments: "{}", status: "executing" },
  ];
  const settled = settleStoppedSearches(calls, {
    declined: "user declined",
    stopped: "user stopped",
    awaitingIds: ["a"],
  });
  assert.deepEqual(settled[0], { ...calls[0], status: "completed", result: "user declined" });
  assert.equal(settled[1], calls[1]);
  assert.equal(settled[2], calls[2]);
  assert.deepEqual(settled[3], { ...calls[3], status: "completed", result: "user stopped" });
  assert.equal(settleStoppedSearches(undefined, {}), undefined);
});

test("two rows sharing an id are settled one awaiting id at a time", async () => {
  const { settleStoppedSearches } = await loadBroker();
  const calls = [
    { id: "call_0", name: "web_search", arguments: "{}", status: "executing" },
    { id: "call_0", name: "web_search", arguments: "{}", status: "executing" },
  ];
  const settled = settleStoppedSearches(calls, {
    declined: "d",
    stopped: "s",
    awaitingIds: ["call_0"],
  });
  assert.deepEqual(
    settled.map((call) => call.result),
    ["d", "s"]
  );
});

test("the overlay hides through one path that cancels, and the hook settles stopped searches", () => {
  const overlay = read("src/components/AgentOverlay.tsx");
  assert.ok(!/bindCancelOnHide|visibilitychange/.test(overlay));
  const closeHandler = overlay.slice(overlay.indexOf("const handleClose"));
  assert.match(closeHandler.slice(0, 200), /cancelStream\(\)/);
  const escape = overlay.slice(overlay.indexOf('e.key === "Escape"'));
  assert.match(escape.slice(0, 200), /cancelStream\(\)/);
  const hook = read("src/components/chat/useChatStreaming.ts");
  assert.match(hook, /settleStoppedSearches\(/);
  assert.match(hook, /DECLINED_RESULT\.error/);
  assert.match(hook, /STOPPED_RESULT\.error/);
  assert.ok(
    hook.indexOf("getPendingIds()") <
      hook.indexOf("ReasoningService.cancelActiveStream();\n    setMessages")
  );
});

test("ChatMessage reads the declined text from DECLINED_RESULT, not a literal", () => {
  const message = read("src/components/chat/ChatMessage.tsx");
  assert.match(message, /DECLINED_RESULT/);
  assert.ok(!message.includes('"user declined"'));
});

test("ChatMessage shows a stopped search as stopped, with its own copy in every locale", () => {
  const message = read("src/components/chat/ChatMessage.tsx");
  assert.match(message, /STOPPED_RESULT/);
  assert.match(message, /agentMode\.tools\.webSearchStopped/);
  const dir = path.join(__dirname, "../../src/locales");
  for (const locale of fs.readdirSync(dir).filter((name) => !name.includes("."))) {
    const tools = JSON.parse(read(`src/locales/${locale}/translation.json`)).agentMode.tools;
    assert.ok(tools.webSearchStopped, locale);
    assert.notEqual(tools.webSearchStopped, tools.webSearchDeclined, locale);
  }
});

test("the overlay has no hide listener that the window can never fire", () => {
  assert.ok(!fs.existsSync(path.join(__dirname, "../../src/helpers/overlayVisibility.js")));
  const windows = read("src/helpers/windowManager.js");
  assert.equal((windows.match(/agentWindow\.hide\(\)/g) ?? []).length, 1);
  assert.match(
    windows.slice(windows.indexOf("hideAgentOverlay() {")),
    /^[\s\S]{0,300}agentWindow\.hide\(\)/
  );
});

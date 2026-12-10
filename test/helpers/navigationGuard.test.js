const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  externalUrl,
  windowOpenDecision,
  isAppNavigation,
  installNavigationGuard,
} = require("../../src/helpers/navigationGuard");

const read = (file) => fs.readFileSync(path.join(__dirname, "../..", file), "utf8");

const DEV = { devServerUrl: "http://localhost:5183/", indexFilePath: null };
const PROD = {
  devServerUrl: null,
  indexFilePath: path.resolve("/opt/app/resources/app.asar/src/dist/index.html"),
};
const prodFileUrl = (suffix = "") => `file://${PROD.indexFilePath}${suffix}`;

test("externalUrl passes only http, https and mailto", () => {
  assert.equal(externalUrl("https://example.test/a?b=1"), "https://example.test/a?b=1");
  assert.equal(externalUrl("http://example.test/"), "http://example.test/");
  assert.equal(externalUrl("mailto:person@example.test"), "mailto:person@example.test");
  assert.equal(externalUrl("HTTPS://EXAMPLE.test/"), "https://example.test/");
  for (const blocked of [
    "javascript:alert(1)",
    "java\nscript:alert(1)",
    "file:///etc/passwd",
    "file://host/share/x",
    "data:text/html,<b>x</b>",
    "vbscript:x",
    "ms-settings:privacy",
    "x-apple.systempreferences:foo",
    "//example.test/x",
    "not a url",
    "",
    null,
    undefined,
  ]) {
    assert.equal(externalUrl(blocked), null, String(blocked));
  }
});

test("window.open is always denied and only a vetted url is handed out", () => {
  assert.deepEqual(windowOpenDecision("https://example.test/x"), {
    action: "deny",
    external: "https://example.test/x",
  });
  assert.deepEqual(windowOpenDecision("mailto:a@example.test"), {
    action: "deny",
    external: "mailto:a@example.test",
  });
  for (const hostile of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", ""]) {
    assert.deepEqual(windowOpenDecision(hostile), { action: "deny", external: null });
  }
});

test("in dev only the dev-server origin is the app", () => {
  assert.equal(isAppNavigation("http://localhost:5183/?panel=true", DEV), true);
  assert.equal(isAppNavigation("http://localhost:5183/#x", DEV), true);
  assert.equal(isAppNavigation("http://localhost:5184/", DEV), false);
  assert.equal(isAppNavigation("http://localhost:5183.evil.test/", DEV), false);
  assert.equal(isAppNavigation("http://localhost:5183@evil.test/", DEV), false);
  assert.equal(isAppNavigation("https://localhost:5183/", DEV), false);
  assert.equal(isAppNavigation("https://evil.test/", DEV), false);
  assert.equal(isAppNavigation(prodFileUrl(), DEV), false);
});

test("in production only the packaged index.html is the app", () => {
  assert.equal(isAppNavigation(prodFileUrl(), PROD), true);
  assert.equal(isAppNavigation(prodFileUrl("?panel=true"), PROD), true);
  assert.equal(isAppNavigation(prodFileUrl("#route"), PROD), true);
  assert.equal(isAppNavigation("file:///etc/passwd", PROD), false);
  assert.equal(
    isAppNavigation("file:///opt/app/resources/app.asar/src/dist/other.html", PROD),
    false
  );
  assert.equal(isAppNavigation("file://attacker/share/index.html", PROD), false);
  assert.equal(isAppNavigation("https://evil.test/", PROD), false);
  assert.equal(isAppNavigation("http://localhost:5183/", PROD), false);
  assert.equal(isAppNavigation("not a url", PROD), false);
  assert.equal(isAppNavigation(prodFileUrl(), { devServerUrl: null, indexFilePath: null }), false);
});

const fakeContents = () => {
  const listeners = {};
  const contents = {
    openHandler: null,
    setWindowOpenHandler(handler) {
      contents.openHandler = handler;
    },
    on(event, listener) {
      (listeners[event] ||= []).push(listener);
    },
    emit(event, url) {
      const prevented = { value: false };
      const e = { preventDefault: () => (prevented.value = true) };
      for (const listener of listeners[event] || []) listener(e, url);
      return prevented.value;
    },
  };
  return contents;
};

const install = (targets = PROD) => {
  const contents = fakeContents();
  const opened = [];
  installNavigationGuard(contents, {
    getTargets: () => targets,
    openExternal: (url) => opened.push(url),
  });
  return { contents, opened };
};

test("an installed guard denies window.open and routes only vetted urls outward", () => {
  const { contents, opened } = install();
  assert.deepEqual(contents.openHandler({ url: "https://example.test/a" }), { action: "deny" });
  assert.deepEqual(contents.openHandler({ url: "javascript:alert(1)" }), { action: "deny" });
  assert.deepEqual(contents.openHandler({ url: "file:///etc/passwd" }), { action: "deny" });
  assert.deepEqual(opened, ["https://example.test/a"]);
});

test("an installed guard lets the app navigate and stops everything else", () => {
  const { contents, opened } = install();
  assert.equal(contents.emit("will-navigate", prodFileUrl("?panel=true")), false);
  assert.equal(contents.emit("will-navigate", "https://evil.test/page"), true);
  assert.equal(contents.emit("will-navigate", "javascript:alert(1)"), true);
  assert.equal(contents.emit("will-navigate", "file:///etc/passwd"), true);
  assert.deepEqual(opened, ["https://evil.test/page"]);
});

test("server redirects are held to the same rule", () => {
  const { contents, opened } = install(DEV);
  assert.equal(contents.emit("will-redirect", "http://localhost:5183/x"), false);
  assert.equal(contents.emit("will-redirect", "https://evil.test/"), true);
  assert.deepEqual(opened, ["https://evil.test/"]);
});

test("a failing openExternal never throws out of the event handler", () => {
  const contents = fakeContents();
  installNavigationGuard(contents, {
    getTargets: () => PROD,
    openExternal: () => {
      throw new Error("no handler");
    },
  });
  assert.doesNotThrow(() => contents.openHandler({ url: "https://example.test/" }));
  assert.doesNotThrow(() => contents.emit("will-navigate", "https://example.test/"));
});

test("main.js installs the guard on every web contents the app creates", () => {
  const main = read("main.js");
  assert.match(main, /require\(["']\.\/src\/helpers\/navigationGuard["']\)/);
  assert.match(
    main,
    /app\.on\(\s*["']web-contents-created["'][\s\S]{0,300}installNavigationGuard\(/
  );
});

test("the control panel carries no navigation handlers of its own to drift from the guard", () => {
  const windows = read("src/helpers/windowManager.js");
  assert.ok(!/setWindowOpenHandler|["']will-navigate["']|did-create-window/.test(windows));
});

test("every window the app opens is built in windowManager, none hosts a webview", () => {
  const helpers = path.join(__dirname, "../../src/helpers");
  const owners = fs
    .readdirSync(helpers)
    .filter((name) => name.endsWith(".js"))
    .filter((name) => /new BrowserWindow\(/.test(read(`src/helpers/${name}`)));
  assert.deepEqual(owners, ["windowManager.js"]);
  assert.ok(!/new BrowserWindow\(/.test(read("main.js")));
  assert.equal(
    (read("src/helpers/windowManager.js").match(/new BrowserWindow\(/g) || []).length,
    7
  );
  for (const file of ["main.js", "src/helpers/windowManager.js", "src/helpers/windowConfig.js"]) {
    assert.ok(!/webviewTag:\s*true/.test(read(file)), file);
  }
});

const APP_LINKS = [
  "tel:+15555550100",
  "zoommtg://zoom.example/join?confno=123456789",
  "zoomus://zoom.example/join?confno=123456789",
  "msteams://teams.example/l/meetup-join/abc",
  "slack://channel?team=T0000&id=C0000",
  "obsidian://open?vault=Example&file=Note",
];

test("each app scheme is handed to the system, from window.open and from navigation", () => {
  for (const link of APP_LINKS) {
    assert.equal(externalUrl(link), new URL(link).href, link);
    assert.deepEqual(windowOpenDecision(link), { action: "deny", external: new URL(link).href });
    const { contents, opened } = install();
    assert.deepEqual(contents.openHandler({ url: link }), { action: "deny" });
    assert.equal(contents.emit("will-navigate", link), true);
    assert.deepEqual(opened, [new URL(link).href, new URL(link).href], link);
  }
});

test("schemes outside the list are still denied", () => {
  for (const hostile of [
    "file:///etc/passwd",
    "smb://host/share",
    "javascript:alert(1)",
    "zoommtg2://x",
    "slackx://x",
    "ssh://host",
  ]) {
    assert.equal(externalUrl(hostile), null, hostile);
    const { contents, opened } = install();
    contents.openHandler({ url: hostile });
    assert.equal(contents.emit("will-navigate", hostile), true);
    assert.deepEqual(opened, [], hostile);
  }
});

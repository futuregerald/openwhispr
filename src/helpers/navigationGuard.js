const path = require("path");
const { fileURLToPath } = require("url");

const EXTERNAL_PROTOCOLS = new Set([
  "http:",
  "https:",
  "mailto:",
  "tel:",
  "zoommtg:",
  "zoomus:",
  "msteams:",
  "slack:",
  "obsidian:",
]);
const NAVIGATION_EVENTS = ["will-navigate", "will-redirect"];

function parse(value) {
  try {
    return new URL(String(value ?? ""));
  } catch {
    return null;
  }
}

function externalUrl(value) {
  const parsed = parse(value);
  return parsed && EXTERNAL_PROTOCOLS.has(parsed.protocol) ? parsed.href : null;
}

function windowOpenDecision(value) {
  return { action: "deny", external: externalUrl(value) };
}

const comparable = (file) =>
  process.platform === "win32" ? path.resolve(file).toLowerCase() : path.resolve(file);

function isAppNavigation(value, { devServerUrl = null, indexFilePath = null } = {}) {
  const parsed = parse(value);
  if (!parsed) return false;
  if (devServerUrl) {
    const dev = parse(devServerUrl);
    return Boolean(dev) && parsed.origin !== "null" && parsed.origin === dev.origin;
  }
  if (indexFilePath && parsed.protocol === "file:") {
    try {
      return comparable(fileURLToPath(parsed)) === comparable(indexFilePath);
    } catch {
      return false;
    }
  }
  return false;
}

function installNavigationGuard(contents, { getTargets, openExternal }) {
  const hand = (url) => {
    const external = externalUrl(url);
    if (!external) return;
    try {
      openExternal(external);
    } catch {}
  };

  contents.setWindowOpenHandler(({ url }) => {
    hand(url);
    return { action: "deny" };
  });

  for (const event of NAVIGATION_EVENTS) {
    contents.on(event, (navigation, url) => {
      if (isAppNavigation(url, getTargets())) return;
      navigation.preventDefault();
      hand(url);
    });
  }
}

module.exports = { externalUrl, windowOpenDecision, isAppNavigation, installNavigationGuard };

import { unified } from "unified";
import remarkParse from "remark-parse";
import { decodeString } from "micromark-util-decode-string";

export const NOTE_IMAGE_PLACEHOLDER = "(image removed)";

const LOCAL_SCHEMES = new Set(["data", "blob"]);
const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
const MAX_PASSES = 4;
const MEDIA_TAGS = new Set([
  "img",
  "source",
  "video",
  "audio",
  "iframe",
  "frame",
  "embed",
  "object",
  "image",
  "use",
  "track",
  "input",
  "link",
  "script",
]);
const URL_ATTRIBUTES = new Set([
  "src",
  "srcset",
  "imagesrcset",
  "poster",
  "href",
  "xlink:href",
  "data",
  "background",
  "lowsrc",
  "dynsrc",
]);
const SET_ATTRIBUTES = new Set(["srcset", "imagesrcset"]);
const CSS_URL = /\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))/gi;
const CSS_IMAGE_SET = /\b(?:image-set|-webkit-image-set)\(\s*(?:"([^"]*)"|'([^']*)')/gi;
const OPENING_TAG = /<([a-zA-Z][a-zA-Z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const ATTRIBUTE = /([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

const parser = unified().use(remarkParse);

const normaliseUrl = (raw) =>
  String(raw ?? "")
    .replace(/[\t\n\r]/g, "")
    .replace(/^[\u0000-\u0020]+/, "")
    .trim()
    .replace(/\\/g, "/");

function isRemote(raw) {
  const url = normaliseUrl(raw);
  if (url.startsWith("//")) return true;
  const scheme = SCHEME.exec(url);
  return Boolean(scheme) && !LOCAL_SCHEMES.has(scheme[1].toLowerCase());
}

const asText = (value) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\`*_[\]!<>&~|#]/g, "\\$&");

function attributesOf(source) {
  const attributes = [];
  for (const match of source.matchAll(ATTRIBUTE)) {
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attributes.push({ name: match[1].toLowerCase(), value: decodeString(value) });
  }
  return attributes;
}

const decodeCssEscapes = (value) =>
  value.replace(/\\([0-9a-f]{1,6})\s?|\\(.)/gi, (_, hex, plain) => {
    if (plain !== undefined) return plain;
    const code = parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });

function cssUrlsOf(style) {
  const css = decodeCssEscapes(style);
  const urls = [];
  for (const pattern of [CSS_URL, CSS_IMAGE_SET]) {
    for (const match of css.matchAll(pattern)) {
      const candidate = match[1] ?? match[2] ?? match[3] ?? "";
      if (candidate && isRemote(candidate)) urls.push(candidate);
    }
  }
  return urls;
}

function remoteUrlsOfTag(name, source) {
  const media = MEDIA_TAGS.has(name);
  const urls = [];
  for (const { name: attribute, value } of attributesOf(source)) {
    if (attribute === "style") {
      urls.push(...cssUrlsOf(value));
      continue;
    }
    if (!media && attribute !== "background") continue;
    if (!URL_ATTRIBUTES.has(attribute)) continue;
    const candidates = SET_ATTRIBUTES.has(attribute)
      ? value.split(",").map((candidate) => candidate.trim().split(/\s+/)[0])
      : [value];
    for (const candidate of candidates) if (candidate && isRemote(candidate)) urls.push(candidate);
  }
  return urls;
}

function planHtml(value, keep) {
  const found = [];
  const out = value.replace(OPENING_TAG, (tag, rawName, source) => {
    const name = rawName.toLowerCase();
    const remote = remoteUrlsOfTag(name, source);
    if (remote.length === 0) return tag;
    found.push(...remote);
    if (remote.every((url) => keep.has(normaliseUrl(url)))) return tag;
    if (name !== "img") return "";
    const alt = attributesOf(source).find((attribute) => attribute.name === "alt");
    return alt ? asText(alt.value) : "";
  });
  return { found, out };
}

function plan(text, keep) {
  const tree = parser.parse(text);
  const definitions = new Map();
  const edits = [];
  const urls = [];

  const collect = (node, visit) => {
    visit(node);
    for (const child of node.children ?? []) collect(child, visit);
  };

  collect(tree, (node) => {
    if (node.type === "definition" && !definitions.has(node.identifier)) {
      definitions.set(node.identifier, node.url);
    }
  });

  collect(tree, (node) => {
    const start = node.position?.start?.offset;
    const end = node.position?.end?.offset;
    if (node.type === "image" || node.type === "imageReference") {
      const url = node.type === "image" ? node.url : definitions.get(node.identifier);
      if (url === undefined || !isRemote(url)) return;
      urls.push(url);
      if (keep.has(normaliseUrl(url))) return;
      edits.push({ start, end, text: asText(node.alt) });
    } else if (node.type === "html" || node.type === "text") {
      const source = text.slice(start, end);
      const { found, out } = planHtml(source, keep);
      urls.push(...found);
      if (out !== source) edits.push({ start, end, text: out });
    }
  });

  return { edits, urls };
}

const keepSetOf = (allowedUrls) => new Set(Array.from(allowedUrls ?? [], normaliseUrl));

export function remoteImageUrls(text) {
  if (typeof text !== "string" || !text) return [];
  return plan(text, new Set()).urls.map(normaliseUrl);
}

const escapeLive = (source) =>
  source
    .replace(/(\\*)</g, (match, slashes) => (slashes.length % 2 ? match : `${slashes}&lt;`))
    .replace(/!\[/g, "!\\[");

const applyEdits = (text, edits) => {
  let out = text;
  for (const { start, end, text: replacement } of edits.sort((a, b) => b.start - a.start)) {
    out = out.slice(0, start) + replacement + out.slice(end);
  }
  return out;
};

function defuse(text) {
  const edits = [];
  const walk = (node) => {
    if (["image", "imageReference", "html", "text"].includes(node.type)) {
      const { start, end } = node.position;
      const source = text.slice(start.offset, end.offset);
      const escaped = escapeLive(source);
      if (escaped !== source) edits.push({ start: start.offset, end: end.offset, text: escaped });
      return;
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(parser.parse(text));
  return applyEdits(text, edits);
}

const hasUnkeptRemote = (text, keep) =>
  plan(text, keep).urls.some((url) => !keep.has(normaliseUrl(url)));

export function stripRemoteImages(text, { allowedUrls } = {}) {
  if (typeof text !== "string" || !text) return text;
  const keep = keepSetOf(allowedUrls);
  let current = text;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const { edits } = plan(current, keep);
    if (edits.length === 0) break;
    current = applyEdits(current, edits);
  }
  if (!hasUnkeptRemote(current, keep)) return current;
  const defused = defuse(current);
  return hasUnkeptRemote(defused, keep) ? NOTE_IMAGE_PLACEHOLDER : defused;
}

export function stripNoteContent(content, { storedTexts = [] } = {}) {
  if (typeof content !== "string" || !content) return content;
  const stripped = stripRemoteImages(content, {
    allowedUrls: storedTexts.flatMap((stored) => remoteImageUrls(stored)),
  });
  return content.trim() && !stripped.trim() ? NOTE_IMAGE_PLACEHOLDER : stripped;
}

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const load = () => import("../../src/helpers/remoteImageStrip.js");
const read = (file) => fs.readFileSync(path.join(__dirname, "../..", file), "utf8");

const remoteIn = async (text) => (await load()).remoteImageUrls(text);

test("inline remote images become their description", async () => {
  const { stripRemoteImages } = await load();
  assert.equal(stripRemoteImages("a ![chart](https://example.test/x?d=1) b"), "a chart b");
  assert.equal(stripRemoteImages("![](http://example.test/x)"), "");
  assert.equal(stripRemoteImages('![t](https://example.test/x "title")'), "t");
  assert.equal(stripRemoteImages("![t](<https://example.test/x y>)"), "t");
  assert.equal(stripRemoteImages("![t](//example.test/x)"), "t");
  assert.equal(stripRemoteImages("![t](https://example.test/a_(b))"), "t");
});

test("entity-encoded and backslash-escaped schemes are still remote", async () => {
  const { stripRemoteImages } = await load();
  for (const destination of [
    "&#104;ttps://example.test/x",
    "&#x68;ttps://example.test/x",
    "https&colon;//example.test/x",
    "https\\://example.test/x",
    "HTTPS://example.test/x",
    "<&#32;https://example.test/x>",
    "<&#9;https://example.test/x>",
    "/\\example.test/x",
  ]) {
    const out = stripRemoteImages(`![pic](${destination})`);
    assert.equal(out, "pic", destination);
  }
});

test("nested brackets, nested images and markup in the alt text cannot rebuild an image", async () => {
  const { stripRemoteImages } = await load();
  for (const text of [
    "![a [b] c](https://example.test/x)",
    "![a ![b](https://example.test/1)](https://example.test/2)",
    "![\\![x](https://example.test/evil)](https://example.test/y)",
    "![<img src=https://example.test/z>](https://example.test/y)",
    "![a]\n![b](https://example.test/x)",
  ]) {
    const out = stripRemoteImages(text);
    assert.deepEqual(await remoteIn(out), [], text);
    assert.equal(stripRemoteImages(out), out, `not stable: ${text}`);
  }
  assert.match(stripRemoteImages("![a [b] c](https://example.test/x)"), /^a .*b.* c$/);
});

test("multi-line alt text and destinations are caught", async () => {
  const { stripRemoteImages } = await load();
  assert.equal(
    stripRemoteImages("![line one\nline two](https://example.test/x)"),
    "line one line two"
  );
  assert.equal(stripRemoteImages("![x](\nhttps://example.test/x\n)"), "x");
  assert.equal(stripRemoteImages('![x](\n  https://example.test/x\n  "title"\n)'), "x");
});

test("reference images are removed whatever the form and wherever the definition sits", async () => {
  const { stripRemoteImages } = await load();
  const referenced = stripRemoteImages(
    "see ![pic][r1] and ![pic2][] and ![r3]\n\n[r1]: https://example.test/x\n[pic2]: http://example.test/y\n[r3]: //example.test/z"
  );
  assert.ok(!referenced.includes("!["), referenced);
  assert.match(referenced, /^see pic and pic2 and r3\n/);
  const nextLine = stripRemoteImages("![pic][R]\n\n[r]:\n   https://example.test/x\n");
  assert.ok(nextLine.startsWith("pic\n"), nextLine);
  assert.deepEqual(await remoteIn("![pic][R]\n\n[r]:\n   https://example.test/x\n"), [
    "https://example.test/x",
  ]);
});

test("html images, pictures, videos, iframes and svg images are removed", async () => {
  const { stripRemoteImages } = await load();
  assert.equal(stripRemoteImages('x <img src="https://example.test/a" alt="q"> y'), "x q y");
  assert.equal(stripRemoteImages("x <IMG src=//example.test/a> y"), "x  y");
  assert.equal(stripRemoteImages("<img src='http://example.test/a' alt='it&#39;s'>"), "it's");
  assert.equal(stripRemoteImages('<img src="&#104;ttps://example.test/a" alt="e">'), "e");
  assert.equal(stripRemoteImages('<img srcset="./a.png 1x, https://example.test/b.png 2x">'), "");
  for (const html of [
    '<picture><source srcset="https://example.test/a.webp"><img src="./local.png"></picture>',
    '<video poster="https://example.test/p.png" src="./v.mp4"></video>',
    '<iframe src="https://example.test/frame"></iframe>',
    '<svg><image href="https://example.test/a.png"/></svg>',
    '<svg><image xlink:href="https://example.test/a.png"/></svg>',
    '<embed src="https://example.test/a.swf">',
    '<object data="https://example.test/a.swf"></object>',
    '<audio src="https://example.test/a.mp3"></audio>',
    '<img\nsrc="https://example.test/a"\nalt="x">',
  ]) {
    const out = stripRemoteImages(html);
    assert.ok(!out.includes("example.test"), `${html} => ${out}`);
    assert.ok(!/<(iframe|video|audio|embed|object|source|image)\b/i.test(out), `${html} => ${out}`);
  }
  assert.ok(
    stripRemoteImages(
      '<picture><source srcset="https://example.test/a.webp"><img src="./local.png"></picture>'
    ).includes('src="./local.png"')
  );
});

test("html inside paragraphs is handled as well as html blocks", async () => {
  const { stripRemoteImages } = await load();
  assert.equal(
    stripRemoteImages(
      'text <img src="https://example.test/a" alt="in"> more\n\n<img src="//example.test/b" alt="blk">\n'
    ),
    "text in more\n\nblk\n"
  );
});

test("local images, links, code and unused definitions are untouched", async () => {
  const { stripRemoteImages } = await load();
  for (const text of [
    "![a](./a.png) [link](https://example.test) `x`\n```\n![b](https://example.test/b)\n```\n",
    "`![b](https://example.test/b)` and ``![c](https://example.test/c)``",
    "    ![b](https://example.test/b)\n\nafter",
    '~~~html\n<img src="https://example.test/b">\n~~~\n',
    "![](./x.png)\n\n[unused]: https://example.test/x\n",
    "![x][r]\n\n[r]: ./local.png\n",
    "![d](data:image/png;base64,AAAA) ![b](blob:null/1234)",
    '<img src="./local.png" alt="l">',
    "[![alt](./a.png)](https://example.test/link)",
  ]) {
    assert.equal(stripRemoteImages(text), text, text);
  }
});

test("an image inside a link leaves the link", async () => {
  const { stripRemoteImages } = await load();
  assert.equal(
    stripRemoteImages("[![alt](https://example.test/x)](https://example.test/link)"),
    "[alt](https://example.test/link)"
  );
});

test("non-strings pass through, the result is stable and unchanged text is returned as is", async () => {
  const { stripRemoteImages } = await load();
  assert.equal(stripRemoteImages(null), null);
  assert.equal(stripRemoteImages(undefined), undefined);
  assert.equal(stripRemoteImages(""), "");
  const once = stripRemoteImages("![x](https://example.test/a) ![y](https://example.test/b)");
  assert.equal(stripRemoteImages(once), once);
});

test("remote image urls already in the stored note are kept, new ones are not", async () => {
  const { stripRemoteImages, remoteImageUrls } = await load();
  const stored =
    "![mine](https://example.test/mine.png) and <img src='https://example.test/also.png'>";
  const allowed = remoteImageUrls(stored);
  assert.equal(allowed.length, 2);
  const draft =
    '![mine](https://example.test/mine.png) ![new](https://example.test/new.png) <img src="https://example.test/also.png">';
  const out = stripRemoteImages(draft, { allowedUrls: allowed });
  assert.equal(
    out,
    '![mine](https://example.test/mine.png) new <img src="https://example.test/also.png">'
  );
});

test("an image the user already had in a reference definition survives an edit", async () => {
  const { stripRemoteImages, remoteImageUrls } = await load();
  const stored = "![pic][r]\n\n[r]: https://example.test/mine.png\n";
  const allowed = remoteImageUrls(stored);
  assert.equal(stripRemoteImages(stored + "\nmore", { allowedUrls: allowed }), stored + "\nmore");
});

test("note content that is only a remote image is never emptied", async () => {
  const { stripNoteContent, NOTE_IMAGE_PLACEHOLDER } = await load();
  assert.equal(stripNoteContent("![](https://example.test/x)"), NOTE_IMAGE_PLACEHOLDER);
  assert.equal(stripNoteContent("<img src=https://example.test/x>"), NOTE_IMAGE_PLACEHOLDER);
  assert.equal(stripNoteContent("![a](https://example.test/x)"), "a");
  assert.equal(stripNoteContent(""), "");
  assert.equal(stripNoteContent(undefined), undefined);
  assert.equal(stripNoteContent("   "), "   ");
  assert.equal(
    stripNoteContent("![](https://example.test/x)", {
      storedTexts: ["![](https://example.test/x)"],
    }),
    "![](https://example.test/x)"
  );
});

test("model-written note content is stripped where chat tools and the pipeline write it", () => {
  assert.match(read("src/services/tools/createNoteTool.ts"), /stripNoteContent\(/);
  assert.match(read("src/services/tools/updateNoteTool.ts"), /stripNoteContent\(/);
  assert.match(
    read("src/stores/actionProcessingStore.ts"),
    /enhanced_content: stripRemoteImages\(enhanced\)/
  );
  assert.match(
    read("src/helpers/postCallPipelineManager.js"),
    /stripRemoteImages\(normaliseGeneratedNotes\(value\)\)/
  );
});

test("the document carries an img-src policy and nothing broader", () => {
  const html = read("src/index.html");
  const match = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
  assert.ok(match, "index.html needs a Content-Security-Policy meta");
  assert.equal(match[1], "img-src 'self' file: data: blob: https://www.gravatar.com");
});

test("the description is kept as plain text, with markup in it escaped", async () => {
  const { stripRemoteImages } = await load();
  assert.equal(
    stripRemoteImages("![a b [c] <d> \\*e](https://example.test/x)"),
    "a b \\[c\\] \\<d\\> \\*e"
  );
});

test("when a label is defined twice the first definition is the one that counts", async () => {
  const { stripRemoteImages } = await load();
  const local = "![p][r]\n\n[r]: ./local.png\n[r]: https://example.test/x\n";
  assert.equal(stripRemoteImages(local), local);
  const remote = "![p][r]\n\n[r]: https://example.test/x\n[r]: ./local.png\n";
  assert.ok(stripRemoteImages(remote).startsWith("p\n"));
});

const liveRemoteImages = async (text) => {
  const { remoteImageUrls } = await load();
  return remoteImageUrls(text);
};

test("a pass-limit nest of broken tags leaves no live remote image", async () => {
  const { stripRemoteImages } = await load();
  const shallow = "<<<<<img src=//a>img src=//a>img src=//a>img src=//a>img src=https://evil/x>";
  const layers = 10;
  const deep =
    "<".repeat(layers) +
    Array.from({ length: layers }, () => "img src=//a>").join("") +
    "img src=https://evil/x>";
  for (const nested of [shallow, deep]) {
    const out = stripRemoteImages(nested);
    assert.deepEqual(await liveRemoteImages(out), [], nested);
    assert.ok(!/<img/i.test(out), out);
  }
});

test("the fallback after the pass limit keeps text and escapes angle brackets and image openers", async () => {
  const { stripRemoteImages } = await load();
  const layers = 10;
  const deep =
    "keep this " +
    "<".repeat(layers) +
    Array.from({ length: layers }, () => "img src=//a>").join("") +
    "img src=https://evil/x> and ![x](https://evil/y)";
  const out = stripRemoteImages(deep);
  assert.ok(out.startsWith("keep this "));
  assert.ok(!/(^|[^\\])</.test(out), out);
});

test("css url() in a style attribute and background attributes count as remote images", async () => {
  const { stripRemoteImages } = await load();
  for (const html of [
    '<table style="background:url(https://evil/x)"><tr><td>cell</td></tr></table>',
    '<td background="https://evil/x">cell</td>',
    "<div style='background-image: url( \"//evil/x\" )'>cell</div>",
    '<p style="background:URL(https://evil/x)">cell</p>',
    '<span style="background:&#117;rl(https://evil/x)">cell</span>',
  ]) {
    assert.ok((await liveRemoteImages(html)).length > 0, html);
    const out = stripRemoteImages(html);
    assert.deepEqual(await liveRemoteImages(out), [], html);
    assert.ok(!/evil/.test(out), out);
    assert.ok(out.includes("cell"), out);
  }
  const local = '<p style="background:url(data:image/png;base64,AAAA)">cell</p>';
  assert.equal(stripRemoteImages(local), local);
});

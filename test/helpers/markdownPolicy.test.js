const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const load = async () => {
  const [{ default: Markdown }, { renderToStaticMarkup }, React, policy] = await Promise.all([
    import("react-markdown"),
    import("react-dom/server"),
    import("react"),
    import("../../src/helpers/markdownPolicy.js"),
  ]);
  const render = (content) =>
    renderToStaticMarkup(
      React.createElement(Markdown, {
        urlTransform: policy.markdownUrlTransform,
        components: { img: policy.MarkdownImage, a: policy.MarkdownLink },
        children: content,
      })
    );
  return { render, policy };
};

test("a remote markdown image renders no img element and keeps its description", async () => {
  const { render } = await load();
  const html = render("before ![the chart](https://example.test/a?d=secret) after");
  assert.ok(!html.includes("<img"), html);
  assert.ok(!html.includes("example.test"), html);
  assert.ok(html.includes("the chart"), html);
});

test("an image with an empty description renders nothing for the image", async () => {
  const { render } = await load();
  const html = render("![](https://example.test/x)");
  assert.ok(!html.includes("<img"), html);
  assert.ok(!html.includes("example.test"), html);
});

test("a data: and a relative image are also blocked", async () => {
  const { render } = await load();
  const html = render("![a](data:image/png;base64,AAAA) ![b](./local.png)");
  assert.ok(!html.includes("<img"), html);
});

test("javascript: links lose their href, https and mailto links keep it", async () => {
  const { render } = await load();
  assert.ok(!render("[x](javascript:alert(1))").includes("javascript:"));
  assert.ok(!render("[x](JaVaScRiPt:alert(1))").toLowerCase().includes("javascript:"));
  assert.ok(!render("[x](file:///etc/passwd)").includes("file:"));
  assert.ok(render("[x](https://example.test/a)").includes('href="https://example.test/a"'));
  assert.ok(render("[x](mailto:a@example.test)").includes('href="mailto:a@example.test"'));
});

test("a link whose href was emptied renders as a span, not an anchor", async () => {
  const { render } = await load();
  for (const content of [
    "[x](javascript:alert(1))",
    "[x](file:///etc/passwd)",
    "[x](ftp://example.test)",
  ]) {
    const html = render(content);
    assert.ok(!html.includes("<a"), html);
    assert.ok(html.includes("<span"), html);
    assert.ok(html.includes(">x<"), html);
  }
  const good = render("[x](https://example.test/a)");
  assert.match(
    good,
    /<a [^>]*href="https:\/\/example\.test\/a"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/
  );
});

test("MarkdownRenderer mounts the policy", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../../src/components/ui/MarkdownRenderer.tsx"),
    "utf8"
  );
  assert.match(source, /urlTransform=\{markdownUrlTransform\}/);
  assert.match(source, /img: MarkdownImage/);
  assert.match(source, /a: MarkdownLink/);
});

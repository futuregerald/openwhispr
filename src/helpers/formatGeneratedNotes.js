const HEADER = /^(?:\*\*)?(?:action items|next steps)(?:\*\*)?:?(?:\*\*)?[ \t]*(.*)$/i;
const BOX = /\\?\[ \\?\]/;
const BOX_GLOBAL = new RegExp(BOX.source, "g");
const BARE_BOX_LINE = new RegExp(`^\\s*${BOX.source}\\s*\\S`);
const FENCE = /^\s*(```|~~~)/;
const LABEL = "**Action items:**";

const runOnItems = (rest) => {
  if (!new RegExp(`^${BOX.source}`).test(rest)) return null;
  return rest
    .split(BOX_GLOBAL)
    .map((item) => item.trim())
    .filter(Boolean);
};

const bareItem = (line) => line.replace(new RegExp(`^\\s*${BOX.source}\\s*`), "").trim();

function normaliseGeneratedNotes(text) {
  if (typeof text !== "string" || !text) return text;

  const lines = text.split("\n");
  const out = [];
  let fence = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1];
      else if (fence === fenceMatch[1]) fence = null;
      out.push(line);
      continue;
    }
    const header = fence ? null : HEADER.exec(line);
    if (!header) {
      out.push(line);
      continue;
    }

    const rest = header[1].trim();
    const items = rest ? runOnItems(rest) : [];
    if (items === null) {
      out.push(line);
      continue;
    }
    let next = i + 1;
    while (next < lines.length && BARE_BOX_LINE.test(lines[next])) {
      items.push(bareItem(lines[next]));
      next++;
    }
    if (items.length < 2) {
      out.push(line);
      continue;
    }
    if (out.length > 0 && out[out.length - 1].trim()) out.push("");
    out.push(LABEL, ...items.map((item) => `- [ ] ${item}`));
    if (next < lines.length && lines[next].trim()) out.push("");
    i = next - 1;
  }

  return out.join("\n");
}

module.exports = { normaliseGeneratedNotes };

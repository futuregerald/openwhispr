import { createElement } from "react";

const ALLOWED_LINK = /^(?:https?:|mailto:)/i;

export function markdownUrlTransform(url) {
  const value = String(url ?? "").trim();
  return ALLOWED_LINK.test(value) ? value : "";
}

export function MarkdownImage({ alt }) {
  const description = typeof alt === "string" ? alt.trim() : "";
  return description ? createElement("span", { className: "italic" }, description) : null;
}

export function MarkdownLink({ href, children }) {
  if (!href) return createElement("span", null, children);
  return createElement(
    "a",
    {
      href,
      target: "_blank",
      rel: "noopener noreferrer",
      className:
        "text-link underline decoration-link/30 hover:decoration-link/60 transition-colors",
    },
    children
  );
}

import { marked } from "./vendor/marked.esm.js";
import DOMPurify from "./vendor/purify.es.mjs";

const SANITIZE = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: ["style", "form", "input", "button", "textarea", "select", "iframe", "object", "embed", "img", "svg", "math"],
  FORBID_ATTR: ["style", "srcset"],
  ALLOW_DATA_ATTR: false,
};

marked.setOptions({
  gfm: true,
  breaks: false,
});

function sanitize(html) {
  return DOMPurify.sanitize(html, SANITIZE);
}

export function renderMarkdown(source) {
  const html = marked.parse(String(source ?? ""), { async: false });
  return sanitize(html);
}

export function renderInlineMarkdown(source) {
  const html = marked.parseInline(String(source ?? ""), { async: false });
  return sanitize(html);
}

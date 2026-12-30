import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { buildAnalysisPrompt } from "../lib/prompts.js";

let renderMarkdown;
let renderInlineMarkdown;

before(async () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.DOMParser = dom.window.DOMParser;
  globalThis.Node = dom.window.Node;
  globalThis.Element = dom.window.Element;
  globalThis.HTMLElement = dom.window.HTMLElement;
  ({ renderMarkdown, renderInlineMarkdown } = await import("../public/markdown.js"));
});

describe("markdown report rendering", () => {
  it("renders GitHub-flavored headings, emphasis, lists, code, and quotes", () => {
    const html = renderMarkdown(
      [
        "### Stance & Setup Analysis",
        "",
        "Keep the **bar** over mid-foot and *brace*.",
        "",
        "- Sit between the hips",
        "- Drive the floor away",
        "",
        "1. Unrack",
        "2. Walk out",
        "",
        "Use `pause` at the chest.",
        "",
        "> Depth is the first standard.",
      ].join("\n"),
    );
    assert.match(html, /<h3>Stance &amp; Setup Analysis<\/h3>/);
    assert.match(html, /<strong>bar<\/strong>/);
    assert.match(html, /<em>brace<\/em>/);
    assert.match(html, /<ul>/);
    assert.match(html, /<ol>/);
    assert.match(html, /<code>pause<\/code>/);
    assert.match(html, /<blockquote>/);
    assert.doesNotMatch(html, /### Stance/);
  });

  it("strips raw HTML, scripts, and javascript links from model output", () => {
    const html = renderMarkdown(
      [
        "### Notes",
        "<script>alert(1)</script>",
        '<img src="x" onerror="alert(1)">',
        "[click](javascript:alert(1))",
        '<a href="https://example.com" onclick="alert(1)">safe</a>',
      ].join("\n\n"),
    );
    assert.match(html, /<h3>Notes<\/h3>/);
    assert.doesNotMatch(html, /<script/i);
    assert.doesNotMatch(html, /onerror/i);
    assert.doesNotMatch(html, /onclick/i);
    assert.doesNotMatch(html, /javascript:/i);
    assert.doesNotMatch(html, /<img/i);
  });

  it("renders cue markdown inline without wrapping paragraphs", () => {
    const html = renderInlineMarkdown("Brace **hard** before the descent.");
    assert.equal(html, "Brace <strong>hard</strong> before the descent.");
  });

  it("asks the model for GitHub-flavored Markdown section headings", () => {
    const prompt = buildAnalysisPrompt({
      lift: "squat",
      notes: "",
      telemetry: {},
      frames: [],
    });
    assert.match(prompt, /GitHub-flavored Markdown/);
    assert.match(prompt, /### section headings/);
  });
});

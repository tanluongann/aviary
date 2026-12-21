// The Markdown subset: what it renders, and — more importantly — what it refuses to. The parser returns
// data only; the renderer builds React elements, so these tests pin the tree and the link policy.

import { describe, expect, it } from "vitest";
import { parseMarkdown, safeHref, type Block, type Inline } from "../src/lib/markdown";

const inlineText = (nodes: Inline[]): string =>
  nodes
    .map((node) => {
      switch (node.kind) {
        case "text":
        case "code":
          return node.text;
        case "strong":
        case "em":
        case "del":
        case "link":
          return inlineText(node.children);
      }
    })
    .join("");

const blockText = (blocks: Block[]): string =>
  blocks
    .map((block) => {
      switch (block.kind) {
        case "p":
        case "heading":
          return inlineText(block.children);
        case "list":
          return block.items.map(inlineText).join(" ");
        case "quote":
          return blockText(block.blocks);
        case "code":
          return block.text;
        case "rule":
          return "";
        case "table":
          return [
            block.header.map(inlineText).join(" "),
            ...block.rows.map((row) => row.map(inlineText).join(" ")),
          ].join(" ");
      }
    })
    .join(" ");

describe("Markdown links are safe links", () => {
  it("keeps http, https and mailto", () => {
    expect(safeHref("https://example.com/doc")).toBe("https://example.com/doc");
    expect(safeHref("http://example.com")).toBe("http://example.com/");
    expect(safeHref("mailto:someone@example.com")).toBe("mailto:someone@example.com");
    expect(safeHref("  HTTPS://Example.com/A  ")).toBe("https://example.com/A");
  });

  it("refuses every other scheme, relative paths and obfuscated whitespace", () => {
    for (const bad of [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "/relative/path",
      "//example.com",
      "https://example.com/a b",
      "java\tscript:alert(1)",
      "https://example.com/\njavascript:alert(1)",
      "",
    ]) {
      expect(safeHref(bad), bad).toBeUndefined();
    }
  });
});

describe("parseMarkdown", () => {
  it("keeps paragraphs apart and leaves single newlines as text line breaks", () => {
    const blocks = parseMarkdown("one line\ntwo line\n\nsecond paragraph");
    expect(blocks.map((b) => b.kind)).toEqual(["p", "p"]);
    expect(blockText(blocks)).toBe("one line\ntwo line second paragraph");
  });

  it("reads emphasis, code and strikethrough", () => {
    const [block] = parseMarkdown("**bold** and *soft* and `a < b` and ~~gone~~");
    expect(block.kind).toBe("p");
    if (block.kind !== "p") return;
    expect(block.children.map((n) => n.kind)).toEqual(["strong", "text", "em", "text", "code", "text", "del"]);
    expect(inlineText(block.children)).toBe("bold and soft and a < b and gone");
  });

  it("does not turn arithmetic or names into emphasis", () => {
    expect(blockText(parseMarkdown("2 * 3 * 4 and snake_case_name"))).toBe("2 * 3 * 4 and snake_case_name");
    expect(blockText(parseMarkdown("** not bold **"))).toBe("** not bold **");
  });

  it("makes a safe link an anchor and leaves an unsafe one exactly as written", () => {
    const [safe] = parseMarkdown("read [the docs](https://example.com/doc) first");
    expect(safe.kind).toBe("p");
    if (safe.kind === "p") {
      const link = safe.children.find((n) => n.kind === "link");
      expect(link).toMatchObject({ kind: "link", href: "https://example.com/doc" });
    }
    const [unsafe] = parseMarkdown("[click](javascript:alert(1))");
    expect(unsafe).toMatchObject({ kind: "p", children: [{ kind: "text", text: "[click](javascript:alert(1))" }] });
  });

  it("never treats raw HTML as markup", () => {
    const blocks = parseMarkdown('<img src=x onerror="alert(1)">\n\n<script>alert(1)</script>');
    expect(blocks.map((b) => b.kind)).toEqual(["p", "p"]);
    expect(blockText(blocks)).toBe('<img src=x onerror="alert(1)"> <script>alert(1)</script>');
  });

  it("keeps a fenced block verbatim, with its language", () => {
    const blocks = parseMarkdown("before\n\n```bash\necho **not bold**\n# not a heading\n```\n\nafter");
    expect(blocks.map((b) => b.kind)).toEqual(["p", "code", "p"]);
    expect(blocks[1]).toEqual({ kind: "code", lang: "bash", text: "echo **not bold**\n# not a heading" });
    expect(blockText([blocks[1]])).toBe("echo **not bold**\n# not a heading");
  });

  it("reads headings and lists, ordered and not", () => {
    const blocks = parseMarkdown("# Title\n\n- one\n- two\n\n1. first\n2. second");
    expect(blocks[0]).toMatchObject({ kind: "heading", level: 1 });
    expect(blocks[1]).toMatchObject({ kind: "list", ordered: false });
    expect(blocks[2]).toMatchObject({ kind: "list", ordered: true, start: 1 });
    if (blocks[2].kind === "list") expect(blocks[2].items.map(inlineText)).toEqual(["first", "second"]);
  });

  it("parses a GFM table: an empty header cell, alignment and inline formatting in cells", () => {
    const source = [
      "| | v0.4 | v0.5 |",
      "|---|:---:|---:|",
      "| side wall / floor | 5 / 7 | **8 / 8** |",
      "| lap | `12 mm` | [spec](https://example.com) |",
    ].join("\n");
    const [block] = parseMarkdown(source);
    expect(block).toMatchObject({ kind: "table", align: ["left", "center", "right"] });
    if (block.kind !== "table") return;
    expect(block.header.map(inlineText)).toEqual(["", "v0.4", "v0.5"]);
    expect(block.rows).toHaveLength(2);
    expect(block.rows[0].map(inlineText)).toEqual(["side wall / floor", "5 / 7", "8 / 8"]);
    expect(block.rows[0][2]).toMatchObject([{ kind: "strong" }]);
    expect(block.rows[1][1]).toEqual([{ kind: "code", text: "12 mm" }]);
    expect(block.rows[1][2]).toEqual([
      { kind: "link", href: "https://example.com/", children: [{ kind: "text", text: "spec" }] },
    ]);
  });

  it("needs a matching delimiter row; otherwise the pipes stay text", () => {
    const [mismatch] = parseMarkdown("| a | b |\n| --- |");
    expect(mismatch.kind).toBe("p");
    const [noDashes] = parseMarkdown("| a | b |\n| - | - |");
    expect(noDashes.kind).toBe("p");
    const [notATable] = parseMarkdown("a | b\nnot a table");
    expect(notATable.kind).toBe("p");
  });

  it("pads short rows, drops extra cells, and keeps an escaped pipe inside a cell", () => {
    const source = [
      "a | b",
      "--- | ---",
      "| 1 |",
      "| 1 | 2 | 3 |",
      "| x \\| y | z |",
    ].join("\n");
    const [block] = parseMarkdown(source);
    expect(block.kind).toBe("table");
    if (block.kind !== "table") return;
    expect(block.header.map(inlineText)).toEqual(["a", "b"]);
    expect(block.rows.map((row) => row.map(inlineText))).toEqual([
      ["1", ""],
      ["1", "2"],
      ["x | y", "z"],
    ]);
  });

  it("ends the table at a blank line or a line that is not a row, and lets one interrupt a paragraph", () => {
    const source = "before\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nafter";
    const blocks = parseMarkdown(source);
    expect(blocks.map((block) => block.kind)).toEqual(["p", "table", "p"]);
    const [table] = parseMarkdown("| a | b |\n| --- | --- |\n| 1 | 2 |\n# heading\n| x | y |");
    expect(table.kind).toBe("table");
    if (table.kind === "table") expect(table.rows).toHaveLength(1);
    const next = parseMarkdown("| a | b |\n| --- | --- |\n| 1 | 2 |\n# heading");
    expect(next.map((block) => block.kind)).toEqual(["table", "heading"]);
  });

  it("never turns HTML in a cell into markup", () => {
    const [block] = parseMarkdown("| a | b |\n| --- | --- |\n| <script>alert(1)</script> | <b>x</b> |");
    expect(block.kind).toBe("table");
    if (block.kind !== "table") return;
    expect(block.rows[0][0]).toEqual([{ kind: "text", text: "<script>alert(1)</script>" }]);
    expect(block.rows[0][1]).toEqual([{ kind: "text", text: "<b>x</b>" }]);
  });

  it("honours a backslash escape and keeps an unclosed delimiter visible", () => {
    expect(blockText(parseMarkdown("\\*literal\\*"))).toBe("*literal*");
    expect(blockText(parseMarkdown("**unclosed"))).toBe("**unclosed");
    expect(blockText(parseMarkdown("`unclosed"))).toBe("`unclosed");
  });
});

// A safe, dependency-free Markdown subset for what an agent actually writes: paragraphs, headings,
// lists, quotes, rules, fenced code, GFM tables, and inline emphasis/code/links. It returns a tree;
// the renderer builds React elements, so raw HTML can never become markup. Only http(s) and mailto
// links survive — anything else stays the text the agent wrote, visible but not clickable.
//
// A table is a header row, an alignment row of the same width, and body rows; the renderer puts it in
// its own horizontal scroll box so a narrow pane scrolls sideways rather than wrapping columns badly.

export type Inline =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "strong"; children: Inline[] }
  | { kind: "em"; children: Inline[] }
  | { kind: "del"; children: Inline[] }
  | { kind: "link"; href: string; children: Inline[] };

export type Block =
  | { kind: "p"; children: Inline[] }
  | { kind: "heading"; level: number; children: Inline[] }
  | { kind: "list"; ordered: boolean; start?: number; items: Inline[][] }
  | { kind: "quote"; blocks: Block[] }
  | { kind: "code"; text: string; lang?: string }
  | { kind: "rule" }
  | { kind: "table"; align: TableAlign[]; header: Inline[][]; rows: Inline[][][] };

export type TableAlign = "left" | "center" | "right";

/** Nesting this deep is not a chat message; past it the syntax stays text rather than recursing. */
const MAX_DEPTH = 8;
const ESCAPABLE = "\\`*_{}[]()#+-.!~|>";

/**
 * A URL the window is willing to open. `javascript:`, `data:`, `vbscript:` and anything with control
 * characters or whitespace (which browsers strip in surprising places) is not one of them.
 */
export function safeHref(raw: string): string | undefined {
  const value = raw.trim();
  if (!value || /[\u0000-\u001f\u007f\s]/.test(value)) return undefined;
  if (!/^(https?:\/\/|mailto:)/i.test(value)) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

const pushText = (out: Inline[], text: string) => {
  if (!text) return;
  const last = out[out.length - 1];
  if (last?.kind === "text") last.text += text;
  else out.push({ kind: "text", text });
};

/** The next closing delimiter, ignoring one that is escaped. */
function findClosing(source: string, delim: string, from: number): number {
  let index = from;
  while ((index = source.indexOf(delim, index)) !== -1) {
    if (source[index - 1] === "\\") {
      index += delim.length;
      continue;
    }
    return index;
  }
  return -1;
}

function parseInline(source: string, allowLinks = true, depth = 0): Inline[] {
  const out: Inline[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];

    // a backslash makes the next punctuation literal, the way Markdown does
    if (ch === "\\" && i + 1 < source.length && ESCAPABLE.includes(source[i + 1])) {
      pushText(out, source[i + 1]);
      i += 2;
      continue;
    }

    if (ch === "`") {
      const run = /^`+/.exec(source.slice(i))?.[0] ?? "`";
      const end = findClosing(source, run, i + run.length);
      if (end === -1) {
        pushText(out, run);
        i += run.length;
        continue;
      }
      out.push({ kind: "code", text: source.slice(i + run.length, end) });
      i = end + run.length;
      continue;
    }

    if (ch === "*" || ch === "_" || ch === "~") {
      const doubled = source[i + 1] === ch && (ch === "*" || ch === "_" || ch === "~");
      const delim = doubled ? ch + ch : ch;
      // `_` inside a word is a name, not emphasis; a single `~` is a tilde
      if (ch === "_" && i > 0 && /\w/.test(source[i - 1])) {
        pushText(out, ch);
        i += 1;
        continue;
      }
      if (ch === "~" && !doubled) {
        pushText(out, ch);
        i += 1;
        continue;
      }
      const end = findClosing(source, delim, i + delim.length);
      if (end === -1) {
        pushText(out, delim);
        i += delim.length;
        continue;
      }
      const raw = source.slice(i + delim.length, end);
      // `a * b * c` is arithmetic, not emphasis: delimiters hug their text
      if (!raw.trim() || /^\s/.test(raw) || /\s$/.test(raw)) {
        pushText(out, delim);
        i += delim.length;
        continue;
      }
      if (depth >= MAX_DEPTH) {
        pushText(out, source.slice(i, end + delim.length));
        i = end + delim.length;
        continue;
      }
      const children = parseInline(raw, allowLinks, depth + 1);
      out.push({ kind: doubled ? (ch === "~" ? "del" : "strong") : "em", children });
      i = end + delim.length;
      continue;
    }

    if (ch === "[" && allowLinks) {
      const match = /^\[([^\]]*)\]\(([^)]*)\)/.exec(source.slice(i));
      if (match) {
        const [raw, label, url] = match;
        const href = safeHref(url);
        if (href === undefined) {
          // the words and the URL stay exactly as written; an unsafe link is never made clickable
          pushText(out, raw);
        } else {
          out.push({ kind: "link", href, children: parseInline(label, false, depth + 1) });
        }
        i += raw.length;
        continue;
      }
    }

    // ordinary text up to the next character that could start syntax
    let j = i + 1;
    while (j < source.length && !"\\`*_~[".includes(source[j])) j += 1;
    pushText(out, source.slice(i, j));
    i = j;
  }
  return out;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)\s*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*)$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}>\s?(.*)$/;
const LIST = /^ {0,3}([-*+]|(\d{1,9})[.)])\s+(.*)$/;
/** A GFM alignment cell: three or more dashes, with optional leading/trailing colons. */
const TABLE_DELIMITER = /^:?-{3,}:?$/;

const startsBlock = (line: string) =>
  FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || LIST.test(line);

/** A row needs a pipe that is not escaped; an escaped pipe is a cell's content. */
const hasUnescapedPipe = (line: string) => /(^|[^\\])\|/.test(line);

/** Split a table row into trimmed cells; the outer pipes are optional and `\|` stays for the inline parser. */
function tableCells(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\\" && text[i + 1] === "|") {
      current += "\\|";
      i += 1;
      continue;
    }
    if (ch === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

/** The table that starts at line `i`: a header row and an alignment row of the same width. */
function tableAt(lines: string[], i: number): { header: string[]; align: TableAlign[] } | undefined {
  const headerLine = lines[i];
  const delimiterLine = lines[i + 1];
  if (delimiterLine === undefined) return undefined;
  if (!hasUnescapedPipe(headerLine) || !hasUnescapedPipe(delimiterLine)) return undefined;
  const header = tableCells(headerLine);
  const delimiter = tableCells(delimiterLine);
  if (header.length === 0 || header.length !== delimiter.length) return undefined;
  const align: TableAlign[] = [];
  for (const cell of delimiter) {
    if (!TABLE_DELIMITER.test(cell)) return undefined;
    align.push(cell.startsWith(":") && cell.endsWith(":") ? "center" : cell.endsWith(":") ? "right" : "left");
  }
  return { header, align };
}

const startsBlockAt = (lines: string[], i: number) => startsBlock(lines[i]) || tableAt(lines, i) !== undefined;

export function parseMarkdown(source: string): Block[] {
  const lines = String(source ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1];
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith(marker)) {
        body.push(lines[i]);
        i += 1;
      }
      // an unclosed fence runs to the end, the way Markdown reads it
      if (i < lines.length) i += 1;
      blocks.push({ kind: "code", text: body.join("\n"), ...(fence[2] ? { lang: fence[2] } : {}) });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const text = heading[2].replace(/\s+#+\s*$/, "").trim();
      blocks.push({ kind: "heading", level: heading[1].length, children: parseInline(text) });
      i += 1;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ kind: "rule" });
      i += 1;
      continue;
    }

    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length) {
        const quoted = QUOTE.exec(lines[i]);
        if (!quoted) break;
        body.push(quoted[1]);
        i += 1;
      }
      blocks.push({ kind: "quote", blocks: parseMarkdown(body.join("\n")) });
      continue;
    }

    const list = LIST.exec(line);
    if (list) {
      const ordered = list[2] !== undefined;
      const items: Inline[][] = [];
      while (i < lines.length) {
        const item = LIST.exec(lines[i]);
        if (!item || (item[2] !== undefined) !== ordered) break;
        let text = item[3];
        i += 1;
        // a wrapped item line continues the item; a new marker or a blank line ends it
        while (i < lines.length && lines[i].trim() && !LIST.test(lines[i])) {
          text += `\n${lines[i].trim()}`;
          i += 1;
        }
        items.push(parseInline(text));
      }
      blocks.push({ kind: "list", ordered, ...(ordered ? { start: Number(list[2]) } : {}), items });
      continue;
    }

    const table = tableAt(lines, i);
    if (table) {
      const header = table.header.map((cell) => parseInline(cell));
      const rows: Inline[][][] = [];
      i += 2;
      // body rows run until a blank line, a line without a pipe, or another block
      while (i < lines.length) {
        const rowLine = lines[i];
        if (!rowLine.trim() || !hasUnescapedPipe(rowLine)) break;
        if (startsBlock(rowLine)) break;
        const cells = tableCells(rowLine);
        rows.push(table.header.map((_, column) => parseInline(cells[column] ?? "")));
        i += 1;
      }
      blocks.push({ kind: "table", align: table.align, header, rows });
      continue;
    }

    // a paragraph runs to the next blank line or block; single newlines stay as line breaks
    const body: string[] = [];
    while (i < lines.length && lines[i].trim() && !startsBlockAt(lines, i)) {
      body.push(lines[i]);
      i += 1;
    }
    blocks.push({ kind: "p", children: parseInline(body.join("\n")) });
  }

  return blocks;
}

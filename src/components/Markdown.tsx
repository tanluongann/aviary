// Markdown, rendered as React elements. Every string becomes a text node — there is no
// `dangerouslySetInnerHTML` here and no HTML parsing — so an agent that writes `<img onerror=…>` shows
// it as words. Links survived only if {@link safeHref} kept them; they open away from the window.
import { Fragment, type MouseEvent, type ReactNode } from "react";
import { parseMarkdown, type Block, type Inline, type TableAlign } from "../lib/markdown";
import { languageOf } from "../lib/highlight";
import { Code } from "./Code";

/** A newline inside a paragraph is a line break here: chat messages are written that way. */
function textRuns(text: string, key: string): ReactNode[] {
  return text.split("\n").flatMap((part, index) => (index === 0 ? [part] : [<br key={`${key}-b${index}`} />, part]));
}

/**
 * A link in an agent's message may open in the content panel instead of a new browser tab. A modified
 * click (Cmd/Ctrl/Shift) is the human asking the browser, not the panel, so it is left alone.
 */
function linkClick(href: string, onOpenLink?: (url: string) => void) {
  if (!onOpenLink || !/^https?:/i.test(href)) return undefined;
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpenLink(href);
  };
}

function inlineNodes(nodes: Inline[], key: string, onOpenLink?: (url: string) => void): ReactNode[] {
  return nodes.map((node, index) => {
    const k = `${key}-${index}`;
    switch (node.kind) {
      case "text":
        return <Fragment key={k}>{textRuns(node.text, k)}</Fragment>;
      case "code":
        return (
          <code key={k} className="code-inline">
            {node.text}
          </code>
        );
      case "strong":
        return <strong key={k}>{inlineNodes(node.children, k, onOpenLink)}</strong>;
      case "em":
        return <em key={k}>{inlineNodes(node.children, k, onOpenLink)}</em>;
      case "del":
        return <del key={k}>{inlineNodes(node.children, k, onOpenLink)}</del>;
      case "link":
        return (
          <a key={k} href={node.href} target="_blank" rel="noopener noreferrer" onClick={linkClick(node.href, onOpenLink)}>
            {inlineNodes(node.children, k, onOpenLink)}
          </a>
        );
    }
  });
}

const alignClass = (align: TableAlign | undefined) => (align === "center" ? "is-center" : align === "right" ? "is-right" : undefined);

function blockNodes(blocks: Block[], key: string, onOpenLink?: (url: string) => void): ReactNode[] {
  return blocks.map((block, index) => {
    const k = `${key}-${index}`;
    switch (block.kind) {
      case "p":
        return <p key={k}>{inlineNodes(block.children, k, onOpenLink)}</p>;
      case "heading":
        return (
          <p key={k} className={`md-heading md-heading-${block.level}`}>
            {inlineNodes(block.children, k, onOpenLink)}
          </p>
        );
      case "list": {
        const items = block.items.map((item, at) => (
          <li key={`${k}-i${at}`}>{inlineNodes(item, `${k}-i${at}`, onOpenLink)}</li>
        ));
        return block.ordered ? (
          <ol key={k} className="md-list" start={block.start}>
            {items}
          </ol>
        ) : (
          <ul key={k} className="md-list">
            {items}
          </ul>
        );
      }
      case "quote":
        return (
          <blockquote key={k} className="md-quote">
            {blockNodes(block.blocks, k, onOpenLink)}
          </blockquote>
        );
      case "code":
        return (
          <div key={k} className="md-code">
            <Code text={block.text} lang={languageOf(block.lang)} />
          </div>
        );
      case "rule":
        return <hr key={k} className="md-rule" />;
      case "table":
        return (
          <div key={k} className="md-table-wrap">
            <table className="md-table">
              <thead>
                <tr>
                  {block.header.map((cell, at) => (
                    <th key={at} scope="col" className={alignClass(block.align[at])}>
                      {inlineNodes(cell, `${k}-h${at}`, onOpenLink)}
                    </th>
                  ))}
                </tr>
              </thead>
              {block.rows.length > 0 && (
                <tbody>
                  {block.rows.map((row, r) => (
                    <tr key={r}>
                      {row.map((cell, at) => (
                        <td key={at} className={alignClass(block.align[at])}>
                          {inlineNodes(cell, `${k}-r${r}c${at}`, onOpenLink)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              )}
            </table>
          </div>
        );
    }
  });
}

export function Markdown({ text, onOpenLink }: { text: string; onOpenLink?: (url: string) => void }) {
  return <div className="bubble-md">{blockNodes(parseMarkdown(text), "md", onOpenLink)}</div>;
}

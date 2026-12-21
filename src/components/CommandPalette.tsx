// The command palette: one search over what the window can do and the conversations it holds. Every
// row is an action, an agent or a session; the keyboard is the primary way through it (arrows, enter,
// escape), with the mouse as a second. It is app chrome, not a conversation surface, so it stays
// neutral: the accent belongs to the agent whose transcript is open.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Icon, type IconName } from "../ui/Icon";
import { IconButton } from "../ui/primitives";
import { fuzzyQueryScore, type FuzzyField } from "../lib/fuzzy";

export type CommandGroup = "Actions" | "New session" | "New note" | "Agents" | "Tags" | "Sessions";

export interface CommandItem {
  id: string;
  group: CommandGroup;
  label: string;
  /** the quiet second line: an agent, a runtime, a time */
  detail?: string;
  /** a short word at the right edge: current, running, create */
  hint?: string;
  icon?: IconName;
  /** extra words the query may match; never displayed */
  keywords?: string;
  /** the agent's tags on an agent-linked row, so a tag query reaches it without repeating words */
  tags?: string[];
  /**
   * A row that narrows instead of acting: the palette puts this in the field and stays open. The
   * query is the filter — there is no second filter state to fall out of step with what is typed.
   */
  applyQuery?: string;
  run: () => void;
}

const GROUPS: CommandGroup[] = ["Actions", "New session", "New note", "Agents", "Tags", "Sessions"];
/** At rest the archive is a glance, not a wall; typing searches all of it. */
const SESSIONS_AT_REST = 8;
const MATCH_LIMIT = 50;

export function CommandPalette({ commands, onClose }: { commands: CommandItem[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const restore = useRef<HTMLElement | null>(null);

  const sections = useMemo(() => {
    const searching = query.trim().length > 0;
    if (!searching) {
      return GROUPS.map((group) => ({
        group,
        items: commands
          .filter((item) => item.group === group)
          .slice(0, group === "Sessions" ? SESSIONS_AT_REST : MATCH_LIMIT),
      })).filter((section) => section.items.length > 0);
    }
    const fields = (item: CommandItem): FuzzyField[] => {
      const tags = item.tags ?? [];
      return [
        { text: item.label, weight: 1 },
        { text: tags.map((tag) => `#${tag}`).join(" "), weight: 0.95 },
        { text: tags.join(" "), weight: 0.85 },
        { text: item.detail ?? "", weight: 0.65 },
        { text: item.keywords ?? "", weight: 0.45 },
      ];
    };
    // Fuzzy-match every term, rank all matches by score (best first), then keep the group sections
    // in the order their best row appeared. That makes the top row the best match overall while the
    // palette still reads as grouped sections; ties keep the authored order.
    const ranked = commands
      .map((item, order) => ({ item, order, score: fuzzyQueryScore(query, fields(item)) }))
      .filter((entry): entry is { item: CommandItem; order: number; score: number } => entry.score !== undefined)
      .sort((a, b) => b.score - a.score || a.order - b.order);
    const buckets = new Map<CommandGroup, CommandItem[]>();
    const order: CommandGroup[] = [];
    for (const { item } of ranked) {
      let bucket = buckets.get(item.group);
      if (!bucket) {
        bucket = [];
        buckets.set(item.group, bucket);
        order.push(item.group);
      }
      bucket.push(item);
    }
    return order.map((group) => ({ group, items: buckets.get(group)!.slice(0, MATCH_LIMIT) }));
  }, [commands, query]);
  const visible = useMemo(() => sections.flatMap((section) => section.items), [sections]);

  const index = Math.min(active, Math.max(0, visible.length - 1));

  // A new palette is a new search; the first row is the one under the cursor.
  useEffect(() => {
    setActive(0);
  }, [query]);

  // Focus the field, and give it back when the palette closes.
  useEffect(() => {
    restore.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    input.current?.focus();
    return () => restore.current?.focus?.();
  }, []);

  useEffect(() => {
    const node = list.current?.querySelector<HTMLElement>(`[data-index="${index}"]`);
    node?.scrollIntoView?.({ block: "nearest" });
  }, [index]);

  const run = (item: CommandItem | undefined) => {
    if (!item) return;
    // A tag row narrows the search: put `#tag` in the field and stay open, like typing it would.
    if (item.applyQuery !== undefined) {
      setQuery(item.applyQuery);
      setActive(0);
      input.current?.focus();
      return;
    }
    onClose();
    item.run();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((prev) => Math.min(prev + 1, Math.max(0, visible.length - 1)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((prev) => Math.max(0, prev - 1));
    } else if (event.key === "Home") {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActive(Math.max(0, visible.length - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      run(visible[index]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "Tab") {
      // the field is the whole surface: Tab stays in it rather than walking into the page behind
      event.preventDefault();
      input.current?.focus();
    }
  };

  let row = 0;
  return (
    <div
      className="palette-layer"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="palette" role="dialog" aria-modal="true" aria-label="command palette" onKeyDown={onKeyDown}>
        <div className="palette-field">
          <Icon name="search" size={16} />
          <input
            ref={input}
            role="combobox"
            aria-label="search and commands"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-autocomplete="list"
            aria-activedescendant={visible[index] ? `palette-option-${index}` : undefined}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search agents, sessions, commands…"
          />
          <IconButton
            icon="close"
            label="close command palette"
            onClick={onClose}
            className="palette-close"
          />
        </div>
        <div ref={list} className="palette-list" id="palette-list" role="listbox" aria-label="commands">
          {visible.length === 0 ? (
            <p className="palette-empty">no matches</p>
          ) : (
            sections.map(({ group, items }) => {
              return (
                <div key={group} role="group" aria-label={group.toLowerCase()} className="palette-group">
                  <p className="palette-group-label">{group.toLowerCase()}</p>
                  {items.map((item) => {
                    const at = row++;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        id={`palette-option-${at}`}
                        data-index={at}
                        role="option"
                        aria-selected={at === index}
                        className={`palette-row${at === index ? " is-active" : ""}`}
                        onMouseEnter={() => setActive(at)}
                        onClick={() => run(item)}
                      >
                        {item.icon && <Icon name={item.icon} size={16} className="palette-icon" />}
                        <span className="palette-text">
                          <span className="palette-label">{item.label}</span>
                          {item.detail && <span className="palette-detail">{item.detail}</span>}
                        </span>
                        {item.hint && <span className="palette-hint">{item.hint}</span>}
                      </button>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>
        <footer className="palette-foot" aria-hidden="true">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> move
          </span>
          <span>
            <kbd>↵</kbd> open
          </span>
          <span>
            <kbd>esc</kbd> close
          </span>
        </footer>
      </div>
    </div>
  );
}

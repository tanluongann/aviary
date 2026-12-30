import { Fragment, type ReactNode } from "react";
import type { Session } from "../types";
import { displayTitle, formatWaitingOn, isClosedSession, sessionStatusOf } from "../lib/derive";
import type { Unread } from "../lib/unread";
import { Icon } from "../ui/Icon";
import { SessionCloseButton } from "./SessionCloseButton";
import { SessionPinButton } from "./SessionPinButton";
import { SessionTime } from "./SessionTime";
import { StatusBadge } from "./StatusBadge";
import { UnreadMark } from "./UnreadMark";

/**
 * Column two. Same anatomy as the rail: a small glyph, a title, an age, then one meta line. There is
 * no lead box and no outlined chip — the row is a line of text on a surface, and only state that a
 * human must act on gets a colour (amber for a decision, rose for a missed deadline). A chat with
 * something new since the human looked is the third: a heavier title and a mark at the end of the
 * meta line (DESIGN.md › Unread).
 */
export type TreeThread = "through" | "to";

export function SessionRow({
  session,
  selected,
  runtimeLabel,
  onSelect,
  now,
  thread,
  onHover,
  unread,
  privateLabel,
  pinned = false,
  onTogglePin,
  onToggleClosed,
  untitledLabel,
}: {
  session: Session;
  selected: boolean;
  /** set only when the agent runs in more than one place, so the row says which one answered */
  runtimeLabel?: string;
  onSelect: () => void;
  now: Date;
  /** the active parent-to-row thread: "through" above the active row, "to" on it */
  thread?: TreeThread;
  /** transient pointer/focus highlight for the tree thread; null when the row loses it */
  onHover?: (sessionId: string | null) => void;
  /** something happened here since the human looked; absent when nothing did */
  unread?: Unread;
  /** this chat is marked NSFW/intimate for the signed-in person; shows a small lock on the glyph */
  privateLabel?: string;
  /** this chat is in the pinned shelf; the pin stays visible in its row */
  pinned?: boolean;
  /** pin or unpin from the rail; absent when the window has no pin store */
  onTogglePin?: () => void;
  /** close or reopen this chat from the rail; resolves false when the harness refuses */
  onToggleClosed?: (closed: boolean) => Promise<boolean>;
  /** what an untitled row reads as; defaults to the session fallback */
  untitledLabel?: string;
}) {
  const waiting = formatWaitingOn(session.waitingOn, now);
  // thinking for a turn, working for a background task that outlived it; a projection without
  // progress simply has no task to report
  const state = sessionStatusOf(session, now);
  const isTask = session.origin === "task";
  const failed = Boolean(session.lastError);
  const wantsHuman = failed || session.approvals.length > 0 || waiting?.overdue === true;
  const lead = isTask ? "branch" : wantsHuman ? "alert" : "thread";
  // a session the harness has not named yet (one made a moment ago) says so quietly, in the same words
  const untitled = !session.title?.trim();
  const fresh = unread?.fresh === true;
  const closed = isClosedSession(session);
  const facts: ReactNode[] = [];
  if (runtimeLabel) facts.push(<span className="rt-kind">{runtimeLabel}</span>);
  if (session.primary) facts.push(<span className="tag tag-primary">main</span>);
  if (isTask) facts.push(<span className="tag">task</span>);
  if (state.label) facts.push(<StatusBadge label={state.label} tone={state.tone} />);
  if (failed) facts.push(<span className="overdue">turn failed</span>);
  if (session.approvals.length > 0) facts.push(<span className="attention">needs a decision</span>);
  if (waiting) facts.push(<span className={waiting.overdue ? "overdue" : ""}>{waiting.text}</span>);
  // a self session has no harness facts; its newest line is the one thing the row can say
  const shownFacts: ReactNode[] = facts.length
    ? facts
    : session.preview
      ? [<span key="preview" className="row-preview">{session.preview}</span>]
      : [];
  const rowFacts: ReactNode[] = closed
    ? [<span key="closed" className="chip chip-muted">closed</span>, ...shownFacts]
    : shownFacts;

  return (
    <li className="session-row-item">
      {thread && <span className={`tree-thread is-${thread}`} aria-hidden="true" />}
      <div className={`session-row-line${selected ? " is-selected" : ""}`}>
        <button
          type="button"
          className={`row session-row ${selected ? "is-selected" : ""} ${session.primary ? "is-primary" : ""} ${isTask ? "is-task" : ""}`}
          aria-current={selected ? "true" : undefined}
          data-testid={`session-${session.id}`}
          onClick={onSelect}
          onMouseEnter={() => onHover?.(session.id)}
          onMouseLeave={() => onHover?.(null)}
          onFocus={() => onHover?.(session.id)}
          onBlur={() => onHover?.(null)}
        >
          <span className={`row-lead${privateLabel ? " has-private" : ""}`} aria-hidden="true">
            <Icon name={lead} size={14} />
            {privateLabel && (
              <span className="private-badge row-lead-private" data-testid={`session-private-${session.id}`} title={`private chat — ${privateLabel}`}>
                <Icon name="lock" size={9} />
              </span>
            )}
          </span>
          <span className={`row-body ${fresh ? "has-unread" : ""}`}>
            {privateLabel && <span className="sr-only">private chat</span>}
            <span className="row-title-line">
              <span className={`row-title ${untitled ? "is-untitled" : ""} ${fresh ? "is-unread" : ""}`}>
                {untitled && untitledLabel ? untitledLabel : displayTitle(session.title)}
              </span>
            </span>
            <SessionTime session={session} now={now} className="row-time" />
            <span className="row-sub">
              {rowFacts.map((fact, index) => (
                <Fragment key={index}>
                  {index > 0 && (
                    <span className="row-dot" aria-hidden="true">
                      ·
                    </span>
                  )}
                  {fact}
                </Fragment>
              ))}
            </span>
            <UnreadMark unread={unread} testId={`unread-${session.id}`} />
          </span>
        </button>
        {(onTogglePin || onToggleClosed) && (
          <div className="session-actions">
            {onTogglePin && (
              <SessionPinButton
                pinned={pinned}
                title={displayTitle(session.title)}
                onToggle={onTogglePin}
                testId={`session-pin-${session.id}`}
              />
            )}
            {onToggleClosed && (
              <SessionCloseButton
                closed={session.closed === true}
                title={displayTitle(session.title)}
                blocked={session.closed !== true && session.status === "running"}
                onToggle={onToggleClosed}
                testId={`session-close-${session.id}`}
              />
            )}
          </div>
        )}
      </div>
    </li>
  );
}

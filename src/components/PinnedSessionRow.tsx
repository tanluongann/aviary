import type { Agent, Runtime, Session } from "../types";
import { displayTitle, formatWaitingOn, sessionStatusOf } from "../lib/derive";
import { resolveAvatar } from "../lib/theme";
import type { Unread } from "../lib/unread";
import { Avatar } from "../ui/Avatar";
import { SessionCloseButton } from "./SessionCloseButton";
import { SessionPinButton } from "./SessionPinButton";
import { SessionTime } from "./SessionTime";
import { StatusBadge } from "./StatusBadge";
import { UnreadMark } from "./UnreadMark";

/** One resolved pinned session: the rail shows its agent's face, title, age and state in a compact row. */
export interface PinnedSessionEntry {
  scope: string;
  agent: Agent;
  runtime: Runtime;
  session: Session;
}

export function PinnedSessionRow({
  entry,
  selected,
  now,
  unread,
  privateLabel,
  onSelect,
  onTogglePin,
  onToggleClosed,
}: {
  entry: PinnedSessionEntry;
  selected: boolean;
  now: Date;
  unread?: Unread;
  /** truthy when the session is sensitive for this person; the aura is the whole visible cue */
  privateLabel?: string;
  onSelect: () => void;
  onTogglePin?: () => void;
  /** close or reopen this chat from the shelf; resolves false when the harness refuses */
  onToggleClosed?: (closed: boolean) => Promise<boolean>;
}) {
  const { agent, runtime, session } = entry;
  const avatar = resolveAvatar(agent);
  const waiting = formatWaitingOn(session.waitingOn, now);
  const state = sessionStatusOf(session, now);
  const failed = Boolean(session.lastError);
  const untitled = !session.title?.trim();
  const fresh = unread?.fresh === true;
  const title = displayTitle(session.title);
  // the second line is the one fact a human acts on when there is one; otherwise the session's state
  const fact = failed ? (
    <span className="overdue">turn failed</span>
  ) : session.approvals.length > 0 ? (
    <span className="attention">needs a decision</span>
  ) : waiting?.overdue ? (
    <span className="overdue">{waiting.text}</span>
  ) : state.label ? (
    <StatusBadge label={state.label} tone={state.tone} />
  ) : null;

  return (
    <li className="rail-pinned-item">
      <div className={`rail-pinned-row${selected ? " is-selected" : ""}`}>
        <button
          type="button"
          className={`row pinned-row${selected ? " is-selected" : ""}`}
          aria-current={selected ? "true" : undefined}
          data-testid={`pinned-session-${session.id}`}
          onClick={onSelect}
        >
          <span className="avatar-wrap pinned-avatar">
            <Avatar
              name={agent.name}
              seed={agent.id}
              hue={avatar.hue}
              initials={avatar.initials}
              image={avatar.image}
              aura={Boolean(privateLabel)}
              testId={`pinned-avatar-${agent.id}`}
            />
            <span className={`presence ${runtime.reachable ? "dot-on" : "dot-off"}`} aria-hidden="true" />
          </span>
          <span className="pinned-body">
            <span className="pinned-title-line">
              {privateLabel && <span className="sr-only">private chat</span>}
              <span className={`pinned-title${untitled ? " is-untitled" : ""}${fresh ? " is-unread" : ""}`}>
                {title}
              </span>
              <UnreadMark unread={unread} testId={`pinned-unread-${session.id}`} />
              <SessionTime session={session} now={now} className="pinned-time" />
            </span>
            <span className="pinned-meta">
              <span className="pinned-agent">{agent.name}</span>
              {fact && (
                <>
                  <span className="row-dot" aria-hidden="true">
                    ·
                  </span>
                  {fact}
                </>
              )}
            </span>
          </span>
        </button>
        {(onTogglePin || onToggleClosed) && (
          <div className="session-actions">
            {onTogglePin && (
              <SessionPinButton
                pinned
                title={title}
                onToggle={onTogglePin}
                testId={`pinned-unpin-${session.id}`}
                className="pinned-pin"
              />
            )}
            {onToggleClosed && (
              <SessionCloseButton
                closed={session.closed === true}
                title={title}
                blocked={session.closed !== true && session.status === "running"}
                onToggle={onToggleClosed}
                testId={`pinned-close-${session.id}`}
                className="pinned-close"
              />
            )}
          </div>
        )}
      </div>
    </li>
  );
}

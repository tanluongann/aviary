import { useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import type { Agent, CurrentUser, Runtime, Session } from "../types";
import { agentStatus, isClosedSession, sortSessions } from "../lib/derive";
import { noteScope } from "../lib/notes";
import { readKey, type Unread } from "../lib/unread";
import { DEFAULT_USER } from "../lib/identity";
import { resolveAvatar, type Scheme } from "../lib/theme";
import { Avatar } from "../ui/Avatar";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/primitives";
import { Switch } from "../ui/Switch";
import { SessionRow } from "./SessionRow";
import { PinnedSessionRow, type PinnedSessionEntry } from "./PinnedSessionRow";
import { RuntimeMeta } from "./AgentIdentity";
import { StatusBadge } from "./StatusBadge";
import { UnreadMark } from "./UnreadMark";

/** How many sessions of one agent are worth showing before the list becomes a wall. */
const VISIBLE = 6;

/** Disclosure motion is deliberately quick: enough to show where the rows came from, never a wait. */
const COLLAPSE_OPEN_MS = 160;
const COLLAPSE_CLOSE_MS = 130;

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** A short height/opacity disclosure: enters once, lingers only for the close animation, then unmounts. */
function RailCollapse({ open, children }: { open: boolean; children: ReactNode }) {
  const [present, setPresent] = useState(open);
  const [phase, setPhase] = useState<"open" | "entering" | "closing">(open ? "open" : "closing");
  const first = useRef(true);
  const timer = useRef<number>();
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (timer.current !== undefined) {
      window.clearTimeout(timer.current);
      timer.current = undefined;
    }
    if (open) {
      if (prefersReducedMotion()) {
        setPresent(true);
        setPhase("open");
        return;
      }
      setPresent(true);
      setPhase("entering");
      timer.current = window.setTimeout(() => {
        timer.current = undefined;
        setPhase("open");
      }, COLLAPSE_OPEN_MS);
    } else if (present) {
      if (prefersReducedMotion()) {
        setPresent(false);
        setPhase("closing");
        return;
      }
      setPhase("closing");
      timer.current = window.setTimeout(() => {
        timer.current = undefined;
        setPresent(false);
        setPhase("closing");
      }, COLLAPSE_CLOSE_MS);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps -- present is read only on a closing edge
  useEffect(() => () => {
    if (timer.current !== undefined) window.clearTimeout(timer.current);
  }, []);
  if (!present) return null;
  return (
    <div
      className={`rail-collapse${phase === "entering" ? " is-entering" : phase === "closing" ? " is-closing" : ""}`}
      aria-hidden={phase === "closing" ? true : undefined}
    >
      <div className="rail-collapse-inner">{children}</div>
    </div>
  );
}

/** The flock that shows up while the real one is answering. Clearly placeholder names, never real agents. */
const WAKING_NAMES = [
  "Ada Byte",
  "Kernel Panic",
  "Sudo Sue",
  "Moxie Marlow",
  "Nibbles",
  "Hexley",
  "Bramble",
  "Vector Vince",
  "Glitch McGee",
  "Cache Monet",
  "Cron Job",
  "Segfault Sally",
  "Null Pointer",
  "Turing Complete",
  "Robin Bytes",
  "Wren Again",
  "Finch Me If You Can",
  "Magpie Data",
  "Puffin Cloud",
  "Heron Call",
  "Bashful",
  "Fork Bomb",
  "Quokka",
  "Promptina",
  "Token Toby",
];

/** Six names, shuffled once per rail mount so every first load has a different flock. */
function wakingNames(count = 6): string[] {
  const pool = [...WAKING_NAMES];
  for (let index = pool.length - 1; index > 0; index -= 1) {
    const other = Math.floor(Math.random() * (index + 1));
    [pool[index], pool[other]] = [pool[other], pool[index]];
  }
  return pool.slice(0, count);
}

type Entry = { session: Session; runtime: Runtime };

/**
 * One column, the way current harnesses do it: a list of agents, each a disclosure that opens its own
 * sessions. There is no separate session pane — the reading column takes that width, and a phone needs
 * one screen fewer (the sheet is gone).
 *
 * Sessions are *not* a tree (SPEC §2.5): an agent's sessions are flat inside its group, primary pinned
 * first, tasks indented one step. A runtime is a choice, so it is named in the group's meta line and
 * only appears per session when the agent runs in more than one place.
 */
export function AgentTree({
  agents,
  sessions,
  selectedAgent,
  selectedSession,
  attention,
  expanded,
  error,
  loading = false,
  onToggle,
  onSelect,
  onCreate,
  creating,
  now,
  hidden,
  inert = false,
  unread,
  sessionUnread,
  user = DEFAULT_USER,
  scheme,
  onToggleScheme,
  onOpenAccount,
  onOpenSettings,
  onOpenCommand,
  onOpenAgent,
  privacyMode = "private",
  onTogglePrivacy,
  privateAgents,
  sensitiveSessions,
  pinned,
  pinnedScopes,
  onTogglePin,
  onToggleClosed,
  onToggleNotePin,
  onToggleNoteClosed,
  showLabel = true,
  collapsed = false,
  topStrip = false,
  onExpand,
  notes,
  notesAvailable = false,
  notesOpen = false,
  selectedNote,
  notesLoading = false,
  notesError,
  noteCreating = false,
  onToggleNotes,
  onSelectNote,
  onCreateNote,
  onOpenUserPage,
}: {
  agents: Agent[];
  sessions: Record<string, Session[]>;
  selectedAgent?: string;
  selectedSession?: string;
  attention: Record<string, number>;
  expanded: Set<string>;
  error?: string;
  /** the first fleet read has not answered: an open group says loading, never "no sessions" */
  loading?: boolean;
  onToggle: (agentId: string) => void;
  onSelect: (agentId: string, runtimeId: string, sessionId: string) => void;
  /** ask a runtime that advertises `createSession` for a new one; absent when the connector cannot */
  onCreate?: (agentId: string, runtimeId: string) => void;
  /** `${agentId}/${runtimeId}` while a harness is making a session */
  creating?: string;
  now: Date;
  /** the phone's detail screen is over the tree, so the tree is off-screen, not merely behind it */
  hidden?: boolean;
  /** the phone's detail pane is over the tree: keep it visible behind the push, but out of reach */
  inert?: boolean;
  /** the signed-in human, in the rail's footer: the window is theirs */
  user?: CurrentUser;
  /** per agent: the rail's total of what is new since the human looked */
  unread?: Record<string, Unread>;
  /** per chat, keyed by `readKey`: the agent's total is the sum of its open chats */
  sessionUnread?: Record<string, Unread>;
  scheme?: Scheme;
  onToggleScheme?: () => void;
  /** the rail's user block opens the account/settings page */
  onOpenAccount?: () => void;
  onOpenSettings?: () => void;
  /** open the command palette from the rail's search control */
  onOpenCommand?: () => void;
  /** open the agent-level page from the row's more action */
  onOpenAgent?: (agentId: string) => void;
  /** public mode hides sensitive sessions from every list; private shows everything */
  privacyMode?: "private" | "public";
  onTogglePrivacy?: () => void;
  /** agent id -> it has at least one sensitive session (for the private-mode avatar aura) */
  privateAgents?: Record<string, boolean>;
  /** session scope (`readKey`) -> private label, for the lock on a session's glyph */
  sensitiveSessions?: Record<string, string>;
  /** pinned sessions resolved against the visible fleet, in this person's pin order */
  pinned?: PinnedSessionEntry[];
  /** every pinned scope, so a pinned row also shows its state inside its agent's group */
  pinnedScopes?: string[];
  /** pin or unpin a session from the rail's rows and its pinned shelf */
  onTogglePin?: (agentId: string, runtimeId: string, sessionId: string) => void;
  /** close or reopen a session from the rail's rows and its pinned shelf */
  onToggleClosed?: (agentId: string, runtimeId: string, sessionId: string, closed: boolean) => Promise<boolean>;
  /** pin or unpin a note to self from the rail's notes group and its pinned shelf */
  onToggleNotePin?: (noteId: string) => void;
  /** close or reopen a note to self from the notes group and its pinned shelf */
  onToggleNoteClosed?: (noteId: string, closed: boolean) => Promise<boolean>;
  showLabel?: boolean;
  /** avatar-only strip: the rail shows agents, never session rows */
  collapsed?: boolean;
  /** leave the top strip for the fixed rail toggle and, on macOS, the window drag handle */
  topStrip?: boolean;
  /** open the rail from its avatar strip (the top toggle is owned by the caller) */
  onExpand?: () => void;
  /** the signed-in human's own sessions (notes to self), listed under their avatar */
  notes?: Session[];
  /** the bridge serves notes; when false the user block keeps its account-only behaviour */
  notesAvailable?: boolean;
  notesOpen?: boolean;
  selectedNote?: string;
  notesLoading?: boolean;
  notesError?: string;
  noteCreating?: boolean;
  onToggleNotes?: () => void;
  onSelectNote?: (id: string) => void;
  onCreateNote?: () => void;
  /** open the signed-in person's own page (notes shelf + display name) from the row's more action */
  onOpenUserPage?: () => void;
}) {
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    if (nav.current) nav.current.inert = inert;
  }, [inert]);
  const pinnedEntries = pinned ?? [];
  const pinnedSet = new Set(pinnedScopes ?? []);
  for (const entry of pinnedEntries) pinnedSet.add(entry.scope);
  const [showAll, setShowAll] = useState<Set<string>>(new Set());
  // The tree's one transient state: the row under the pointer (or keyboard focus). Selection is not
  // duplicated here — it lives in App; this only moves the guide's active thread while the pointer or
  // focus is elsewhere, and drops back to the selected row when it leaves.
  const [hoveredSession, setHoveredSession] = useState<string | null>(null);
  /** the placeholder flock shown only until the first real roster lands */
  const [waking] = useState(() => wakingNames());
  /** the notes-to-self group shows six rows before it offers the rest, like an agent's sessions */
  const [showAllNotes, setShowAllNotes] = useState(false);
  /** closed notes stay off the rail's open list until the closed filter is switched on, like a chat */
  const [showClosedNotes, setShowClosedNotes] = useState(false);
  /** the notes group in the list is the signed-in person's own shelf; the footer stays account/settings */
  const notesMode = Boolean(notesAvailable && onToggleNotes);
  /** single-click on the bottom user avatar waits briefly so a double-click can toggle privacy instead */
  const userClickTimer = useRef<number>();
  useEffect(() => () => {
    if (userClickTimer.current !== undefined) window.clearTimeout(userClickTimer.current);
  }, []);
  const onUserAvatarClick = (event: ReactMouseEvent<HTMLSpanElement>) => {
    if (!onOpenAccount) return;
    event.stopPropagation();
    if (userClickTimer.current !== undefined) window.clearTimeout(userClickTimer.current);
    userClickTimer.current = window.setTimeout(() => {
      userClickTimer.current = undefined;
      onOpenAccount();
    }, 220);
  };
  const onUserAvatarDoubleClick = (event: ReactMouseEvent<HTMLSpanElement>) => {
    event.stopPropagation();
    if (userClickTimer.current !== undefined) {
      window.clearTimeout(userClickTimer.current);
      userClickTimer.current = undefined;
    }
    onTogglePrivacy?.();
  };
  const userAvatar = (
    <span
      className="rail-user-avatar"
      onClick={onUserAvatarClick}
      onDoubleClick={onUserAvatarDoubleClick}
      title={onTogglePrivacy ? "double-click to switch private/public mode" : undefined}
      data-testid="rail-user-avatar"
    >
      <Avatar name={user.name} seed={user.id} image={user.avatar} aura={privacyMode === "private"} />
    </span>
  );
  const noteList = notes ?? [];
  const openNotes = noteList.filter((note) => !isClosedSession(note));
  const closedNoteCount = noteList.length - openNotes.length;
  const listedNotes = showClosedNotes ? noteList : openNotes;
  const shownNotes = showAllNotes ? listedNotes : listedNotes.slice(0, VISIBLE);
  const hiddenNotes = listedNotes.length - shownNotes.length;
  useEffect(() => {
    if (closedNoteCount === 0 && showClosedNotes) setShowClosedNotes(false);
  }, [closedNoteCount, showClosedNotes]);
  const activeNote =
    hoveredSession && shownNotes.some((note) => note.id === hoveredSession)
      ? hoveredSession
      : selectedNote && shownNotes.some((note) => note.id === selectedNote)
        ? selectedNote
        : undefined;
  const activeNoteIndex = activeNote ? shownNotes.findIndex((note) => note.id === activeNote) : -1;
  /** The signed-in person is a group in the tree, like an agent: their avatar, a + for a new note, and
   *  their note threads underneath — never a harness agent, so no presence, status or unread. */
  const collapsedSelf = notesMode ? (
    <li className="rail-collapsed-self-item">
      <button
        type="button"
        className={`rail-collapsed-item${selectedNote ? " is-active" : ""}`}
        aria-label={`${user.name} — notes to self`}
        aria-current={selectedNote ? "true" : undefined}
        title={noteList.length ? `${user.name} — notes to self · ${noteList.length} note${noteList.length === 1 ? "" : "s"}` : "notes to self"}
        data-testid="collapsed-self"
        onClick={() => {
          onExpand?.();
          if (!notesOpen) onToggleNotes?.();
          const first = openNotes[0];
          if (!selectedNote && first) onSelectNote?.(first.id);
        }}
      >
        <span className="rail-user-avatar">
          <Avatar
            name={user.name}
            seed={user.id}
            image={user.avatar}
            testId="collapsed-self-avatar"
            aura={privacyMode === "private"}
          />
        </span>
      </button>
    </li>
  ) : null;
  const notesGroup = notesMode ? (
    <li className="rail-agent rail-self" data-testid="rail-self" data-open={notesOpen}>
      <div className="rail-agent-row">
        <button
          type="button"
          className="row rail-agent-btn"
          onClick={onToggleNotes}
          aria-label={`${user.name} — notes to self`}
          aria-expanded={notesOpen}
          aria-controls="rail-notes-panel"
          title="notes to self"
          data-testid="rail-self-btn"
        >
          <span className="rail-user-avatar">
            <Avatar name={user.name} seed={user.id} image={user.avatar} testId="rail-self-avatar" />
          </span>
          <span className="row-body">
            <span className="row-title-line">
              <span className="row-title">{user.name}</span>
            </span>
            <span className="row-sub">
              notes to self
              {noteList.length ? ` · ${noteList.length} note${noteList.length === 1 ? "" : "s"}` : ""}
            </span>
          </span>
        </button>
        {(onCreateNote || onOpenUserPage) && (
          <div className="agent-actions">
            {onCreateNote && (
              <button
                type="button"
                className="agent-new"
                aria-label="new note"
                title="new note"
                aria-busy={noteCreating || undefined}
                disabled={noteCreating}
                data-testid="new-note"
                onClick={onCreateNote}
              >
                <Icon name="plus" size={15} />
              </button>
            )}
            {onOpenUserPage && (
              <button
                type="button"
                className="agent-more"
                aria-label={`open ${user.name} page`}
                title={`Open ${user.name} page`}
                data-testid="user-more"
                onClick={onOpenUserPage}
              >
                <Icon name="more" size={16} />
              </button>
            )}
          </div>
        )}
        <button
          type="button"
          className="agent-twisty"
          aria-label={notesOpen ? "hide notes" : "show notes"}
          aria-expanded={notesOpen}
          aria-controls="rail-notes-panel"
          data-testid="notes-twisty"
          onClick={onToggleNotes}
        >
          <Icon name="chevron" size={14} className={`twisty ${notesOpen ? "is-open" : ""}`} />
        </button>
      </div>
      <RailCollapse open={notesOpen}>
        <div className="tree-sessions rail-notes" id="rail-notes-panel" data-testid="rail-notes">
          {notesError && (
            <p className="rail-notes-error" role="alert">
              {notesError}
            </p>
          )}
          {notesLoading && noteList.length === 0 ? (
            <p
              className="empty tree-empty tree-loading"
              role="status"
              aria-live="polite"
              data-testid="loading-notes"
            >
              loading notes…
            </p>
          ) : noteList.length === 0 ? (
            !notesError && (
              <p className="empty tree-empty" data-testid="no-notes">
                no notes yet
              </p>
            )
          ) : shownNotes.length === 0 ? (
            <p className="empty tree-empty" data-testid="no-open-notes">
              no open notes
            </p>
          ) : (
            <ul className="session-list" aria-label="notes to self">
              {shownNotes.map((note, index) => (
                <SessionRow
                  key={note.id}
                  session={note}
                  selected={note.id === selectedNote}
                  thread={index === activeNoteIndex ? "to" : index < activeNoteIndex ? "through" : undefined}
                  onHover={setHoveredSession}
                  privateLabel={sensitiveSessions?.[noteScope(note.id)]}
                  pinned={pinnedSet.has(noteScope(note.id))}
                  onTogglePin={onToggleNotePin ? () => onToggleNotePin(note.id) : undefined}
                  onToggleClosed={
                    onToggleNoteClosed ? (closed) => onToggleNoteClosed(note.id, closed) : undefined
                  }
                  untitledLabel="Untitled note"
                  onSelect={() => onSelectNote?.(note.id)}
                  now={now}
                />
              ))}
            </ul>
          )}
          {hiddenNotes > 0 && (
            <button type="button" className="tree-more" onClick={() => setShowAllNotes(true)}>
              {hiddenNotes} more
            </button>
          )}
          {closedNoteCount > 0 && (
            <div className="rail-notes-closed">
              <Switch
                className="agent-closed"
                checked={showClosedNotes}
                onChange={setShowClosedNotes}
                testId="notes-closed"
              >
                closed ({closedNoteCount})
              </Switch>
            </div>
          )}
        </div>
      </RailCollapse>
    </li>
  ) : null;

  return (
    <nav
      ref={nav}
      className={`rail${collapsed ? " is-collapsed" : ""}`}
      aria-label="agents"
      hidden={hidden}
      aria-hidden={inert ? true : undefined}
    >
      {/* The top strip reserves the top-left toggle seat (and, on macOS, the window drag handle and
          traffic-light gap); the toggle itself is rendered above the panes in App so it stays in the
          same place whichever way the rail is set. */}
      {topStrip && <div className="rail-top" aria-hidden="true" />}
      {/* the visible lockup is gone; the heading stays for the landmark and assistive tech */}
      <h2 className="sr-only">agents</h2>
      {collapsed ? (
        <>
          {error ? (
            <p role="alert" className="rail-collapsed-error" title={error}>
              <Icon name="alert" size={16} />
              <span className="sr-only">{error}</span>
            </p>
          ) : null}
          {loading && agents.length === 0 ? (
            <div className="rail-collapsed-skeleton" role="status" aria-live="polite" data-testid="loading-agents">
              <span className="sr-only">loading agents…</span>
              {waking.map((name) => (
                <span key={name} aria-hidden="true" />
              ))}
            </div>
          ) : (
            <ul className="rail-collapsed-list">
              {collapsedSelf}
              {agents.map((agent) => {
                const entries: Entry[] = agent.runtimes.flatMap((runtime) =>
                  (sessions[`${agent.id}/${runtime.id}`] ?? []).map((session) => ({ session, runtime })),
                );
                const byId = new Map(entries.map((entry) => [entry.session.id, entry]));
                const ordered = sortSessions(entries.map((entry) => entry.session)).map(
                  (session) => byId.get(session.id) as Entry,
                );
                const status = agentStatus(agent, ordered.map((entry) => entry.session), now);
                const count = attention[agent.id] ?? 0;
                const fresh = unread?.[agent.id];
                const broken = agent.runtimes.every((runtime) => !runtime.reachable);
                const avatar = resolveAvatar(agent);
                const marks = [
                  status.label,
                  fresh?.fresh ? (fresh.count > 0 ? `${fresh.count} unread` : "new activity") : "",
                  count > 0 ? `${count} needing attention` : "",
                ].filter(Boolean);
                const label = `${agent.name} — ${marks.join(", ")}`;
                const active = selectedAgent === agent.id;
                return (
                  <li key={agent.id}>
                    <button
                      type="button"
                      className={`rail-collapsed-item${active ? " is-active" : ""}`}
                      aria-label={label}
                      aria-current={active ? "true" : undefined}
                      title={label}
                      data-testid={`collapsed-agent-${agent.id}`}
                      onClick={() => {
                        onExpand?.();
                        if (!expanded.has(agent.id)) onToggle(agent.id);
                        const first = ordered[0];
                        if (!active && first) onSelect(agent.id, first.runtime.id, first.session.id);
                      }}
                    >
                      <span className="avatar-wrap">
                        <Avatar
                          name={agent.name}
                          seed={agent.id}
                          hue={avatar.hue}
                          initials={avatar.initials}
                          image={avatar.image}
                          aura={privacyMode === "private" && Boolean(privateAgents?.[agent.id])}
                        />
                        <span className={`presence ${broken ? "dot-off" : "dot-on"}`} aria-hidden="true" />
                      </span>
                      {count > 0 && (
                        <span
                          className="badge rail-collapsed-attention"
                          data-testid={`attention-${agent.id}`}
                          title={`${count} needing attention`}
                        >
                          {count}
                        </span>
                      )}
                      <UnreadMark unread={fresh} testId={`unread-${agent.id}`} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {showLabel && onOpenAccount && (
            <div className="rail-collapsed-foot">
              <button
                type="button"
                className="rail-collapsed-account"
                onClick={onOpenAccount}
                aria-label="your account"
                title={`${user.name} — account & settings`}
                data-testid="rail-user"
              >
                <span className="rail-user-avatar">
                  <Avatar
                    name={user.name}
                    seed={user.id}
                    image={user.avatar}
                    aura={privacyMode === "private"}
                  />
                </span>
              </button>
            </div>
          )}
        </>
      ) : (
      <>
      {pinnedEntries.length > 0 && (
        <section className="rail-pinned" aria-label="pinned sessions" data-testid="rail-pinned">
          <p className="rail-pinned-label">
            <Icon name="pin" size={11} />
            <span>pinned</span>
          </p>
          <ul className="rail-pinned-list">
            {pinnedEntries.map((entry) => {
              const fleet = entry.agent && entry.runtime ? { agent: entry.agent, runtime: entry.runtime } : undefined;
              return (
                <PinnedSessionRow
                  key={entry.scope}
                  entry={entry}
                  user={user}
                  selected={
                    fleet
                      ? selectedAgent === fleet.agent.id && selectedSession === entry.session.id
                      : selectedNote === entry.session.id
                  }
                  now={now}
                  unread={fleet ? sessionUnread?.[entry.scope] : undefined}
                  privateLabel={sensitiveSessions?.[entry.scope]}
                  onSelect={() => {
                    if (fleet) onSelect(fleet.agent.id, fleet.runtime.id, entry.session.id);
                    else onSelectNote?.(entry.session.id);
                  }}
                  onTogglePin={
                    fleet
                      ? onTogglePin
                        ? () => onTogglePin(fleet.agent.id, fleet.runtime.id, entry.session.id)
                        : undefined
                      : onToggleNotePin
                        ? () => onToggleNotePin(entry.session.id)
                        : undefined
                  }
                  onToggleClosed={
                    fleet
                      ? onToggleClosed
                        ? (closed) => onToggleClosed(fleet.agent.id, fleet.runtime.id, entry.session.id, closed)
                        : undefined
                      : onToggleNoteClosed
                        ? (closed) => onToggleNoteClosed(entry.session.id, closed)
                        : undefined
                  }
                />
              );
            })}
          </ul>
        </section>
      )}
      {error ? (
        <p role="alert" className="banner banner-warn tree-error">
          {error}
        </p>
      ) : null}
      {loading && agents.length === 0 ? (
        <>
          {notesGroup && <ul className="rail-list rail-self-list">{notesGroup}</ul>}
          <div className="rail-skeleton" role="status" aria-live="polite" data-testid="loading-agents">
            <p className="rail-skeleton-caption" aria-hidden="true">waking the flock…</p>
            <span className="sr-only">loading agents…</span>
            {waking.map((name, index) => (
              <div
                key={name}
                className="rail-skeleton-row"
                style={{ "--row-index": index } as CSSProperties}
                aria-hidden="true"
              >
                <Avatar name={name} seed={name} />
                <span className="rail-skeleton-lines">
                  <span className="rail-skeleton-name">{name}</span>
                  <span className="rail-skeleton-meta" />
                </span>
                <span className="rail-skeleton-badge" />
              </div>
            ))}
          </div>
        </>
      ) : (
        <ul className="rail-list">
          {notesGroup}
          {agents.map((agent) => {
          const open = expanded.has(agent.id);
          const entries: Entry[] = agent.runtimes.flatMap((runtime) =>
            (sessions[`${agent.id}/${runtime.id}`] ?? []).map((session) => ({ session, runtime })),
          );
          const byId = new Map(entries.map((e) => [e.session.id, e]));
          const ordered = sortSessions(entries.map((e) => e.session)).map((s) => byId.get(s.id) as Entry);
          const status = agentStatus(agent, ordered.map((entry) => entry.session), now);
          const shown = showAll.has(agent.id) ? ordered : ordered.slice(0, VISIBLE);
          const hidden = ordered.length - shown.length;
          // The thread follows the pointer/focus inside this group; when it is elsewhere, the selected
          // row keeps its thread. A hover in another group therefore never erases this group's thread.
          const activeSession =
            hoveredSession && shown.some(({ session }) => session.id === hoveredSession)
              ? hoveredSession
              : selectedSession && shown.some(({ session }) => session.id === selectedSession)
                ? selectedSession
                : undefined;
          const activeIndex = activeSession ? shown.findIndex(({ session }) => session.id === activeSession) : -1;
          const broken = agent.runtimes.every((r) => !r.reachable);
          const count = attention[agent.id] ?? 0;
          const fresh = unread?.[agent.id];
          const only = agent.runtimes.length === 1 ? agent.runtimes[0] : undefined;
          // a list that has never answered is not an empty list; keep saying loading until it does
          const awaiting = agent.runtimes.some((runtime) => sessions[`${agent.id}/${runtime.id}`] === undefined);
          const panel = `sessions-${agent.id}`;
          // a new session is offered exactly where the harness can make one, and nowhere else (SPEC §3.1)
          const makers = onCreate ? agent.runtimes.filter((r) => r.capabilities.createSession === true) : [];
          const maker = makers[0];
          // The selection belongs to the session, never to the group: a filled agent row above a filled
          // session row is two highlights for one choice. A collapsed group that hides the open session
          // says so with a quiet marker instead of a fill (DESIGN.md › Hierarchy).
          const holdsOpen = selectedAgent === agent.id && !open;
          return (
            <li key={agent.id} className="rail-agent" data-testid={`agent-${agent.id}`} data-open={open}>
              <div className="rail-agent-row">
              <button
                type="button"
                className={`row rail-agent-btn ${holdsOpen ? "holds-open" : ""}`}
                aria-expanded={open}
                aria-controls={panel}
                onClick={() => onToggle(agent.id)}
              >
                <span className="avatar-wrap">
                  <Avatar
                    name={agent.name}
                    seed={agent.id}
                    hue={resolveAvatar(agent).hue}
                    initials={resolveAvatar(agent).initials}
                    image={resolveAvatar(agent).image}
                    aura={privacyMode === "private" && Boolean(privateAgents?.[agent.id])}
                  />
                  <span className={`presence ${broken ? "dot-off" : "dot-on"}`} aria-hidden="true" />
                </span>
                <span className="row-body">
                  <span className="row-title-line">
                    <span className="row-title">{agent.name}</span>
                    <StatusBadge
                      label={status.label}
                      tone={status.tone}
                      className="rail-status"
                      testId={`agent-status-${agent.id}`}
                    />
                  </span>
                  <span className="row-sub">
                    {only ? (
                      <RuntimeMeta runtime={only} />
                    ) : (
                      <span>{agent.runtimes.length} runtimes</span>
                    )}
                  </span>
                </span>
                <span className="row-end">
                  {/* two numbers with one meaning each: what is new (sunset), and what waits on the human (amber) */}
                  <UnreadMark unread={fresh} testId={`unread-${agent.id}`} />
                  {count > 0 && (
                    <span className="badge" data-testid={`attention-${agent.id}`} title={`${count} needing attention`}>
                      {count}
                    </span>
                  )}
                </span>
              </button>
              {(Boolean(maker && onCreate) || Boolean(onOpenAgent)) && (
                <div className="agent-actions">
                  {maker && onCreate && (
                    <button
                      type="button"
                      className="agent-new"
                      aria-label={`new session — ${agent.name}`}
                      title={makers.length > 1 ? `new session · ${maker.kind} · ${maker.instance}` : "new session"}
                      aria-busy={creating === `${agent.id}/${maker.id}` || undefined}
                      disabled={creating === `${agent.id}/${maker.id}`}
                      data-testid={`new-session-${agent.id}`}
                      onClick={() => onCreate(agent.id, maker.id)}
                    >
                      <Icon name="plus" size={15} />
                    </button>
                  )}
                  {onOpenAgent && (
                    <button
                      type="button"
                      className="agent-more"
                      aria-label={`open ${agent.name} overview`}
                      title={`Open ${agent.name} overview`}
                      data-testid={`agent-more-${agent.id}`}
                      onClick={() => onOpenAgent(agent.id)}
                    >
                      <Icon name="more" size={16} />
                    </button>
                  )}
                </div>
              )}
              <button
                type="button"
                className="agent-twisty"
                aria-label={`${open ? "collapse" : "expand"} ${agent.name}`}
                aria-expanded={open}
                aria-controls={panel}
                onClick={() => onToggle(agent.id)}
              >
                <Icon name="chevron" size={14} className={`twisty ${open ? "is-open" : ""} ${holdsOpen ? "holds-open" : ""}`} />
              </button>
              </div>
              <RailCollapse open={open}>
                {agent.runtimes.length > 1 && (
                  <ul className="rail-runtimes">
                    {agent.runtimes.map((rt) => (
                      <li key={rt.id}>
                        <span className="rail-runtime" data-testid={`runtime-${agent.id}-${rt.id}`}>
                          <RuntimeMeta runtime={rt} withHost />
                          <span className="rt-host">{rt.host}</span>
                          {!rt.reachable && <span className="rt-off">unreachable</span>}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="tree-sessions" id={panel}>
                  {ordered.length === 0 ? (
                    awaiting ? (
                      <p
                        className="empty tree-empty tree-loading"
                        role="status"
                        aria-live="polite"
                        data-testid={`loading-sessions-${agent.id}`}
                      >
                        loading sessions…
                      </p>
                    ) : (
                      <p className="empty tree-empty" data-testid={`no-sessions-${agent.id}`}>
                        no sessions
                      </p>
                    )
                  ) : (
                    <ul className="session-list" aria-label={`sessions — ${agent.name}`}>
                      {shown.map(({ session, runtime }, index) => (
                        <SessionRow
                          key={session.id}
                          session={session}
                          selected={session.id === selectedSession}
                          thread={index === activeIndex ? "to" : index < activeIndex ? "through" : undefined}
                          onHover={setHoveredSession}
                          runtimeLabel={agent.runtimes.length > 1 ? `${runtime.kind} · ${runtime.instance}` : undefined}
                          unread={sessionUnread?.[readKey(agent.id, runtime.id, session.id)]}
                          privateLabel={sensitiveSessions?.[readKey(agent.id, runtime.id, session.id)]}
                          pinned={pinnedSet.has(readKey(agent.id, runtime.id, session.id))}
                          onTogglePin={
                            onTogglePin
                              ? () => onTogglePin(agent.id, runtime.id, session.id)
                              : undefined
                          }
                          onToggleClosed={
                            onToggleClosed
                              ? (closed) => onToggleClosed(agent.id, runtime.id, session.id, closed)
                              : undefined
                          }
                          onSelect={() => onSelect(agent.id, runtime.id, session.id)}
                          now={now}
                        />
                      ))}
                    </ul>
                  )}
                  {hidden > 0 && (
                    <button type="button" className="tree-more" onClick={() => setShowAll((prev) => new Set(prev).add(agent.id))}>
                      {hidden} more
                    </button>
                  )}
                </div>
              </RailCollapse>
            </li>
          );
        })}
        </ul>
      )}
      {showLabel && (
        <footer className="rail-foot" aria-label="account">
          {onOpenAccount ? (
            <button
              type="button"
              className="rail-user"
              onClick={onOpenAccount}
              aria-label="your account"
              data-testid="rail-user"
            >
              {userAvatar}
              <span className="rail-user-body">
                <span className="rail-user-name">{user.name}</span>
                <span className="rail-user-role">{user.role}</span>
              </span>
            </button>
          ) : (
            <div className="rail-user" data-testid="rail-user">
              {userAvatar}
              <span className="rail-user-body">
                <span className="rail-user-name">{user.name}</span>
                <span className="rail-user-role">{user.role}</span>
              </span>
            </div>
          )}
          {(onOpenCommand || onOpenSettings || onToggleScheme) && (
            <div className="rail-foot-actions">
              {onOpenCommand && (
                <IconButton
                  icon="search"
                  label="command"
                  size={28}
                  iconSize={15}
                  onClick={onOpenCommand}
                  keyshortcuts="Meta+K Control+K"
                  title="Search and commands (⌘K)"
                  testId="command-open"
                  className="scheme-toggle"
                />
              )}
              {onOpenSettings && (
                <IconButton
                  icon="settings"
                  label="settings"
                  size={28}
                  iconSize={15}
                  onClick={onOpenSettings}
                  title="Settings"
                  testId="open-settings"
                  className="scheme-toggle"
                />
              )}
              {onToggleScheme && (
                <IconButton
                  icon={scheme === "light" ? "moon" : "sun"}
                  label={scheme === "light" ? "switch to dark" : "switch to light"}
                  size={28}
                  iconSize={15}
                  onClick={onToggleScheme}
                  testId="scheme-toggle"
                  className="scheme-toggle"
                />
              )}
            </div>
          )}
        </footer>
      )}
      </>
      )}
    </nav>
  );
}

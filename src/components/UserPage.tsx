// The user-level page: who the signed-in person is and every session they take part in across the
// fleet — their chats with agents, not their private notes to self (which stay on their rail shelf).
// It mirrors the agent page — the same header, two-column dossier and searchable session rows —
// because a person is the owner of a group in the tree the same way an agent is. Reached from the
// user row's more action; the display name is edited here and stored on the principal, not in the
// browser.

import { useEffect, useMemo, useRef, useState } from "react";
import type { Agent, CurrentUser, NoteSummary, Runtime, Session } from "../types";
import {
  currentModel,
  displayTitle,
  formatAge,
  isClosedSession,
  sessionKind,
  sessionStatusOf,
} from "../lib/derive";
import { resolveAvatar } from "../lib/theme";
import { Avatar } from "../ui/Avatar";
import { Icon } from "../ui/Icon";
import { DossierFact, DossierHeader, DossierHero, DossierSessionsHead } from "./Dossier";
import { SessionTime } from "./SessionTime";
import { SourceTag } from "./SourceTag";
import { StatusBadge } from "./StatusBadge";

type Entry = { agent: Agent; runtime: Runtime; session: Session };

export function UserPage({
  user,
  notes,
  agents,
  sessions,
  now,
  onOpenSession,
  onBack,
  onDisplayNameChange,
}: {
  user: CurrentUser;
  /** the person's own notes, for the notes facts (never listed as sessions on this page) */
  notes: NoteSummary[];
  /** the fleet roster and the same per-runtime session lists the tree and agent pages use */
  agents: Agent[];
  sessions: Record<string, Session[]>;
  now: Date;
  onOpenSession: (agentId: string, runtimeId: string, sessionId: string) => void;
  onBack: () => void;
  /** save the person's own display name; rejects with the reason when the bridge refuses */
  onDisplayNameChange?: (name: string) => Promise<unknown>;
}) {
  const [query, setQuery] = useState("");
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(user.name);
  const [nameSaving, setNameSaving] = useState(false);
  const [nameError, setNameError] = useState<string>();
  const nameInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editingName) nameInput.current?.focus();
  }, [editingName]);

  const startEditName = () => {
    setNameDraft(user.name);
    setNameError(undefined);
    setEditingName(true);
  };

  const cancelEditName = () => {
    setEditingName(false);
    setNameDraft(user.name);
    setNameError(undefined);
  };

  const saveName = async () => {
    if (!onDisplayNameChange || nameSaving) return;
    const next = nameDraft.trim();
    if (!next) {
      setNameError("a display name is required");
      return;
    }
    if (next === user.name) {
      cancelEditName();
      return;
    }
    setNameError(undefined);
    setNameSaving(true);
    try {
      await onDisplayNameChange(next);
      setEditingName(false);
      setNameDraft(next);
    } catch (caught) {
      setNameError(String((caught as Error | undefined)?.message ?? caught));
    } finally {
      setNameSaving(false);
    }
  };

  // Every human conversation the person can see, across the whole fleet. `sessionKind` is the app's
  // one rule for who a session is between: task, peer, dream-lane and system rows are the agent's own
  // work, and notes-to-self never enter the fleet maps at all.
  const entries = useMemo<Entry[]>(() => {
    const list: Entry[] = [];
    for (const agent of agents) {
      for (const runtime of agent.runtimes) {
        for (const session of sessions[`${agent.id}/${runtime.id}`] ?? []) {
          if (sessionKind(session) !== "user") continue;
          list.push({ agent, runtime, session });
        }
      }
    }
    const stamp = (entry: Entry) => entry.session.updatedAt ?? entry.session.createdAt ?? entry.session.asOf;
    return list.sort(
      (a, b) =>
        stamp(b).localeCompare(stamp(a)) ||
        a.agent.name.localeCompare(b.agent.name) ||
        a.session.id.localeCompare(b.session.id),
    );
  }, [agents, sessions]);

  const awaiting = useMemo(
    () => agents.some((agent) => agent.runtimes.some((runtime) => sessions[`${agent.id}/${runtime.id}`] === undefined)),
    [agents, sessions],
  );
  const openCount = entries.filter((entry) => !isClosedSession(entry.session)).length;
  const closedCount = entries.length - openCount;
  const lastActive = entries[0]
    ? formatAge(entries[0].session.updatedAt ?? entries[0].session.createdAt ?? entries[0].session.asOf, now)
    : "";

  const q = query.trim().toLowerCase();
  const shown = useMemo(
    () =>
      q
        ? entries.filter(({ agent, runtime, session }) => {
            const model = currentModel(session) ?? session.model;
            return [
              displayTitle(session.title),
              agent.name,
              agent.id,
              session.status ?? "",
              session.surface ?? "",
              model ? `${model.provider}/${model.model}` : "",
              runtime.kind,
              runtime.instance,
            ]
              .join(" ")
              .toLowerCase()
              .includes(q);
          })
        : entries,
    [entries, q],
  );

  const noteCount = notes.length;
  const noteEntries = notes.reduce((sum, note) => sum + note.entryCount, 0);
  const tagCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const note of notes) {
      for (const tag of note.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [notes]);

  return (
    <article className="agent-page user-page" data-testid="user-page">
      <DossierHeader
        title={user.name}
        subtitle={<span className="rt-kind">you · sessions with agents</span>}
        avatar={<Avatar name={user.name} seed={user.id} image={user.avatar} />}
        onBack={onBack}
      />

      <div className="agent-body">
        <div className="agent-layout">
          <aside className="agent-profile" aria-label="your information">
            <DossierHero
              eyebrow="you"
              avatar={<Avatar name={user.name} seed={user.id} image={user.avatar} />}
              titleTestId="user-state"
              title={
                editingName && onDisplayNameChange ? (
                  <form
                    className="user-name-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void saveName();
                    }}
                  >
                    <input
                      ref={nameInput}
                      className="user-name-input"
                      aria-label="display name"
                      value={nameDraft}
                      maxLength={200}
                      disabled={nameSaving}
                      onChange={(event) => setNameDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          event.preventDefault();
                          cancelEditName();
                        }
                      }}
                    />
                    <button
                      type="submit"
                      className="chip chip-interactive"
                      disabled={nameSaving}
                      data-testid="user-name-save"
                    >
                      {nameSaving ? "saving…" : "save"}
                    </button>
                    <button
                      type="button"
                      className="chip chip-interactive"
                      disabled={nameSaving}
                      data-testid="user-name-cancel"
                      onClick={cancelEditName}
                    >
                      cancel
                    </button>
                  </form>
                ) : (
                  <>
                    <h2 data-testid="user-name">{user.name}</h2>
                    {onDisplayNameChange && (
                      <button
                        type="button"
                        className="chip chip-interactive user-name-edit"
                        data-testid="user-name-edit"
                        aria-label="change display name"
                        onClick={startEditName}
                      >
                        change name
                      </button>
                    )}
                  </>
                )
              }
              meta={
                <>
                  <span>{user.role}</span>
                  {user.email && <span>{user.email}</span>}
                </>
              }
              summary={
                <>
                  <span>
                    {entries.length} session{entries.length === 1 ? "" : "s"}
                  </span>
                  <span>{openCount} open</span>
                  <span>{closedCount} closed</span>
                  {lastActive && <span>active {lastActive}</span>}
                </>
              }
              footer={
                nameError ? (
                  <p className="agent-tag-error" role="alert" data-testid="user-name-error">
                    {nameError}
                  </p>
                ) : undefined
              }
            />

            <section className="agent-facts" aria-label="your information">
              <DossierFact icon="people" title="identity">
                <ul className="agent-models list-card">
                  <li className="agent-model">
                    <span className="agent-model-id">{user.name}</span>
                    <span className="agent-model-count">{user.role}</span>
                  </li>
                  {user.email && (
                    <li className="agent-model">
                      <span className="agent-model-id">{user.email}</span>
                    </li>
                  )}
                </ul>
              </DossierFact>
              <DossierFact icon="note" title="notes">
                <ul className="agent-models list-card">
                  <li className="agent-model">
                    <span className="agent-model-id">
                      {noteCount} note{noteCount === 1 ? "" : "s"}
                    </span>
                  </li>
                  <li className="agent-model">
                    <span className="agent-model-id">
                      {noteEntries} {noteEntries === 1 ? "entry" : "entries"}
                    </span>
                  </li>
                </ul>
              </DossierFact>
              <DossierFact icon="tag" title="note tags">
                <div className="agent-tags agent-tags-card" role="group" aria-label="note tags" data-testid="user-note-tags">
                  {tagCounts.map(([tag, count]) => (
                    <span
                      className="tag agent-tag"
                      key={tag}
                      title={`${count} note${count === 1 ? "" : "s"}`}
                    >
                      {tag}
                    </span>
                  ))}
                  {tagCounts.length === 0 && <span className="agent-fact-empty">no tags</span>}
                </div>
              </DossierFact>
            </section>
          </aside>

          <section className="agent-sessions" aria-label="your sessions">
            <DossierSessionsHead query={query} onQuery={setQuery} />

            {shown.length ? (
              <ul className="agent-session-list list-card" data-testid="user-session-list">
                {shown.map(({ agent, runtime, session }) => {
                  const avatar = resolveAvatar(agent);
                  const model = currentModel(session) ?? session.model;
                  const state = sessionStatusOf(session, now);
                  const closed = isClosedSession(session);
                  const multiRuntime = agent.runtimes.length > 1;
                  return (
                    <li key={`${agent.id}/${runtime.id}/${session.id}`}>
                      <button
                        type="button"
                        className="agent-session-card agent-session-row is-user"
                        data-kind="user"
                        data-agent={agent.id}
                        data-runtime={runtime.id}
                        data-session={session.id}
                        data-testid={`user-session-${agent.id}-${session.id}`}
                        onClick={() => onOpenSession(agent.id, runtime.id, session.id)}
                      >
                        <span className="agent-session-lead">
                          <span className="card-people" aria-hidden="true">
                            {session.surface === "feishu" ? (
                              <span className="card-glyph">
                                <Icon name="people" size={12} />
                              </span>
                            ) : (
                              <Avatar name={user.name} seed={user.id} image={user.avatar} />
                            )}
                            <Avatar
                              name={agent.name}
                              seed={agent.id}
                              hue={avatar.hue}
                              initials={avatar.initials}
                              image={avatar.image}
                            />
                          </span>
                        </span>
                        <span className="agent-session-body">
                          <span className="agent-session-line">
                            <span className="agent-session-title">{displayTitle(session.title)}</span>
                            <SessionTime session={session} now={now} className="agent-session-time" />
                          </span>
                          <span className="agent-session-meta">
                            <span className="user-session-agent">{agent.name}</span>
                            {closed && <span className="chip chip-muted">closed</span>}
                            {state.label && <StatusBadge label={state.label} tone={state.tone} />}
                            <SourceTag session={session} />
                            {multiRuntime && (
                              <span className="agent-session-runtime">
                                {runtime.kind} · {runtime.instance}
                              </span>
                            )}
                            {model && <span className="agent-session-model">{model.model}</span>}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : entries.length === 0 && awaiting ? (
              <p className="agent-empty" role="status" aria-live="polite" data-testid="user-sessions-loading">
                loading sessions…
              </p>
            ) : entries.length === 0 ? (
              <p className="agent-empty" data-testid="user-sessions-empty">
                no sessions with you yet — say something to an agent to start one
              </p>
            ) : (
              <p className="agent-empty" data-testid="user-sessions-empty">
                no sessions match that search
              </p>
            )}
          </section>
        </div>
      </div>
    </article>
  );
}

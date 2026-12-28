// The agent-level page: who this agent is, what the harness reports about it, and every session it
// owns. The rail is a navigator; this is the place a whole agent can be read without opening one of
// its sessions first. The chat itself is still one session at a time.

import { useEffect, useMemo, useRef, useState } from "react";
import type { Agent, HubThreadSummary, Session } from "../types";
import {
  agentModels,
  agentOverview,
  agentStatusOf,
  attentionCount,
  currentModel,
  displayTitle,
  formatAge,
  formatNext,
  sessionStatusOf,
  filterAgentSessions,
  isClosedSession,
  needsAttention,
  sessionKind,
  sessionStatusTone,
  sortSessions,
} from "../lib/derive";
import { useUser } from "../lib/identity";
import { addTags, MAX_TAGS } from "../lib/tags";
import { isAgentThread, threadToSession } from "../lib/threads";
import { readKey, type Unread } from "../lib/unread";
import { resolveAvatar } from "../lib/theme";
import { Avatar } from "../ui/Avatar";
import { DossierFact, DossierHeader, DossierHero, DossierSessionsHead } from "./Dossier";
import { Icon } from "../ui/Icon";
import { Switch } from "../ui/Switch";
import { RuntimeMeta } from "./AgentIdentity";
import { SessionCloseButton } from "./SessionCloseButton";
import { SessionPinButton } from "./SessionPinButton";
import { SessionTime } from "./SessionTime";
import { SourceTag } from "./SourceTag";
import { StatusBadge } from "./StatusBadge";
import { UnreadMark } from "./UnreadMark";
import { ModelName, RuntimeFact } from "./Facts";

type Entry = { session: Session; runtimeId: string; runtimeKind: string; runtimeInstance: string; thread?: true };

export function AgentPage({
  agent,
  agents = [],
  sessions,
  unread,
  now,
  onOpenSession,
  onBack,
  onTagsChange,
  privateSessions,
  agentAura = false,
  pinnedScopes,
  onTogglePin,
  onToggleClosed,
  threads,
  threadsLoading = false,
  threadsError,
  onRetryThreads,
  onOpenThread,
}: {
  agent: Agent;
  /** the fleet, so an a2a card can carry the peer's own avatar */
  agents?: Agent[];
  /** the same per-runtime session lists the tree uses */
  sessions: Record<string, Session[]>;
  /** per chat, keyed by `readKey`: what is new in it since the human looked */
  unread?: Record<string, Unread>;
  now: Date;
  onOpenSession: (runtimeId: string, sessionId: string) => void;
  onBack: () => void;
  /** save the agent's full tag list; rejects with the reason when the harness refuses */
  onTagsChange?: (tags: string[]) => Promise<unknown>;
  /** private chat labels keyed by `readKey`; a locked session icon when present */
  privateSessions?: Record<string, string>;
  /** private mode and this agent has sensitive sessions */
  agentAura?: boolean;
  /** every pinned session scope, so a card shows its pin state */
  pinnedScopes?: string[];
  /** pin or unpin one of this agent's sessions */
  onTogglePin?: (runtimeId: string, sessionId: string) => void;
  /** close or reopen one of this agent's sessions */
  onToggleClosed?: (runtimeId: string, sessionId: string, closed: boolean) => Promise<boolean>;
  /** admin-only: hub A2A threads the agent takes part in; rows already linked to a session are skipped */
  threads?: HubThreadSummary[];
  threadsLoading?: boolean;
  threadsError?: string;
  onRetryThreads?: () => void;
  onOpenThread?: (threadId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [showClosed, setShowClosed] = useState(false);
  const [showSystem, setShowSystem] = useState(false);
  const [showAttention, setShowAttention] = useState(false);
  const user = useUser();
  const pinnedSet = new Set(pinnedScopes ?? []);

  // Tags are shared agent metadata; the page edits them only where the bridge says this human may
  // (and the connector has a write path at all). Saving is optimistic in App; a refusal comes back
  // as a rejection and the list reverts, so this is where the reason is shown.
  const tags = agent.tags;
  const canEditTags = Boolean(agent.canTag && onTagsChange);
  const [addingTag, setAddingTag] = useState(false);
  const [tagDraft, setTagDraft] = useState("");
  const [tagSaving, setTagSaving] = useState(false);
  const [tagError, setTagError] = useState<string>();
  const tagInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (addingTag) tagInput.current?.focus();
  }, [addingTag]);

  const saveTags = async (next: string[]) => {
    if (!onTagsChange) return;
    setTagError(undefined);
    setTagSaving(true);
    try {
      await onTagsChange(next);
    } catch (error) {
      setTagError(String((error as Error | undefined)?.message ?? error));
    } finally {
      setTagSaving(false);
    }
  };

  const addTag = () => {
    if (!tags) return;
    const result = addTags(tags, tagDraft);
    if (result.error) {
      setTagError(result.error);
      return;
    }
    setTagDraft("");
    setTagError(undefined);
    if (result.tags.length === tags.length) return;
    // keep the field open for a second tag, unless the list is now full
    if (result.tags.length >= MAX_TAGS) setAddingTag(false);
    void saveTags(result.tags);
  };

  const removeTag = (tag: string) => {
    if (tags) void saveTags(tags.filter((value) => value !== tag));
  };

  const entries = useMemo<Entry[]>(() => {
    const harness = agent.runtimes.flatMap((runtime) =>
      (sessions[`${agent.id}/${runtime.id}`] ?? []).map((session) => ({
        session,
        runtimeId: runtime.id,
        runtimeKind: runtime.kind,
        runtimeInstance: runtime.instance,
      })),
    );
    // A hub thread that a harness session already represents (its threadId) is not shown twice: the
    // session row opens the real transcript with its own read-only/writable rules.
    const linked = new Set(
      harness
        .map((entry) => entry.session.threadId)
        .filter((id): id is string => typeof id === "string" && Boolean(id)),
    );
    // Plugins older than threadId still name their pair session `from <peer>` / `from <peer> · <purpose>`;
    // matching that keeps a received conversation from showing twice until the fleet plugin is rolled.
    const legacyPaired = (thread: HubThreadSummary): boolean => {
      const others = thread.participants.filter((participant) => !(participant.kind === "agent" && participant.id === agent.id));
      if (others.length !== 1) return false;
      const peer = others[0].id;
      const purpose = typeof thread.metadata.purpose === "string" ? thread.metadata.purpose.trim() : "";
      const expected = purpose ? `from ${peer} · ${purpose}` : `from ${peer}`;
      return harness.some(
        (entry) => entry.session.surface === "a2a" && entry.session.peer?.id === peer && entry.session.title === expected,
      );
    };
    const seen = new Set<string>();
    const hub: Entry[] = [];
    for (const thread of threads ?? []) {
      if (linked.has(thread.id) || legacyPaired(thread) || seen.has(thread.id) || !isAgentThread(thread, agent.id)) continue;
      seen.add(thread.id);
      hub.push({
        session: threadToSession(thread, agent.id, agents),
        runtimeId: "",
        runtimeKind: "",
        runtimeInstance: "",
        thread: true,
      });
    }
    return [...harness, ...hub];
  }, [agent, sessions, threads, agents]);
  const all = entries.map((entry) => entry.session);
  // a runtime whose list has never answered is loading, not empty
  const awaiting = agent.runtimes.some((runtime) => sessions[`${agent.id}/${runtime.id}`] === undefined);
  const byId = new Map(entries.map((entry) => [entry.session.id, entry]));
  // The dream lane is one card, first: the latest nightly pass. Older passes leave the page as the
  // trigger closes them (they stay behind the closed toggle).
  const dream = all
    .filter((session) => sessionKind(session) === "dreaming")
    .sort((a, b) => (b.updatedAt ?? b.createdAt).localeCompare(a.updatedAt ?? a.createdAt))[0];
  const work = all.filter((session) => sessionKind(session) !== "dreaming");
  const visible = sortSessions(filterAgentSessions(work, query, showClosed, showSystem, showAttention, now))
    .map((session) => byId.get(session.id))
    .filter((entry): entry is Entry => Boolean(entry));
  const hasSystem = work.some((session) => sessionKind(session) === "system");
  // The header counts what this page can show: internal sessions (the pin, delegations) are hidden
  // until the internal toggle, so they must not inflate "open" or the closed count.
  const listed = all.filter((session) => sessionKind(session) !== "system");
  const openCount = listed.filter((session) => !isClosedSession(session)).length;
  const closedCount = listed.filter(isClosedSession).length;
  // One count for the rail and this page: every open session needing a human, internal work
  // included; closed sessions are the record and never count.
  const attention = attentionCount(all, now);
  // the card is a place, so it obeys the same toggles as the rest: closed hides it until asked for,
  // a needs-attention filter hides anything not waiting on a human, and a search that does not name
  // it hides it
  const q = query.trim().toLowerCase();
  const dreamEntry =
    dream &&
    (!isClosedSession(dream) || showClosed) &&
    (!showAttention || (!isClosedSession(dream) && needsAttention(dream, now))) &&
    (!q || "dreaming".includes(q))
      ? byId.get(dream.id)
      : undefined;
  const shown = dreamEntry ? [dreamEntry, ...visible] : visible;
  const byAgentId = new Map(agents.map((candidate) => [candidate.id, candidate]));
  const models = agentModels(all);
  const schedules = agent.runtimes.flatMap((runtime) =>
    (runtime.schedules ?? []).map((schedule) => ({ schedule, runtimeId: runtime.id })),
  );
  const hasSchedules = agent.runtimes.some((runtime) => Array.isArray(runtime.schedules));
  const overview = agentOverview(agent, all, now);
  const avatar = resolveAvatar(agent);
  const multiRuntime = agent.runtimes.length > 1;
  const status = agentStatusOf(overview);

  return (
    <article className="agent-page" data-testid="agent-page">
      <DossierHeader
        title={agent.name}
        subtitle={
          agent.runtimes.length === 1 ? (
            <RuntimeMeta runtime={agent.runtimes[0]} />
          ) : (
            <span className="rt-kind">{agent.runtimes.length} runtimes</span>
          )
        }
        avatar={
          <>
            <Avatar name={agent.name} seed={agent.id} hue={avatar.hue} initials={avatar.initials} image={avatar.image} aura={agentAura} />
            <span className={`presence ${overview.online ? "dot-on" : "dot-off"}`} aria-hidden="true" />
          </>
        }
        onBack={onBack}
      />

      <div className="agent-body">
        <div className="agent-layout">
          <aside className="agent-profile" aria-label="agent information">
          <DossierHero
            eyebrow="agent"
            avatar={
              <>
                <Avatar name={agent.name} seed={agent.id} hue={avatar.hue} initials={avatar.initials} image={avatar.image} aura={agentAura} />
                <span className={`presence ${overview.online ? "dot-on" : "dot-off"}`} aria-hidden="true" />
              </>
            }
            titleTestId="agent-state"
            title={
              <>
                <h2>{agent.name}</h2>
                <StatusBadge
                  label={status.label}
                  tone={status.tone}
                  size="md"
                  className="agent-hero-badge"
                  testId="agent-status"
                />
              </>
            }
            meta={agent.runtimes.map((runtime) => (
              <span key={runtime.id} className="agent-id-runtime">
                <RuntimeMeta runtime={runtime} />
                <span className="agent-id-host">{runtime.host}</span>
              </span>
            ))}
            summary={
              <>
                {attention > 0 && <span className="attention">{attention} need{attention === 1 ? "s" : ""} you</span>}
                <span>{openCount} open</span>
                <span>{closedCount} closed</span>
                {overview.lastActive && <span>active {overview.lastActive}</span>}
              </>
            }
          />

          <section className="agent-facts" aria-label="agent information">
          <DossierFact icon="cpu" title="harness">
            <ul className="agent-harnesses list-card">
              {agent.runtimes.map((runtime) => (
                <li key={runtime.id}>
                  <RuntimeFact runtime={runtime} />
                  {!runtime.reachable && <span className="rt-off">unreachable</span>}
                </li>
              ))}
            </ul>
          </DossierFact>
          <DossierFact icon="layers" title="models">
            {models.length ? (
              <ul className="agent-models list-card">
                {models.map(({ model, count }) => (
                  <li key={`${model.provider}/${model.model}`} className="agent-model">
                    <span className="agent-model-id">
                      <ModelName model={model} />
                    </span>
                    <span className="agent-model-count">
                      {count} session{count === 1 ? "" : "s"}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="agent-fact-empty">no model reported yet</p>
            )}
          </DossierFact>
          {hasSchedules && (
            <DossierFact icon="clock" title="schedules">
              {schedules.length ? (
                <ul className="agent-schedules list-card" data-testid="agent-schedules">
                  {schedules.map(({ schedule, runtimeId }) => {
                    const next = formatNext(schedule.nextAt, now);
                    const nextLabel = next === "due" ? "due" : next ? `next ${next}` : "";
                    const lastLabel = schedule.lastAt ? `last ${formatAge(schedule.lastAt, now)}` : "";
                    const meta = [nextLabel, schedule.cadence, lastLabel].filter(Boolean);
                    const sessionId = schedule.sessionId;
                    const content = (
                      <>
                        <span className="agent-schedule-title">{schedule.title}</span>
                        {(meta.length > 0 || schedule.enabled === false) && (
                          <span className="agent-schedule-meta">
                            {schedule.enabled === false && <span className="chip chip-muted">off</span>}
                            {meta.map((part, index) => (
                              <span key={`${index}:${part}`}>{part}</span>
                            ))}
                          </span>
                        )}
                      </>
                    );
                    return (
                      <li key={`${runtimeId}:${schedule.id}`}>
                        {sessionId ? (
                          <button
                            type="button"
                            className="agent-schedule agent-schedule-link"
                            data-testid={`agent-schedule-${schedule.id}`}
                            onClick={() => onOpenSession(runtimeId, sessionId)}
                          >
                            {content}
                          </button>
                        ) : (
                          <div className="agent-schedule" data-testid={`agent-schedule-${schedule.id}`}>
                            {content}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="agent-fact-empty">none scheduled</p>
              )}
            </DossierFact>
          )}
          {Array.isArray(tags) && (
            <DossierFact icon="tag" title="tags">
              <div className="agent-tags agent-tags-card" role="group" aria-label="tags" data-testid="agent-tags">
                {tags.map((tag) => (
                  <span className="tag agent-tag" key={tag}>
                    {tag}
                    {canEditTags && (
                      <button
                        type="button"
                        className="agent-tag-remove"
                        aria-label={`remove tag ${tag}`}
                        data-testid={`remove-tag-${tag}`}
                        disabled={tagSaving}
                        onClick={() => removeTag(tag)}
                      >
                        <Icon name="close" size={10} />
                      </button>
                    )}
                  </span>
                ))}
                {tags.length === 0 && <span className="agent-fact-empty">no tags</span>}
                {canEditTags && !addingTag && tags.length < MAX_TAGS && (
                  <button
                    type="button"
                    className="chip chip-interactive"
                    data-testid="add-tag"
                    onClick={() => {
                      setTagError(undefined);
                      setAddingTag(true);
                    }}
                  >
                    + tag
                  </button>
                )}
                {canEditTags && addingTag && (
                  <form
                    className="agent-tag-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      addTag();
                    }}
                  >
                    <input
                      ref={tagInput}
                      className="agent-tag-input"
                      aria-label="add tag"
                      placeholder="infra, media"
                      value={tagDraft}
                      disabled={tagSaving}
                      onChange={(event) => setTagDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          event.preventDefault();
                          setAddingTag(false);
                          setTagDraft("");
                          setTagError(undefined);
                        } else if (event.key === ",") {
                          event.preventDefault();
                          addTag();
                        }
                      }}
                    />
                    <button type="submit" className="chip chip-interactive" disabled={tagSaving}>
                      add
                    </button>
                  </form>
                )}
              </div>
              {tagError && (
                <p className="agent-tag-error" role="alert">
                  {tagError}
                </p>
              )}
              {!tagError && canEditTags && tags.length >= MAX_TAGS && (
                <p className="agent-fact-empty">{MAX_TAGS} tags at most</p>
              )}
            </DossierFact>
          )}
          </section>
          </aside>

          <section className="agent-sessions" aria-label="sessions">
          <DossierSessionsHead query={query} onQuery={setQuery}>
            <Switch className="agent-closed" checked={showClosed} onChange={setShowClosed}>
              closed{closedCount > 0 ? ` (${closedCount})` : ""}
            </Switch>
            {hasSystem && (
              <Switch className="agent-closed" checked={showSystem} onChange={setShowSystem}>
                internal
              </Switch>
            )}
            <Switch
              className="agent-attention"
              checked={showAttention}
              onChange={setShowAttention}
              testId="agent-attention-filter"
            >
              needs attention{attention > 0 ? ` (${attention})` : ""}
            </Switch>
          </DossierSessionsHead>

          {(threadsLoading && (threads?.length ?? 0) === 0) || threadsError ? (
            <p className="agent-threads-status" role="status" data-testid="agent-threads-status">
              {threadsError ? (
                <>
                  could not read hub threads — {threadsError}
                  {onRetryThreads && (
                    <button type="button" className="transcript-retry" onClick={onRetryThreads}>
                      try again
                    </button>
                  )}
                </>
              ) : (
                "reading hub threads…"
              )}
            </p>
          ) : null}

          {shown.length ? (
            <ul className="agent-session-list list-card">
              {shown.map(({ session, runtimeId, runtimeKind, runtimeInstance, thread }) => {
                const model = currentModel(session) ?? session.model;
                const attention = needsAttention(session, now);
                const needsHuman = attention && !isClosedSession(session);
                const state = session.hubState
                  ? { label: session.hubState, tone: sessionStatusTone(session.hubState) }
                  : sessionStatusOf(session, now);
                const failed = Boolean(session.lastError);
                const kind = sessionKind(session);
                const mark = runtimeId ? unread?.[readKey(agent.id, runtimeId, session.id)] : undefined;
                const privateLabel = runtimeId ? privateSessions?.[readKey(agent.id, runtimeId, session.id)] : undefined;
                const scope = runtimeId ? readKey(agent.id, runtimeId, session.id) : undefined;
                const canPin = Boolean(scope && onTogglePin);
                const canClose = Boolean(runtimeId && onToggleClosed);
                const pinned = scope ? pinnedSet.has(scope) : false;
                const peerAgent = session.peer ? byAgentId.get(session.peer.id) : undefined;
                const peerAvatar = peerAgent ? resolveAvatar(peerAgent) : undefined;
                // a2a sessions already carry the `peer` source word (SourceTag), so the meta line
                // does not say it twice
                const foot = session.primary
                  ? "main"
                  : session.origin === "task"
                    ? "task"
                    : kind === "dreaming"
                      ? "nightly"
                      : kind === "system"
                        ? session.lineage?.parentId
                          ? "delegation"
                          : "system"
                        : "";
                return (
                  <li key={session.id}>
                    <div className={`agent-session-wrap${needsHuman ? " needs-attention" : ""}${needsHuman && failed ? " is-failed" : ""}`}>
                    <button
                      type="button"
                      className={`agent-session-card agent-session-row is-${kind}${needsHuman ? " needs-attention" : ""}${needsHuman && failed ? " is-failed" : ""}`}
                      data-kind={kind}
                      {...(thread ? { "data-thread": "true" } : {})}
                      data-testid={thread ? `agent-thread-${session.id}` : `agent-session-${session.id}`}
                      onClick={() => (thread && onOpenThread ? onOpenThread(session.id) : onOpenSession(runtimeId, session.id))}
                    >
                      <span className="agent-session-lead">
                        <span className="card-people" aria-hidden="true">
                          {kind === "dreaming" ? (
                            <>
                              <Avatar name={agent.name} seed={agent.id} hue={avatar.hue} initials={avatar.initials} image={avatar.image} />
                              <span className="card-glyph">
                                <Icon name="moon" size={12} />
                              </span>
                            </>
                          ) : kind === "a2a" ? (
                            session.peer ? (
                              <>
                                <Avatar
                                  name={peerAgent?.name ?? session.peer.name ?? session.peer.id}
                                  seed={peerAgent?.id ?? session.peer.id}
                                  hue={peerAvatar?.hue}
                                  initials={peerAvatar?.initials}
                                  image={peerAvatar?.image}
                                />
                                <Avatar name={agent.name} seed={agent.id} hue={avatar.hue} initials={avatar.initials} image={avatar.image} />
                              </>
                            ) : (
                              <>
                                <Avatar name={agent.name} seed={agent.id} hue={avatar.hue} initials={avatar.initials} image={avatar.image} />
                                <span className="card-glyph">
                                  <Icon name="branch" size={12} />
                                </span>
                              </>
                            )
                          ) : kind === "system" || kind === "task" ? (
                            <>
                              <Avatar name={agent.name} seed={agent.id} hue={avatar.hue} initials={avatar.initials} image={avatar.image} />
                              <span className="card-glyph">
                                <Icon name={kind === "system" && !session.lineage?.parentId ? "settings" : "branch"} size={12} />
                              </span>
                            </>
                          ) : (
                            <>
                              {session.surface === "feishu" ? (
                                <span className="card-glyph">
                                  <Icon name="people" size={12} />
                                </span>
                              ) : (
                                <Avatar name={user.name} seed={user.id} image={user.avatar} />
                              )}
                              <Avatar name={agent.name} seed={agent.id} hue={avatar.hue} initials={avatar.initials} image={avatar.image} />
                            </>
                          )}
                        </span>
                      </span>
                      <span className="agent-session-body">
                        <span className="agent-session-line">
                          {privateLabel && <span className="sr-only">private chat</span>}
                          <span className={`agent-session-title ${mark?.fresh ? "is-unread" : ""}`}>{displayTitle(session.title)}</span>
                          <SessionTime session={session} now={now} className="agent-session-time" />
                          <UnreadMark unread={mark} testId={`unread-${session.id}`} />
                        </span>
                        <span className="agent-session-meta">
                          {failed ? <span className="overdue">turn failed</span> : attention && <span className="attention">needs you</span>}
                          {privateLabel && (
                            <span
                              className="tag tag-sensitive agent-session-sensitive"
                              data-testid={`agent-session-private-${session.id}`}
                              title={`private chat — ${privateLabel}`}
                            >
                              {privateLabel}
                            </span>
                          )}
                          {isClosedSession(session) && <span className="chip chip-muted">closed</span>}
                          {state.label && <StatusBadge label={state.label} tone={state.tone} />}
                          {foot && (
                            <span className={`agent-session-kind${foot === "main" || foot === "nightly" ? " is-lane" : ""}`}>
                              {foot}
                            </span>
                          )}
                          {kind !== "dreaming" && kind !== "system" && <SourceTag session={session} />}
                          {multiRuntime && runtimeId && <span className="agent-session-runtime">{runtimeKind} · {runtimeInstance}</span>}
                          {model && <span className="agent-session-model">{model.model}</span>}
                        </span>
                      </span>
                    </button>
                    {(canPin || canClose) && (
                      <div className="session-actions">
                        {canPin && (
                          <SessionPinButton
                            pinned={pinned}
                            title={displayTitle(session.title)}
                            onToggle={() => onTogglePin?.(runtimeId, session.id)}
                            testId={`agent-session-pin-${session.id}`}
                          />
                        )}
                        {canClose && (
                          <SessionCloseButton
                            closed={session.closed === true}
                            title={displayTitle(session.title)}
                            blocked={session.closed !== true && session.status === "running"}
                            onToggle={(closed) =>
                              onToggleClosed ? onToggleClosed(runtimeId, session.id, closed) : Promise.resolve(false)
                            }
                            testId={`agent-session-close-${session.id}`}
                          />
                        )}
                      </div>
                    )}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : all.length === 0 && awaiting ? (
            <p className="agent-empty" role="status" aria-live="polite" data-testid="agent-sessions-loading">
              loading sessions…
            </p>
          ) : (
            <p className="agent-empty">
              {all.length === 0
                ? "no sessions yet"
                : showAttention
                  ? query
                    ? "no sessions match that search"
                    : "nothing open needs attention"
                  : query
                    ? closedCount > 0 && !showClosed
                      ? "no open sessions match — turn on closed to search the finished ones"
                      : "no sessions match that search"
                    : hasSystem && !showSystem
                      ? "no open sessions — turn on internal to see the agent's own work"
                      : "no open sessions — turn on closed to see the finished ones"}
            </p>
          )}
          </section>
        </div>
      </div>
    </article>
  );
}

// The content panel's home tab: the current conversation and its owner in one compact document. The
// chat is the transcript; this is the context around it — whose conversation it is, in what session,
// with what model, harness and context, plus the colour and the files that came out of it. The full
// owner index is one click away. A note to self is the same document with the signed-in person as the
// owner: the same hero, session facts, files and colour, plus the note's rename, tags and delete.
// Layout: the owner is one line, the session is the lead (title, then a labelled fact grid), and the
// output is grouped by what it is — tasks, then files — instead of one undifferentiated list.
// The session title is editable in place (for a note and a chat alike) when `onRename` is supplied:
// click the title, type, and a pause auto-saves it — no save button.

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { Agent, Artifact, CurrentUser, Runtime, Session, TaskProgress } from "../types";
import { SESSION_TITLE_MAX, currentModel, displayTitle, formatAge, formatTokens, formatWaitingOn, needsAttention, sessionStatusOf, type AgentStatus } from "../lib/derive";
import { NOTE_TITLE_MAX, noteTitle } from "../lib/notes";
import { addTags, MAX_TAGS } from "../lib/tags";
import { resolveAvatar, type SessionTheme } from "../lib/theme";
import { Avatar } from "../ui/Avatar";
import { Button, Meter } from "../ui/primitives";
import { Icon } from "../ui/Icon";
import { SectionHeader } from "../ui/SectionHeader";
import { ColorPicker } from "../ui/ColorPicker";
import { RuntimeMeta } from "./AgentIdentity";
import { ArtifactList } from "./ArtifactList";
import { StatusBadge } from "./StatusBadge";
import { ProgressStack } from "./ProgressStack";
import { hasLiveProgress } from "../lib/progress";
import { Fact, FactGroup, ModelName, RuntimeFact } from "./Facts";

export function ContentHome({
  agent,
  user,
  session,
  runtime,
  now,
  status,
  theme,
  pickedHue,
  inheritedHue,
  onPickTheme,
  onSetClosed,
  progress,
  artifacts,
  onOpenArtifact,
  onOpenAgent,
  agentAura = false,
  self = false,
  untitledLabel,
  onRename,
  onTagsChange,
  onDelete,
}: {
  /** the agent behind a harness session; absent for a self session (notes to self) */
  agent?: Agent;
  /** the signed-in person, the owner of a self session */
  user?: CurrentUser;
  session: Session;
  runtime?: Runtime;
  now: Date;
  /** the agent's computed state (the same word the rail shows); absent falls back to this session */
  status?: AgentStatus;
  /** live task progress, shown under its own heading */
  progress?: TaskProgress[];
  /** the conversation's resolved colour and the levels that produced it */
  theme?: SessionTheme;
  pickedHue?: number;
  inheritedHue?: number;
  onPickTheme?: (hue: number | undefined) => void;
  /** close/reopen this chat for the rail; absent when the window has no write path */
  onSetClosed?: (closed: boolean) => Promise<boolean>;
  /** the session's documents; a click opens the artifact's tab */
  artifacts?: Artifact[];
  onOpenArtifact?: (artifact: Artifact) => void;
  onOpenAgent?: () => void;
  /** private mode and this agent has sensitive sessions */
  agentAura?: boolean;
  /** the session is a self session: the person is the identity and the title/tags/delete are editable */
  self?: boolean;
  /** what an untitled title reads as; defaults to the session fallback */
  untitledLabel?: string;
  /** rename this session or note in place (auto-saved); absent leaves the title static */
  onRename?: (title: string) => Promise<unknown>;
  onTagsChange?: (tags: string[]) => Promise<unknown>;
  onDelete?: () => Promise<void>;
}) {
  const avatar = agent ? resolveAvatar(agent) : undefined;
  const model = currentModel(session) ?? session.model;
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState(false);
  const isClosed = session.closed === true;
  const closeBlocked = !isClosed && session.status === "running";
  const toggleClosed = async () => {
    if (!onSetClosed || closing || closeBlocked) return;
    setClosing(true);
    setCloseError(false);
    try {
      if (!(await onSetClosed(!isClosed))) setCloseError(true);
    } catch {
      setCloseError(true);
    } finally {
      setClosing(false);
    }
  };
  const waiting = formatWaitingOn(session.waitingOn, now);
  const attention = needsAttention(session, now);
  const unreachable = !self && (runtime ? !runtime.reachable : Boolean(agent?.runtimes.every((item) => !item.reachable)));
  // the session's own word, not the harness's stale status: a background task keeps it "working"
  // after the turn that started it has ended
  const ownStatus = sessionStatusOf(session, now);
  const sessionState = unreachable ? "unreachable" : ownStatus.label || "idle";
  const sessionTone = unreachable
    ? "is-offline"
    : ownStatus.tone === "is-idle" && attention
      ? "is-attention"
      : ownStatus.tone;
  const shownStatus = status ?? { label: sessionState, tone: sessionTone };
  const updated = session.updatedAt ?? session.createdAt;
  // A harness that only knows "last activity" should not have that time printed twice. Started is
  // shown only when the harness gave a creation time that reads differently from the last activity —
  // raw equality catches DSH's copied timestamp, and the rendered comparison catches two times in the
  // same age bucket (both "2h ago"), which read as a duplicate even when they differ by minutes.
  const updatedAge = formatAge(updated, now);
  const startedAge = session.createdAt ? formatAge(session.createdAt, now) : undefined;
  const started = startedAge !== undefined && startedAge !== updatedAge ? startedAge : undefined;
  const files = artifacts ?? [];
  const percent = session.context && session.context.windowTokens > 0
    ? Math.round((session.context.usedTokens / session.context.windowTokens) * 100)
    : undefined;
  const untitled = !session.title?.trim();
  const titleLabel = untitled && untitledLabel ? untitledLabel : displayTitle(session.title);

  // A self session owns its name, tags and existence in the bridge; the same home edits them.
  const tags = session.tags ?? [];
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(session.title);
  const [titleError, setTitleError] = useState<string>();
  const titleCancelled = useRef(false);
  const titleSaved = useRef(session.title);
  const titleSaving = useRef(false);
  const titleQueued = useRef<string | null>(null);
  const onRenameRef = useRef(onRename);
  onRenameRef.current = onRename;
  const [tagDraft, setTagDraft] = useState("");
  const [addingTag, setAddingTag] = useState(false);
  const [tagSaving, setTagSaving] = useState(false);
  const [tagError, setTagError] = useState<string>();
  const tagInput = useRef<HTMLInputElement>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string>();

  useEffect(() => {
    if (addingTag) tagInput.current?.focus();
  }, [addingTag]);

  // The stored title is the baseline while the field is closed; a poll or a save lands here when the
  // human is not editing, and an open editor keeps what they are typing.
  useEffect(() => {
    if (editingTitle) return;
    setTitleDraft(session.title);
    titleSaved.current = session.title;
  }, [session.title, editingTitle]);

  const saveTitle = useCallback(async (next: string) => {
    const rename = onRenameRef.current;
    if (!rename) return;
    if (titleSaving.current) {
      titleQueued.current = next;
      return;
    }
    titleSaving.current = true;
    setTitleError(undefined);
    try {
      await rename(next);
      titleSaved.current = next;
    } catch (error) {
      setTitleError(`could not rename — ${String((error as Error)?.message ?? error)}`);
    } finally {
      titleSaving.current = false;
      const queued = titleQueued.current;
      titleQueued.current = null;
      if (queued !== null && queued !== next && queued !== titleSaved.current) void saveTitle(queued);
    }
  }, []);

  // Auto-save: a pause in typing commits the name (no save button). An empty field is not auto-saved:
  // a note clears back to its derived title on commit, while a chat keeps the name it had.
  useEffect(() => {
    if (!editingTitle || !onRenameRef.current) return;
    const next = titleDraft.trim();
    if (!next || next === titleSaved.current) return;
    const timer = window.setTimeout(() => {
      void saveTitle(next);
    }, 700);
    return () => window.clearTimeout(timer);
  }, [titleDraft, editingTitle, saveTitle]);

  const startRename = () => {
    titleCancelled.current = false;
    titleSaved.current = session.title;
    setTitleDraft(session.title);
    setTitleError(undefined);
    setEditingTitle(true);
  };
  const commitTitle = () => {
    if (!editingTitle || !onRenameRef.current) return;
    setEditingTitle(false);
    const next = titleDraft.trim();
    if (!next && !self) {
      // a chat's title is never blank: clearing the field leaves the stored name as it was
      setTitleDraft(session.title);
      return;
    }
    if (next === titleSaved.current) return;
    void saveTitle(next);
  };
  const cancelRename = () => {
    titleCancelled.current = true;
    titleQueued.current = null;
    setEditingTitle(false);
    setTitleDraft(session.title);
    setTitleError(undefined);
  };
  const saveTags = async (next: string[]) => {
    if (tagSaving || !onTagsChange) return;
    setTagError(undefined);
    setTagSaving(true);
    try {
      await onTagsChange(next);
    } catch (error) {
      setTagError(String((error as Error)?.message ?? error));
    } finally {
      setTagSaving(false);
    }
  };
  const addTag = (event: FormEvent) => {
    event.preventDefault();
    const result = addTags(tags, tagDraft);
    if (result.error) {
      setTagError(result.error);
      return;
    }
    if (result.tags.length === tags.length) {
      setTagDraft("");
      return;
    }
    setTagDraft("");
    setAddingTag(result.tags.length < MAX_TAGS);
    void saveTags(result.tags);
  };
  const removeTag = (tag: string) => {
    if (tagSaving) return;
    void saveTags(tags.filter((value) => value !== tag));
  };
  const remove = async () => {
    if (deleting || !onDelete) return;
    setDeleting(true);
    setDeleteError(undefined);
    try {
      await onDelete();
    } catch (error) {
      setDeleteError(`could not delete — ${String((error as Error)?.message ?? error)}`);
      setConfirmDelete(false);
      setDeleting(false);
    }
  };

  return (
    <div className={`content-home${self ? " note-home" : ""}`} data-testid="content-home">
      <section className="content-home-agent" aria-label={self ? "owner" : "agent"}>
        <div className="content-home-hero">
          {self && user ? (
            <>
              <span className="avatar-wrap content-home-avatar">
                <Avatar name={user.name} seed={user.id} image={user.avatar} />
              </span>
              <div className="content-home-id">
                <h2>{user.name}</h2>
                <p className="content-home-meta">
                  <span>notes to self</span>
                  <span aria-hidden="true">·</span>
                  <span>only you can see this</span>
                </p>
              </div>
            </>
          ) : agent ? (
            <>
              <span className="avatar-wrap content-home-avatar">
                <Avatar name={agent.name} seed={agent.id} hue={avatar?.hue} initials={avatar?.initials} image={avatar?.image} aura={agentAura} />
                <span className={`presence ${unreachable ? "dot-off" : "dot-on"}`} aria-hidden="true" />
              </span>
              <div className="content-home-id">
                <h2>{agent.name}</h2>
                <p className="content-home-meta">
                  {runtime && (
                    <>
                      <RuntimeMeta runtime={runtime} />
                      <span aria-hidden="true">·</span>
                      <span>{runtime.host}</span>
                    </>
                  )}
                  <StatusBadge label={shownStatus.label} tone={shownStatus.tone} className="content-home-status" />
                </p>
              </div>
            </>
          ) : null}
          {onOpenAgent && (agent || user) && (
            <button
              type="button"
              className="content-home-open"
              onClick={onOpenAgent}
              aria-label={`open ${agent?.name ?? user?.name ?? "owner"} overview`}
            >
              overview
              <Icon name="chevron" size={11} />
            </button>
          )}
        </div>
      </section>

      <section className="content-home-session" aria-label="session">
        <div className="content-home-session-head">
          {onRename ? (
            editingTitle ? (
              <input
                className="content-title-input"
                aria-label={self ? "note title" : "session title"}
                data-testid={self ? "note-title-input" : "session-title-input"}
                autoFocus
                maxLength={self ? NOTE_TITLE_MAX : SESSION_TITLE_MAX}
                value={titleDraft}
                placeholder={self ? untitledLabel ?? "Untitled note" : titleLabel}
                onChange={(event) => {
                  setTitleDraft(event.target.value);
                  setTitleError(undefined);
                }}
                onBlur={() => {
                  if (titleCancelled.current) {
                    titleCancelled.current = false;
                    return;
                  }
                  commitTitle();
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === "Enter") {
                    event.preventDefault();
                    event.currentTarget.blur();
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    cancelRename();
                  }
                }}
              />
            ) : (
              <h3 className="content-home-title-edit">
                <button
                  type="button"
                  className="content-title-rename"
                  onClick={startRename}
                  title={self ? "Rename note" : "Rename session"}
                  aria-label={`${self ? "rename note" : "rename session"} — ${self ? noteTitle(session.title) : titleLabel}`}
                  data-testid={self ? "note-title" : "session-title"}
                >
                  <span className="detail-title">{self ? noteTitle(session.title) : titleLabel}</span>
                </button>
              </h3>
            )
          ) : (
            <h3>{titleLabel}</h3>
          )}
          {self ? (
            onDelete && (
              confirmDelete ? (
                <span className="note-delete-actions" role="group" aria-label="delete note">
                  <span className="note-delete-word">Delete this note?</span>
                  <Button
                    variant="quiet"
                    className="note-delete-cancel"
                    onClick={() => {
                      setConfirmDelete(false);
                      setDeleteError(undefined);
                    }}
                    testId="note-delete-cancel"
                  >
                    cancel
                  </Button>
                  <Button
                    className="note-delete-confirm"
                    onClick={() => void remove()}
                    disabled={deleting}
                    testId="note-delete-confirm"
                  >
                    {deleting ? "deleting…" : "delete"}
                  </Button>
                </span>
              ) : (
                <button
                  type="button"
                  className="content-home-close"
                  onClick={() => {
                    setConfirmDelete(true);
                    setDeleteError(undefined);
                  }}
                  data-testid="note-delete"
                >
                  <Icon name="trash" size={11} />
                  delete note
                </button>
              )
            )
          ) : (
            onSetClosed && (
              <button
                type="button"
                className="content-home-close"
                onClick={toggleClosed}
                disabled={closing || closeBlocked}
                title={closeBlocked ? "finish or stop the turn first" : undefined}
                aria-busy={closing || undefined}
                data-testid="session-close-toggle"
              >
                <Icon name={isClosed ? "plus" : "close"} size={11} />
                {closing ? "working…" : isClosed ? "unclose" : "Close"}
              </button>
            )
          )}
        </div>
        {titleError && (
          <p className="content-home-note overdue" role="alert" data-testid={self ? "note-title-error" : "session-title-error"}>
            {titleError}
          </p>
        )}
        {self
          ? deleteError && (
              <p className="content-home-note overdue" role="alert" data-testid="note-delete-error">
                {deleteError}
              </p>
            )
          : closeError && (
              <p className="content-home-note overdue" role="alert">
                could not {isClosed ? "unclose" : "close"} this session
              </p>
            )}
        <dl className="content-home-facts list-card">
          {self ? (
            <>
              <FactGroup>
                <Fact label="entries">{session.items.length}</Fact>
              </FactGroup>
              <FactGroup>
                {started && (
                  <Fact label="started" className="fact-secondary">
                    {started}
                  </Fact>
                )}
                <Fact label="active" className="fact-secondary">
                  {updatedAge}
                </Fact>
                <Fact label="surface" className="fact-secondary">
                  aviary · private
                </Fact>
              </FactGroup>
            </>
          ) : (
            <>
              <FactGroup>
                <Fact label="status">
                  <StatusBadge label={sessionState} tone={sessionTone} />
                </Fact>
                {model && (
                  <Fact label="model">
                    <ModelName model={model} />
                  </Fact>
                )}
                {session.context && (
                  <Fact label="context" className="content-home-context">
                    <Meter
                      used={session.context.usedTokens}
                      window={session.context.windowTokens}
                      label={`${formatTokens(session.context.usedTokens)} / ${formatTokens(session.context.windowTokens)}`}
                      detail={percent === undefined ? undefined : `${percent}%`}
                    />
                  </Fact>
                )}
              </FactGroup>
              <FactGroup>
                {runtime && (
                  <Fact label="harness">
                    <RuntimeFact runtime={runtime} />
                  </Fact>
                )}
                {started && (
                  <Fact label="started" className="fact-secondary">
                    {started}
                  </Fact>
                )}
                <Fact label="active" className="fact-secondary">
                  {updatedAge}
                </Fact>
                {session.origin === "task" && (
                  <Fact label="kind" className="fact-secondary">
                    task
                  </Fact>
                )}
                {session.primary && (
                  <Fact label="kind" className="fact-secondary">
                    main
                  </Fact>
                )}
                {session.surface && (
                  <Fact label="surface" className="fact-secondary">
                    {session.surface}
                  </Fact>
                )}
                {!session.acceptsTurns && (
                  <Fact label="send" className="fact-secondary">
                    read-only
                  </Fact>
                )}
              </FactGroup>
            </>
          )}
        </dl>
        {!self && session.approvals.length > 0 && (
          <p className="content-home-note attention">
            {session.approvals.length} decision{session.approvals.length === 1 ? "" : "s"} waiting in the conversation
          </p>
        )}
        {!self && waiting && <p className={`content-home-note ${waiting.overdue ? "overdue" : ""}`}>{waiting.text}</p>}
      </section>

      {self && onTagsChange && (
        <section className="content-home-tags" aria-label="tags" data-testid="note-tags">
          <SectionHeader icon="tag" count={tags.length > 0 ? tags.length : undefined}>
            tags
          </SectionHeader>
          <div className="agent-tags agent-tags-card" role="group" aria-label="tags" data-testid="note-tag-list">
            {tags.map((tag) => (
              <span className="tag agent-tag" key={tag}>
                {tag}
                <button
                  type="button"
                  className="agent-tag-remove"
                  aria-label={`remove tag ${tag}`}
                  data-testid={`note-remove-tag-${tag}`}
                  disabled={tagSaving}
                  onClick={() => removeTag(tag)}
                >
                  <Icon name="close" size={10} />
                </button>
              </span>
            ))}
            {tags.length === 0 && <span className="agent-fact-empty">no tags</span>}
            {!addingTag && tags.length < MAX_TAGS && (
              <button
                type="button"
                className="chip chip-interactive"
                data-testid="note-add-tag"
                onClick={() => {
                  setTagError(undefined);
                  setAddingTag(true);
                }}
              >
                + tag
              </button>
            )}
            {addingTag && (
              <form className="agent-tag-form" onSubmit={addTag}>
                <input
                  ref={tagInput}
                  aria-label="tag"
                  placeholder="tag"
                  value={tagDraft}
                  onChange={(event) => {
                    setTagDraft(event.target.value);
                    setTagError(undefined);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      setAddingTag(false);
                      setTagDraft("");
                      setTagError(undefined);
                    }
                  }}
                  data-testid="note-tag-input"
                />
                <Button type="submit" variant="quiet" disabled={tagSaving} testId="note-tag-save">
                  add
                </Button>
                <Button
                  variant="quiet"
                  onClick={() => {
                    setAddingTag(false);
                    setTagDraft("");
                    setTagError(undefined);
                  }}
                >
                  cancel
                </Button>
              </form>
            )}
          </div>
          {tagError && (
            <p className="content-home-note overdue" role="alert" data-testid="note-tag-error">
              {tagError}
            </p>
          )}
          <p className="content-home-note">tags nsfw or intimate hide this note in public mode</p>
        </section>
      )}

      {!self && hasLiveProgress(progress) && (
        <section className="content-home-tasks" aria-label="tasks from the agent">
          <SectionHeader icon="list">tasks</SectionHeader>
          <ProgressStack tasks={progress ?? []} bare card />
        </section>
      )}

      <section className="content-home-files" aria-label={self ? "files" : "files from the agent"} data-testid={self ? "note-artifacts" : undefined}>
        <SectionHeader icon="file" count={files.length > 0 ? files.length : undefined}>
          files
        </SectionHeader>
        {files.length > 0 ? (
          <ArtifactList
            artifacts={files}
            onOpenArtifact={onOpenArtifact}
            drag={!self}
            openTestIdPrefix={self ? "note-artifact-" : undefined}
            actionTestIdPrefix={self ? "note-artifact" : "artifact"}
          />
        ) : (
          <p className="content-home-note">
            {self ? "no files in this note yet — attach an HTML file to add one" : "no files from this session yet"}
          </p>
        )}
      </section>

      {onPickTheme && (
        <section className="content-home-colour" aria-label="conversation colour">
          <SectionHeader icon="palette">colour</SectionHeader>
          <ColorPicker
            value={theme?.hue}
            onPick={onPickTheme}
            agentHue={self ? undefined : inheritedHue}
            reset={
              pickedHue !== undefined
                ? {
                    label: self
                      ? "use the app default"
                      : inheritedHue !== undefined
                        ? `use the agent's ${inheritedHue}°`
                        : "use the app default",
                    onSelect: () => onPickTheme(undefined),
                  }
                : undefined
            }
            groupLabel="conversation colour"
          />
          {/* the agent's hue is the bubble under the wheel; only a human pick (or the app default) needs a word */}
          {pickedHue !== undefined ? (
            <p className="content-home-note">{`your pick · ${pickedHue}°`}</p>
          ) : inheritedHue === undefined ? (
            <p className="content-home-note">the app default</p>
          ) : null}
        </section>
      )}
    </div>
  );
}

import { useEffect, useLayoutEffect, useRef, useState, type DragEvent as ReactDragEvent, type ReactNode } from "react";
import type { Agent, Approval, CurrentUser, OutgoingAudio, OutgoingFile, Runtime, Session, SessionItem } from "../types";
import { composerState, currentModel, deriveModelHistory, displayTitle, formatTokens, formatWaitingOn, isLocalLine, sessionStatusOf, sessionStatusTone, turnInProgress } from "../lib/derive";
import { resolveAvatar } from "../lib/theme";
import type { ContentActions } from "../lib/content";
import { IconButton, Meter } from "../ui/primitives";
import { Avatar } from "../ui/Avatar";
import { AgentIdentity } from "./AgentIdentity";
import { Items, type Counterpart } from "./Items";
import { ModelChip } from "./ModelChip";
import { Icon } from "../ui/Icon";
import { StatusBadge } from "./StatusBadge";
import { ApprovalCard } from "./ApprovalCard";
import { LeaseBanner, StaleBanner } from "./Banners";
import { Composer, type ComposerHandle } from "./Composer";
import { droppedFiles, isFileDrag } from "../lib/drag";
import { SourceTag } from "./SourceTag";
import { TurnError } from "./TurnError";
import { WorkSummary } from "./WorkSummary";
import { SessionSchedules } from "./SessionSchedules";

/** a reader this close to the last line is following the conversation, and is kept there */
const AT_END_PX = 48;

export function SessionDetail({
  session,
  now,
  onDecide,
  onSend,
  onResendItem,
  onCancelItem,
  onStop,
  stopping = false,
  agent,
  agents,
  runtime,
  user,
  avatarHue,
  avatarInitials,
  avatarImage,
  showIdentity = true,
  /* the phone's single header: back · agent · session, one row instead of a bar stacked above it */
  compact = false,
  onBack,
  backLabel,
  notice,
  blockedReason,
  content,
  autoFocus = false,
  steerNote,
  onLoadEarlier,
  loadingEarlier = false,
  transcript,
  historyError,
  draftKey,
  onAcknowledgeError,
  onOpenWindow,
  sensitive = false,
  sensitiveLabel,
  onToggleSensitive,
  agentAura = false,
  self = false,
  untitledLabel,
  markdownUser = false,
  audioInput,
  filesInput,
  placeholder,
}: {
  session: Session;
  /** who the session belongs to — the header answers "agent and conversation", not just the title */
  agent?: Agent;
  /** the fleet, so a peer agent's avatar can be its own portrait, not the human's */
  agents?: Agent[];
  runtime?: Runtime;
  /** the signed-in human: their avatar appears on their own transcript lines */
  user?: CurrentUser;
  /** the avatar belongs to the agent, not to the conversation */
  avatarHue?: number;
  avatarInitials?: string;
  /** the agent's own portrait, when its appearance file declares one */
  avatarImage?: string;
  /** false when an owning bar already shows the agent: the transcript still shows its avatar */
  showIdentity?: boolean;
  /** the narrow layout: one row holding the back control, the agent and the session */
  compact?: boolean;
  /** the way back: the phone's detail screen always has one; a page opened over a list can carry one too */
  onBack?: () => void;
  /** the back button's accessible name; defaults to "back to agents" */
  backLabel?: string;
  now: Date;
  onDecide: (id: string, choice: string) => void;
  onSend: (text: string, audio?: OutgoingAudio, files?: OutgoingFile[], options?: { voice?: boolean }) => void;
  /** an undelivered line can be sent again or taken back */
  onResendItem?: (item: SessionItem) => void;
  onCancelItem?: (item: SessionItem) => void;
  /** stop the running turn/task; absent when the harness advertises no stop path */
  onStop?: () => Promise<boolean>;
  /** a stop request is in flight (or accepted and waiting for the read to say it ended) */
  stopping?: boolean;
  /** an owning-context banner (e.g. the runtime is unreachable) shown under the header */
  notice?: ReactNode;
  /** why sending is impossible even if the session itself accepts turns */
  blockedReason?: string;
  /** the content panel's handles; absent means this surface has no panel and no open controls */
  content?: ContentActions;
  /** the session was made a moment ago: its first words are what it is waiting for */
  autoFocus?: boolean;
  /** a line this page sent into a running turn: delivered where the turn already was, not at the tail */
  steerNote?: { text: string; at: string; localId: string };
  /** ask for the transcript page before the oldest line on screen */
  onLoadEarlier?: () => void;
  /** that page is being read right now */
  loadingEarlier?: boolean;
  /** the initial transcript read: loading is not empty, and a failure is not "no history" */
  transcript?: { loading: boolean; error?: string; onRetry?: () => void };
  /** the older page could not be read; the button is still there to try again */
  historyError?: string;
  /** the session scope the composer's local draft is keyed by; absent means drafts are not kept */
  draftKey?: string;
  /** clear the failed-turn alert once this person acknowledges it */
  onAcknowledgeError?: () => void;
  /** open this conversation in its own window; absent on surfaces that cannot */
  onOpenWindow?: () => void;
  /** this person's view counts the session as sensitive (agent tag or manual override) */
  sensitive?: boolean;
  /** the label to show while sensitive, e.g. `nsfw` or `intimate` */
  sensitiveLabel?: string;
  /** mark this session normal / sensitive for this person; absent means no control here */
  onToggleSensitive?: () => void;
  /** private mode and this agent has sensitive sessions: a particle ring on its avatar */
  agentAura?: boolean;
  /**
   * Notes to self: a note is a writable `aviary` session with no agent or harness behind it. The
   * header shows the signed-in owner instead of an agent, and turn-only chrome (status, model, context,
   * stale banner, approvals) is not rendered.
   */
  self?: boolean;
  /** what an untitled title reads as; defaults to the session fallback */
  untitledLabel?: string;
  /** render the person's own lines as safe Markdown (note entries are long-form writing) */
  markdownUser?: boolean;
  /** explicit composer capabilities for an agentless (note) session; standard sessions use the runtime */
  audioInput?: boolean;
  filesInput?: boolean;
  /** the composer's placeholder; defaults to the session wording */
  placeholder?: string;
}) {
  /* The transcript's right side is the session's counterparty, not "the user": a peer agent in an a2a
     exchange, the nightly lane, a delegation or the agent's own system prompt. A human only in a
     human↔agent session — and a Feishu human is a face we do not know, so it gets the chat glyph. */
  const counterpart = ((): Counterpart => {
    if (session.surface === "a2a") {
      const peerId = session.peer?.id;
      const peer = peerId ? agents?.find((candidate) => candidate.id === peerId) : undefined;
      const avatar = peer ? resolveAvatar(peer) : undefined;
      return {
        kind: "peer",
        name: peer?.name ?? session.peer?.name ?? peerId ?? "peer",
        seed: peer?.id ?? peerId,
        hue: avatar?.hue,
        initials: avatar?.initials,
        image: avatar?.image,
      };
    }
    if (session.surface === "dreaming") return { kind: "dreaming", name: "dreaming" };
    if (session.surface === "other")
      return { kind: "internal", name: session.lineage?.parentId ? "delegation" : "system" };
    if (session.surface === "feishu") return { kind: "feishu", name: "Feishu" };
    if (session.origin === "task") return { kind: "internal", name: "task" };
    return { kind: "human", name: "you" };
  })();
  const history = deriveModelHistory(session.items);
  const model = currentModel(session);
  const waiting = formatWaitingOn(session.waitingOn, now);
  const untitled = !session.title?.trim();
  const titleLabel = untitled && untitledLabel ? untitledLabel : displayTitle(session.title);
  /** the harness says a turn is running; the tail says it is still finishing after the status flips */
  const running = session.status === "running";
  const thinking = !self && turnInProgress(session, now);
  const canSend = !blockedReason && composerState(session).enabled;
  const allowFiles = filesInput ?? runtime?.capabilities.files === true;
  const canDropFiles = allowFiles && session.acceptsTurns && canSend;
  const composerRef = useRef<ComposerHandle>(null);
  const [dropActive, setDropActive] = useState(false);
  const onPaneDragOver = (event: ReactDragEvent<HTMLElement>) => {
    if (!canDropFiles || !isFileDrag(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    if (!dropActive) setDropActive(true);
  };
  const onPaneDragLeave = (event: ReactDragEvent<HTMLElement>) => {
    if (!canDropFiles || !isFileDrag(event)) return;
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    setDropActive(false);
  };
  const onPaneDrop = (event: ReactDragEvent<HTMLElement>) => {
    if (!canDropFiles || !isFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    setDropActive(false);
    const files = droppedFiles(event);
    if (files.length) composerRef.current?.addFiles(files);
  };
  // A failed turn's words are already in the harness's transcript; resend means them as a fresh turn.
  // Only a text-only human line is offered — files and voice notes are not re-uploaded from here.
  const lastHuman =
    !running && canSend
      ? [...session.items].reverse().find(
          (item) =>
            item.role === "user" &&
            !isLocalLine(item) &&
            item.text.trim() !== "" &&
            !(item.attachments?.length),
        )
      : undefined;
  const resendTurn = lastHuman ? () => onSend(lastHuman.text) : undefined;
  // the header says "focusing" while handing a line over, "thinking" for a turn, and "working" while
  // a background task is still running
  const ownStatus = session.hubState
    ? { label: session.hubState, tone: sessionStatusTone(session.hubState) }
    : sessionStatusOf(session, now);
  const showStatus =
    !self && (Boolean(session.status) || Boolean(session.hubState) || thinking || ownStatus.label === "working" || ownStatus.label === "focusing");
  const [stopError, setStopError] = useState(false);
  // a failed stop is about the turn on screen; when that turn ends the note is no longer true
  useEffect(() => {
    if (!running) setStopError(false);
  }, [running]);
  const stop = () => {
    if (!onStop || stopping) return;
    setStopError(false);
    void onStop().then((ok) => setStopError(!ok));
  };

  /* state and context are one block on the phone (inside the session's meta line) and columns of their
     own on a laptop; the pieces are built once so the two arrangements cannot disagree */
  const statusBits = (
    <>
      {/* The stop action belongs to the state, not the composer: it is one group with the badge so the
          control reads as "this running turn", aligned on the same centre line. */}
      <span className="detail-run-state">
        {showStatus && <StatusBadge label={ownStatus.label} tone={ownStatus.tone} testId="session-status" />}
        {running && onStop && (
          /* a task has no composer and can still be stopped; a session keeps its field open for a steer */
          <button
            type="button"
            className="stop-control"
            onClick={stop}
            disabled={stopping}
            aria-busy={stopping}
            aria-label={stopping ? "stopping the running turn" : "stop the running turn"}
          >
            <Icon name="stop" size={11} />
            {stopping ? "stopping…" : "stop"}
          </button>
        )}
      </span>
      {stopError && (
        <span className="stop-error" role="alert">
          could not stop the turn — it is still running
        </span>
      )}
      {session.approvals.length > 0 && <span className="attention">needs a decision</span>}
      {waiting && <span className={`detail-waiting ${waiting.overdue ? "overdue" : "chip chip-muted"}`}>{waiting.text}</span>}
    </>
  );
  const contextMeter = session.context ? (
    <div className="detail-context" data-testid="session-context">
      <Meter
        used={session.context.usedTokens}
        window={session.context.windowTokens}
        label={`${formatTokens(session.context.usedTokens)} / ${formatTokens(session.context.windowTokens)}`}
      />
    </div>
  ) : null;

  // The transcript follows its tail. It opens at the latest line, and new lines keep arriving in view
  // while the reader is at the end; someone reading higher up is never pulled away — except by their own
  // message, which is where they just were.
  const body = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  // the ref decides whether new lines are followed; the state decides whether the way back is offered
  const [atEndShown, setAtEndShown] = useState(true);
  const onScroll = () => {
    const el = body.current;
    if (!el) return;
    const next = el.scrollHeight - el.scrollTop - el.clientHeight < AT_END_PX;
    atEnd.current = next;
    setAtEndShown(next);
  };
  const jumpToLatest = () => {
    const el = body.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    atEnd.current = true;
    setAtEndShown(true);
  };
  /**
   * A steer landed above the tools, so the marker jumps to it. Scroll the transcript only: the old
   * `scrollIntoView` also scrolled every ancestor (and could move the document), which shifted the whole
   * window instead of the line the reader was looking for.
   */
  const jumpToSteer = (id: string) => {
    const el = body.current;
    const target = el?.querySelector<HTMLElement>(`[data-testid="item-${id}"]`);
    if (!el || !target) return;
    const view = el.getBoundingClientRect();
    const line = target.getBoundingClientRect();
    el.scrollTop += line.top - view.top - (el.clientHeight - line.height) / 2;
    // the jump is a scroll this page made, and the next line to arrive must not undo it: settle the
    // distance now instead of waiting for the browser's scroll event
    const next = el.scrollHeight - el.scrollTop - el.clientHeight < AT_END_PX;
    atEnd.current = next;
    setAtEndShown(next);
  };
  // Where a steer landed: the line this page drew while it is still in the transcript, else the newest
  // copy the harness sent back. An older line with the same words is a previous turn, not this steer.
  const newestEcho = steerNote
    ? session.items.reduce<SessionItem | undefined>((found, item) => {
        if (item.role !== "user" || item.id === steerNote.localId) return found;
        if (item.text.trim() !== steerNote.text.trim()) return found;
        return item;
      }, undefined)
    : undefined;
  const jumpId = steerNote
    ? (session.items.some((item) => item.id === steerNote.localId) ? steerNote.localId : newestEcho?.id)
    : undefined;
  // the clock matches the line "jump to it" lands on, not the moment the request left this page
  const steerAt = steerNote ? (session.items.find((item) => item.id === jumpId)?.at ?? steerNote.at) : undefined;
  const last = session.items[session.items.length - 1];
  const own = last ? isLocalLine(last) : false;
  // A page loaded above the fold must not shove the reader down with it: remember the height at the
  // click and give the new content back as scroll, so the line they were on stays where it was.
  const anchor = useRef<{ height: number; count: number } | null>(null);
  const askEarlier = () => {
    const el = body.current;
    if (el) anchor.current = { height: el.scrollHeight, count: session.items.length };
    onLoadEarlier?.();
  };
  const hasEarlier = Boolean(session.hasMore && session.cursor && onLoadEarlier);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const held = anchor.current;
    if (held && session.items.length > held.count) {
      el.scrollTop += el.scrollHeight - held.height;
      anchor.current = null;
    } else if (atEnd.current || own) {
      el.scrollTop = el.scrollHeight;
    }
    // the content can grow or shrink without a scroll event (thinking bubble, reply, page, loading
    // line); the pill must reflect the reader's real distance from the end, not the last scroll
    const next = el.scrollHeight - el.scrollTop - el.clientHeight < AT_END_PX;
    atEnd.current = next;
    setAtEndShown(next);
  }, [session.items.length, thinking, own, steerNote?.localId, transcript?.loading, transcript?.error, historyError, hasEarlier, session.lastError?.message, session.lastError?.at]);
  /**
   * The pane's own box changes with no line arriving and no scroll event — the composer grows with a
   * long message, the work pills or their panels expand, the content panel opens, the window resizes —
   * and the distance to the tail changes with it. Following the tail when the reader was there keeps
   * them there; otherwise the pill reflects the new, real distance instead of the last scroll.
   */
  useEffect(() => {
    const el = body.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (atEnd.current) {
        el.scrollTop = el.scrollHeight;
        setAtEndShown(true);
        return;
      }
      const next = el.scrollHeight - el.scrollTop - el.clientHeight < AT_END_PX;
      atEnd.current = next;
      setAtEndShown(next);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // a read that failed changes no items: drop the anchor so the next new line does not shift the view
  useEffect(() => {
    if (!loadingEarlier) anchor.current = null;
  }, [loadingEarlier]);

  return (
    <article
      className={`detail${self ? " note-detail" : ""}${dropActive ? " is-file-drag" : ""}`}
      data-testid="session-detail"
      onDragOver={canDropFiles ? onPaneDragOver : undefined}
      onDragLeave={canDropFiles ? onPaneDragLeave : undefined}
      onDrop={canDropFiles ? onPaneDrop : undefined}
    >
      {dropActive && (
        <div className="detail-drop" role="status">
          <Icon name="paperclip" size={18} />
          <span>drop files to attach</span>
        </div>
      )}
      <header className={`detail-head${compact ? " is-compact" : ""}`} data-testid="session-header">
        {onBack && (
          /* the way back lives in the same band as the conversation, not in a bar above it */
          <button type="button" className="detail-back" onClick={onBack} aria-label={backLabel ?? "back to agents"} data-testid="mbar-back">
            <Icon name="chevron" size={18} className="mbar-back-icon" />
          </button>
        )}
        {self && showIdentity && (
          <div className="detail-agent" data-testid={compact ? "mbar-agent" : "session-agent"}>
            {user && (
              <span className="avatar-wrap">
                <Avatar name={user.name} seed={user.id} image={user.avatar} />
              </span>
            )}
            <span className="identity-lines">
              <span className="row-title">{user?.name ?? "you"}</span>
              <span className="rt-kind">notes to self</span>
            </span>
          </div>
        )}
        {!self && agent && showIdentity && (
          /* the same anatomy as the tree row above: avatar with presence, name, harness · instance */
          <div className="detail-agent" data-testid={compact ? "mbar-agent" : "session-agent"}>
            <AgentIdentity agent={agent} runtime={runtime} avatarHue={avatarHue} avatarInitials={avatarInitials} avatarImage={avatarImage} avatarAura={agentAura} />
          </div>
        )}
        <div className="detail-session">
          <h2 className={untitled ? "is-untitled" : undefined}>
            <span className="detail-title">{titleLabel}</span>
            {session.origin === "task" && <span className="tag tag-task">task</span>}
            {session.primary && <span className="tag tag-primary">main</span>}
            <SourceTag session={session} />
            {sensitive && (
              <span className="tag tag-sensitive" data-testid="session-sensitive-tag">{sensitiveLabel ?? "nsfw"}</span>
            )}
          </h2>
          {self ? (
            <div className="detail-meta" data-testid="session-meta">
              <span>
                {session.items.length} {session.items.length === 1 ? "entry" : "entries"}
              </span>
              <span>only you can see this</span>
            </div>
          ) : (
            <div className="detail-meta" data-testid="session-meta">
              <ModelChip model={model} history={history} compact={compact} />
              <div className="detail-state" data-testid="session-state">{statusBits}</div>
              {contextMeter}
            </div>
          )}
        </div>
        <div className="detail-tools">
          {onOpenWindow && !compact && (
            <IconButton
              icon="window"
              label="open session in a new window"
              title="Open this session in a new window"
              iconSize={16}
              onClick={onOpenWindow}
              testId="open-session-window"
              className="content-toggle"
            />
          )}
          {onToggleSensitive && (
            <IconButton
              icon={sensitive ? "eyeOff" : "eye"}
              label={sensitive ? "mark this session as normal" : "mark this session as NSFW or intimate"}
              title={
                sensitive
                  ? "marked NSFW / intimate — click to treat it as normal"
                  : "mark this session as NSFW / intimate (hidden in public mode)"
              }
              iconSize={16}
              pressed={sensitive}
              onClick={onToggleSensitive}
              testId="session-sensitive-toggle"
              className={`content-toggle sensitive-toggle${sensitive ? " is-on" : ""}`}
            />
          )}
          {content && (
            /* the way into the content panel; a dot says documents are waiting behind it */
            <IconButton
              icon="panel"
              label={
                content.open
                  ? "close content"
                  : content.count > 0
                    ? `open content (${content.count} ${content.count === 1 ? "tab" : "tabs"})`
                    : "open content"
              }
              title={
                content.open
                  ? "close the panel — open tabs stay"
                  : content.count > 0
                    ? `open the panel — ${content.count} open ${content.count === 1 ? "tab" : "tabs"}`
                    : "open the panel"
              }
              iconSize={16}
              expanded={content.open}
              controls={content.open ? "content-panel" : undefined}
              onClick={content.onToggle}
              testId="content-toggle"
              className="content-toggle"
            >
              {!content.open && content.count > 0 && <span className="content-badge" aria-hidden="true" />}
            </IconButton>
          )}
        </div>
      </header>
      {/* three regions, the way a chat window is built: a fixed header, a scrolling body, a fixed
          composer. The header and the composer must not scroll away from the transcript. */}
      <div className="detail-body" ref={body} onScroll={onScroll}>
        {hasEarlier && (
          /* the harness sends a window; this asks for what came before it without losing what is shown */
          <div className="history-more">
            <button type="button" onClick={askEarlier} disabled={loadingEarlier} aria-busy={loadingEarlier}>
              {loadingEarlier ? "reading earlier history…" : "load earlier history"}
            </button>
          </div>
        )}
        {historyError && (
          <p className="history-error" role="alert">
            {historyError}
          </p>
        )}
        {notice}
        {!self && !transcript?.loading && !transcript?.error && <StaleBanner asOf={session.asOf} now={now} />}
        {transcript?.error && session.items.length > 0 && (
          <p className="banner banner-warn transcript-refresh" role="status" data-testid="transcript-refresh-error">
            could not refresh this transcript — showing the last known words.{" "}
            {transcript.onRetry && (
              <button type="button" className="transcript-retry" onClick={transcript.onRetry}>
                try again
              </button>
            )}
          </p>
        )}
        {session.lease && <LeaseBanner lease={session.lease} />}
        {session.approvals.map((a: Approval) => (
          <ApprovalCard key={a.id} approval={a} onDecide={onDecide} />
        ))}
        {!self && (
          <SessionSchedules
            schedules={(agent?.runtimes ?? [])
              .filter((item) => !runtime || item.id === runtime.id)
              .flatMap((item) => (item.schedules ?? []).filter((schedule) => schedule.sessionId === session.id))}
            now={now}
          />
        )}
        <Items
          items={session.items}
          progress={session.progress}
          origin={session.origin === "task" ? "task" : "session"}
          canSend={canSend}
          thinking={thinking}
          loading={transcript?.loading}
          error={transcript?.error}
          onRetry={transcript?.onRetry}
          agent={agent}
          user={user}
          counterpart={counterpart}
          avatarHue={avatarHue}
          avatarInitials={avatarInitials}
          avatarImage={avatarImage}
          onOpenLink={content?.onOpenLink}
          onOpenAttachment={content?.onOpenAttachment}
          onResend={canSend ? onResendItem : undefined}
          onCancel={onCancelItem}
          markdownUser={markdownUser}
        />
        {session.lastError && (
          <TurnError
            error={session.lastError}
            now={now}
            onResend={resendTurn}
            onAcknowledge={onAcknowledgeError}
          />
        )}
        {running && steerNote && jumpId && (
          /* pinned at the tail, and only while the turn it went into is running: a steer is delivered
             where the turn already is, so without this the line you just sent sits above the tool traces
             you are watching. Once the turn ends the note is history, not a live status. */
          <p className="steer-note" role="status">
            delivered into the running turn at {steerAt?.slice(11, 16)}
            <button type="button" onClick={() => jumpToSteer(jumpId)}>
              jump to it
            </button>
          </p>
        )}
      </div>
      {/* The way back to the tail. It floats above the composer, so it is there whenever the reader is
          above the end — including after "jump to it", when the reply lands below their view. */}
      <div className="composer-dock">
        {!atEndShown && (
          <button type="button" className="tail-jump" onClick={jumpToLatest} data-testid="jump-to-latest">
            jump to latest
            <Icon name="chevron" size={12} className="tail-jump-icon" />
          </button>
        )}
        <WorkSummary
          tasks={session.progress}
          artifacts={session.artifacts}
          onOpenArtifact={content?.onOpenArtifact}
          now={now}
        />
        <Composer
          ref={composerRef}
          session={session}
          draftKey={draftKey}
          onSend={onSend}
          onInterrupt={onStop}
          blockedReason={blockedReason}
          canSteer={self ? false : runtime?.capabilities.steering !== false}
          audioInput={audioInput ?? runtime?.capabilities.audioInput === true}
          filesInput={allowFiles}
          agentName={agent?.name}
          agentVoice={agent?.voice}
          voiceCallReply={!self}
          autoFocus={autoFocus}
          placeholder={placeholder}
        />
      </div>
    </article>
  );
}

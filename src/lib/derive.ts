// Pure derivations — the rules from SPEC.md §2.3, §5.2 and §5.4 that must not be re-implemented in a
// component. Every function here is deterministic and covered by tests/derive.test.ts.

import type { Agent, ModelRef, Runtime, Session, SessionItem } from "../types";
import { hasActiveProgress } from "./progress";

/**
 * Model history is DERIVED from turns, never stored (SPEC §2.3): one source of truth, so a switch
 * mid-session shows up because a turn was served by a different model — not because a separate field
 * said so.
 */
export function deriveModelHistory(items: SessionItem[]): { model: ModelRef; at: string }[] {
  const out: { model: ModelRef; at: string }[] = [];
  for (const item of items) {
    if (!item.servedBy) continue;
    const last = out[out.length - 1];
    const same =
      last && last.model.provider === item.servedBy.provider && last.model.model === item.servedBy.model;
    if (!same) out.push({ model: item.servedBy, at: item.at });
  }
  return out;
}

/** The model that actually served the most recent turn — what the chip should say. */
export function currentModel(session: Session): ModelRef | undefined {
  const history = deriveModelHistory(session.items);
  return history.length ? history[history.length - 1].model : session.model;
}

/** Context is rendered as used/window tokens; the ratio is computed at render, never stored. */
export function contextRatio(used: number, window: number): number {
  if (!Number.isFinite(window) || window <= 0) return 0;
  return Math.min(1, Math.max(0, used / window));
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

/** Primary pinned first, then most recently active (SPEC §5.2). Never a tree.
 *  Activity is `updatedAt`/`createdAt`, never `asOf`: `asOf` is when a poll last read the row, so
 *  sorting by it made every 5 s fleet refresh shuffle the list. */
export function sortSessions(sessions: Session[]): Session[] {
  const at = (session: Session) => session.updatedAt ?? session.createdAt ?? session.asOf;
  return [...sessions].sort((a, b) => {
    if (a.primary !== b.primary) return a.primary ? -1 : 1;
    return at(b).localeCompare(at(a)) || a.id.localeCompare(b.id);
  });
}

/**
 * The newest harness timestamp in a list, sent as `since` on the next list read. `updatedAt` is
 * activity; `createdAt` covers a session that has not been written since it was made. `asOf` is when
 * the bridge last read the row, not when the harness changed it, so it is deliberately excluded.
 */
export function newestStamp(sessions: Session[]): string | undefined {
  let newest: string | undefined;
  const take = (at?: string) => {
    if (at && (!newest || at > newest)) newest = at;
  };
  for (const session of sessions) {
    take(session.updatedAt ?? session.createdAt);
    // A task update does not move the session's own clock, but it does move the status word. The
    // incremental list must ask past the newest task too, or a 5 s poll never sees progress change.
    for (const task of session.progress ?? []) take(task.updatedAt);
  }
  return newest;
}

/** Merge an incremental answer into the last known list: changed rows replace, the rest stay known. */
export function mergeChangedRows(current: Session[], changed: Session[]): Session[] {
  if (!changed.length) return current;
  const byId = new Map(current.map((session) => [session.id, session]));
  for (const row of changed) byId.set(row.id, row);
  return [...byId.values()];
}

/**
 * The rail is Aviary's working set: sessions a human started in Aviary. Another surface's sessions
 * (Feishu, a2a, the agent's own, the dream lane) live on the agent page, where the card says who is
 * talking. Aerie sessions have no surface and remain.
 */
export function railSessions(sessions: Record<string, Session[]>): Record<string, Session[]> {
  return Object.fromEntries(
    Object.entries(sessions).map(([key, list]) => [
      key,
      // an agent-closed chat or a finished task leaves the rail; the agent page keeps them behind its
      // closed toggle. One predicate for every harness: explicit close or a terminal status.
      list.filter(
        (session) =>
          session.surface !== "feishu" &&
          session.surface !== "other" &&
          session.surface !== "dreaming" &&
          session.surface !== "a2a" &&
          !isClosedSession(session),
      ),
    ]),
  );
}

/**
 * The selection to open with: what the window was showing last time, checked against the tree it has
 * now. A retired agent or a session that no longer exists falls back to that agent's newest session,
 * and an agent that is gone falls back to nothing — the caller opens the first agent as before.
 */
export function pickSelection(
  agents: Agent[],
  sessions: Record<string, Session[]>,
  saved?: { agentId?: string; runtimeId?: string; sessionId?: string },
): { agentId: string; runtimeId: string; sessionId?: string } | undefined {
  if (!saved?.agentId) return undefined;
  const agent = agents.find((a) => a.id === saved.agentId);
  if (!agent) return undefined;
  const runtime = agent.runtimes.find((r) => r.id === saved.runtimeId) ?? agent.runtimes[0];
  if (!runtime) return undefined;
  const list = sessions[`${agent.id}/${runtime.id}`] ?? [];
  const chosen = list.find((s) => s.id === saved.sessionId) ?? sortSessions(list)[0];
  return { agentId: agent.id, runtimeId: runtime.id, sessionId: chosen?.id };
}

/** A row is worth a dot in the rail if it needs a decision or is overdue. */
export function needsAttention(session: Session, now = new Date()): boolean {
  if (session.lastError) return true;
  if (session.approvals.length > 0) return true;
  if (session.waitingOn?.until && new Date(session.waitingOn.until).getTime() < now.getTime()) return true;
  return false;
}

/** Closed sessions are the record, not the working set: their old failures never count. */
export function attentionCount(sessions: Session[], now = new Date()): number {
  return sessions.filter((s) => !isClosedSession(s) && needsAttention(s, now)).length;
}

/** "waiting on CI · 18:40" and "overdue by 4m" — the deadline is the reason to show a task at all. */
export function formatWaitingOn(
  waitingOn: Session["waitingOn"],
  now = new Date(),
): { text: string; overdue: boolean } | null {
  if (!waitingOn) return null;
  if (!waitingOn.until) return { text: waitingOn.label, overdue: false };
  const until = new Date(waitingOn.until);
  if (!Number.isFinite(until.getTime())) return { text: waitingOn.label, overdue: false };
  const diffMin = Math.round((until.getTime() - now.getTime()) / 60000);
  const hhmm = until.toISOString().slice(11, 16);
  if (diffMin < 0) return { text: `${waitingOn.label} · overdue by ${Math.abs(diffMin)}m`, overdue: true };
  return { text: `${waitingOn.label} · ${hhmm}`, overdue: false };
}

/** Stale when the connector's last read is older than 60 s (SPEC §5.4). */
export function isStale(asOf: string, now = new Date(), thresholdSec = 60): boolean {
  const readAt = new Date(asOf).getTime();
  if (!Number.isFinite(readAt)) return true;
  return (now.getTime() - readAt) / 1000 > thresholdSec;
}

export function formatAge(asOf: string, now = new Date()): string {
  const at = new Date(asOf).getTime();
  if (!Number.isFinite(at)) return "";
  const sec = Math.max(0, Math.round((now.getTime() - at) / 1000));
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.round(sec / 60)}m ago`;
  if (sec < 86_400) return `${Math.round(sec / 3600)}h ago`;
  // Past a day an hour count ("39h ago", "112h ago") is arithmetic, not a clock: roll the unit.
  if (sec < 604_800) return `${Math.round(sec / 86_400)}d ago`;
  if (sec < 2_592_000) return `${Math.round(sec / 604_800)}w ago`;
  if (sec < 31_536_000) return `${Math.round(sec / 2_592_000)}mo ago`;
  return `${Math.round(sec / 31_536_000)}y ago`;
}

/** A schedule's next occurrence as a short wait: "in 5m", "in 3h", or "due" once it is past. */
export function formatNext(at: string | undefined, now = new Date()): string {
  if (!at) return "";
  const when = new Date(at).getTime();
  if (!Number.isFinite(when)) return "";
  const ms = when - now.getTime();
  if (ms <= 0) return "due";
  const sec = Math.max(1, Math.round(ms / 1000));
  if (sec < 60) return `in ${sec}s`;
  if (sec < 3600) return `in ${Math.round(sec / 60)}m`;
  if (sec < 86_400) return `in ${Math.round(sec / 3600)}h`;
  if (sec < 604_800) return `in ${Math.round(sec / 86_400)}d`;
  return `in ${Math.round(sec / 604_800)}w`;
}

/** A session that will not move again on its own: the agent page hides these behind its toggle. */
const CLOSED_STATUS = new Set([
  "done",
  "complete",
  "completed",
  "succeeded",
  "success",
  "failed",
  "cancelled",
  "canceled",
  "closed",
  "archived",
  "expired",
]);

export function isClosedSession(session: Session): boolean {
  return session.closed === true || (session.status ? CLOSED_STATUS.has(session.status.toLowerCase()) : false);
}

/** The models this agent's sessions report, most-used first. Derived from the plugin's own sessions. */
export function agentModels(sessions: Session[]): { model: ModelRef; count: number }[] {
  const seen = new Map<string, { model: ModelRef; count: number }>();
  for (const session of sessions) {
    const model = currentModel(session) ?? session.model;
    if (!model) continue;
    const key = `${model.provider}/${model.model}`;
    const entry = seen.get(key);
    if (entry) entry.count += 1;
    else seen.set(key, { model, count: 1 });
  }
  return [...seen.values()].sort((a, b) => b.count - a.count || a.model.model.localeCompare(b.model.model));
}

export interface AgentOverview {
  online: boolean;
  running: number;
  /** sessions whose page is still handing a new message to the bridge */
  focusing: number;
  /** sessions with a background task still in progress */
  working: number;
  attention: number;
  open: number;
  closed: number;
  lastActive?: string;
}

/** One vocabulary for every status surface: the rail, a session row, a card and a header. */
export type StatusTone = "is-focusing" | "is-running" | "is-working" | "is-attention" | "is-idle" | "is-offline" | "is-done";
export type AgentStatusTone = Exclude<StatusTone, "is-done">;

/**
 * The word a person reads for a harness status. A turn in progress is "thinking": the agent process is
 * always running, so "running" described the daemon, not what the agent is doing. "Working" is kept for
 * a background task (see `sessionStatusOf`), which outlives the turn that started it. The wire status
 * stays `running` — this is the label, not the contract.
 */
export function sessionStatusLabel(status?: string): string {
  if (!status) return "";
  return status.toLowerCase() === "running" ? "thinking" : status;
}

/** A harness's session status in the shared tone vocabulary. Unknown states stay quiet, not red. */
export function sessionStatusTone(status?: string): StatusTone {
  switch ((status ?? "").toLowerCase()) {
    case "running":
      return "is-running";
    case "failed":
    case "error":
      return "is-offline";
    case "needs_input":
    case "needs-attention":
    case "needs_attention":
      return "is-attention";
    case "done":
    case "complete":
    case "completed":
    case "succeeded":
    case "success":
      return "is-done";
    default:
      return "is-idle";
  }
}

/**
 * How long a tail user/tool row keeps the turn reading as in progress after the status says idle. The
 * harness can flip the status a moment before the last assistant line is projected; the grace covers
 * that edge without letting a genuinely failed/old turn spin forever.
 */
export const TURN_TAIL_GRACE_MS = 15_000;

/**
 * Is a turn in progress? The harness status is the first fact, but a user or tool row at the tail
 * means the answer is not on screen yet — including when the status has already turned idle (the
 * reply is being written). An assistant tail is the answer, so the work reads as done.
 */
export function turnInProgress(session: Session, now = new Date()): boolean {
  // the bridge has not acknowledged the line yet: the page is handing it over, not the harness
  // thinking. The optimistic user line at the tail must not start the tail grace either.
  if (session.focusing) return false;
  const status = (session.status ?? "").toLowerCase();
  if (status === "running") return true;
  // a waiting/failed/done task keeps its own word; the tail grace is for an idle turn still finishing
  if (status && status !== "idle") return false;
  let index = session.items.length - 1;
  while (index >= 0 && isLocalLine(session.items[index])) index--;
  const last = session.items[index];
  if (!last || last.undelivered) return false;
  if (last.role !== "user" && last.role !== "tool") return false;
  const at = new Date(last.at).getTime();
  if (!Number.isFinite(at)) return false;
  const age = now.getTime() - at;
  return age >= 0 && age < TURN_TAIL_GRACE_MS;
}

/**
 * The session's own word: a running turn is "thinking", and a background task that is still running is
 * "working". A task outlives the turn that started it, so a session whose status is idle is not idle
 * while its work is in flight. A failed or waiting harness status keeps its own word.
 */
export function sessionStatusOf(session: Session, now = new Date()): { label: string; tone: StatusTone } {
  // the client's own phase comes first: a line can be on screen while the POST is unacknowledged
  if (session.focusing) return { label: "focusing", tone: "is-focusing" };
  if (turnInProgress(session, now)) return { label: "thinking", tone: "is-running" };
  const status = (session.status ?? "").toLowerCase();
  // only an otherwise-idle (or unstated) session is described by its background work; a failure or a
  // decision the harness reports is more important than the job still running behind it
  if (hasActiveProgress(session.progress) && (!status || status === "idle")) {
    // a turn is the live mint; background work is its cooler sibling, so the two read apart
    return { label: "working", tone: "is-working" };
  }
  return { label: sessionStatusLabel(session.status), tone: sessionStatusTone(session.status) };
}

export interface AgentStatus {
  label: "focusing" | "thinking" | "working" | "needs attention" | "idle" | "unreachable";
  tone: AgentStatusTone;
}

/** Computed from the sessions already on screen — no probe, no extra request. Reachability outranks
 *  work state (nothing there can be working), then the earliest work phase wins: a message being
 *  handed over (focusing), then an active turn (thinking), then a decision that waits, then a
 *  background task that outlived its turn (working). */
export function agentStatusOf(overview: AgentOverview): AgentStatus {
  if (!overview.online) return { label: "unreachable", tone: "is-offline" };
  if (overview.focusing > 0) return { label: "focusing", tone: "is-focusing" };
  if (overview.running > 0) return { label: "thinking", tone: "is-running" };
  if (overview.attention > 0) return { label: "needs attention", tone: "is-attention" };
  if (overview.working > 0) return { label: "working", tone: "is-working" };
  return { label: "idle", tone: "is-idle" };
}

export function agentStatus(agent: Agent, sessions: Session[], now = new Date()): AgentStatus {
  return agentStatusOf(agentOverview(agent, sessions, now));
}

/** What the agent page's status line says, computed from the tree the window already has. */
export function agentOverview(agent: Agent, sessions: Session[], now = new Date()): AgentOverview {
  const closed = sessions.filter(isClosedSession).length;
  let last = "";
  for (const session of sessions) {
    // asOf is when the window last read, not when anything happened; activity is updatedAt/createdAt
    const at = session.updatedAt ?? session.createdAt;
    if (at > last) last = at;
  }
  // A closed chat is the record, not the working set: it must not keep saying the agent is running or
  // needs a human after the agent retired it.
  const active = sessions.filter((session) => !isClosedSession(session));
  // One derivation for the agent row and every session row: a running turn is thinking, a background
  // task that outlived it is working, and a just-sent line is focusing. Counting the raw harness status
  // made the agent say idle while a row (or its detail) said thinking (measured 2026-12-14).
  const states = active.map((session) => sessionStatusOf(session, now));
  return {
    online: agent.runtimes.some((runtime) => runtime.reachable),
    running: states.filter((state) => state.label === "thinking").length,
    focusing: states.filter((state) => state.label === "focusing").length,
    working: states.filter((state) => state.label === "working").length,
    attention: attentionCount(active, now),
    open: sessions.length - closed,
    closed,
    ...(last ? { lastActive: formatAge(last, now) } : {}),
  };
}

/** Search is over what a card shows: the title, the state, the model and the origin. */
/** The card's kind: who the conversation is between (DESIGN: the card carries the participants). */
export type SessionKind = "user" | "a2a" | "dreaming" | "task" | "system";
export function sessionKind(session: Session): SessionKind {
  if (session.surface === "dreaming") return "dreaming";
  if (session.surface === "a2a") return "a2a";
  if (session.surface === "other") return "system";
  // a task row is the agent's own work inside a user session; it is not a peer conversation
  if (session.origin === "task") return "task";
  return "user";
}

export function filterAgentSessions(
  sessions: Session[],
  query: string,
  showClosed: boolean,
  showSystem = false,
  onlyAttention = false,
  now = new Date(),
): Session[] {
  const q = query.trim().toLowerCase();
  return sessions.filter((session) => {
    if (!showClosed && isClosedSession(session)) return false;
    // A needs-attention lens also reaches the agent's own work: an open internal session that waits
    // on a human must not stay hidden behind the internal toggle. A closed session never needs
    // attention now — it is the record.
    if (onlyAttention && (isClosedSession(session) || !needsAttention(session, now))) return false;
    if (!showSystem && !onlyAttention && sessionKind(session) === "system") return false;
    if (!q) return true;
    const model = currentModel(session) ?? session.model;
    const haystack = `${displayTitle(session.title)} ${session.status ?? ""} ${session.origin} ${session.peer?.id ?? ""} ${model ? `${model.provider}/${model.model}` : ""}`;
    return haystack.toLowerCase().includes(q);
  });
}

/** Tool items collapse to one line: name + state + summary (SPEC §5.5). */
export function toolLine(item: SessionItem): string {
  if (!item.tool) return item.text;
  const state = item.tool.state === "start" ? "running" : "done";
  return `${item.tool.name} · ${state}${item.tool.summary ? ` — ${item.tool.summary}` : ""}`;
}

/** One call and the result that answered it — the unit a command row opens to. */
export interface ToolEntry {
  call: SessionItem;
  result?: SessionItem;
}

/**
 * The harness sends a call and its result as two items, in order. Pair them FIFO so a command opens
 * to its own output instead of a sibling row; the canonical item has no call id, and this is the
 * honest reading of the event order. A result with no call stays its own entry; a call with no
 * result is still a call, and therefore running.
 */
export function pairToolCalls(items: SessionItem[]): ToolEntry[] {
  const entries: ToolEntry[] = [];
  const waiting: SessionItem[] = [];
  for (const item of items) {
    if (item.tool?.state === "start") {
      waiting.push(item);
      continue;
    }
    const call = waiting.shift();
    if (call) entries.push({ call, result: item });
    else entries.push({ call: item });
  }
  for (const call of waiting) entries.push({ call });
  return entries;
}

/** The composer exists only when the harness accepts turns and nobody else holds the write lease. */
export function composerState(session: Session): { enabled: boolean; reason?: string } {
  if (!session.acceptsTurns) {
    if (session.origin === "task") return { enabled: false, reason: "this is a task — it reports outcomes, it does not take messages" };
    if (session.surface === "dreaming") return { enabled: false, reason: "the nightly dream lane — its report is read-only here" };
    if (session.surface === "a2a") return { enabled: false, reason: "agent-to-agent — this conversation is read-only here" };
    if (session.surface === "feishu") return { enabled: false, reason: "this conversation belongs to Feishu — it is read-only in Aviary" };
    if (session.surface === "other") return { enabled: false, reason: "this session was not started in Aviary — it is read-only here" };
    return { enabled: false, reason: "this session is read-only here" };
  }
  if (session.lease) return { enabled: false, reason: `held by ${session.lease.holder} since ${session.lease.since}` };
  // a running turn does not close the composer: what you type then is a steer, and the harness queues it

  return { enabled: true };
}

/**
 * Why the field is off for reasons the session cannot know: the harness is unreachable, or it is only
 * being read. SPEC §5.4 — the reason names the harness and the host.
 */
export function runtimeBlockReason(runtime: Runtime | undefined): string | undefined {
  if (!runtime) return undefined;
  if (!runtime.reachable) return `${runtime.kind} on ${runtime.host} is unreachable — nothing here is live`;
  if (runtime.capabilities.send === false) return `${runtime.kind} on ${runtime.host} is read-only from here — nothing can be sent`;
  return undefined;
}

/** How long a line sent from this page waits for the harness to show it back before it is let go. */
export const LOCAL_LINE_LIFETIME_MS = 10 * 60_000;
/** the harness stamps a line with its own clock; this is how far apart the two may be and still be one line */
const SAME_LINE_WINDOW_MS = 2 * 60_000;

/** a line sent from this page and not yet shown back by the harness */
export const isLocalLine = (item: SessionItem) => item.id.startsWith("local-");

/**
 * The transcript the pane shows: what the harness returned, then the lines sent from this page that the
 * harness has not shown back yet. The harness is the authority — once it returns a user line with the same
 * words near the same time, the local copy goes, so a line is never on screen twice. A line the harness
 * refused stays (SPEC §4.2.1 — a refused message must not vanish), unless the harness later shows that same
 * message was accepted after all (a cold-session send that outlived its timeout). A delivered line the
 * harness has not shown after ten minutes is let go: it is not coming, and the transcript is the harness's.
 */
export function mergeLocalItems(fetched: SessionItem[], local: SessionItem[], now = new Date()): SessionItem[] {
  if (local.length === 0) return fetched;
  const claimed = new Set<number>();
  const dropped = new Set<number>();
  // Match delivered lines before refused ones and newest first, so a fresh successful send claims its
  // server echo instead of an older refused line with the same words taking it.
  const order = local
    .map((line, index) => ({ line, index }))
    .sort((a, b) => {
      const ua = a.line.undelivered ? 1 : 0;
      const ub = b.line.undelivered ? 1 : 0;
      if (ua !== ub) return ua - ub;
      return new Date(b.line.at).getTime() - new Date(a.line.at).getTime();
    });
  for (const { line, index } of order) {
    const at = new Date(line.at).getTime();
    if (!line.undelivered && now.getTime() - at >= LOCAL_LINE_LIFETIME_MS) {
      dropped.add(index);
      continue;
    }
    const words = line.text.trim();
    const hasMedia = line.attachments?.some((attachment) => attachment.kind !== "ui") ?? false;
    // Attachments are downloaded by the harness after the send is accepted; on a slow agent-host
    // link that can take a minute or two, so a line carrying media waits the full outbox lifetime
    // for its echo instead of the tighter text window.
    const matchWindow = hasMedia ? LOCAL_LINE_LIFETIME_MS : SAME_LINE_WINDOW_MS;
    // A voice-only message has no words to match against. Its media is the line's identity, so a
    // fetched user row carrying an attachment near the same time is that message.
    const needsMedia = words === "" && hasMedia;
    const match = fetched.findIndex(
      (fetchedItem, fetchedIndex) =>
        fetchedItem.role === "user" &&
        !claimed.has(fetchedIndex) &&
        (needsMedia
          ? (() => {
              const fetchedMedia = fetchedItem.attachments?.filter((attachment) => attachment.kind !== "ui") ?? [];
              const localMedia = line.attachments?.filter((attachment) => attachment.kind !== "ui") ?? [];
              const sameStableMedia =
                localMedia.length === fetchedMedia.length &&
                localMedia.every((localAttachment) => fetchedMedia.some((fetchedAttachment) => fetchedAttachment.id === localAttachment.id));
              const kinds = (attachments: typeof localMedia) => attachments.map(({ kind }) => kind).sort().join(",");
              const names = (attachments: typeof localMedia) =>
                attachments.map(({ title, alt }) => title ?? alt ?? "").filter(Boolean).sort().join("|");
              return (
                sameStableMedia ||
                (localMedia.length > 0 &&
                  (kinds(localMedia) === kinds(fetchedMedia) ||
                    (localMedia.length === fetchedMedia.length &&
                      names(localMedia) !== "" &&
                      names(localMedia) === names(fetchedMedia))))
              );
            })()
          : fetchedItem.text.trim() === words) &&
        Math.abs(new Date(fetchedItem.at).getTime() - at) < matchWindow &&
        // a refused line was sent before its timeout; a matching server echo cannot predate the click
        (!line.undelivered || new Date(fetchedItem.at).getTime() >= at - 5_000),
    );
    if (match < 0) continue;
    claimed.add(match);
    dropped.add(index);
  }
  const keep = local.filter((_, index) => !dropped.has(index));
  return keep.length ? [...fetched, ...keep] : fetched;
}

/** Keep in step with SESSION_TITLE_MAX in server/session-titles.mjs. */
export const SESSION_TITLE_MAX = 120;

/** What a session is called before the harness has named it — a title is never invented from the id. */
export function displayTitle(title: string | undefined): string {
  const clean = title?.trim();
  return clean ? clean : "(untitled session)";
}

/** The timestamp a transcript line is ordered by; malformed stamps keep their relative place last. */
const itemTime = (item: SessionItem): number => {
  const ms = Date.parse(item.at ?? "");
  return Number.isFinite(ms) ? ms : Number.MAX_SAFE_INTEGER;
};

/**
 * Transcript lines in chronological order. A page that came in with older unseen lines is ordered by
 * their time, not by arrival: a fresh window can start earlier than a cached one, and appending those
 * lines would put old messages after new ones. Equal timestamps keep the order they arrived in.
 */
export function orderTranscript(items: SessionItem[]): SessionItem[] {
  let ordered = true;
  for (let index = 1; index < items.length; index += 1) {
    if (itemTime(items[index]) < itemTime(items[index - 1])) {
      ordered = false;
      break;
    }
  }
  if (ordered) return items;
  return items
    .map((item, index) => ({ item, index, time: itemTime(item) }))
    .sort((a, b) => (a.time === b.time ? a.index - b.index : a.time < b.time ? -1 : 1))
    .map(({ item }) => item);
}

/**
 * A transcript accumulates. Every poll returns only the newest page (DSH keeps the last turns), and a
 * page older than that is loaded on request; joining them by id means a poll never takes back lines
 * already on screen. The fresher copy wins — a tool that has since finished keeps its output — and a
 * page re-sent across a boundary is not shown twice. Lines are ordered by their timestamps, so a full
 * page that brings older lines the cached window did not have still lands before the newer ones.
 */
export function mergeTranscript(older: SessionItem[], newer: SessionItem[]): SessionItem[] {
  if (older.length === 0) return orderTranscript(newer);
  if (newer.length === 0) return orderTranscript(older);
  const out = [...older];
  const index = new Map(out.map((item, i) => [item.id, i]));
  for (const item of newer) {
    const at = index.get(item.id);
    if (at === undefined) {
      index.set(item.id, out.length);
      out.push(item);
    } else {
      out[at] = item;
    }
  }
  return orderTranscript(out);
}

/** A copy of a connector's row without the keys it left undefined, so a sparse row never blanks a fuller one. */
export function compact<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** Use the same observation for status on the rail and in the conversation. */
export function mergeSessionDetail(row: Session, detail: Session | undefined): Session {
  if (!detail) return row;
  const [newer, older] = detail.asOf > row.asOf ? [detail, row] : [row, detail];
  // The newer observation owns every metadata field. `compact` keeps a sparse newer read from
  // blanking a field the older one knew; the transcript and its artifacts always come from the
  // detail, and an error absent from the newer read means the last turn did not fail (do not
  // resurrect the older failure).
  const merged: Session = {
    ...older,
    ...compact(newer),
    items: detail.items,
    artifacts: detail.artifacts,
    asOf: newer.asOf,
    updatedAt: newer.updatedAt ?? older.updatedAt,
    status: newer.status ?? older.status,
    progress: newer.progress ?? older.progress,
    ...(newer.lastError ? { lastError: newer.lastError } : { lastError: undefined }),
  };
  return merged;
}

/**
 * A refreshed list must not drop a session this page made a moment ago: until the connector has caught
 * up, the row it has not listed yet stays in front of the ones it has.
 */
export function keepLocalRows(previous: Session[], next: Session[], localIds: Set<string>): Session[] {
  if (localIds.size === 0) return next;
  const listed = new Set(next.map((s) => s.id));
  const mine = previous.filter((s) => localIds.has(s.id) && !listed.has(s.id));
  return mine.length ? [...mine, ...next] : next;
}

/**
 * Monogram for an agent avatar: first letter of the first and last word, so "Ada Lovelace" reads AL and a
 * single word reads its first letter. One letter is deliberate — two letters of a single word is noise at 11 px.
 */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const first = words[0][0] ?? "";
  const last = words.length > 1 ? (words[words.length - 1][0] ?? "") : "";
  return (first + last).toUpperCase();
}

/** Hues the avatar palette is allowed to use: 15° apart, so two agents rarely share one. */
export const AVATAR_HUES = 24;

/**
 * A stable hue per agent, derived from the id rather than the name: renaming an agent must not repaint
 * it, and an agent keeps its hue across a move from one harness to another (SPEC §2.1 — the id is the identity).
 * FNV-1a over the id, folded into AVATAR_HUES steps so the palette stays small and recognisable. The
 * fold reads the HIGH half of the hash: `hash % 24` clustered the fleet (10 ids → 8 hues, two pairs
 * sharing one), `hash >>> 16 % 24` gives all 10 distinct (measured 2026-12-04).
 */
export function avatarHue(id: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return ((hash >>> 16) % AVATAR_HUES) * (360 / AVATAR_HUES);
}

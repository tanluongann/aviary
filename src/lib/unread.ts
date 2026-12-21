// Unread means "something happened here since you last looked" (SPEC §5.2). It is derived, never stored
// as a flag: the harness reports when a chat last moved, the transcript says which lines are new, and
// the only thing the window owns is how far the human has read — one mark per chat.
//
// Every time in a mark is the harness's own stamp. The window's clock never enters, so a device with a
// wrong clock neither hides nor invents unread, and two windows agree because they compare the same
// stamps (measured 2026-12-12 on .20: rows and lines both carry milliseconds).

import type { ReadMark, ReadMarks, Session, SessionItem } from "../types";
import { isLocalLine, orderTranscript } from "./derive";

/** What one chat shows. `fresh` is the fact; `count` is how many new messages, once the transcript has answered. */
export interface Unread {
  /** the chat changed since the human last looked at it */
  fresh: boolean;
  /** agent lines newer than the last one they saw; 0 when nothing new was said or the transcript has not answered yet */
  count: number;
}

export const NOTHING: Unread = { fresh: false, count: 0 };

/** The pill never grows past three characters. */
export const UNREAD_CAP = 99;
/** A mark nobody has touched for this long is forgotten; a chat that old is not waiting to be read. */
export const READ_MAX_AGE_MS = 45 * 24 * 60 * 60 * 1000;
/** The most marks one person keeps; the oldest go first. */
export const READS_MAX = 500;

/** The mark's key: a session id is not unique across agents and runtimes, the route's three parts are. */
export const readKey = (agentId: string, runtimeId: string, sessionId: string) => `${agentId}/${runtimeId}|${sessionId}`;

/** A harness stamp as ISO milliseconds, so stamps from two sources compare as text; undefined when it is not a time. */
export function stamp(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

/** The later of two normalized stamps. */
export const laterStamp = (a: string | undefined, b: string | undefined): string | undefined => later(a, b);

const later = (a: string | undefined, b: string | undefined): string | undefined => {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return a > b ? a : b;
};

/**
 * A chat the human can write in from Aviary is tracked from the moment it is listed, taken as read
 * then: there is no way to tell a new arrival from old backlog, and a chat the human owns is one they
 * will open. Any other session is tracked once they have looked at it.
 */
export function unreadTracked(session: Session): boolean {
  return session.acceptsTurns && session.origin !== "task";
}

/** A chat seen for the first time, read as it stands: the row's time, and no line yet. */
export function baselineMark(session: Session): ReadMark | undefined {
  const u = stamp(session.updatedAt);
  return u ? { u } : undefined;
}

/** The newest line the harness wrote in what is on screen; a line sent from this page is not the transcript's yet. */
export function lastLine(items: SessionItem[]): SessionItem | undefined {
  const ordered = orderTranscript(items);
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const item = ordered[index];
    if (!isLocalLine(item) && stamp(item.at)) return item;
  }
  return undefined;
}

/**
 * Move a mark forward, never back. A stale transcript read, or a window that was behind, cannot take
 * back what was read; a mark with no line yet (the transcript was still loading) keeps the one it had.
 */
export function advanceMark(prev: ReadMark | undefined, next: ReadMark): ReadMark {
  if (!prev) return { ...(next.id ? { id: next.id } : {}), ...(stamp(next.at) ? { at: stamp(next.at) } : {}), ...(stamp(next.u) ? { u: stamp(next.u) } : {}) };
  const prevAt = stamp(prev.at);
  const nextAt = stamp(next.at);
  const line =
    nextAt !== undefined && (prevAt === undefined || nextAt >= prevAt)
      ? // the same instant, read again without its id: the line already known is still the one read
        { ...((next.id ?? (nextAt === prevAt ? prev.id : undefined)) ? { id: next.id ?? prev.id } : {}), at: nextAt }
      : prevAt !== undefined
        ? { ...(prev.id ? { id: prev.id } : {}), at: prevAt }
        : {};
  const u = later(stamp(prev.u), stamp(next.u));
  return { ...line, ...(u ? { u } : {}) };
}

/** Two windows' marks, each key moved forward only. */
export function mergeMarks(local: ReadMarks, incoming: ReadMarks): ReadMarks {
  const out: ReadMarks = { ...local };
  for (const [key, mark] of Object.entries(incoming)) out[key] = advanceMark(out[key], mark);
  return out;
}

/** The same marks, whatever order the keys come in. */
export function sameMarks(a: ReadMarks, b: ReadMarks): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => {
    const x = a[key];
    const y = b[key];
    return y !== undefined && sameMark(x, y);
  });
}

/** One mark, unchanged. */
export function sameMark(a: ReadMark | undefined, b: ReadMark | undefined): boolean {
  if (!a || !b) return a === b;
  return a.id === b.id && a.at === b.at && a.u === b.u;
}

/** Has the chat moved since the human looked? `covered` is the row time the newest transcript read answered. */
export function movedSince(session: Session, mark: ReadMark | undefined, covered?: string): boolean {
  const now = stamp(session.updatedAt);
  const seen = later(stamp(mark?.u), stamp(covered));
  return Boolean(now && seen && now > seen);
}

/**
 * How many lines the agent has spoken since the mark: after the line they saw, or — once that line has
 * left the page, or for a chat seen only as a row — after its time. The human's own lines and tool
 * rows are not messages. A line sent from this page is not the transcript's and is skipped.
 */
export function newMessages(items: SessionItem[], mark: ReadMark): number {
  const lines = orderTranscript(items).filter((item) => !isLocalLine(item));
  const index = mark.id ? lines.findIndex((item) => item.id === mark.id) : -1;
  const since = index >= 0 ? undefined : stamp(mark.at) ?? stamp(mark.u);
  let count = 0;
  for (let at = index >= 0 ? index + 1 : 0; at < lines.length; at += 1) {
    const item = lines[at];
    if (item.role !== "assistant") continue;
    if (since !== undefined && !((stamp(item.at) ?? "") > since)) continue;
    count += 1;
  }
  return count;
}

/**
 * What a chat shows. `items` is the freshest transcript the window has: a list projection has none,
 * so a chat that moved reads as fresh with no count until its transcript answers.
 */
export function unreadOf(session: Session, mark: ReadMark | undefined, items: SessionItem[] | undefined): Unread {
  if (!mark) return NOTHING;
  const moved = movedSince(session, mark);
  const count = items ? newMessages(items, mark) : 0;
  if (!moved && count === 0) return NOTHING;
  return { fresh: true, count };
}

/** A group's total: the messages add up, and any fresh chat makes the group fresh. */
export function totalOf(states: Iterable<Unread>): Unread {
  let fresh = false;
  let count = 0;
  for (const state of states) {
    if (!state.fresh) continue;
    fresh = true;
    count += state.count;
  }
  return fresh ? { fresh, count } : NOTHING;
}

/** The number on a pill: capped, because three digits is already a wall. */
export function unreadLabel(count: number): string {
  return count > UNREAD_CAP ? `${UNREAD_CAP}+` : String(count);
}

/** The newest stamp a mark carries, for pruning. */
const touched = (mark: ReadMark): number => {
  const u = stamp(mark.u);
  const at = stamp(mark.at);
  const last = later(u, at);
  return last ? Date.parse(last) : Number.NaN;
};

/** Forget what nobody will read again: marks older than `maxAgeMs`, and beyond `max` the oldest. */
export function pruneMarks(marks: ReadMarks, now = Date.now(), maxAgeMs = READ_MAX_AGE_MS, max = READS_MAX): ReadMarks {
  const entries = Object.entries(marks)
    .map(([key, mark]) => [key, mark, touched(mark)] as const)
    .filter(([, , at]) => Number.isFinite(at) && now - at <= maxAgeMs)
    .sort((a, b) => b[2] - a[2])
    .slice(0, max);
  return Object.fromEntries(entries.map(([key, mark]) => [key, mark]));
}

/**
 * Keep only well-formed marks. The cache and the bridge both read what a client wrote, so an unknown
 * shape is dropped rather than trusted: a mark is three short strings and nothing else.
 */
export function cleanMarks(input: unknown): ReadMarks {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const out: ReadMarks = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (key.length === 0 || key.length > 300 || !value || typeof value !== "object" || Array.isArray(value)) continue;
    const raw = value as Record<string, unknown>;
    const mark: ReadMark = {};
    if (typeof raw.id === "string" && raw.id.length > 0 && raw.id.length <= 200) mark.id = raw.id;
    const at = typeof raw.at === "string" ? stamp(raw.at) : undefined;
    const u = typeof raw.u === "string" ? stamp(raw.u) : undefined;
    if (at) mark.at = at;
    if (u) mark.u = u;
    if (mark.id || mark.at || mark.u) out[key] = mark;
  }
  return out;
}

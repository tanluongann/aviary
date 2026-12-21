// The last transcript window this browser read, per user. The fleet cache holds session rows; a row
// has no messages, so opening a chat is the moment its transcript becomes knowable. Keep that window
// so a launch paints the latest known conversation immediately, then let the harness read replace it.
//
// Bounded on purpose: the most recent sessions and the last lines of each, with the artifacts they
// carried so the content panel's tabs rebuild immediately. A browser that refuses storage still works
// for this visit; a malformed value is no cache.

import type { Artifact, Session, SessionItem } from "../types";
import { orderTranscript } from "./derive";
import { readKey, writeKey } from "./localStore";

const TRANSCRIPTS = "transcripts";
const VERSION = 1;
const MAX_SESSIONS = 40;
const MAX_ITEMS = 50;
const MAX_BYTES = 2_500_000;

const scopedKey = (userId: string) => `aviary.user.${userId}.${TRANSCRIPTS}`;

export interface StoredTranscripts {
  version: 1;
  at: string;
  sessions: Record<string, Session>;
}

/** The storage key for one user's cached transcript windows. */
export function transcriptCacheKey(userId: string): string {
  return scopedKey(userId);
}

function cleanItem(value: unknown): SessionItem | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const item = value as Record<string, unknown>;
  if (typeof item.id !== "string" || !item.id) return undefined;
  if (item.role !== "user" && item.role !== "assistant" && item.role !== "tool") return undefined;
  if (typeof item.text !== "string" || typeof item.at !== "string") return undefined;
  // Keep the item's own optional fields (tool state, attachments, servedBy) but not unknown blobs.
  return value as SessionItem;
}

function cleanArtifact(value: unknown): Artifact | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const artifact = value as Record<string, unknown>;
  if (typeof artifact.id !== "string" || !artifact.id) return undefined;
  if (artifact.kind !== "html" && artifact.kind !== "url") return undefined;
  if (typeof artifact.title !== "string") return undefined;
  // The document is kept so a restored artifact tab renders before the harness answers; the fresh
  // detail read replaces it. Bytes are bounded by the cache's total size, not by this cleaner.
  return {
    id: artifact.id,
    kind: artifact.kind,
    title: artifact.title,
    ...(typeof artifact.html === "string" ? { html: artifact.html } : {}),
    ...(typeof artifact.url === "string" ? { url: artifact.url } : {}),
    ...(typeof artifact.revision === "string" ? { revision: artifact.revision } : {}),
    ...(artifact.open === "auto" || artifact.open === "manual" ? { open: artifact.open } : {}),
    ...(typeof artifact.sessionId === "string" ? { sessionId: artifact.sessionId } : {}),
  };
}

function cleanSession(value: unknown): Session | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const session = value as Record<string, unknown>;
  if (typeof session.id !== "string" || !session.id) return undefined;
  if (typeof session.title !== "string") return undefined;
  if (typeof session.primary !== "boolean" || typeof session.acceptsTurns !== "boolean") return undefined;
  if (typeof session.origin !== "string") return undefined;
  if (typeof session.createdAt !== "string" || typeof session.asOf !== "string") return undefined;
  // A cached transcript from an older build may be out of order; order it before keeping the newest
  // window so a stored window is never the wrong lines in the wrong place.
  const items = orderTranscript(
    (Array.isArray(session.items) ? session.items : [])
      .map(cleanItem)
      .filter((item): item is SessionItem => Boolean(item)),
  ).slice(-MAX_ITEMS);
  const artifacts = (Array.isArray(session.artifacts) ? session.artifacts : [])
    .map(cleanArtifact)
    .filter((artifact): artifact is Artifact => Boolean(artifact));
  return {
    ...(value as Session),
    items,
    artifacts,
    approvals: Array.isArray(session.approvals) ? (session.approvals as Session["approvals"]) : [],
    // A cached page is only the latest window; the fresh read owns the earlier-page cursor.
    hasMore: false,
    cursor: undefined,
  };
}

/** This user's last transcript windows; a cache miss or a malformed value is simply empty. */
export function readTranscriptCache(userId?: string): Record<string, Session> {
  try {
    if (typeof window === "undefined" || !userId) return {};
    const raw = readKey(scopedKey(userId));
    if (!raw) return {};
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (!value || typeof value !== "object" || Array.isArray(value) || value.version !== VERSION) return {};
    const saved = value.sessions;
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
    const sessions: Record<string, Session> = {};
    for (const [id, entry] of Object.entries(saved)) {
      const session = cleanSession(entry);
      if (id && session) sessions[id] = session;
    }
    return sessions;
  } catch {
    return {};
  }
}

/**
 * Replace the cached windows with the most recent sessions. Artifact documents are not stored; only
 * their descriptors are. A quota error is not the UI's to report.
 */
export function writeTranscriptCache(sessions: Record<string, Session>, userId?: string): void {
  try {
    if (typeof window === "undefined" || !userId) return;
    const entries = Object.entries(sessions)
      .map(([key, value]) => [key, cleanSession(value)] as const)
      .filter((entry): entry is readonly [string, Session] => Boolean(entry[1]))
      .sort((a, b) => String(b[1].asOf ?? b[1].updatedAt ?? "").localeCompare(String(a[1].asOf ?? a[1].updatedAt ?? "")))
      .slice(0, MAX_SESSIONS);
    if (!entries.length) return;
    const stored = (list: readonly (readonly [string, Session])[]) => ({
      version: VERSION,
      at: new Date().toISOString(),
      sessions: Object.fromEntries(list),
    });
    let value = stored(entries);
    let serialized = JSON.stringify(value);
    // Keep the newest windows that fit; a single oversized session is dropped rather than truncating
    // the whole cache to nothing.
    while (serialized.length > MAX_BYTES && entries.length > 1) {
      entries.pop();
      value = stored(entries);
      serialized = JSON.stringify(value);
    }
    if (serialized.length > MAX_BYTES) return;
    writeKey(scopedKey(userId), serialized);
  } catch {
    /* a browser that refuses to remember is not an error the UI should report */
  }
}

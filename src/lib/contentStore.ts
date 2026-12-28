// The content panel's local memory. The URL records one visit (open, active tab, history); this keeps
// what the window was showing when it closed, so the macOS shell — which always launches at the bare
// bridge URL — comes back to the same documents. Only descriptors are stored: an artifact's HTML is
// the harness's copy and is re-read when the session is, never duplicated into localStorage.
//
// What is saved per session is the panel's small model: the open tab descriptors, the selected tab
// (`activeId`; absent = home), and the ids the reader closed. Closed ids are durable: restoring,
// polls, auto artifacts and stale URLs never re-add one; only an explicit open clears it.
//
// The same defensive split as prefs.ts and reads.ts: a browser that refuses storage still has the
// tabs for this visit, and a malformed value is treated as "nothing saved" rather than a crash.

import type { ContentKind, ContentState } from "./content";
import { artifactTabId, tabFromRouteId } from "./content";
import { readKey, writeKey } from "./localStore";

const CONTENT = "content";
const scopedKey = (userId: string) => `aviary.user.${userId}.${CONTENT}`;
const MAX_TABS = 100;
const MAX_CLOSED = 500;
const KINDS: readonly ContentKind[] = ["html", "url", "image", "audio", "video", "pdf", "markdown", "text", "file"];

export interface StoredTab {
  id: string;
  title: string;
  kind: ContentKind;
}

export interface StoredSessionContent {
  tabs: StoredTab[];
  activeId?: string;
  /** tab ids closed by hand; durable truth, so restore/auto/stale-URL never re-add one */
  closed: string[];
}

export interface StoredContent {
  /**
   * 5 = open tab descriptors + selected tab (home = no activeId) + closed tab ids.
   * 4 = the same without the closed list (folded out of tabs; old closes were not retained).
   * 3 = descriptors + selected + closed list (same shape as 5; migrated on read).
   * 2 = `dismissed` artifact ids and a `home` flag; dismissed ids become closed ids on read.
   * 1/absent = auto-added every artifact as a tab; its inactive artifact tabs collapse to the selected
   * one on read, because they were never a human's choice.
   */
  version?: 5;
  /** the panel was open over the conversation when this window last showed it (wide layouts only) */
  open: boolean;
  sessions: Record<string, StoredSessionContent>;
}

export const emptyContentStore = (): StoredContent => ({ version: 5, open: false, sessions: {} });

function cleanTab(value: unknown): StoredTab | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const tab = value as Record<string, unknown>;
  if (typeof tab.id !== "string" || !tab.id) return undefined;
  const kind = KINDS.includes(tab.kind as ContentKind) ? (tab.kind as ContentKind) : "file";
  return {
    id: tab.id,
    title: typeof tab.title === "string" ? tab.title : "",
    kind,
  };
}

function cleanStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string => typeof item === "string" && item.length > 0))];
}

/** One session, with old `dismissed` / `home` fields folded into `closed` / `activeId`. */
function cleanSession(value: unknown): StoredSessionContent | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const session = value as Record<string, unknown>;
  const tabs: StoredTab[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(session.tabs) ? session.tabs : []) {
    const tab = cleanTab(item);
    if (!tab || seen.has(tab.id) || tabs.length >= MAX_TABS) continue;
    seen.add(tab.id);
    tabs.push(tab);
  }
  // v2 stored artifact ids without the tab prefix in `dismissed`; fold them into the full closed ids.
  const dismissed = cleanStringList(session.dismissed).map((id) =>
    id.startsWith("artifact:") ? id : artifactTabId(id),
  );
  const closedList = [...new Set([...cleanStringList(session.closed), ...dismissed])].slice(-MAX_CLOSED);
  const closed = new Set(closedList);
  // v2 also kept the home selection in a separate flag; home is now the absence of an active tab.
  const active = session.home === true ? undefined : typeof session.activeId === "string" ? session.activeId : undefined;
  const activeId = active && !closed.has(active) ? active : undefined;
  return {
    tabs: tabs.filter((tab) => !closed.has(tab.id)),
    ...(activeId ? { activeId } : {}),
    closed: closedList,
  };
}

/** This user's saved panel, as a fresh object; signing out or a browser without storage has none. */
export function readContentStore(userId?: string): StoredContent {
  try {
    if (typeof window === "undefined" || !userId) return emptyContentStore();
    const raw = readKey(scopedKey(userId));
    if (!raw) return emptyContentStore();
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (!value || typeof value !== "object" || Array.isArray(value)) return emptyContentStore();
    // Version 1 auto-added every artifact as a tab. Keep its URL/attachment tabs and only the
    // artifact that was selected; the others were never a human's choice.
    const legacyAuto = value.version !== 2 && value.version !== 3 && value.version !== 4 && value.version !== 5;
    const sessions: Record<string, StoredSessionContent> = {};
    const saved = value.sessions;
    if (saved && typeof saved === "object" && !Array.isArray(saved)) {
      for (const [id, entry] of Object.entries(saved)) {
        let session = cleanSession(entry);
        if (!session) continue;
        if (legacyAuto) {
          const activeId = session.activeId;
          session = {
            ...session,
            tabs: session.tabs.filter((tab) => !tab.id.startsWith("artifact:") || tab.id === activeId),
          };
        }
        if (id) sessions[id] = session;
      }
    }
    return { version: 5, open: value.open === true, sessions };
  } catch {
    return emptyContentStore();
  }
}

export function writeContentStore(store: StoredContent, userId?: string): void {
  try {
    if (typeof window === "undefined" || !userId) return;
    writeKey(scopedKey(userId), JSON.stringify({ ...store, version: 5 }));
  } catch {
    /* a browser that refuses to remember is not an error the UI should report */
  }
}

/**
 * Open tabs that can be known without the session: a URL needs only its name. Artifacts and
 * attachments are rebuilt from the harness's copy when the transcript arrives, so a stored HTML
 * payload is never trusted over the file it came from.
 */
export function hydrateContent(store: StoredContent): Record<string, ContentState> {
  const states: Record<string, ContentState> = {};
  for (const [sessionId, saved] of Object.entries(store.sessions)) {
    const closed = [...(saved.closed ?? [])];
    const closedSet = new Set(closed);
    const tabs = saved.tabs.flatMap((savedTab) => {
      if (closedSet.has(savedTab.id)) return [];
      const tab = tabFromRouteId(savedTab.id);
      return tab && !closedSet.has(tab.id) ? [tab] : [];
    });
    const activeId = saved.activeId && tabs.some((tab) => tab.id === saved.activeId) ? saved.activeId : undefined;
    states[sessionId] = {
      tabs,
      ...(activeId ? { activeId } : {}),
      closed,
    };
  }
  return states;
}

/** One session's open documents as descriptors; the HTML and fetched bytes belong to the harness. */
export function storedSession(state: ContentState): StoredSessionContent {
  const ids = new Set(state.tabs.map((tab) => tab.id));
  const activeId = state.activeId && ids.has(state.activeId) ? state.activeId : undefined;
  return {
    tabs: state.tabs.slice(0, MAX_TABS).map(({ id, title, kind }) => ({ id, title, kind })),
    ...(activeId ? { activeId } : {}),
    closed: [...new Set(state.closed ?? [])].slice(-MAX_CLOSED),
  };
}

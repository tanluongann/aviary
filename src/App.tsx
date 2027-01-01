import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { Agent, Artifact, Attachment, Connector, ErrorAcks, HubThreadDetail, HubThreadSummary, Me, OutgoingAudio, OutgoingFile, ReadMark, ReadMarks, Session, SessionError, SessionItem, TaskProgress } from "./types";
import { agentStatus, attentionCount, composerState, displayTitle, isClosedSession, keepLocalRows, mergeChangedRows, mergeLocalItems, mergeSessionDetail, mergeTranscript, newestStamp, orderTranscript, pickSelection, railSessions, runtimeBlockReason, sessionKind, sortSessions } from "./lib/derive";
import {
  advanceMark,
  baselineMark,
  lastLine,
  mergeMarks,
  movedSince,
  NOTHING,
  laterStamp,
  readKey,
  sameMark,
  sameMarks,
  stamp,
  totalOf,
  unreadOf,
  unreadTracked,
  type Unread,
} from "./lib/unread";
import { readReads, setReadsSink, writeReads } from "./lib/reads";
import { acknowledgeError, isErrorAcknowledged, mergeAcks, readAcks, sameAcks, writeAcks } from "./lib/acks";
import { normaliseTags } from "./lib/tags";
import { useUnreadBadge } from "./lib/badges";
import { useNarrow, useViewportWidth, useWide } from "./lib/useNarrow";
import { useWindowFocus } from "./lib/useWindowFocus";
import {
  useAppearance,
  panelMaxWidth,
  RAIL_COLLAPSED_WIDTH,
  RAIL_DEFAULT,
  RAIL_MAX,
  RAIL_MIN,
} from "./lib/useAppearance";
import { resolveAvatar, resolveSessionTheme, themeStyle } from "./lib/theme";
import { desktopBridge } from "./lib/desktop";
import { deleteKey as deleteStoredKey, readKey as readStoredKey, writeKey as writeStoredKey } from "./lib/localStore";
import {
  PINNED_SESSIONS_MAX,
  readAllPreferences,
  readChatHue,
  readHiddenAgents,
  readNotesPreference,
  readPinnedSessions,
  readPrivacyMode,
  readSelection,
  readSessionSensitivity,
  setPreferenceSink,
  writeChatHue,
  writeHiddenAgents,
  writeNotesPreference,
  writePinnedSessions,
  writePrivacyMode,
  writeSelection,
  writeSessionSensitivity,
} from "./lib/prefs";
import { NOTE_RUNTIME_KEY, noteScope, noteTitle, noteToSession, sessionToNoteSummary, sortNotes } from "./lib/notes";
import { threadDetailToSession, threadPlaceholderSession, threadToSession } from "./lib/threads";
import {
  hiddenForSession,
  sensitiveLabel,
  visibleSessionMap,
  type PrivacyMode,
} from "./lib/privacy";
import { DEFAULT_ME, UserProvider } from "./lib/identity";
import {
  EMPTY_CONTENT,
  activateTab,
  addTabQuietly,
  closeTab,
  closeTabs,
  fileKind,
  mergeArtifacts,
  openTab,
  restoreTabs,
  tabFromArtifact,
  tabFromAttachment,
  tabFromRouteId,
  tabFromUrl,
  type ContentState,
  type ContentTab,
} from "./lib/content";
import {
  hydrateContent,
  readContentStore,
  storedSession,
  writeContentStore,
} from "./lib/contentStore";
import { readFleetCache, writeFleetCache, type StoredFleet } from "./lib/fleetCache";
import { readTranscriptCache, writeTranscriptCache } from "./lib/transcriptCache";
import { readRoute, writeRoute, type AppRoute } from "./lib/route";
import { AgentTree } from "./components/AgentTree";
import type { PinnedSessionEntry } from "./components/PinnedSessionRow";
import { CommandPalette, type CommandItem } from "./components/CommandPalette";
import { AgentPage } from "./components/AgentPage";
import { AgentThread } from "./components/AgentThread";
import { UserPage } from "./components/UserPage";
import { ContentPanel } from "./components/ContentPanel";
import { DetailBar } from "./components/MobileBar";
import { PaneResizer, type ResizeSource } from "./components/PaneResizer";
import { Settings } from "./components/Settings";
import { SessionDetail } from "./components/SessionDetail";
import { UnreachableBanner } from "./components/Banners";
import { IconButton } from "./ui/primitives";

const key = (agentId: string, runtimeId: string) => `${agentId}/${runtimeId}`;

/**
 * A phone pane that slides over another stays mounted through its exit so the push has a way back.
 * The timer is the CSS push duration; reduced motion passes 0 and changes state on the next tick.
 */
function useSlide(open: boolean, duration: number) {
  const [render, setRender] = useState<{ mounted: boolean; phase: "idle" | "entering" | "leaving" }>(() => ({
    mounted: open,
    phase: "idle",
  }));
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const wasOpen = useRef(open);
  // A layout effect so a pane opened from the first read (a phone deep link) is never committed
  // hidden for a frame before the slide state catches up.
  useLayoutEffect(() => {
    if (wasOpen.current === open) return;
    wasOpen.current = open;
    if (timer.current) clearTimeout(timer.current);
    if (open) {
      setRender({ mounted: true, phase: duration > 0 ? "entering" : "idle" });
      if (duration > 0) timer.current = setTimeout(() => setRender({ mounted: true, phase: "idle" }), duration);
    } else {
      setRender((current) => (current.mounted ? { mounted: true, phase: duration > 0 ? "leaving" : "idle" } : current));
      timer.current = setTimeout(() => setRender({ mounted: false, phase: "idle" }), duration);
    }
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [open, duration]);
  return render;
}

function scopeSessionRecords<T>(
  records: Record<string, T>,
  fleet?: StoredFleet,
  legacyOwner?: { sessionId: string; scope: string },
): Record<string, T> {
  const scoped: Record<string, T> = {};
  for (const [recordKey, value] of Object.entries(records)) {
    if (recordKey.includes("|")) {
      scoped[recordKey] = value;
      continue;
    }
    const owners = fleet?.agents.flatMap((agent) =>
      agent.runtimes
        .filter((runtime) => (fleet.sessions[key(agent.id, runtime.id)] ?? []).some((session) => session.id === recordKey))
        .map((runtime) => readKey(agent.id, runtime.id, recordKey)),
    ) ?? [];
    if (owners.length === 1) scoped[owners[0]] = value;
    else if (
      legacyOwner?.sessionId === recordKey &&
      (owners.length === 0 || owners.includes(legacyOwner.scope))
    ) {
      scoped[legacyOwner.scope] = value;
    }
  }
  return scoped;
}

function localSessionIds(made: Set<string>, runtimeKey: string): Set<string> {
  const prefix = `${runtimeKey}|`;
  return new Set([...made].filter((scope) => scope.startsWith(prefix)).map((scope) => scope.slice(prefix.length)));
}

/** Where the last steer of a session landed: the words, when they were sent, and the line this page drew. */
type SteerNote = { text: string; at: string; localId: string };

/** Drop one session's steer note, keeping the map's identity when it has none. */
const withoutSteer = (notes: Record<string, SteerNote>, id: string) => {
  if (!(id in notes)) return notes;
  const next = { ...notes };
  delete next[id];
  return next;
};

/** A quiet date for a row: the time today, the date older. */
function whenStamp(iso: string | undefined, now: Date): string {
  if (!iso) return "";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  if (at.toDateString() === now.toDateString()) {
    return at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  }
  return at.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

function whenOf(session: Session, now: Date): string {
  return whenStamp(session.updatedAt ?? session.asOf, now);
}

/**
 * The launch selection from the last cached fleet. The URL wins, then the remembered chat, then the
 * first visible agent's newest session — the same precedence the first live read uses. A URL naming a
 * session the cache has never seen still selects it, so its transcript can load while the list does.
 */
function cachedSelection(
  fleet: StoredFleet,
  route: AppRoute,
  userId: string,
): { agentId: string; runtimeId: string; sessionId?: string } | undefined {
  const hidden = new Set(readHiddenAgents(userId));
  const urlAgent = route.agent ? fleet.agents.find((agent) => agent.id === route.agent) : undefined;
  const urlRuntime = urlAgent?.runtimes.find((runtime) => runtime.id === route.runtime) ?? urlAgent?.runtimes[0];
  if (urlAgent && urlRuntime && route.session) {
    return { agentId: urlAgent.id, runtimeId: urlRuntime.id, sessionId: route.session };
  }
  const saved = pickSelection(fleet.agents, fleet.sessions, readSelection(userId));
  if (saved && !hidden.has(saved.agentId)) return saved;
  const fallback = fleet.agents.find((agent) => !hidden.has(agent.id)) ?? fleet.agents[0];
  const runtime = fallback?.runtimes[0];
  if (!fallback || !runtime) return undefined;
  const list = fleet.sessions[key(fallback.id, runtime.id)] ?? [];
  return { agentId: fallback.id, runtimeId: runtime.id, sessionId: sortSessions(list)[0]?.id };
}

/** The pane refreshes itself this often while a turn runs (SPEC §5.3). */
const POLL_MS = 5000;
/** After a delivered message, keep reading this long even if the harness's status has not caught up. */
const SETTLE_MS = 10_000;
/** A turn can write its last assistant line a moment after the status turns idle; read once more. */
const FINAL_READ_MS = 1500;
/** Ages, deadlines and the stale banner are facts about now, so the clock moves while the window is open. */
const CLOCK_TICK_MS = 30_000;
/** A chat that moved gets its transcript read in the background; this many reads run at once. */
const PROBE_IN_FLIGHT = 3;
/** …and never more than one per chat in this window: a working turn writes every few seconds, and the count can wait. */
const PROBE_EVERY_MS = 10_000;
/** Marks go to the bridge this long after the first unsent change; leaving the window sends them at once. */
const READ_SYNC_MS = 3_000;
/** A window nobody is looking at still has a tab title and a dock icon to keep true, at a slower pace. */
const HIDDEN_POLL_MS = 15_000;

/** how the pane keeps time; a test may shrink every interval to milliseconds */
export interface Timing {
  pollMs: number;
  settleMs: number;
  finalReadMs: number;
  clockTickMs: number;
  /** delay after the visible content before warming the rest; 0 disables it (tests) */
  warmMs: number;
  /** floor for the background fleet/roster poll; tests may shorten it */
  fleetPollMs?: number;
  /** how many older transcript pages to fetch quietly behind the newest one; 0 = only on request */
  prefetchPages?: number;
  /** how long to let the newest page paint before the first background page */
  prefetchDelayMs?: number;
}

const DEFAULT_TIMING: Timing = {
  pollMs: POLL_MS,
  settleMs: SETTLE_MS,
  finalReadMs: FINAL_READ_MS,
  clockTickMs: CLOCK_TICK_MS,
  warmMs: 0,
};

/** The last event-log sequence this browser applied; resets are explicit from the server. */
const streamCursorKey = (userId: string) => `aviary.user.${userId}.stream`;
function readStreamCursor(userId: string): number {
  try {
    const value = Number(readStoredKey(streamCursorKey(userId)));
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  } catch {
    return 0;
  }
}
function writeStreamCursor(userId: string, seq: number): void {
  if (!Number.isFinite(seq) || seq < 0) return;
  try {
    if (seq === 0) deleteStoredKey(streamCursorKey(userId));
    else writeStoredKey(streamCursorKey(userId), String(Math.floor(seq)));
  } catch {
    /* storage unavailable: EventSource's Last-Event-ID still resumes in this tab */
  }
}

/** A transcript read worth repeating: a timeout/offline failure or a 5xx. A 4xx is the answer. */
function retryableTranscript(error: unknown): boolean {
  const status = (error as { status?: number } | undefined)?.status;
  if (typeof status === "number") return status >= 500 || status === 408 || status === 429;
  return true;
}

export function App({
  connector,
  now: initialNow,
  timing = DEFAULT_TIMING,
  me: initialMe = DEFAULT_ME,
}: {
  connector: Connector;
  now: Date;
  timing?: Partial<Timing>;
  /** the assumed signed-in user and the deployment's control-plane link, fetched by main before mount */
  me?: Me;
}) {
  // the signed-in person is editable from their own page (display name); the bridge is the source
  const [me, setMe] = useState<Me>(initialMe);
  const userId = me.user.id;
  const {
    pollMs = POLL_MS,
    settleMs = SETTLE_MS,
    finalReadMs = FINAL_READ_MS,
    clockTickMs = CLOCK_TICK_MS,
    warmMs = 0,
    fleetPollMs = 5000,
    prefetchPages = 2,
    prefetchDelayMs = 1200,
  } = timing;
  /** the last fleet this browser saw, read once: the first paint is the last observation, then the read corrects it */
  const [cachedFleet] = useState<StoredFleet | undefined>(() => readFleetCache(userId));
  /** the URL this window was opened with, read once: it wins over the saved selection and the cache */
  const initialRoute = useRef<AppRoute>(readRoute(window.location.search));
  /** A popped-out window is the conversation only: no rail, ever, including after a resize. */
  const popout = initialRoute.current.popout === true;
  const [initialSelection] = useState(() =>
    cachedFleet ? cachedSelection(cachedFleet, initialRoute.current, userId) : undefined,
  );
  const [legacyOwner] = useState(() => {
    const route = initialRoute.current;
    if (route.agent && route.runtime && route.session) {
      return { sessionId: route.session, scope: readKey(route.agent, route.runtime, route.session) };
    }
    const selected = initialSelection ?? readSelection(userId);
    return selected?.agentId && selected.runtimeId && selected.sessionId
      ? { sessionId: selected.sessionId, scope: readKey(selected.agentId, selected.runtimeId, selected.sessionId) }
      : undefined;
  });
  const [agents, setAgents] = useState<Agent[]>(() => cachedFleet?.agents ?? []);
  const [byRuntime, setByRuntime] = useState<Record<string, Session[]>>(() => {
    const initial = cachedFleet?.sessions ?? {};
    return cachedFleet?.self?.length ? { ...initial, [NOTE_RUNTIME_KEY]: cachedFleet.self } : initial;
  });
  const byRuntimeRef = useRef(byRuntime);
  /** when each runtime's list was last read without `since`, so closed/deleted rows are reconciled */
  const lastFullSync = useRef<Record<string, number>>({});
  const [agentId, setAgentId] = useState<string | undefined>(() => initialSelection?.agentId);
  const [runtimeId, setRuntimeId] = useState<string | undefined>(() => initialSelection?.runtimeId);
  const [sessionId, setSessionId] = useState<string | undefined>(() => initialSelection?.sessionId);
  const sessionScope =
    agentId && runtimeId && sessionId ? readKey(agentId, runtimeId, sessionId) : undefined;
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set([...(cachedFleet?.expanded ?? []), ...(initialSelection?.agentId ? [initialSelection.agentId] : [])]),
  );
  /** the first fleet read has not answered: a group shows loading, never a false "no sessions" */
  const [fleetLoading, setFleetLoading] = useState(() => !cachedFleet);
  useEffect(() => {
    byRuntimeRef.current = byRuntime;
  }, [byRuntime]);
  /** the human's rail choices; hidden agents remain reachable by command and on their agent page */
  const [hiddenAgents, setHiddenAgents] = useState<string[]>(() => readHiddenAgents(userId));
  /** sessions pinned to the top of the rail, newest first, keyed by readKey scope */
  const [pinnedSessions, setPinnedSessions] = useState<string[]>(() => readPinnedSessions(userId));
  /** transcripts read on demand, hydrated from the browser's last read so a launch is not blank */
  const [details, setDetails] = useState<Record<string, Session>>(() =>
    scopeSessionRecords(readTranscriptCache(userId), cachedFleet, legacyOwner),
  );
  const detailsRef = useRef(details);
  const detailsDirty = useRef(false);
  /** the background warm runs once per window, after the visible transcript has landed */
  const warmStarted = useRef(false);
  const warmStopped = useRef(false);
  useEffect(() => {
    detailsRef.current = details;
    detailsDirty.current = true;
  }, [details]);
  useEffect(() => {
    // A running turn rewrites the detail every poll; write the last known window at most once a second.
    const timer = window.setInterval(() => {
      if (!detailsDirty.current) return;
      detailsDirty.current = false;
      writeTranscriptCache(detailsRef.current, userId);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [userId]);
  useEffect(() => {
    const flush = () => {
      if (!detailsDirty.current) return;
      detailsDirty.current = false;
      writeTranscriptCache(detailsRef.current, userId);
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [userId]);
  const loaded = useRef<Set<string>>(new Set());
  /** the initial transcript read, per session: loading is not empty and a failure is not "no history" */
  const [transcriptReads, setTranscriptReads] = useState<Record<string, { state: "loading" | "error"; error?: string }>>({});
  /** a retry asks the read effect to run again for the same session */
  const [transcriptAttempt, setTranscriptAttempt] = useState(0);
  /** transcript pages older than the window the harness sends by default, oldest-first */
  const [earlier, setEarlier] = useState<Record<string, { items: SessionItem[]; hasMore?: boolean; cursor?: string }>>({});
  /** full artifact HTML fetched after the newest transcript is on screen, per session */
  const [artifactBundles, setArtifactBundles] = useState<
    Record<string, { signature: string; artifacts: Artifact[] }>
  >({});
  /** the session whose earlier page is being read right now, so the button cannot be pressed twice */
  const [paging, setPaging] = useState<string>();
  /** a page that could not be read: the detail says so, and the button remains to try again */
  const [pagingErrors, setPagingErrors] = useState<Record<string, string | undefined>>({});
  /** lines sent from this page, per session: on screen until the harness shows them back, or refuses them */
  const [outbox, setOutbox] = useState<Record<string, SessionItem[]>>({});
  /** the last line delivered into a running turn, per session — where it landed is not the tail */
  const [steers, setSteers] = useState<Record<string, SteerNote>>({});
  /** the status last shown for the open session, readable from a send callback that outlived its render */
  const openStatus = useRef<string | undefined>(undefined);
  /** sessions made on this page: the connector's next list may not have them yet */
  const [made, setMade] = useState<Set<string>>(new Set());
  const madeRef = useRef(made);
  useEffect(() => {
    madeRef.current = made;
  }, [made]);
  const listSequence = useRef(0);
  const appliedList = useRef<Record<string, number>>({});
  const publishList = useCallback((runtimeKey: string, seq: number, rows: Session[], since?: string) => {
    if (seq < (appliedList.current[runtimeKey] ?? 0)) return;
    appliedList.current[runtimeKey] = seq;
    if (!since) lastFullSync.current[runtimeKey] = Date.now();
    setByRuntime((prev) => {
      const current = prev[runtimeKey] ?? [];
      const combined = since ? mergeChangedRows(current, rows) : rows;
      return { ...prev, [runtimeKey]: keepLocalRows(current, combined, localSessionIds(madeRef.current, runtimeKey)) };
    });
  }, []);
  /** when the last message of a session was delivered — the pane keeps reading for a while after it */
  const [sentAt, setSentAt] = useState<Record<string, number>>({});
  /**
   * Messages this page has put on screen but the bridge has not acknowledged yet, per session. This is
   * the "focusing" phase: local, never a harness status, and cleared by each send's answer (or refusal).
   * A count, not a flag: a second send into the same session must not lose its hand-over when the first
   * one is acknowledged.
   */
  const [focusing, setFocusing] = useState<Record<string, number>>({});
  const beginFocusing = useCallback((id: string) => {
    setFocusing((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }));
  }, []);
  const endFocusing = useCallback((id: string) => {
    setFocusing((prev) => {
      const count = (prev[id] ?? 0) - 1;
      if (count > 0) return { ...prev, [id]: count };
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);
  /** sessions whose stop was accepted, while the harness is still reporting a running turn */
  const [stopping, setStopping] = useState<Record<string, boolean>>({});
  /** bumped after a stop so the running session's poll runs now instead of on its next tick */
  const [refreshTick, setRefreshTick] = useState(0);
  const requestSessionRefresh = useRef<() => void>();
  /** blob URLs belonging to optimistic voice and file lines; revoked when the line leaves the outbox */
  const localUrls = useRef<Set<string>>(new Set());
  /** scopes whose panel selection has been decided: restored, or claimed by the reader or the URL */
  const claimedContent = useRef<Set<string>>(new Set());
  /** the runtime a new session is being made on, while the harness answers */
  const [creating, setCreating] = useState<string>();
  const [error, setError] = useState<string>();
  // Notes to self are the signed-in human's own sessions — sender = recipient = the same person. They
  // ride the standard session pipeline (list/detail/cache/outbox) under this source key; no agent,
  // grant, event stream or notification ever sees them. A bridge without the routes answers 404 and
  // leaves the rail's account block as is.
  const selfSource = Boolean(
    connector.listSelfSessions &&
      connector.getSelfSession &&
      connector.createSelfSession &&
      connector.sendSelfMessage &&
      connector.updateNote &&
      connector.deleteNote,
  );
  const [selfAvailable, setSelfAvailable] = useState(selfSource);
  const [selfListed, setSelfListed] = useState(() => !selfSource || cachedFleet?.self !== undefined);
  const selfUnavailable = useRef(!selfSource);
  const selfListing = useRef(false);
  const [notesOpen, setNotesOpen] = useState<boolean>(() => readNotesPreference(userId).expanded === true);
  const [notesError, setNotesError] = useState<string>();
  const [noteCreating, setNoteCreating] = useState(false);
  const [noteId, setNoteId] = useState<string>();
  const [freshNote, setFreshNote] = useState<string>();
  const selfOwner = useMemo(
    () => ({
      kind: "human" as const,
      id: me.user.id,
      name: me.user.name,
      ...(me.user.avatar ? { avatar: { image: me.user.avatar } } : {}),
    }),
    [me.user],
  );
  /** The durable copy of the notes group's open state and last-opened note is the user's preferences. */
  const persistNotes = useCallback(
    (patch: { expanded?: boolean; selected?: string }) => {
      const current = readNotesPreference(userId);
      const next: { expanded?: boolean; selected?: string } = { ...current, ...patch };
      if (!next.expanded) delete next.expanded;
      if (!next.selected) delete next.selected;
      writeNotesPreference(next, userId);
    },
    [userId],
  );
  /** Read the self source's session rows beside the fleet lists; failures keep the last shelf. */
  const refreshSelf = useCallback(async () => {
    const listSelf = connector.listSelfSessions?.bind(connector);
    if (!listSelf || selfUnavailable.current || selfListing.current) return;
    selfListing.current = true;
    try {
      const known = byRuntimeRef.current[NOTE_RUNTIME_KEY] ?? [];
      const full = !known.length || Date.now() - (lastFullSync.current[NOTE_RUNTIME_KEY] ?? 0) > 60_000;
      const since = full ? undefined : newestStamp(known);
      const seq = ++listSequence.current;
      const changed = await listSelf(since);
      selfUnavailable.current = false;
      setSelfAvailable(true);
      if (!since || changed.length) publishList(NOTE_RUNTIME_KEY, seq, changed, since);
    } catch (error) {
      if ((error as { status?: number }).status === 404) {
        selfUnavailable.current = true;
        setSelfAvailable(false);
      }
      // any other failure keeps the last shelf; the next poll, wake or online retries it
    } finally {
      selfListing.current = false;
      setSelfListed(true);
    }
  }, [connector, publishList]);

  /** the human's colour choice per session; absent means "whatever the session or agent declared" */
  const [userHues, setUserHues] = useState<Record<string, number | undefined>>({});
  /** how far the human has read each chat; the browser caches it and the bridge holds the copy every window shares */
  const [reads, setReads] = useState<ReadMarks>(() => readReads(userId));
  const readsRef = useRef(reads);
  /** failed turns this person acknowledged; the alert goes quiet until a new failure has a new signature */
  const [acks, setAcks] = useState<ErrorAcks>(() => readAcks(userId));
  const acksRef = useRef(acks);
  acksRef.current = acks;
  /** Take the bridge's acknowledgements: dismissal is monotonic, so another window can only add to ours. */
  const pullAcks = useCallback(() => {
    const getAcks = connector.getAcks?.bind(connector);
    if (!getAcks) return;
    void getAcks().then(
      (incoming) => {
        const next = mergeAcks(acksRef.current, incoming);
        if (sameAcks(next, acksRef.current)) return;
        acksRef.current = next;
        setAcks(next);
        writeAcks(next, userId);
      },
      () => undefined,
    );
  }, [connector, userId]);
  useEffect(() => {
    if (!connector.getAcks) return;
    pullAcks();
    const onVisible = () => {
      if (!document.hidden) pullAcks();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [connector, pullAcks]);
  const acknowledgeFailedTurn = useCallback(
    (scope: string, error: SessionError, fallbackAt?: string) => {
      const next = acknowledgeError(acksRef.current, scope, error, fallbackAt);
      if (next === acksRef.current) return;
      acksRef.current = next;
      setAcks(next);
      writeAcks(next, userId);
      if (!connector.saveAcks) return;
      void connector.saveAcks(next).then(
        (merged) => {
          const combined = mergeAcks(acksRef.current, merged);
          if (sameAcks(combined, acksRef.current)) return;
          acksRef.current = combined;
          setAcks(combined);
          writeAcks(combined, userId);
        },
        () => undefined,
      );
    },
    [connector, userId],
  );
  /**
   * The bridge's read marks have answered (or there is no bridge to ask). A fresh window must not
   * baseline a chat before those marks arrive: a baseline is a "read" write, and it would overwrite
   * the other windows' unread state forward-only.
   */
  const [readsLoaded, setReadsLoaded] = useState(() => !connector.getReads);
  /** the row time each newest transcript read answered, per chat, and when that read started */
  const [probes, setProbes] = useState<Record<string, { u?: string; at: number }>>({});
  const appearance = useAppearance(userId);
  const { scheme } = appearance;
  // Per-user privacy: public mode hides sensitive sessions from every Aviary surface; the override
  // map is this person's own yes/no on top of the agent's session tag. Both live on the bridge.
  const [privacyMode, setPrivacyModeState] = useState<PrivacyMode>(() => readPrivacyMode(userId));
  const [sessionSensitivity, setSessionSensitivityState] = useState<Record<string, boolean>>(() =>
    readSessionSensitivity(userId),
  );
  const privacyRef = useRef({ mode: privacyMode, overrides: sessionSensitivity });
  privacyRef.current = { mode: privacyMode, overrides: sessionSensitivity };
  const setPrivacyMode = useCallback(
    (mode: PrivacyMode) => {
      writePrivacyMode(mode, userId);
      setPrivacyModeState(mode);
    },
    [userId],
  );
  const togglePrivacyMode = useCallback(() => {
    setPrivacyModeState((prev) => {
      const next: PrivacyMode = prev === "public" ? "private" : "public";
      writePrivacyMode(next, userId);
      return next;
    });
  }, [userId]);
  const setSessionSensitive = useCallback(
    (scope: string, sensitive: boolean) => {
      setSessionSensitivityState((prev) => {
        const next = { ...prev, [scope]: sensitive };
        writeSessionSensitivity(next, userId);
        return next;
      });
    },
    [userId],
  );
  const [view, setView] = useState<"chat" | "settings" | "agent" | "note" | "you">("chat");
  /** the agent whose overview is open; the selected session is untouched until a card is clicked */
  const [agentPageId, setAgentPageId] = useState<string>();
  /** a hub A2A thread open over that page (page = its agent context) */
  const [threadId, setThreadId] = useState<string>();
  const [agentThreads, setAgentThreads] = useState<Record<string, HubThreadSummary[]>>({});
  const [threadsLoading, setThreadsLoading] = useState(false);
  const [threadsError, setThreadsError] = useState<string>();
  const [threadsRetry, setThreadsRetry] = useState(0);
  const [threadDetail, setThreadDetail] = useState<HubThreadDetail>();
  const [threadLoading, setThreadLoading] = useState(false);
  const [threadError, setThreadError] = useState<string>();
  const [threadRetry, setThreadRetry] = useState(0);
  const [commandOpen, setCommandOpen] = useState(false);

  // Dropping a file outside a drop zone must not navigate the window to the file; the panes' own
  // drop targets call preventDefault too and set their copy affordance.
  useEffect(() => {
    const hasFiles = (event: DragEvent) => Boolean(event.dataTransfer && Array.from(event.dataTransfer.types).includes("Files"));
    const over = (event: DragEvent) => {
      if (hasFiles(event)) event.preventDefault();
    };
    const drop = (event: DragEvent) => {
      if (hasFiles(event)) event.preventDefault();
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);

  // Cmd/Ctrl+K is the way in from anywhere; the rail also has a button for touch and discoverability.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      setCommandOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const [now, setNow] = useState(initialNow);
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), clockTickMs);
    return () => clearInterval(timer);
  }, [clockTickMs]);

  // A note is a self session in the shared list/detail maps; its shelf row keeps the NoteSummary
  // preview/entry count, freshest from the detail when one is cached.
  const noteKey = noteId ? noteScope(noteId) : undefined;
  const noteDetail = noteKey ? details[noteKey] : undefined;
  const noteRow = noteKey ? (byRuntime[NOTE_RUNTIME_KEY] ?? []).find((row) => row.id === noteId) : undefined;
  const notes = useMemo(
    () =>
      sortNotes(
        (byRuntime[NOTE_RUNTIME_KEY] ?? []).map((row) => {
          const detail = details[noteScope(row.id)];
          return sessionToNoteSummary(detail ? mergeSessionDetail(row, detail) : row);
        }),
      ),
    [byRuntime, details],
  );
  const notesAvailable = selfAvailable;
  const notesLoading = selfAvailable && !selfListed && notes.length === 0;
  /** the scope the reading pane and content panel act on: the open conversation or the open note */
  const activeScope = view === "note" ? noteKey : sessionScope;
  // The active session target: a fleet conversation or the self source (a note). Both share the
  // detail read/retry/cache and outbox paths below; notes keep ?note= URLs and the note:notes scope.
  const selfView = view === "note";
  const targetSessionId = selfView ? noteId : sessionId;
  const targetAgentId = selfView ? undefined : agentId;
  const targetRuntimeId = selfView ? undefined : runtimeId;
  const targetRuntimeKey = selfView ? NOTE_RUNTIME_KEY : agentId && runtimeId ? key(agentId, runtimeId) : undefined;

  // Narrow viewports get two screens — the tree, and the detail pushed over it (SPEC §5.6). The wide
  // layout shows both columns and ignores `screen`.
  const narrow = useNarrow();
  const narrowAtMount = useRef(narrow);
  /** only a wide window has room for the content panel as a third column; a sheet otherwise */
  const wide = useWide();
  const wideAtMount = useRef(wide);
  /** The avatar-only rail is a desktop arrangement; a phone keeps the tree as its navigation screen. */
  const railFolded = appearance.railCollapsed && !popout && !narrow;
  const [railAnimating, setRailAnimating] = useState(false);
  const railAnimTimer = useRef<number>();
  const railDrag = useRef<{ collapsed: boolean; width: number; opened: boolean } | null>(null);
  useEffect(() => () => {
    if (railAnimTimer.current !== undefined) window.clearTimeout(railAnimTimer.current);
  }, []);
  const animateRail = useCallback(() => {
    setRailAnimating(true);
    if (railAnimTimer.current !== undefined) window.clearTimeout(railAnimTimer.current);
    railAnimTimer.current = window.setTimeout(() => {
      railAnimTimer.current = undefined;
      setRailAnimating(false);
    }, 240);
  }, []);
  const toggleRail = useCallback(() => {
    animateRail();
    appearance.toggleRailCollapsed();
  }, [animateRail, appearance.toggleRailCollapsed]);
  const expandRail = useCallback(() => {
    animateRail();
    appearance.setRailCollapsed(false);
  }, [animateRail, appearance.setRailCollapsed]);
  /** The docked content panel may grow very wide on a large window, but keeps a readable pane for the chat. */
  const viewportWidth = useViewportWidth();
  const panelMax = panelMaxWidth(
    viewportWidth,
    railFolded ? RAIL_COLLAPSED_WIDTH : appearance.railWidth,
    popout,
  );
  const effectivePanelWidth = Math.min(appearance.panelWidth, panelMax);
  const resizePanel = useCallback(
    (width: number) => appearance.setPanelWidth(Math.min(width, panelMax)),
    [appearance.setPanelWidth, panelMax],
  );
  /** Shrinking the rail past its minimum folds it to the avatar strip instead of squeezing to a sliver.
   *  While folded the seam stays active: a drag right pulls it back open to the remembered width plus
   *  the pull, while keyboard/reset open it at the remembered/default width. */
  const onRailDragStart = useCallback(() => {
    railDrag.current = { collapsed: railFolded, width: appearance.railWidth, opened: false };
    if (railAnimTimer.current !== undefined) {
      window.clearTimeout(railAnimTimer.current);
      railAnimTimer.current = undefined;
    }
    setRailAnimating(false);
  }, [railFolded, appearance.railWidth]);
  const onRailDragEnd = useCallback(() => {
    railDrag.current = null;
  }, []);
  const resizeRail = useCallback(
    (width: number, source: ResizeSource = "drag") => {
      if (!Number.isFinite(width)) return;
      const drag = railDrag.current;
      if (drag?.collapsed) {
        const delta = width - RAIL_COLLAPSED_WIDTH;
        if (!drag.opened) {
          if (delta <= 0) return;
          drag.opened = true;
          if (railFolded) appearance.setRailCollapsed(false);
          appearance.setRailWidth(Math.max(RAIL_MIN, drag.width + delta));
          return;
        }
        const next = drag.width + delta;
        if (next < RAIL_MIN) {
          if (!railFolded) {
            appearance.setRailWidth(RAIL_MIN);
            appearance.setRailCollapsed(true);
          }
          return;
        }
        if (railFolded) appearance.setRailCollapsed(false);
        appearance.setRailWidth(next);
        return;
      }
      if (railFolded) {
        if (drag && !drag.collapsed && width >= RAIL_MIN) {
          appearance.setRailCollapsed(false);
          appearance.setRailWidth(width);
          return;
        }
        if (source === "reset") {
          animateRail();
          appearance.setRailCollapsed(false);
          appearance.setRailWidth(RAIL_DEFAULT);
          return;
        }
        if (source === "keyboard" && width > RAIL_COLLAPSED_WIDTH) {
          animateRail();
          appearance.setRailCollapsed(false);
          appearance.setRailWidth(Math.max(RAIL_MIN, appearance.railWidth));
        }
        return;
      }
      if (width < RAIL_MIN) {
        if (source !== "drag") animateRail();
        appearance.setRailWidth(RAIL_MIN);
        appearance.setRailCollapsed(true);
        return;
      }
      if (appearance.railCollapsed) appearance.setRailCollapsed(false);
      appearance.setRailWidth(width);
    },
    [
      appearance.railCollapsed,
      appearance.railWidth,
      appearance.setRailCollapsed,
      appearance.setRailWidth,
      animateRail,
      railFolded,
    ],
  );
  const [screen, setScreen] = useState<"tree" | "detail">(() =>
    initialRoute.current.popout ? "detail" : "tree",
  );
  const wantFocus = useRef(false);
  /** the panel state this browser last showed, kept untouched for restores while `contentStore` is written */
  const [savedContent] = useState(() => {
    const saved = readContentStore(userId);
    return { ...saved, sessions: scopeSessionRecords(saved.sessions, cachedFleet, legacyOwner) };
  });
  const [contentStore] = useState(() => ({
    open: savedContent.open,
    sessions: { ...savedContent.sessions },
  }));
  /** open content, per session: a session switch shows that session's documents, not the previous ones */
  const [contentBySession, setContentBySession] = useState<Record<string, ContentState>>(() =>
    hydrateContent(savedContent),
  );
  // The panel is part of the visible content: restore it from the saved content/URL before the
  // fleet bootstrap waits for every runtime. On a phone the sheet is never restored — it opens only
  // when the reader asks for a document, or when the URL explicitly names a panel — so opening a
  // chat can never land under the sheet. The URL still wins when it names a page or the tree.
  const initialPanel = Boolean(
    (initialRoute.current.panel || (savedContent.open && wide)) &&
      initialSelection?.sessionId &&
      !initialRoute.current.page &&
      !initialRoute.current.view &&
      initialRoute.current.screen !== "tree",
  );
  const [panelOpen, setPanelOpen] = useState(initialPanel);
  /** a tab named by the URL that the session has not projected yet; it stays in the URL until found */
  const [pendingTabId, setPendingTabId] = useState(() =>
    initialRoute.current.panel && initialRoute.current.tab !== "home" ? initialRoute.current.tab : undefined,
  );
  const wantContentFocus = useRef(false);
  /** the route below the current state is a user navigation: the sync effect pushes instead of replaces */
  const pendingPush = useRef(false);
  const markPush = useCallback(() => {
    pendingPush.current = true;
  }, []);
  /** Select home for one session: home is simply the absence of an active document. */
  const clearActiveTab = useCallback((scope: string) => {
    setPendingTabId(undefined);
    setContentBySession((prev) => {
      const current = prev[scope] ?? EMPTY_CONTENT;
      if (current.activeId === undefined) return prev;
      const next = { ...current };
      delete next.activeId;
      return { ...prev, [scope]: next };
    });
  }, []);

  /**
   * Every agent's sessions are read on load, over the cached last observation already on screen. The
   * tree has to answer "who needs me" for agents that are collapsed, so a lazy per-group fetch would
   * make the badges lie. One connector call per (agent, runtime) is cheap on loopback; a fleet that
   * grows past that needs a counts endpoint (SPEC §5.1), not a slower page.
   */
  useEffect(() => {
    let live = true;
    void refreshSelf();
    connector
      .listAgents()
      .then(async (list) => {
        if (!live) return;
        setAgents(list);
        setError(undefined);
        if (!list.length) {
          // with no agents the fleet has no fallback conversation, but a page in the URL is still the
          // place to be (settings, or the person's own page)
          const view = initialRoute.current.view;
          if (view) {
            setView(view);
            if (narrowAtMount.current) setScreen("detail");
          }
          setFleetLoading(false);
          return;
        }
        // The roster alone is worth a cache entry: on a slow bridge the next refresh can paint the
        // agents immediately while their session lists are still on the way.
        writeFleetCache(
          {
            agents: list,
            sessions: byRuntimeRef.current,
            ...(byRuntimeRef.current[NOTE_RUNTIME_KEY] ? { self: byRuntimeRef.current[NOTE_RUNTIME_KEY] } : {}),
            expanded,
          },
          userId,
        );
        const previous = byRuntimeRef.current;
        const pairs = await Promise.all(
          list.flatMap((agent) =>
            agent.runtimes.map(async (runtime) => {
              const id = key(agent.id, runtime.id);
              try {
                const known = previous[id] ?? [];
                const since = known.length ? newestStamp(known) : undefined;
                const seq = ++listSequence.current;
                const changed = await connector.listSessions(agent.id, runtime.id, since);
                const sessions = since ? mergeChangedRows(known, changed) : changed;
                // Publish each list as it lands; a slow agent must not hold every other list out of
                // the browser's cache until the Promise.all settles.
                if (live && (!since || changed.length)) publishList(id, seq, changed, since);
                return [id, sessions] as const;
              } catch {
                // one silent runtime must not blank the tree; keep the last observation if there is one
                return [id, undefined] as const;
              }
            }),
          ),
        );
        if (!live) return;
        const byKey: Record<string, Session[]> = {};
        for (const [id, sessions] of pairs) byKey[id] = sessions ?? previous[id] ?? [];
        const privacy = privacyRef.current;
        // Selection only considers what the current mode can show; the full rows stay cached.
        const visibleKey = visibleSessionMap(privacy.mode, privacy.overrides, byKey);
        const visibleOn = (agentId: string, runtimeId: string) =>
          sortSessions(visibleKey[`${agentId}/${runtimeId}`] ?? []);
        const firstVisible = () => {
          for (const candidate of list) {
            for (const candidateRuntime of candidate.runtimes) {
              const first = visibleOn(candidate.id, candidateRuntime.id)[0];
              if (first) return { agentId: candidate.id, runtimeId: candidateRuntime.id, sessionId: first.id };
            }
          }
          return undefined;
        };
        setByRuntime((prev) => {
          const next: Record<string, Session[]> = Object.fromEntries(
            Object.keys(byKey).map((id) => [id, prev[id] ?? byKey[id]]),
          );
          // the self source (notes to self) lives in the same map; a fleet reconciliation keeps it
          if (prev[NOTE_RUNTIME_KEY]) next[NOTE_RUNTIME_KEY] = prev[NOTE_RUNTIME_KEY];
          return next;
        });
        setFleetLoading(false);
        // Start the periodic full reconciliation clock: an incremental read cannot see a close flag or
        // a deletion whose harness activity timestamp did not move.
        for (const [id] of pairs) lastFullSync.current[id] ??= Date.now();
        // The URL wins over the remembered selection: a link or a reload must land on the conversation
        // (or page) it names. A bare `/` still returns to what the window was showing. An agent the
        // human has hidden from the rail is not a good fallback; the first visible agent takes it.
        const hiddenIds = new Set(readHiddenAgents(userId));
        const fallback = list.find((agent) => !hiddenIds.has(agent.id)) ?? list[0];
        const saved = pickSelection(list, visibleKey, readSelection(userId));
        const url = initialRoute.current;
        const urlAgent = url.agent ? list.find((agent) => agent.id === url.agent) : undefined;
        const urlRuntime = urlAgent?.runtimes.find((runtime) => runtime.id === url.runtime) ?? urlAgent?.runtimes[0];
        let target =
          urlAgent && urlRuntime && url.session
            ? { agentId: urlAgent.id, runtimeId: urlRuntime.id, sessionId: url.session }
            : saved && !hiddenIds.has(saved.agentId)
              ? saved
              : {
                  agentId: fallback.id,
                  runtimeId: fallback.runtimes[0]?.id ?? "",
                  sessionId: visibleOn(fallback.id, fallback.runtimes[0]?.id ?? "")[0]?.id,
                };
        // The URL names a session this mode hides: never open it; fall back to another visible chat.
        const targetRow = target.sessionId
          ? (byKey[key(target.agentId, target.runtimeId)] ?? []).find((item) => item.id === target.sessionId)
          : undefined;
        const urlSessionHidden = Boolean(
          url.session &&
            targetRow &&
            hiddenForSession(privacy.mode, privacy.overrides, key(target.agentId, target.runtimeId), targetRow),
        );
        if (urlSessionHidden) {
          const next = visibleOn(target.agentId, target.runtimeId)[0]
            ? { ...target, sessionId: visibleOn(target.agentId, target.runtimeId)[0].id }
            : firstVisible();
          target = next ?? { ...target, sessionId: undefined };
        }
        // a narrow tree link names the rail's screen; the selected row travels with it, and a wide
        // window opens that conversation instead of the tree
        const treeUrl = Boolean(url.screen === "tree" && urlAgent && narrowAtMount.current && !popout);
        if (!narrowAtMount.current && !target.sessionId) {
          target = {
            ...target,
            sessionId: visibleOn(target.agentId, target.runtimeId)[0]?.id,
          };
        }
        // The URL wins over the session's last panel selection.
        const openPanel = Boolean(url.panel && target.sessionId && !url.page && !url.view);
        const urlHome = !url.tab || url.tab === "home";
        if (openPanel) {
          const scope = readKey(target.agentId, target.runtimeId, target.sessionId ?? "");
          if (target.sessionId) claimedContent.current.add(scope);
          if (urlHome || urlSessionHidden) {
            if (urlSessionHidden) setPendingTabId(undefined);
            clearActiveTab(scope);
          } else if (url.tab) {
            setPendingTabId(url.tab);
          }
        }
        // A bare launch has no tab in its URL — the shell opens at `/` every time. The panel state
        // this browser last showed is the only memory of it, and the URL remains the authority when
        // it names a panel (a link, a reload, Back). On a phone the sheet is never restored.
        const savedPanel =
          savedContent.open &&
          wideAtMount.current &&
          !openPanel &&
          !url.page &&
          !url.view &&
          !treeUrl &&
          Boolean(target.sessionId);
        setAgentId(target.agentId);
        setRuntimeId(target.runtimeId || undefined);
        setSessionId(target.sessionId);
        // the middle pane: a page or view from the URL, else the conversation (or the tree on a phone)
        if (url.page && list.some((agent) => agent.id === url.page)) {
          setAgentPageId(url.page);
          setThreadId(url.thread);
          setView("agent");
          if (narrowAtMount.current) setScreen("detail");
        } else if (url.view) {
          setView(url.view);
          if (narrowAtMount.current) setScreen("detail");
        } else if (treeUrl) {
          setScreen("tree");
        } else if (narrowAtMount.current && (url.session || popout)) {
          // a phone deep link to a conversation opens it, not the rail behind it
          setScreen("detail");
        }
        if (popout) setScreen("detail");
        if (openPanel || savedPanel) setPanelOpen(true);
        // merge, never replace: a group the human opened while the tree was still loading must stay open
        setExpanded((prev) => new Set(prev).add(target.agentId));
      })
      .catch((e: unknown) => {
        if (!live) return;
        // a failed first read is a failure, not a loading state that never ends; the cache stays on screen
        setFleetLoading(false);
        setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [connector, userId, savedContent, publishList, clearActiveTab, me.user.role, refreshSelf]);

  // A note named by the URL wins on load; a bare launch reopens the note this person left open, as long
  // as it still exists. A dead id falls back to the remembered conversation rather than pinning it.
  const noteLaunchDone = useRef(false);
  /** the note a deep link asked for (undefined until launch decides; stays undefined for a dead id) */
  const noteLaunchTarget = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (noteLaunchDone.current) return;
    if (!selfListed) return;
    noteLaunchDone.current = true;
    if (!selfAvailable) return;
    const url = initialRoute.current;
    const fromUrl = Boolean(url.note);
    const bare = !url.note && !url.view && !url.page && !url.agent && !url.session;
    const wanted = url.note ?? (bare ? readNotesPreference(userId).selected : undefined);
    if (!wanted || !notes.some((note) => note.id === wanted)) return;
    noteLaunchTarget.current = wanted;
    setNoteId(wanted);
    setView("note");
    setNotesOpen(true);
    const pref = readNotesPreference(userId);
    if (pref.expanded !== true || pref.selected !== wanted) persistNotes({ expanded: true, selected: wanted });
    if (fromUrl && narrowAtMount.current && !popout) setScreen("detail");
    if (fromUrl && url.panel && url.screen !== "tree") {
      const scope = noteScope(wanted);
      claimedContent.current.add(scope);
      if (!url.tab || url.tab === "home") clearActiveTab(scope);
      else setPendingTabId(url.tab);
      setPanelOpen(true);
    } else if (savedContent.open && wideAtMount.current && url.screen !== "tree") {
      setPanelOpen(true);
    }
  }, [selfAvailable, selfListed, notes, userId, persistNotes, clearActiveTab, savedContent.open]);

  // A selected note is read on demand through the shared detail read below: `?note=<id>` resolves to
  // the self source's scope, so it gets the same retries, transcript cache and error/retry state as a chat.
  // A deleted note (here, on another device, or a dead deep link) leaves the pane on the remembered
  // conversation instead of pinning an id that no longer exists.
  useEffect(() => {
    if (!selfAvailable || !selfListed || !noteId) return;
    if (notes.some((note) => note.id === noteId)) return;
    setNoteId(undefined);
    if (view === "note") setView("chat");
    if (readNotesPreference(userId).selected === noteId) persistNotes({ selected: undefined });
  }, [selfAvailable, selfListed, notes, noteId, view, userId, persistNotes]);

  // The rail is a last-observed copy in this browser: keep it current as soon as the roster lands and
  // after each session list, so a slow or failed list cannot hold the whole cache out of localStorage.
  // Transcripts are not cached here.
  useEffect(() => {
    if (!agents.length) return;
    const timer = window.setTimeout(
      () => {
        const self =
          selfSource && selfAvailable && selfListed ? byRuntimeRef.current[NOTE_RUNTIME_KEY] ?? [] : undefined;
        writeFleetCache({ agents, sessions: byRuntime, ...(self ? { self } : {}), expanded }, userId);
      },
      100,
    );
    return () => window.clearTimeout(timer);
  }, [agents, byRuntime, expanded, userId, selfSource, selfAvailable, selfListed]);

  // The list is the tree's truth for every status outside the open session. The stream refreshes the
  // agent that spoke, and this slow fleet read keeps the other agents (and a harness with no stream)
  // honest without a click or reload (2026-12-11). A window nobody is looking at is read more slowly,
  // not skipped: its tab title and dock icon still have to say what is unread (2026-12-12).
  const agentsRef = useRef<Agent[]>(agents);
  useEffect(() => {
    agentsRef.current = agents;
  }, [agents]);

  /**
   * The agent index is read at launch and refreshed with the fleet poll: an agent may join or leave,
   * change its avatar/theme, or retag itself in its own file. Replacing the roster updates names,
   * avatars and tags without a window reload. A tag save in flight is not overwritten by a read that
   * started before it landed.
   */
  const agentsSeq = useRef(0);
  const tagSaves = useRef(0);
  const refreshAgents = useCallback(async (): Promise<string[]> => {
    if (tagSaves.current > 0) return [];
    const seq = ++agentsSeq.current;
    try {
      const list = await connector.listAgents();
      if (!list.length || seq !== agentsSeq.current) return [];
      const known = new Set(agentsRef.current.map((agent) => agent.id));
      const added = list.filter((agent) => !known.has(agent.id)).map((agent) => agent.id);
      agentsRef.current = list;
      setAgents(list);
      return added;
    } catch {
      /* the window keeps the index it has; the next poll tries again */
      return [];
    }
  }, [connector]);
  useEffect(() => {
    if (commandOpen) void refreshAgents();
  }, [commandOpen, refreshAgents]);

  /**
   * A human's tag edit: shown at once, sent through the bridge to the plugin that owns the file, and
   * rolled back with the harness's reason if it is refused. Edits are serialised per agent by the
   * sequence number, so a stale answer cannot undo a newer one.
   */
  const tagSeq = useRef<Record<string, number>>({});
  const onAgentTags = useCallback(
    async (id: string, tags: string[]) => {
      if (!connector.setAgentTags) throw new Error("this window cannot change tags");
      const clean = normaliseTags(tags);
      const previous = agentsRef.current.find((agent) => agent.id === id)?.tags ?? [];
      const seq = (tagSeq.current[id] ?? 0) + 1;
      tagSeq.current[id] = seq;
      tagSaves.current += 1;
      setAgents((prev) => prev.map((agent) => (agent.id === id ? { ...agent, tags: clean } : agent)));
      try {
        const stored = await connector.setAgentTags(id, clean);
        if (tagSeq.current[id] === seq) {
          setAgents((prev) => prev.map((agent) => (agent.id === id ? { ...agent, tags: stored } : agent)));
        }
      } catch (error) {
        if (tagSeq.current[id] === seq) {
          setAgents((prev) => prev.map((agent) => (agent.id === id ? { ...agent, tags: previous } : agent)));
        }
        throw error;
      } finally {
        tagSaves.current -= 1;
      }
    },
    [connector],
  );
  const refreshLists = useCallback(
    async (only?: string[]) => {
      const targets = only ? agentsRef.current.filter((agent) => only.includes(agent.id)) : agentsRef.current;
      if (!targets.length) return;
      await Promise.all(
        targets.flatMap((agent) =>
          agent.runtimes.map(async (runtime) => {
            const k = key(agent.id, runtime.id);
            const known = byRuntimeRef.current[k] ?? [];
            // `since` avoids resending a 200-session list every five seconds. The periodic full read
            // is the reconciliation for closed/deleted rows whose activity timestamp did not move.
            const full = !known.length || Date.now() - (lastFullSync.current[k] ?? 0) > 60_000;
            const since = full ? undefined : newestStamp(known);
            const seq = ++listSequence.current;
            try {
              const changed = await connector.listSessions(agent.id, runtime.id, since);
              if (!since || changed.length) publishList(k, seq, changed, since);
            } catch {
              // one silent runtime must not blank its group; the next read tries again
            }
          }),
        ),
      );
    },
    [connector, publishList],
  );
  useEffect(() => {
    if (!agents.length && (!selfSource || !selfAvailable)) return;
    let busy = false;
    let stopped = false;
    let timer: number | undefined;
    // a hidden tab has no one to show it to, so it is read at the slower pace
    const pace = () => (document.hidden ? Math.max(pollMs, HIDDEN_POLL_MS) : Math.max(pollMs, fleetPollMs));
    const read = async () => {
      // Start the list reads alongside the roster read: an immediate session-detail refresh must
      // still fence this read by sequence, and a slow roster must not hold up the rail. The self
      // source (notes to self) rides the same poll, visibility and online recovery as the fleet.
      const hasAgents = agentsRef.current.length > 0;
      const [added] = await Promise.all([
        hasAgents ? refreshAgents() : Promise.resolve([]),
        hasAgents ? refreshLists() : Promise.resolve(),
        refreshSelf(),
      ]);
      // An agent that just joined has no rows yet: read its sessions without waiting for the tick.
      if (added.length) await refreshLists(added);
    };
    const arm = (ms: number) => {
      if (stopped) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        if (busy) {
          arm(pace());
          return;
        }
        busy = true;
        void read().finally(() => {
          busy = false;
          arm(pace());
        });
      }, ms);
    };
    arm(pace());
    // coming back to the tab is a click in spirit: catch up at once instead of on the next tick
    const onVisible = () => {
      if (document.hidden || busy) return;
      busy = true;
      void read().finally(() => {
        busy = false;
        arm(pace());
      });
    };
    const onOnline = () => {
      onVisible();
      setRefreshTick((tick) => tick + 1);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
    };
  }, [agents.length, refreshAgents, refreshLists, refreshSelf, selfSource, selfAvailable, pollMs, fleetPollMs]);

  // The browser's cache is immediate; the bridge's copy is debounced. Widths are dragged and the
  // selection changes on every click, so one write per gesture is enough.
  useEffect(() => {
    if (!connector.savePreferences) return;
    let timer: number | undefined;
    setPreferenceSink((id) => {
      if (id !== userId) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        void connector.savePreferences?.(readAllPreferences(userId)).catch(() => undefined);
      }, 400);
    });
    return () => {
      setPreferenceSink(undefined);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [connector, userId]);

  // The selection is the one piece of state that belongs to the operator, not to the page: write it as
  // it changes, so reopening the window lands where they left off.
  useEffect(() => {
    if (!agentId || !runtimeId) return;
    writeSelection({ agentId, runtimeId, sessionId }, userId);
  }, [agentId, runtimeId, sessionId, userId]);

  // ---- how far the human has read (SPEC §5.2) ----
  // A chat is read while it is the one open and this window is in front. Its mark is the newest line
  // on screen and the row time the transcript has covered; everything else is derived: a chat that
  // moved since is unread, and its transcript says how many agent lines are new.
  const focused = useWindowFocus();
  /** the conversation is what the window is showing, not a page over it or the tree on a phone */
  const onScreen = focused && view === "chat" && !(narrow && screen === "tree" && !popout);
  const openKey = agentId && runtimeId && sessionId ? readKey(agentId, runtimeId, sessionId) : undefined;
  useEffect(() => {
    readsRef.current = reads;
  }, [reads]);
  // The browser cache is only this window's last copy. Another window or phone may have read further;
  // merge the bridge's marks on launch, not only when this window is next hidden and shown. Until that
  // answer lands, no chat may be baselined as read (see `readsLoaded`).
  useEffect(() => {
    let live = true;
    if (!connector.getReads) {
      setReadsLoaded(true);
      return () => {
        live = false;
      };
    }
    setReadsLoaded(false);
    void connector.getReads().then(
      (marks) => {
        if (!live) return;
        const next = mergeMarks(readsRef.current, marks);
        if (!sameMarks(readsRef.current, next)) {
          readsRef.current = next;
          setReads(next);
          writeReads(next, userId, false);
        }
        setReadsLoaded(true);
      },
      () => {
        // a bridge that cannot answer is not a reason to leave chats untracked forever; the local cache
        // is still the better copy this window has
        if (live) setReadsLoaded(true);
      },
    );
    return () => {
      live = false;
    };
  }, [connector, userId]);
  /** Move one mark forward. The cache is written now; the bridge's copy follows (below). */
  const markRead = useCallback(
    (id: string, next: ReadMark) => {
      const mark = advanceMark(readsRef.current[id], next);
      if (sameMark(readsRef.current[id], mark)) return;
      const marks = { ...readsRef.current, [id]: mark };
      readsRef.current = marks;
      setReads(marks);
      writeReads(marks, userId);
    },
    [userId],
  );
  const transcriptSequence = useRef(0);
  const appliedTranscript = useRef<Record<string, number>>({});
  /** scopes whose transcript actually landed from the harness (a fence bump from an event is not one) */
  const observedTranscripts = useRef<Set<string>>(new Set());
  const publishTranscript = useCallback((id: string, seq: number, full: Session, asked?: string) => {
    if (seq < (appliedTranscript.current[id] ?? 0)) return;
    appliedTranscript.current[id] = seq;
    observedTranscripts.current.add(id);
    const u = laterStamp(stamp(full.updatedAt), stamp(asked));
    setDetails((prev) => {
      const prior = prev[id];
      if (!prior) {
        const items = orderTranscript(full.items);
        return { ...prev, [id]: items === full.items ? full : { ...full, items } };
      }
      // A cold or restarting plugin can answer a transcript with no artifacts for a moment. An empty
      // live list must not erase the list (and the saved tabs) the cached read still knows.
      const liveArtifacts = Array.isArray(full.artifacts) ? full.artifacts : [];
      const artifacts = liveArtifacts.length > 0 ? liveArtifacts : prior.artifacts ?? liveArtifacts;
      return { ...prev, [id]: { ...full, artifacts, items: mergeTranscript(prior.items, full.items) } };
    });
    setProbes((prev) => ({ ...prev, [id]: { u: laterStamp(prev[id]?.u, u), at: Date.now() } }));
    setTranscriptReads((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  /** Take a self session the bridge returned (create/send/rename/tags): detail plus its shelf row. */
  const applySelfSession = useCallback((saved: Session) => {
    const scope = noteScope(saved.id);
    setDetails((prev) => ({ ...prev, [scope]: saved }));
    setByRuntime((prev) => {
      const rows = prev[NOTE_RUNTIME_KEY] ?? [];
      const current = rows.find((row) => row.id === saved.id);
      const row: Session = { ...(current ?? {}), ...saved, items: [], artifacts: [] };
      return { ...prev, [NOTE_RUNTIME_KEY]: [...rows.filter((row) => row.id !== saved.id), row] };
    });
  }, []);

  // The browser's cache is immediate; the bridge's copy follows. A mark changes with every line read,
  // so the writes are throttled rather than debounced: the last one in a burst still lands, and
  // leaving the window sends what is pending so the other windows learn it at once.
  const pendingReads = useRef<{ userId: string; marks: ReadMarks } | undefined>(undefined);
  const readsTimer = useRef<number | undefined>(undefined);
  const flushReads = useCallback(() => {
    if (readsTimer.current !== undefined) {
      window.clearTimeout(readsTimer.current);
      readsTimer.current = undefined;
    }
    const batch = pendingReads.current;
    if (!batch) return;
    pendingReads.current = undefined;
    void connector.saveReads?.(batch.marks).then(
      (merged) => {
        // another window may have read further than this one sent: take that, never give ours back
        if (batch.userId !== userId) return;
        const next = mergeMarks(readsRef.current, merged);
        if (sameMarks(readsRef.current, next)) return;
        readsRef.current = next;
        setReads(next);
        writeReads(next, userId, false);
      },
      () => undefined,
    );
  }, [connector, userId]);
  useEffect(() => {
    if (!connector.saveReads) return;
    setReadsSink((id, marks) => {
      if (id !== userId) return;
      pendingReads.current = { userId: id, marks };
      if (readsTimer.current === undefined) readsTimer.current = window.setTimeout(() => void flushReads(), READ_SYNC_MS);
    });
    return () => {
      setReadsSink(undefined);
      // a window that closes with marks unsent still hands them over
      flushReads();
    };
  }, [connector, userId, flushReads]);
  // Leaving the window is when the other windows need to know; coming back is when this one does.
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) flushReads();
      else void connector.getReads?.().then(
        (marks) => {
          const next = mergeMarks(readsRef.current, marks);
          if (sameMarks(readsRef.current, next)) return;
          readsRef.current = next;
          setReads(next);
          // these came from the bridge: cached here, not sent back
          writeReads(next, userId, false);
        },
        () => undefined,
      );
    };
    const onBlur = () => flushReads();
    window.addEventListener("blur", onBlur);
    window.addEventListener("pagehide", onBlur);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("pagehide", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [connector, userId, flushReads]);

  // Every chat the human can write in is tracked from the moment it is listed, taken as read then.
  // Only after the bridge's marks have answered: a baseline is a read, and it must not race them.
  useEffect(() => {
    if (!readsLoaded) return;
    for (const a of agents) {
      for (const r of a.runtimes) {
        for (const s of byRuntime[key(a.id, r.id)] ?? []) {
          if (!unreadTracked(s)) continue;
          const id = readKey(a.id, r.id, s.id);
          if (readsRef.current[id]) continue;
          const mark = baselineMark(s);
          if (mark) markRead(id, mark);
        }
      }
    }
  }, [agents, byRuntime, markRead, readsLoaded]);

  // Each chat's row time as the list last showed it, readable from a read that started before the
  // list moved again.
  const listedAt = useRef<Record<string, string | undefined>>({});
  useEffect(() => {
    const next: Record<string, string | undefined> = {};
    for (const a of agents) {
      for (const r of a.runtimes) {
        for (const s of byRuntime[key(a.id, r.id)] ?? []) next[readKey(a.id, r.id, s.id)] = s.updatedAt;
      }
    }
    for (const s of byRuntime[NOTE_RUNTIME_KEY] ?? []) next[noteScope(s.id)] = s.updatedAt;
    listedAt.current = next;
  }, [agents, byRuntime]);

  // The list is projections; the transcript is read when a session opens. Fixture connectors may return
  // items in the list as well; they hand back the same objects, so the rule below serves both.
  useEffect(() => {
    const targetId = targetSessionId;
    if (!targetId || !targetRuntimeKey) return;
    if (!selfView && (!targetAgentId || !targetRuntimeId)) return;
    const scope = selfView ? noteScope(targetId) : readKey(targetAgentId!, targetRuntimeId!, targetId);
    // Read on every open, not only the first one. A session loaded earlier can have moved while it was
    // closed; reusing its cached window is how an unread badge survived opening the chat.
    const revisited = loaded.current.has(scope);
    loaded.current.add(scope);
    if (!revisited) setTranscriptReads((prev) => ({ ...prev, [scope]: { state: "loading" } }));
    let live = true;
    let settled = false;
    // the row time the list showed when this read was asked for
    const asked = listedAt.current[scope];
    let seq = 0;
    // A cold transcript can take a few seconds; one transient failure should not leave an empty pane.
    // Two quiet retries (600 ms, 1.2 s) keep the loading state; the error and its button come after.
    const read = async (attempt: number): Promise<Session> => {
      try {
        seq = ++transcriptSequence.current;
        if (selfView) {
          if (!connector.getSelfSession) throw Object.assign(new Error("no such note"), { status: 404 });
          return await connector.getSelfSession(targetId);
        }
        return await connector.getSession(targetAgentId!, targetRuntimeId!, targetId);
      } catch (error) {
        if (attempt >= 2 || !retryableTranscript(error)) throw error;
        await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
        if (!live) throw error;
        return read(attempt + 1);
      }
    };
    void read(0)
      .then((full) => {
        settled = true;
        if (!live) return;
        publishTranscript(scope, seq, full, asked);
      })
      .catch((error: unknown) => {
        // a transcript that could not be read is not an empty one: show the failure and offer a retry
        settled = true;
        if (!live || seq < (appliedTranscript.current[scope] ?? 0)) return;
        loaded.current.delete(scope);
        if (selfView && (error as { status?: number }).status === 404) {
          // the note vanished (deleted elsewhere): drop the row; the fallback effect moves on
          setByRuntime((prev) => ({
            ...prev,
            [NOTE_RUNTIME_KEY]: (prev[NOTE_RUNTIME_KEY] ?? []).filter((row) => row.id !== targetId),
          }));
          return;
        }
        setTranscriptReads((prev) => ({
          ...prev,
          [scope]: { state: "error", error: String((error as Error | undefined)?.message ?? error) },
        }));
      });
    return () => {
      live = false;
      // a read that was abandoned by a session switch must not make the next visit think it landed
      if (!settled) loaded.current.delete(scope);
    };
  }, [connector, targetSessionId, targetRuntimeKey, targetAgentId, targetRuntimeId, selfView, transcriptAttempt, publishTranscript]);

  /** Retry the initial transcript read after a failure; the effect does the actual read. */
  const retryTranscript = useCallback(() => {
    const targetId = targetSessionId;
    if (!targetId || !targetRuntimeKey) return;
    const scope = selfView
      ? noteScope(targetId)
      : targetAgentId && targetRuntimeId
        ? readKey(targetAgentId, targetRuntimeId, targetId)
        : undefined;
    if (!scope) return;
    loaded.current.delete(scope);
    setTranscriptAttempt((attempt) => attempt + 1);
  }, [targetSessionId, targetRuntimeKey, targetAgentId, targetRuntimeId, selfView]);

  // A session's colour is remembered per session, so it has to be read when the session opens — not
  // only for the one the app happened to land on.
  useEffect(() => {
    if (!sessionId || !agentId || !runtimeId) return;
    const scope = readKey(agentId, runtimeId, sessionId);
    setUserHues((prev) =>
      scope in prev ? prev : { ...prev, [scope]: readChatHue(scope, userId) },
    );
  }, [agentId, runtimeId, sessionId, userId]);
  // A note's colour is remembered per note scope exactly like a conversation's.
  useEffect(() => {
    if (!noteKey) return;
    setUserHues((prev) => (noteKey in prev ? prev : { ...prev, [noteKey]: readChatHue(noteKey, userId) }));
  }, [noteKey, userId]);

  const onToggle = useCallback(
    (id: string) => {
      setExpanded((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    },
    [],
  );

  const onDecide = useCallback(
    (id: string, choice: string) => {
      const k = agentId && runtimeId ? key(agentId, runtimeId) : "";
      const drop = () => {
        // The decision landed: hide the card and the attention it carries in both the row and every
        // loaded detail, and fence the reads that started before the decision.
        if (k) appliedList.current[k] = ++listSequence.current;
        setByRuntime((prev) => ({
          ...prev,
          [k]: (prev[k] ?? []).map((s) => ({ ...s, approvals: s.approvals.filter((a) => a.id !== id) })),
        }));
        if (sessionScope) appliedTranscript.current[sessionScope] = ++transcriptSequence.current;
        setDetails((prev) => {
          let touched = false;
          const next = { ...prev };
          for (const [scope, current] of Object.entries(next)) {
            if (!current.approvals.some((approval) => approval.id === id)) continue;
            next[scope] = { ...current, approvals: current.approvals.filter((approval) => approval.id !== id) };
            appliedTranscript.current[scope] = ++transcriptSequence.current;
            touched = true;
          }
          return touched ? next : prev;
        });
      };
      // a decision that silently fails is worse than a card that stays: it looks like the agent was told
      const decided = connector.decideApproval?.(id, choice);
      if (!decided) return;
      void decided.then((ok) => { if (ok) drop(); }).catch(() => undefined);
    },
    [connector, agentId, runtimeId, sessionScope],
  );

  const onSend = useCallback(
    (text: string, audio?: OutgoingAudio, files?: OutgoingFile[], options?: { voice?: boolean }) => {
      // A note and a conversation share the same optimistic line, outbox, refusal and resend shape;
      // only delivery differs — the self source returns the stored session, the harness acknowledges.
      const self = view === "note";
      if (self ? !noteId || !noteKey : !agentId || !runtimeId || !sessionId) return;
      const k = self ? NOTE_RUNTIME_KEY : key(agentId!, runtimeId!);
      const scope = self ? noteKey! : sessionScope!;
      const shown = self
        ? (details[scope] ?? (byRuntime[k] ?? []).find((s) => s.id === noteId))
        : ((byRuntime[k] ?? []).find((s) => s.id === sessionId) ?? details[scope]);
      // a send already being handed over is a turn in flight for mode purposes: a second message is a steer
      const focused = !self && (focusing[scope] ?? 0) > 0;
      const wasRunning = !self && (shown?.status === "running" || focused);
      // the line carries the wall clock, not the moment the page was opened
      const at = new Date().toISOString();
      // A voice note or a file is visible before the harness has echoed it: the local line points at
      // the blob, and the URL is revoked when the line leaves the outbox.
      const stamp = Date.now();
      const attachments: Attachment[] = [];
      if (audio) {
        const url = URL.createObjectURL(audio.blob);
        localUrls.current.add(url);
        attachments.push({
          id: `local-audio-${stamp}`,
          kind: "audio",
          url,
          mime: audio.mime,
          ...(audio.durationMs !== undefined ? { durationMs: audio.durationMs } : {}),
        });
      }
      for (const [index, file] of (files ?? []).entries()) {
        const url = URL.createObjectURL(file.blob);
        localUrls.current.add(url);
        attachments.push({
          id: `local-file-${stamp}-${index}`,
          kind: file.mime.startsWith("image/") ? "image" : file.mime.startsWith("audio/") ? "audio" : "file",
          url,
          mime: file.mime,
          title: file.name,
          alt: file.name,
        });
      }
      const line: SessionItem = {
        id: `local-${stamp}`,
        role: "user",
        text,
        at,
        ...(attachments.length ? { attachments } : {}),
      };
      // optimistic: the line is on screen before the bridge answers, so typing never feels dropped
      setOutbox((prev) => ({ ...prev, [scope]: [...(prev[scope] ?? []), line] }));

      if (self) {
        const refusedSelf = () =>
          setOutbox((prev) => ({
            ...prev,
            [scope]: (prev[scope] ?? []).map((i) => (i.id === line.id ? { ...i, undelivered: true } : i)),
          }));
        if (!connector.sendSelfMessage || !noteId) {
          refusedSelf();
          return;
        }
        void connector
          .sendSelfMessage(noteId, text, audio, files)
          .then((saved) => {
            applySelfSession(saved);
            setOutbox((prev) => {
              const lines = prev[scope];
              if (!lines?.some((current) => current.id === line.id)) return prev;
              return { ...prev, [scope]: lines.filter((current) => current.id !== line.id) };
            });
          })
          .catch(refusedSelf);
        return;
      }

      const fleetAgent = agentId as string;
      const fleetRuntime = runtimeId as string;
      const fleetSession = sessionId as string;
      const setStatus = (status: string | undefined) => {
        setByRuntime((prev) => ({
          ...prev,
          [k]: (prev[k] ?? []).map((s) => (s.id === fleetSession ? { ...s, status } : s)),
        }));
        setDetails((prev) => (prev[scope] ? { ...prev, [scope]: { ...prev[scope], status } } : prev));
      };

      let released = false;
      const release = () => {
        // each send owns one hand-over; a repeated release must not clear another send's
        if (released) return;
        released = true;
        endFocusing(scope);
      };
      const refused = () => {
        // the line stays, marked: a refused message must not vanish (SPEC §4.2.1)
        release();
        setOutbox((prev) => ({
          ...prev,
          [scope]: (prev[scope] ?? []).map((i) => (i.id === line.id ? { ...i, undelivered: true } : i)),
        }));
      };

      // a steer is only offered to a harness that advertises it (aerie refuses one by design);
      // sending a steer a harness cannot take would put "not delivered" on a message that is fine
      const canSteer = agents.find((a) => a.id === fleetAgent)?.runtimes.find((r) => r.id === fleetRuntime)?.capabilities.steering !== false;
      // A spoken turn is a fresh request: it supersedes a pending turn rather than steering into it.
      const mode: "turn" | "steer" = !options?.voice && wasRunning && canSteer ? "steer" : "turn";
      // a note describes one running turn: a new turn retires it before the harness has answered
      if (mode === "turn") setSteers((prev) => withoutSteer(prev, scope));
      if (!connector.sendMessage) {
        refused();
        return;
      }
      // The line is on screen; the bridge has not answered yet. "Focusing" is exactly this page-local
      // window between the gesture and the server's acknowledgment — never a claim about the harness.
      // It applies to a steer too: the message is being sent, whatever the session was doing before.
      beginFocusing(scope);
      const deliver = async () => {
        const uploaded =
          connector.uploadFile && files?.length
            ? await Promise.all(files.map((file) => connector.uploadFile!(fleetAgent, fleetRuntime, fleetSession, file)))
            : undefined;
        return connector.sendMessage!(fleetAgent, fleetRuntime, fleetSession, text, mode, audio, files, uploaded, options);
      };
      void deliver()
        .then((delivered) => {
          if (delivered === false) {
            refused();
            return;
          }
          // the bridge accepted it: from here the harness's processing is the status, until a read says
          // otherwise. Ending focusing is what turns the word from focusing into thinking.
          release();
          setStatus("running");
          // a steer went into a turn that was already running: say where it landed, not at the tail.
          // A voice-only steer has no words to find again, so it gets no marker rather than a blank one.
          // And only a steer: a harness that answered "turn" opened a new turn instead, and the session
          // may have gone idle while the request was in flight, which is not a running turn either.
          const took = delivered === true ? mode : delivered;
          if (took === "steer" && text.trim() && openStatus.current === "running") {
            setSteers((prev) => ({ ...prev, [scope]: { text, at: line.at, localId: line.id } }));
          } else {
            setSteers((prev) => withoutSteer(prev, scope));
          }
          // the turn is the harness's now: keep reading until it ends, even if its status lags the send
          setSentAt((prev) => ({ ...prev, [scope]: Date.now() }));
        })
        .catch(refused);
    },
    [
      view,
      noteId,
      noteKey,
      agentId,
      runtimeId,
      sessionId,
      sessionScope,
      byRuntime,
      details,
      connector,
      agents,
      focusing,
      beginFocusing,
      endFocusing,
      applySelfSession,
    ],
  );

  /** Take back a line the harness refused: it never reached the agent, so it can go. */
  const cancelOutboxLine = useCallback(
    (item: SessionItem) => {
      if (!activeScope) return;
      setOutbox((prev) => {
        const lines = prev[activeScope];
        if (!lines?.some((line) => line.id === item.id)) return prev;
        return { ...prev, [activeScope]: lines.filter((line) => line.id !== item.id) };
      });
    },
    [activeScope],
  );

  /**
   * Send a refused line again. The bytes it carried are still in this page's blob URLs; they are read
   * back before the old line is dropped, so a failed read leaves the line — and its "not delivered"
   * mark — exactly where it was.
   */
  const resendOutboxLine = useCallback(
    async (item: SessionItem) => {
      if (!activeScope || !onSend) return;
      const scope = activeScope;
      const attachments = item.attachments ?? [];
      let audio: OutgoingAudio | undefined;
      let files: OutgoingFile[] | undefined;
      try {
        const blobs = await Promise.all(
          attachments
            .filter((attachment) => attachment.url.startsWith("blob:"))
            .map(async (attachment) => {
              const response = await fetch(attachment.url);
              if (!response.ok) throw new Error("the saved attachment is gone");
              return { attachment, blob: await response.blob() };
            }),
        );
        const note = blobs.find(({ attachment }) => attachment.kind === "audio");
        if (note) {
          audio = {
            blob: note.blob,
            mime: note.attachment.mime ?? note.blob.type,
            ...(note.attachment.durationMs !== undefined ? { durationMs: note.attachment.durationMs } : {}),
          };
        }
        const others = blobs.filter(({ attachment }) => attachment.kind !== "audio");
        if (others.length) {
          files = others.map(({ attachment, blob }) => ({
            blob,
            name: attachment.title ?? attachment.alt ?? "file",
            mime: attachment.mime ?? blob.type,
          }));
        }
      } catch {
        return;
      }
      setOutbox((prev) => {
        const lines = prev[scope];
        if (!lines?.some((line) => line.id === item.id)) return prev;
        return { ...prev, [scope]: lines.filter((line) => line.id !== item.id) };
      });
      onSend(item.text, audio, files);
    },
    [activeScope, onSend],
  );

  // an optimistic line's playback is a blob URL this page owns; it goes when the line does
  useEffect(() => {
    const live = new Set<string>();
    for (const lines of Object.values(outbox)) {
      for (const line of lines) {
        for (const attachment of line.attachments ?? []) {
          if (attachment.url.startsWith("blob:")) live.add(attachment.url);
        }
      }
    }
    for (const url of localUrls.current) {
      if (live.has(url)) continue;
      URL.revokeObjectURL(url);
      localUrls.current.delete(url);
    }
  }, [outbox]);
  useEffect(
    () => () => {
      for (const url of localUrls.current) URL.revokeObjectURL(url);
      localUrls.current.clear();
    },
    [],
  );

  /** Stop the turn the harness is running; the next read — forced now — says whether it did. */
  const onStop = useCallback(() => {
    if (!agentId || !runtimeId || !sessionId || !sessionScope || !connector.interruptSession) return Promise.resolve(false);
    const id = sessionScope;
    setStopping((prev) => ({ ...prev, [id]: true }));
    return connector
      .interruptSession(agentId, runtimeId, sessionId)
      .then((ok) => {
        if (ok) {
          // the pane is already polling while running; this asks it to read now, not on the next tick
          setSentAt((prev) => ({ ...prev, [id]: Date.now() }));
          setRefreshTick((tick) => tick + 1);
        }
        return ok;
      })
      .catch(() => false)
      .finally(() => {
        // a harness that still says running gets its control back after a moment; a second press is allowed
        setTimeout(
          () =>
            setStopping((prev) => {
              if (!prev[id]) return prev;
              const next = { ...prev };
              delete next[id];
              return next;
            }),
          6000,
        );
      });
  }, [agentId, runtimeId, sessionId, sessionScope, connector]);

  /**
   * Opening a conversation is a user navigation: the route below this state becomes one history entry
   * (on every width), so Back returns to the previous conversation or page instead of leaving the app.
   */
  const onSelect = useCallback(
    (nextAgent: string, nextRuntime: string, nextSession: string) => {
      markPush();
      setPendingTabId(undefined);
      // A sheet layout opens the conversation itself; the content sheet is closed, never carried over.
      if (!wide) setPanelOpen(false);
      setAgentId(nextAgent);
      setRuntimeId(nextRuntime);
      setSessionId(nextSession);
      setExpanded((prev) => new Set(prev).add(nextAgent));
      if (narrow) setScreen("detail");
    },
    [narrow, wide, markPush],
  );

  /**
   * A session is a chat: opening one from the tree or the palette leaves the settings page if it was
   * showing. The screen and the history entry remain `onSelect`'s business.
   */
  const openSession = useCallback(
    (nextAgent: string, nextRuntime: string, nextSession: string) => {
      setView("chat");
      setThreadId(undefined);
      setNoteId(undefined);
      if (readNotesPreference(userId).selected) persistNotes({ selected: undefined });
      onSelect(nextAgent, nextRuntime, nextSession);
    },
    [onSelect, userId, persistNotes],
  );

  /** Opening a note is a user navigation: the route becomes ?note=<id>, and the notes group stays open. */
  const openNote = useCallback(
    (id: string) => {
      markPush();
      setThreadId(undefined);
      setView("note");
      setNoteId(id);
      setNotesOpen(true);
      // a sheet layout closes the content sheet; a wide window keeps the panel beside the new note
      if (!wide) setPanelOpen(false);
      setPendingTabId(undefined);
      persistNotes({ expanded: true, selected: id });
      if (narrow) setScreen("detail");
    },
    [markPush, narrow, wide, persistNotes],
  );

  const toggleNotes = useCallback(() => {
    const next = !notesOpen;
    setNotesOpen(next);
    persistNotes({ expanded: next });
  }, [notesOpen, persistNotes]);

  /**
   * A note is made by the self source for this person; the rail gains a row the bridge already has,
   * never one it refused, and the note opens through the shared session detail path.
   */
  const onCreateNote = useCallback(async () => {
    if (!connector.createSelfSession || noteCreating) return;
    setNoteCreating(true);
    setNotesError(undefined);
    try {
      const session = await connector.createSelfSession();
      applySelfSession(session);
      setMade((prev) => new Set(prev).add(noteScope(session.id)));
      setFreshNote(session.id);
      openNote(session.id);
    } catch (e: unknown) {
      setNotesError(`could not start a note — ${String((e as Error)?.message ?? e)}`);
      // the + can be pressed while the group is closed; open it so the refusal is not invisible
      setNotesOpen(true);
      persistNotes({ expanded: true });
    } finally {
      setNoteCreating(false);
    }
  }, [connector, noteCreating, openNote, persistNotes, applySelfSession]);

  /** Rename or retag a note: the bridge keeps the metadata; the shared detail and shelf row update. */
  const onRenameNote = useCallback(
    async (id: string, title: string) => {
      if (!connector.updateNote) throw new Error("notes are not available");
      const saved = await connector.updateNote(id, { title });
      applySelfSession(noteToSession(saved, selfOwner));
    },
    [connector, applySelfSession, selfOwner],
  );

  const onNoteTags = useCallback(
    async (id: string, tags: string[]) => {
      if (!connector.updateNote) throw new Error("notes are not available");
      const saved = await connector.updateNote(id, { tags });
      applySelfSession(noteToSession(saved, selfOwner));
    },
    [connector, applySelfSession, selfOwner],
  );

  const onDeleteNote = useCallback(
    async (id: string) => {
      if (!connector.deleteNote) throw new Error("notes are not available");
      await connector.deleteNote(id);
      const scope = noteScope(id);
      setOutbox((prev) => {
        if (!(scope in prev)) return prev;
        const next = { ...prev };
        delete next[scope];
        return next;
      });
      setByRuntime((prev) => ({
        ...prev,
        [NOTE_RUNTIME_KEY]: (prev[NOTE_RUNTIME_KEY] ?? []).filter((row) => row.id !== id),
      }));
      setDetails((prev) => {
        if (!(scope in prev)) return prev;
        const next = { ...prev };
        delete next[scope];
        return next;
      });
      if (noteId !== id) return;
      const next = notes.find((item) => item.id !== id);
      if (next) {
        setNoteId(next.id);
        setView("note");
        setNotesOpen(true);
        persistNotes({ expanded: true, selected: next.id });
      } else {
        setNoteId(undefined);
        setView("chat");
        persistNotes({ selected: undefined });
      }
    },
    [connector, noteId, notes, persistNotes],
  );

  /** The person and their preferences, passkeys and sign-out: one page behind the rail's user block. */
  const openSettings = useCallback(() => {
    markPush();
    setThreadId(undefined);
    setView("settings");
    if (narrow) setScreen("detail");
    setCommandOpen(false);
  }, [narrow, markPush]);

  /**
   * The administration console is a standalone browser page, never embedded in the client: open it
   * in a new browser tab, or hand it to the system browser from the macOS shell.
   */
  const openAdmin = useCallback(() => {
    setCommandOpen(false);
    const url = new URL("/admin", window.location.origin).toString();
    const bridge = desktopBridge();
    if (bridge?.openExternal) bridge.openExternal(url);
    else window.open(url, "_blank", "noopener,noreferrer");
  }, []);

  const backToTree = useCallback(() => {
    wantFocus.current = true;
    // the tree is not a place for the content sheet
    setPanelOpen(false);
    setPendingTabId(undefined);
    // a session entry the app pushed steps back to the tree (or the page before it); a deep link
    // replaces its route instead of leaving Aviary
    if (window.history.state?.aviary === 1 && window.history.state?.entry === "push" && window.history.length > 1) {
      window.history.back();
      return;
    }
    setScreen("tree");
  }, []);

  /** Leaving a page: Back to the route that opened it, or the conversation on a deep link. */
  const closePage = useCallback(() => {
    if (window.history.state?.aviary === 1 && window.history.state?.entry === "push" && window.history.length > 1) {
      window.history.back();
      return;
    }
    setView("chat");
  }, []);

  /** Leaving the agent overview: back to the route that opened it (a conversation, or the tree). */
  const closeAgentPage = useCallback(() => {
    closePage();
  }, [closePage]);

  /** The agent-level page: who the agent is and every session it owns, reached from the rail's more action. */
  const openAgentPage = useCallback(
    (id: string) => {
      markPush();
      setThreadId(undefined);
      setAgentPageId(id);
      setView("agent");
      if (narrow) setScreen("detail");
      setCommandOpen(false);
      void refreshAgents();
    },
    [narrow, markPush, refreshAgents],
  );

  /** Opening a hub A2A thread from the agent page: a pushed entry keeps the page as its context. */
  const openThread = useCallback(
    (id: string) => {
      markPush();
      setThreadId(id);
      if (narrow) setScreen("detail");
      setCommandOpen(false);
    },
    [narrow, markPush],
  );

  /** Leaving the thread: Back to the pushed agent page, or the agent page itself on a deep link. */
  const closeThread = useCallback(() => {
    if (window.history.state?.aviary === 1 && window.history.state?.entry === "push" && window.history.length > 1) {
      window.history.back();
      return;
    }
    setThreadId(undefined);
  }, []);

  /** The user-level page: who the person is, every session they take part in, and their display name. */
  const openUserPage = useCallback(() => {
    markPush();
    setThreadId(undefined);
    setView("you");
    if (narrow) setScreen("detail");
    setCommandOpen(false);
  }, [narrow, markPush]);

  /** Save the signed-in person's own display name; the bridge stores it on the principal. */
  const onDisplayNameChange = useCallback(
    async (name: string) => {
      if (!connector.updateMe) throw new Error("this bridge cannot change the display name");
      const updated = await connector.updateMe({ name });
      setMe((prev) => ({ ...prev, user: { ...prev.user, ...updated } }));
    },
    [connector],
  );

  /**
   * A new session is made by the harness, through the connector: the tree gains a row the harness
   * already has, never one it refused. It opens at once with the field ready.
   */
  const onCreate = useCallback(
    async (nextAgent: string, nextRuntime: string) => {
      const k = key(nextAgent, nextRuntime);
      if (!connector.createSession || creating === k) return;
      setCreating(k);
      try {
        const session = await connector.createSession(nextAgent, nextRuntime);
        const scope = readKey(nextAgent, nextRuntime, session.id);
        setError(undefined);
        setByRuntime((prev) => ({ ...prev, [k]: [session, ...(prev[k] ?? []).filter((s) => s.id !== session.id)] }));
        setDetails((prev) => ({ ...prev, [scope]: session }));
        loaded.current.add(scope);
        setMade((prev) => new Set(prev).add(scope));
        openSession(nextAgent, nextRuntime, session.id);
      } catch (e: unknown) {
        setError(`could not start a session on ${nextAgent}: ${String((e as Error)?.message ?? e)}`);
      } finally {
        setCreating(undefined);
      }
    },
    [connector, creating, openSession],
  );

  useEffect(() => {
    if (narrow || popout) return;
    setScreen("tree");
  }, [narrow, popout]);

  // The panel is a sheet on phones and mid-width windows, a column only on a wide window. Crossing from
  // the column into the sheet layout closes it, as does leaving the conversation for the tree; opening
  // or switching conversations closes it (onSelect). A breakpoint is not a navigation, so the route is
  // corrected with replaceState by the sync effect.
  const wasWide = useRef(wide);
  useEffect(() => {
    if (wasWide.current && !wide) setPanelOpen(false);
    wasWide.current = wide;
  }, [wide]);
  useEffect(() => {
    if (!popout && narrow && screen !== "detail") setPanelOpen(false);
  }, [narrow, screen, popout]);

  // The tree row that opened the session is where focus goes back to; the row is still mounted.
  useEffect(() => {
    if (!wantFocus.current || screen !== "tree") return;
    wantFocus.current = false;
    const row = document.querySelector<HTMLElement>(`[data-testid="session-${sessionId}"]`);
    row?.focus();
  }, [screen, sessionId]);

  /**
   * The one way a document enters the panel: a click on a file, a link, a media card, or the URL form.
   * It adds/focuses the tab, selects it, records the navigation, and opens the panel — the reader
   * asked for this document, so the panel (or the phone sheet) may appear.
   */
  const openContent = useCallback(
    (tab: ContentTab | undefined) => {
      if (!activeScope || !tab) return;
      markPush();
      claimedContent.current.add(activeScope);
      setPendingTabId(undefined);
      setContentBySession((prev) => {
        const current = prev[activeScope] ?? EMPTY_CONTENT;
        const next = openTab(current, tab);
        return next === current ? prev : { ...prev, [activeScope]: next };
      });
      setPanelOpen(true);
    },
    [activeScope, markPush],
  );

  const openArtifact = useCallback((artifact: Artifact) => openContent(tabFromArtifact(artifact)), [openContent]);
  const openAttachment = useCallback(
    (attachment: Attachment) => {
      // A panel-placed file leaves a link in the timeline; the link opens the artifact, not a raw copy.
      const artifacts = view === "note" ? noteDetail?.artifacts ?? [] : details[sessionScope ?? ""]?.artifacts ?? [];
      const artifact = attachment.artifact
        ? artifacts.find((item) => item.id === attachment.artifact)
        : undefined;
      openContent(artifact ? tabFromArtifact(artifact) : tabFromAttachment(attachment));
    },
    [openContent, view, noteDetail, sessionScope, details],
  );
  const openLink = useCallback((url: string) => openContent(tabFromUrl(url)), [openContent]);

  /** Files dropped onto the content panel open locally as previews; they are not sent to the harness. */
  const openLocalFiles = useCallback(
    (files: File[]) => {
      if (!activeScope || !files.length || typeof URL.createObjectURL !== "function") return;
      markPush();
      claimedContent.current.add(activeScope);
      setPendingTabId(undefined);
      const stamp = Date.now();
      const tabs: ContentTab[] = files.map((file, index) => ({
        id: `local:${stamp}-${index}:${file.name || "file"}`,
        kind: fileKind(file.type, file.name),
        title: file.name || "file",
        url: URL.createObjectURL(file),
        ...(file.type ? { mime: file.type } : {}),
      }));
      setContentBySession((prev) => {
        const current = prev[activeScope] ?? EMPTY_CONTENT;
        let next = current;
        for (const tab of tabs) next = openTab(next, tab);
        return next === current ? prev : { ...prev, [activeScope]: next };
      });
      setPanelOpen(true);
    },
    [activeScope, markPush],
  );

  /**
   * The moment the panel last closed. On a phone the sheet covers the header, and its X sits where the
   * header's content toggle sits underneath: a double-tap closes the sheet and the second tap lands on
   * the toggle, which would reopen it. One gesture, one close — an open within this window is ignored.
   */
  const contentClosedAt = useRef(0);
  const closeContent = useCallback(() => {
    contentClosedAt.current = Date.now();
    setPanelOpen(false);
    setPendingTabId(undefined);
    wantContentFocus.current = true;
  }, []);

  const toggleContent = useCallback(() => {
    if (panelOpen) {
      closeContent();
      return;
    }
    // the second tap of a double-tap on the sheet's X is the same gesture, not an open. Only the sheet
    // covers the header toggle; the docked panel's X is in the panel itself, so a quick reopen is fine.
    if (!wide && Date.now() - contentClosedAt.current < 400) return;
    markPush();
    setPendingTabId(undefined);
    setPanelOpen(true);
  }, [closeContent, panelOpen, wide, markPush]);

  const activateContent = useCallback(
    (id: string) => {
      if (!activeScope) return;
      markPush();
      claimedContent.current.add(activeScope);
      setPendingTabId(undefined);
      setContentBySession((prev) => {
        const current = prev[activeScope] ?? EMPTY_CONTENT;
        const next = activateTab(current, id);
        return next === current ? prev : { ...prev, [activeScope]: next };
      });
    },
    [activeScope, markPush],
  );

  /** The home tab was chosen: clear the selected document, leaving the open tabs untouched. */
  const selectHome = useCallback(() => {
    if (!activeScope) return;
    markPush();
    claimedContent.current.add(activeScope);
    clearActiveTab(activeScope);
  }, [activeScope, markPush, clearActiveTab]);

  const closeContentTab = useCallback(
    (id: string) => {
      if (!activeScope) return;
      markPush();
      claimedContent.current.add(activeScope);
      setPendingTabId(undefined);
      setContentBySession((prev) => {
        const current = prev[activeScope] ?? EMPTY_CONTENT;
        const next = closeTab(current, id);
        return next === current ? prev : { ...prev, [activeScope]: next };
      });
    },
    [activeScope, markPush],
  );

  /** Close several document tabs from the tab context menu as one history entry. */
  const closeContentTabs = useCallback(
    (ids: string[]) => {
      if (!activeScope || ids.length === 0) return;
      markPush();
      claimedContent.current.add(activeScope);
      setPendingTabId(undefined);
      setContentBySession((prev) => {
        const current = prev[activeScope] ?? EMPTY_CONTENT;
        const next = closeTabs(current, ids);
        return next === current ? prev : { ...prev, [activeScope]: next };
      });
    },
    [activeScope, markPush],
  );

  // the header toggle is where focus returns after the panel closes
  useEffect(() => {
    if (panelOpen || !wantContentFocus.current) return;
    wantContentFocus.current = false;
    document.querySelector<HTMLElement>('[data-testid="content-toggle"]')?.focus();
  }, [panelOpen]);

  // no conversation/note (or the settings page) has no content surface; the tabs stay for when it is back
  useEffect(() => {
    if ((view === "chat" && sessionId) || (view === "note" && noteId)) return;
    setPanelOpen(false);
  }, [view, sessionId, noteId]);

  // Hidden agents disappear from the rail only; the palette and their overview stay the way back.
  const hiddenSet = useMemo(() => new Set(hiddenAgents), [hiddenAgents]);
  const visibleAgents = useMemo(() => agents.filter((agent) => !hiddenSet.has(agent.id)), [agents, hiddenSet]);
  // Notes are private but obey the same public/private display mode as sessions: a note tagged
  // nsfw/intimate (or overridden sensitive for this person) leaves the rail and palette in public mode.
  const visibleNotes = useMemo(
    () =>
      notes.filter(
        (note) =>
          !hiddenForSession(privacyMode, sessionSensitivity, NOTE_RUNTIME_KEY, { id: note.id, tags: note.tags ?? [] }),
      ),
    [notes, privacyMode, sessionSensitivity],
  );
  // The rail renders notes through the same SessionRow as a conversation's sessions: the self sessions
  // carry their own preview and ages, merged with the open detail when one is cached.
  const visibleNoteSessions = useMemo(
    () =>
      sortSessions(
        (byRuntime[NOTE_RUNTIME_KEY] ?? [])
          .map((row) => {
            const detail = details[noteScope(row.id)];
            return detail ? mergeSessionDetail(row, detail) : row;
          })
          .filter((row) => !hiddenForSession(privacyMode, sessionSensitivity, NOTE_RUNTIME_KEY, row)),
      ),
    [byRuntime, details, privacyMode, sessionSensitivity],
  );
  const setAgentVisible = useCallback(
    (id: string, visible: boolean) => {
      setHiddenAgents((prev) => {
        const next = visible ? prev.filter((agentId) => agentId !== id) : [...new Set([...prev, id])];
        writeHiddenAgents(next, userId);
        return next;
      });
    },
    [userId],
  );
  /** Pins are one per-user shelf keyed by the session scope, whether a chat or a note. */
  const togglePinnedScope = useCallback(
    (scope: string) => {
      setPinnedSessions((prev) => {
        const next = prev.includes(scope)
          ? prev.filter((item) => item !== scope)
          : [scope, ...prev].slice(0, PINNED_SESSIONS_MAX);
        writePinnedSessions(next, userId);
        return next;
      });
    },
    [userId],
  );
  const togglePinnedSession = useCallback(
    (targetAgentId: string, targetRuntimeId: string, targetSessionId: string) => {
      togglePinnedScope(readKey(targetAgentId, targetRuntimeId, targetSessionId));
    },
    [togglePinnedScope],
  );
  const togglePinnedNote = useCallback(
    (id: string) => {
      togglePinnedScope(noteScope(id));
    },
    [togglePinnedScope],
  );

  /** An acknowledged failed turn is gone from every alert surface; the raw error stays in `details`. */
  const maskAcknowledged = useCallback(
    (scope: string, item: Session): Session => {
      const error = item.lastError;
      if (!error || !isErrorAcknowledged(acks, scope, error, item.updatedAt)) return item;
      const { lastError: _acknowledged, ...rest } = item;
      return rest;
    },
    [acks],
  );

  // A session's row reads the same live observation whether or not it is the one open: every loaded
  // detail (fresher status, transcript tail, progress) and every page-local focusing flag is merged
  // onto its own row. Before this, only the selected row got the live state, so its status changed
  // with the selection — focusing when selected, working/thinking when another was chosen.
  const byRuntimeWithProgress = useMemo(() => {
    let touched = false;
    const out: Record<string, Session[]> = {};
    for (const [runtimeKey, list] of Object.entries(byRuntime)) {
      out[runtimeKey] = list.map((item) => {
        const scope = `${runtimeKey}|${item.id}`;
        const live = details[scope];
        const focusingNow = (focusing[scope] ?? 0) > 0;
        let next = item;
        if (live || focusingNow) {
          const merged = mergeSessionDetail(item, live);
          next = focusingNow ? { ...merged, focusing: true } : merged;
          touched = true;
        }
        const masked = maskAcknowledged(scope, next);
        if (masked !== next) touched = true;
        return masked;
      });
    }
    return touched ? out : byRuntime;
  }, [byRuntime, details, focusing, maskAcknowledged]);

  // What this person can see right now. Public mode removes sensitive sessions before anything reads
  // the map: the rail, agent pages, palette, counts, badges and probes all start from these.
  const visibleByRuntime = useMemo(() => {
    const fleet = { ...byRuntime };
    delete fleet[NOTE_RUNTIME_KEY];
    return visibleSessionMap(privacyMode, sessionSensitivity, fleet);
  }, [privacyMode, sessionSensitivity, byRuntime]);
  const visibleByRuntimeWithProgress = useMemo(() => {
    const fleet = { ...byRuntimeWithProgress };
    delete fleet[NOTE_RUNTIME_KEY];
    return visibleSessionMap(privacyMode, sessionSensitivity, fleet);
  }, [privacyMode, sessionSensitivity, byRuntimeWithProgress]);
  // Sensitive chats (effective for this person) keyed by session scope, for the lock on a session's
  // glyph. Closed chats keep their lock when the agent page shows them, but only open chats mark the
  // agent with the particle aura while private mode is on.
  const sensitiveSessions = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [runtimeKey, list] of Object.entries(byRuntimeWithProgress)) {
      for (const session of list) {
        const scope = `${runtimeKey}|${session.id}`;
        if (hiddenForSession("public", sessionSensitivity, runtimeKey, session)) {
          out[scope] = sensitiveLabel(scope, session.tags, sessionSensitivity) ?? "nsfw";
        }
      }
    }
    return out;
  }, [byRuntimeWithProgress, sessionSensitivity]);
  const sensitiveCount = useMemo(() => Object.keys(sensitiveSessions).length, [sensitiveSessions]);
  const privateAgents = useMemo(() => {
    const out: Record<string, boolean> = {};
    for (const a of agents) {
      out[a.id] = a.runtimes.some((r) => {
        const runtimeKey = key(a.id, r.id);
        return (byRuntimeWithProgress[runtimeKey] ?? []).some(
          (session) =>
            !isClosedSession(session) &&
            hiddenForSession("public", sessionSensitivity, runtimeKey, session),
        );
      });
    }
    return out;
  }, [agents, byRuntimeWithProgress, sessionSensitivity]);

  // If public mode (or a manual override) hides the conversation that is open, move to a visible one
  // without pushing history: the route sync replaces the entry so the URL stops naming it.
  useEffect(() => {
    if (!sessionId || !agentId || !runtimeId) return;
    const runtimeKey = key(agentId, runtimeId);
    const raw = (byRuntimeWithProgress[runtimeKey] ?? []).find((session) => session.id === sessionId);
    if (!raw) return;
    if (!hiddenForSession(privacyMode, sessionSensitivity, runtimeKey, raw)) return;
    const local = sortSessions(visibleByRuntimeWithProgress[runtimeKey] ?? [])[0];
    if (local) {
      setSessionId(local.id);
      return;
    }
    for (const candidate of agents) {
      for (const candidateRuntime of candidate.runtimes) {
        const first = sortSessions(
          visibleByRuntimeWithProgress[key(candidate.id, candidateRuntime.id)] ?? [],
        )[0];
        if (first) {
          setAgentId(candidate.id);
          setRuntimeId(candidateRuntime.id);
          setSessionId(first.id);
          return;
        }
      }
    }
    setSessionId(undefined);
  }, [
    sessionId,
    agentId,
    runtimeId,
    byRuntimeWithProgress,
    visibleByRuntimeWithProgress,
    privacyMode,
    sessionSensitivity,
    agents,
  ]);

  // Attention counts the same rows the rail shows, after acknowledged errors are masked.
  const attention = useMemo(() => {
    const out: Record<string, number> = {};
    for (const a of agents) {
      out[a.id] = a.runtimes.reduce(
        (sum, r) =>
          sum + attentionCount((visibleByRuntimeWithProgress[key(a.id, r.id)] ?? []).filter((session) => !isClosedSession(session)), now),
        0,
      );
    }
    return out;
  }, [agents, visibleByRuntimeWithProgress, now]);

  // The rail shows what this window can work in; another surface's sessions live in the agent overview.
  const rail = useMemo(() => railSessions(visibleByRuntimeWithProgress), [visibleByRuntimeWithProgress]);
  const railRef = useRef(rail);
  railRef.current = rail;

  // Pinned sessions are resolved against what this window can see: hidden agents, closed chats and
  // public-mode sensitive chats stay out of the shelf, and a pin returns when its session is visible.
  const pinnedEntries = useMemo<PinnedSessionEntry[]>(() => {
    if (pinnedSessions.length === 0) return [];
    const byScope = new Map<string, PinnedSessionEntry>();
    for (const agent of visibleAgents) {
      for (const runtime of agent.runtimes) {
        for (const session of visibleByRuntimeWithProgress[key(agent.id, runtime.id)] ?? []) {
          if (isClosedSession(session)) continue;
          const scope = readKey(agent.id, runtime.id, session.id);
          if (!byScope.has(scope)) byScope.set(scope, { scope, agent, runtime, session });
        }
      }
    }
    for (const session of visibleNoteSessions) {
      if (isClosedSession(session)) continue;
      const scope = noteScope(session.id);
      if (!byScope.has(scope)) byScope.set(scope, { scope, session });
    }
    const out: PinnedSessionEntry[] = [];
    for (const scope of pinnedSessions) {
      const entry = byScope.get(scope);
      if (entry) out.push(entry);
    }
    return out;
  }, [pinnedSessions, visibleAgents, visibleByRuntimeWithProgress, visibleNoteSessions]);

  // What each chat shows (SPEC §5.2): fresh when it moved since the human looked, with the number of
  // agent lines its transcript holds past the line they saw. The chat that is open, in a window in
  // front, is being read, so it is never unread. Hidden sessions do not count while public mode is on.
  const unread = useMemo(() => {
    const out: Record<string, Unread> = {};
    for (const a of agents) {
      for (const r of a.runtimes) {
        for (const s of visibleByRuntime[key(a.id, r.id)] ?? []) {
          const id = readKey(a.id, r.id, s.id);
          out[id] = onScreen && id === openKey ? NOTHING : unreadOf(s, reads[id], details[id]?.items);
        }
      }
    }
    return out;
  }, [agents, visibleByRuntime, reads, details, onScreen, openKey]);
  // The badges count the rail: visible agents, open chats. A closed chat left the working set, and a
  // hidden agent is not on the rail to be counted.
  const unreadAgents = useMemo(() => {
    const out: Record<string, Unread> = {};
    for (const a of visibleAgents) {
      out[a.id] = totalOf(
        a.runtimes.flatMap((r) => (rail[key(a.id, r.id)] ?? []).map((s) => unread[readKey(a.id, r.id, s.id)] ?? NOTHING)),
      );
    }
    return out;
  }, [visibleAgents, rail, unread]);
  const unreadTotal = useMemo(() => totalOf(Object.values(unreadAgents)), [unreadAgents]);

  // A chat on the rail that moved since it was read gets its transcript read once, in the background,
  // so the count is the transcript's and not a guess. At most a few reads run at once and each chat is
  // read at most once per PROBE_EVERY_MS: a working turn writes every few seconds, and the count can
  // wait that long. A failed read is not a count — the chat stays fresh and is tried again after its wait.
  const probesInFlight = useRef<Set<string>>(new Set());
  const [probeTick, setProbeTick] = useState(0);
  useEffect(() => {
    const nowMs = Date.now();
    const due: Array<{ id: string; agent: string; runtime: string; session: string; u?: string }> = [];
    let wait = Number.POSITIVE_INFINITY;
    for (const a of visibleAgents) {
      for (const r of a.runtimes) {
        for (const s of rail[key(a.id, r.id)] ?? []) {
          const id = readKey(a.id, r.id, s.id);
          if (probesInFlight.current.has(id) || (onScreen && id === openKey)) continue;
          if (!movedSince(s, reads[id], probes[id]?.u)) continue;
          const since = nowMs - (probes[id]?.at ?? 0);
          if (since < PROBE_EVERY_MS) {
            wait = Math.min(wait, PROBE_EVERY_MS - since);
            continue;
          }
          due.push({ id, agent: a.id, runtime: r.id, session: s.id, u: s.updatedAt });
        }
      }
    }
    let slots = PROBE_IN_FLIGHT - probesInFlight.current.size;
    for (const w of due) {
      if (slots <= 0) break;
      slots -= 1;
      probesInFlight.current.add(w.id);
      const startedAt = nowMs;
      const seq = ++transcriptSequence.current;
      connector
        .getSession(w.agent, w.runtime, w.session)
        .then(
          (page) => publishTranscript(w.id, seq, page, w.u),
          () => setProbes((prev) =>
            (prev[w.id]?.at ?? 0) >= startedAt ? prev : { ...prev, [w.id]: { u: prev[w.id]?.u, at: startedAt } },
          ),
        )
        .finally(() => {
          probesInFlight.current.delete(w.id);
          setProbeTick((t) => t + 1);
        });
    }
    const timer = Number.isFinite(wait) ? window.setTimeout(() => setProbeTick((t) => t + 1), wait) : undefined;
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [visibleAgents, rail, reads, probes, onScreen, openKey, connector, probeTick, publishTranscript]);

  // The macOS shell reads the same rail the eye does: work in flight and decisions waiting. The
  // browser has no bridge, so the hook is a no-op there.
  const working = useMemo(
    () =>
      visibleAgents.reduce(
        (sum, entry) =>
          sum +
          entry.runtimes.reduce(
            (count, runtime) => count + (rail[key(entry.id, runtime.id)] ?? []).filter((item) => item.status === "running").length,
            0,
          ),
        0,
      ),
    [visibleAgents, rail],
  );
  const attentionTotal = useMemo(
    () => visibleAgents.reduce((sum, entry) => sum + (attention[entry.id] ?? 0), 0),
    [visibleAgents, attention],
  );
  useEffect(() => {
    // unread first: it is the number a chat app's icon carries, or a bullet when something is unread
    // without a new message. A decision that waits, then work in flight, still show when nothing is
    // unread.
    desktopBridge()?.setBadge?.({
      working,
      attention: attentionTotal,
      unread: unreadTotal.count,
      unreadFresh: unreadTotal.fresh,
    });
  }, [working, attentionTotal, unreadTotal.count, unreadTotal.fresh]);
  useUnreadBadge(unreadTotal.count);

  // A session that was running on the previous read and is not running now has just ended. The list
  // carries the harness's lastError; that is the difference between "finished" and "failed".
  const seenStatus = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    const bridge = desktopBridge();
    if (!bridge?.notify) return;
    const previous = seenStatus.current;
    const next = new Map<string, string>();
    for (const [runtimeKey, list] of Object.entries(byRuntime)) {
      for (const item of list) {
        const id = `${runtimeKey}|${item.id}`;
        const status = item.status ?? "idle";
        next.set(id, status);
        // A session public mode hides never raises a notification; its status is still tracked, so
        // returning to private mode does not replay an old completion.
        if (hiddenForSession(privacyMode, sessionSensitivity, runtimeKey, item)) continue;
        if (previous.get(id) === "running" && status !== "running") {
          bridge.notify?.({
            title: `${item.title || "Session"} ${item.lastError ? "failed" : "finished"}`,
            body: item.lastError?.message ?? "The turn is done.",
          });
        }
      }
    }
    seenStatus.current = next;
  }, [byRuntime, privacyMode, sessionSensitivity]);

  const agent = agents.find((a) => a.id === agentId);
  const agentPage = agents.find((a) => a.id === agentPageId);
  const threadView = view === "agent" && Boolean(threadId);
  const threadSummary = threadId && agentPageId
    ? (agentThreads[agentPageId] ?? []).find((thread) => thread.id === threadId)
    : undefined;
  // Round the freshness stamp so a ticking clock does not rebuild the transcript every second.
  const threadAsOf = new Date(Math.floor(now.getTime() / 30_000) * 30_000).toISOString();
  const threadSession = useMemo(() => {
    if (!threadView || !agentPage || !threadId) return undefined;
    if (threadDetail) return threadDetailToSession(threadDetail, agentPage.id, agents, threadAsOf);
    if (threadSummary) return threadToSession(threadSummary, agentPage.id, agents, threadAsOf);
    return threadPlaceholderSession(threadId, threadAsOf);
  }, [threadView, agentPage, threadId, threadDetail, threadSummary, agents, threadAsOf]);

  // Admins see every A2A hub thread an agent takes part in on its page, read on open and on the
  // fleet's poll cadence. A refused or missing route ([] from the connector) simply shows none.
  useEffect(() => {
    if (view !== "agent" || !agentPageId || me.user.role !== "admin" || !connector.listAgentThreads) return;
    const list = connector.listAgentThreads.bind(connector);
    const agentId = agentPageId;
    let live = true;
    let busy = false;
    setThreadsLoading(true);
    setThreadsError(undefined);
    const read = async (quiet: boolean) => {
      if (busy) return;
      busy = true;
      try {
        const rows = await list(agentId);
        if (!live) return;
        setAgentThreads((prev) => ({ ...prev, [agentId]: rows }));
        setThreadsError(undefined);
      } catch (error) {
        if (live && !quiet) setThreadsError(String((error as Error)?.message ?? error));
      } finally {
        if (live) {
          busy = false;
          if (!quiet) setThreadsLoading(false);
        }
      }
    };
    void read(false);
    const timer = window.setInterval(() => void read(true), pollMs);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [view, agentPageId, me.user.role, connector, pollMs, threadsRetry]);

  // The open hub thread is read on demand like a transcript and refreshed while it is shown.
  useEffect(() => {
    if (!threadView || !agentPageId || !threadId || !connector.getAgentThread) return;
    const get = connector.getAgentThread.bind(connector);
    const agentId = agentPageId;
    const id = threadId;
    let live = true;
    let busy = false;
    setThreadDetail(undefined);
    setThreadError(undefined);
    setThreadLoading(true);
    const read = async (quiet: boolean) => {
      if (busy) return;
      busy = true;
      try {
        const detail = await get(agentId, id);
        if (!live) return;
        if (!detail) {
          setThreadDetail(undefined);
          setThreadError("this hub thread is not available");
        } else {
          setThreadDetail(detail);
          setThreadError(undefined);
        }
      } catch (error) {
        if (live && !quiet) setThreadError(String((error as Error)?.message ?? error));
      } finally {
        if (live) {
          busy = false;
          if (!quiet) setThreadLoading(false);
        }
      }
    };
    void read(false);
    const timer = window.setInterval(() => void read(true), pollMs);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [threadView, agentPageId, threadId, connector, pollMs, threadRetry]);
  const agentState = agent
    ? agentStatus(agent, agent.runtimes.flatMap((runtime) => visibleByRuntimeWithProgress[key(agent.id, runtime.id)] ?? []), now)
    : undefined;
  const runtime = agent?.runtimes.find((r) => r.id === runtimeId);
  const listEntry = agentId && runtimeId
    ? (byRuntime[key(agentId, runtimeId)] ?? []).find((s) => s.id === sessionId)
    : undefined;
  // The list is the state — approvals, the clock — and the detail read is the transcript. A status is only
  // as good as its read: the transcript is read when the session opens, the list when the page did. Then
  // follow the lines this page sent that the harness has not shown back yet.
  const detail = sessionScope ? details[sessionScope] : undefined;
  const transcriptObserved = Boolean(sessionScope && observedTranscripts.current.has(sessionScope));
  const artifactMetadata = (detail ?? listEntry)?.artifacts;
  const artifactSignature = JSON.stringify(
    artifactMetadata?.filter(({ kind, html, url }) => kind === "html" && !html && url) ?? [],
  );
  const bundle = sessionScope ? artifactBundles[sessionScope] : undefined;
  const sessionArtifacts = useMemo(() => {
    if (!artifactMetadata || bundle?.signature !== artifactSignature) return artifactMetadata;
    const htmlById = new Map(bundle.artifacts.filter((artifact) => artifact.kind === "html")
      .map((artifact) => [artifact.id, artifact]));
    return artifactMetadata.map((artifact) => {
      const prefetched = htmlById.get(artifact.id);
      return artifact.kind === "html" && !artifact.html && prefetched?.html && prefetched.revision === artifact.revision
        ? { ...artifact, html: prefetched.html }
        : artifact;
    });
  }, [artifactMetadata, artifactSignature, bundle]);
  const transcriptRead = sessionScope ? transcriptReads[sessionScope] : undefined;
  // a list projection has no transcript; until the detail answers, the pane is loading, not empty
  const transcriptLoading = Boolean(sessionId) && !detail && transcriptRead?.state !== "error";
  // A failed refresh is still a fact when a cached transcript is on screen: the pane keeps the last
  // known words and says they could not be refreshed, rather than silently looking current.
  const transcriptError = transcriptRead?.state === "error" ? transcriptRead.error : undefined;

  // Visible first, then the rest: after the selected transcript is on screen, warm the rail's
  // conversations in the background. This is a cache fill, not a blocking boot; two at a time so the
  // public path stays usable for the selected chat.
  useEffect(() => {
    if (!warmMs || warmStarted.current || transcriptLoading || !agentsRef.current.length) return;
    warmStarted.current = true;
    const timer = window.setTimeout(() => {
      const ordered = [...agentsRef.current].sort((a, b) =>
        a.id === agentId ? -1 : b.id === agentId ? 1 : 0,
      );
      const queue: { agentId: string; runtimeId: string; session: Session }[] = [];
      for (const agent of ordered) {
        for (const runtime of agent.runtimes) {
          const list = sortSessions(railRef.current[key(agent.id, runtime.id)] ?? []).slice(0, 6);
          for (const session of list) queue.push({ agentId: agent.id, runtimeId: runtime.id, session });
        }
      }
      const worker = async () => {
        while (!warmStopped.current) {
          const item = queue.shift();
          if (!item) return;
          const id = item.session.id;
          const scope = readKey(item.agentId, item.runtimeId, id);
          if (detailsRef.current[scope]) continue;
          try {
            const full = await connector.getSession(item.agentId, item.runtimeId, id);
            if (!warmStopped.current) {
              setDetails((prev) =>
                prev[scope] ? prev : { ...prev, [scope]: { ...full, items: orderTranscript(full.items) } },
              );
            }
          } catch {
            /* a cold or failed warm read is not an error; opening the chat will try again */
          }
        }
      };
      void Promise.all([worker(), worker()]);
    }, warmMs);
    return () => window.clearTimeout(timer);
  }, [warmMs, transcriptLoading, agentId, connector]);

  useEffect(() => {
    return () => {
      warmStopped.current = true;
    };
  }, []);
  const sessionRuntimeKey = agentId && runtimeId ? key(agentId, runtimeId) : undefined;
  const selectedTags = [...(listEntry?.tags ?? []), ...(detail?.tags ?? [])];
  const selectedSensitive = Boolean(
    sessionId &&
      sessionRuntimeKey &&
      hiddenForSession("public", sessionSensitivity, sessionRuntimeKey, { id: sessionId, tags: selectedTags }),
  );
  const selectedHidden = privacyMode === "public" && selectedSensitive;
  const selectedSensitiveLabel =
    sessionScope && selectedSensitive ? sensitiveLabel(sessionScope, selectedTags, sessionSensitivity) : undefined;
  const session = (() => {
    if (!sessionId || selectedHidden) return undefined;
    const listed = listEntry ? mergeSessionDetail(listEntry, detail) : detail;
    // pages read on request come before the window the harness sends; the oldest page owns the cursor
    const page = sessionScope ? earlier[sessionScope] : undefined;
    const base = listed && page
      ? {
          ...listed,
          items: mergeTranscript(page.items, listed.items),
          hasMore: Boolean(page.hasMore && page.cursor),
          cursor: page.cursor,
        }
      : listed;
    const bundled = base && sessionArtifacts ? { ...base, artifacts: sessionArtifacts } : base;
    const local = sessionScope ? outbox[sessionScope] : undefined;
    const composed = bundled && local?.length ? { ...bundled, items: mergeLocalItems(bundled.items, local, now) } : bundled;
    // the page is still handing this message over; the harness has not acknowledged it yet
    const current = composed && sessionScope && (focusing[sessionScope] ?? 0) > 0 ? { ...composed, focusing: true } : composed;
    return current && sessionScope ? maskAcknowledged(sessionScope, current) : current;
  })();
  const visibleTurnError = session?.lastError;
  // The open note is composed from the same maps as a conversation: row + detail + artifact bundle +
  // outbox; it has no turn status, focusing hand-over, paging or acknowledgements.
  const noteArtifactMetadata = (noteDetail ?? noteRow)?.artifacts;
  const noteArtifactSignature = JSON.stringify(
    noteArtifactMetadata?.filter(({ kind, html, url }) => kind === "html" && !html && url) ?? [],
  );
  const noteBundle = noteKey ? artifactBundles[noteKey] : undefined;
  const noteArtifacts = useMemo(() => {
    if (!noteArtifactMetadata || noteBundle?.signature !== noteArtifactSignature) return noteArtifactMetadata;
    const htmlById = new Map(
      noteBundle.artifacts.filter((artifact) => artifact.kind === "html").map((artifact) => [artifact.id, artifact]),
    );
    return noteArtifactMetadata.map((artifact) => {
      const prefetched = htmlById.get(artifact.id);
      return artifact.kind === "html" && !artifact.html && prefetched?.html && prefetched.revision === artifact.revision
        ? { ...artifact, html: prefetched.html }
        : artifact;
    });
  }, [noteArtifactMetadata, noteArtifactSignature, noteBundle]);
  const noteSession = useMemo(() => {
    // The row is a projection with no items; the note detail is what makes the session renderable
    // (the fallback below shows the shared loading/error state until it lands).
    if (!noteDetail) return undefined;
    const listed = noteRow ? mergeSessionDetail(noteRow, noteDetail) : noteDetail;
    const bundled = noteArtifacts ? { ...listed, artifacts: noteArtifacts } : listed;
    const local = noteKey ? outbox[noteKey] : undefined;
    return bundled && local?.length ? { ...bundled, items: mergeLocalItems(bundled.items, local, now) } : bundled;
  }, [noteRow, noteDetail, noteArtifacts, noteKey, outbox, now]);
  const noteTranscriptRead = noteKey ? transcriptReads[noteKey] : undefined;
  const noteErrorText =
    noteTranscriptRead?.state === "error" ? `could not read the note — ${noteTranscriptRead.error}` : undefined;
  /** the session the reading pane and content panel show: the conversation or the open note */
  const activeSession = view === "note" ? noteSession : session;
  const activeObserved = view === "note" ? Boolean(noteDetail) : transcriptObserved;
  const selectedNoteSummary = noteId ? notes.find((note) => note.id === noteId) : undefined;
  const selectedNoteTags = [...(selectedNoteSummary?.tags ?? []), ...(noteDetail?.tags ?? [])];
  const noteSensitive = Boolean(
    noteId &&
      noteKey &&
      hiddenForSession("public", sessionSensitivity, NOTE_RUNTIME_KEY, { id: noteId, tags: selectedNoteTags }),
  );
  const noteSensitiveLabel =
    noteKey && noteSensitive ? sensitiveLabel(noteKey, selectedNoteTags, sessionSensitivity) : undefined;

  // A note that becomes hidden by public mode (tagged, overridden, or opened from a stale link) moves to
  // the next visible note, or back to the conversation — never pins a hidden note on screen.
  useEffect(() => {
    if (view !== "note" || !noteId) return;
    const row = notes.find((item) => item.id === noteId);
    const tags = [...(row?.tags ?? []), ...(noteDetail?.tags ?? [])];
    if (!hiddenForSession(privacyMode, sessionSensitivity, NOTE_RUNTIME_KEY, { id: noteId, tags })) return;
    const next = notes.find(
      (item) =>
        item.id !== noteId &&
        !hiddenForSession(privacyMode, sessionSensitivity, NOTE_RUNTIME_KEY, { id: item.id, tags: item.tags ?? [] }),
    );
    if (next) {
      setNoteId(next.id);
      persistNotes({ selected: next.id });
      if (narrow) setScreen("detail");
    } else {
      setNoteId(undefined);
      setView("chat");
      persistNotes({ selected: undefined });
    }
  }, [view, noteId, notes, noteDetail, privacyMode, sessionSensitivity, narrow, persistNotes]);

  // Artifact HTML is deferred out of the transcript detail so polls stay small; once the newest
  // transcript is actually on screen, fetch the full payloads in the background so opening a tab is
  // immediate. The metadata owns the list; a bundle can only supply HTML to matching entries.
  const sessionSettled = Boolean(detail);
  useEffect(() => {
    const getArtifacts = connector.getArtifacts?.bind(connector);
    if (!sessionScope || !sessionId || !agentId || !runtimeId || !sessionSettled ||
        artifactSignature === "[]" || bundle?.signature === artifactSignature || !getArtifacts) return;
    let live = true;
    const fetchBundle = async (retry: boolean) => {
      try {
        const artifacts = await getArtifacts(agentId, runtimeId, sessionId);
        if (!live) return;
        if (artifacts.some((artifact) => artifact.kind === "html" && artifact.html)) {
          setArtifactBundles((prev) => ({ ...prev, [sessionScope]: { signature: artifactSignature, artifacts } }));
          return;
        }
      } catch {
        // The individual document fetch still handles failures visibly when a tab is opened.
      }
      if (live && retry) timer = window.setTimeout(() => void fetchBundle(false), Math.max(1000, prefetchDelayMs));
    };
    let timer = window.setTimeout(() => void fetchBundle(true), prefetchDelayMs);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [sessionScope, sessionId, agentId, runtimeId, sessionSettled, artifactSignature, bundle, connector, prefetchDelayMs]);

  // A note's artifact HTML is prefetched through its own source the same way a session's is; the
  // detail carries metadata only and the bundle can only supply HTML to matching entries.
  useEffect(() => {
    const getArtifacts = connector.getSelfArtifacts?.bind(connector);
    if (view !== "note" || !noteKey || !noteId || !noteDetail || !getArtifacts) return;
    if (noteArtifactSignature === "[]" || noteBundle?.signature === noteArtifactSignature) return;
    let live = true;
    void getArtifacts(noteId)
      .then((artifacts) => {
        if (!live) return;
        if (artifacts.some((artifact) => artifact.kind === "html" && artifact.html)) {
          setArtifactBundles((prev) => ({ ...prev, [noteKey]: { signature: noteArtifactSignature, artifacts } }));
        }
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [view, noteKey, noteId, noteDetail, noteArtifactSignature, noteBundle, connector]);

  // The chat that is open, in a window that is in front, is being read: its mark follows the newest
  // line on screen, up to the row time that transcript has covered.
  const openLine = onScreen && session ? lastLine(session.items) : undefined;
  const openLineId = openLine?.id;
  const openLineAt = openLine?.at;
  const openCovered = openKey ? probes[openKey]?.u : undefined;
  useEffect(() => {
    if (!onScreen || !openKey) return;
    const mark: ReadMark = {
      ...(openLineId ? { id: openLineId } : {}),
      ...(openLineAt ? { at: openLineAt } : {}),
      ...(openCovered ? { u: openCovered } : {}),
    };
    if (mark.id || mark.at || mark.u) markRead(openKey, mark);
  }, [onScreen, openKey, openLineId, openLineAt, openCovered, markRead]);

  /**
   * A steer note describes a turn that was running. Once the harness says the session is not running
   * there is nothing left it can truthfully point into, so it goes — otherwise "delivered into the
   * running turn" outlives the turn, and a later reply looks like the one it landed in. Every session
   * the window can see is checked, not only the open one: a note must not be waiting when the reader
   * comes back to a session that has since gone idle.
   */
  useEffect(() => {
    const status = new Map<string, string | undefined>();
    for (const [runtimeKey, list] of Object.entries(byRuntime)) {
      for (const item of list) status.set(`${runtimeKey}|${item.id}`, item.status);
    }
    for (const [scope, item] of Object.entries(details)) if (!status.has(scope)) status.set(scope, item.status);
    setSteers((prev) => {
      let next = prev;
      for (const id of Object.keys(prev)) {
        if (status.has(id) && status.get(id) !== "running") next = withoutSteer(next, id);
      }
      return next;
    });
  }, [byRuntime, details]);

  // the open session's status, readable from a send callback that outlived the render it came from
  useEffect(() => {
    openStatus.current = session?.status;
  }, [session?.status]);

  /**
   * The saved panel comes back as the transcript resolves: an artifact or attachment tab is rebuilt
   * from the harness's copy, never from a stored HTML payload. Restoring is idempotent and retried on
   * later detail reads, so a transcript that arrives briefly without artifacts cannot discard the
   * saved tabs. The saved selection is applied once; once the reader chooses a tab or home no poll
   * can move them.
   */
  const restoreContentFor = useCallback(
    (scope: string | undefined, detail: { items: SessionItem[]; artifacts?: Artifact[] } | undefined) => {
      if (!scope || !detail) return;
      const target = { items: detail.items, artifacts: detail.artifacts ?? [] };
      const saved = contentStore.sessions[scope] ?? savedContent.sessions[scope];
      if (!saved) return;
      const closed = new Set(saved.closed ?? []);
      const tabs = saved.tabs.flatMap((descriptor) => {
        if (closed.has(descriptor.id)) return [];
        const tab = tabFromRouteId(descriptor.id, target);
        return tab && !closed.has(tab.id) ? [tab] : [];
      });
      const savedActive = saved.activeId;
      // the saved selection may resolve to a different id: an attachment that links to an artifact
      // opens the artifact's tab, exactly as a URL naming the attachment does
      const resolvedActive = savedActive && !closed.has(savedActive) ? tabFromRouteId(savedActive, target) : undefined;
      const activeId = resolvedActive && !closed.has(resolvedActive.id) ? resolvedActive.id : undefined;
      const activeClosed =
        Boolean(savedActive) &&
        (closed.has(savedActive ?? "") || Boolean(resolvedActive && closed.has(resolvedActive.id)));
      setContentBySession((prev) => {
        const current = prev[scope] ?? EMPTY_CONTENT;
        const next = restoreTabs(current, tabs);
        let selected = next;
        if (!claimedContent.current.has(scope)) {
          if (!savedActive) {
            claimedContent.current.add(scope);
          } else if (activeId && next.tabs.some((tab) => tab.id === activeId)) {
            selected = activateTab(next, activeId);
            claimedContent.current.add(scope);
          } else if (activeClosed) {
            // the saved selection was closed: home is the selection, tabs stay open
            if (selected.activeId !== undefined) {
              selected = { ...selected };
              delete selected.activeId;
            }
            claimedContent.current.add(scope);
          }
          // otherwise the selected tab is still unresolved; a later detail read will apply it
        }
        return selected === current ? prev : { ...prev, [scope]: selected };
      });
    },
    [contentStore, savedContent],
  );
  useEffect(() => {
    if (!sessionScope) return;
    restoreContentFor(sessionScope, details[sessionScope]);
  }, [sessionScope, details, restoreContentFor]);
  useEffect(() => {
    if (view !== "note" || !noteKey || !noteDetail) return;
    restoreContentFor(noteKey, noteDetail);
  }, [view, noteKey, noteDetail, restoreContentFor]);

  // The panel's own memory: open tab descriptors, the selected tab and the closed ids. The closed
  // list is durable, so a poll, restore, auto artifact or stale URL can never bring a closed tab back.
  useEffect(() => {
    const sessions = { ...contentStore.sessions };
    for (const [id, state] of Object.entries(contentBySession)) {
      const saved = savedContent.sessions[id];
      const detail = details[id];
      // Dropped local files live only in this window's blob URLs; their tabs are shown but never
      // written to the descriptor store (a reload has no blob to restore them from).
      const persisted = state.tabs.filter((tab) => !tab.id.startsWith("local:"));
      const present = new Set(persisted.map((tab) => tab.id));
      const closed = new Set(state.closed ?? []);
      // Keep saved artifact/attachment descriptors hydration cannot rebuild while the transcript is
      // missing one (a cold plugin). Once the descriptor resolves, its absence is a close — not a
      // pending read — and its resolved id is in `closed` when the reader closed it.
      const waiting = (saved?.tabs ?? []).filter((tab) => {
        if (tab.id.startsWith("local:") || present.has(tab.id) || closed.has(tab.id)) return false;
        if (!(tab.id.startsWith("artifact:") || tab.id.startsWith("attachment:"))) return false;
        const resolved = detail ? tabFromRouteId(tab.id, detail) : undefined;
        return !(resolved && (present.has(resolved.id) || closed.has(resolved.id)));
      });
      // The selection hydration could not apply is still the saved one until the reader chooses.
      const validActive = state.activeId && persisted.some((tab) => tab.id === state.activeId) ? state.activeId : undefined;
      let activeId = validActive;
      if (
        !activeId &&
        !claimedContent.current.has(id) &&
        saved?.activeId &&
        !saved.activeId.startsWith("local:") &&
        !closed.has(saved.activeId)
      ) {
        activeId = saved.activeId;
      }
      sessions[id] = storedSession({
        tabs: [...persisted, ...waiting],
        ...(activeId ? { activeId } : {}),
        closed: [...closed],
      });
    }
    contentStore.sessions = sessions;
    // The open column is a wide-layout preference; a phone sheet never overwrites it. Until the
    // fleet has answered (or the panel is already open) the initial false must not erase a saved open.
    if (wide && (agents.length > 0 || panelOpen)) contentStore.open = panelOpen;
    writeContentStore(contentStore, userId);
  }, [contentBySession, panelOpen, wide, agents.length, contentStore, savedContent, userId, details]);

  /**
   * A session's artifacts are its push channel. They are listed as files on the home tab and in the
   * files pill; a poll only refreshes tabs that are already open and never changes the selection or
   * re-adds a closed tab (the reducer owns those rules).
   */
  useEffect(() => {
    if (!session?.id) return;
    const id = sessionScope;
    if (!id) return;
    const artifacts = session.artifacts ?? [];
    setContentBySession((prev) => {
      const current = prev[id] ?? EMPTY_CONTENT;
      const next = mergeArtifacts(current, artifacts);
      return next === current ? prev : { ...prev, [id]: next };
    });
  }, [sessionScope, session?.artifacts]);

  // A panel artifact the agent marked `open: "auto"` joins the session's tab strip quietly: it never
  // opens the panel and never changes the selection. The closed list is the only veto — a closed
  // artifact stays closed; every other auto artifact follows the session without a snapshot rule.
  useEffect(() => {
    if (!session) return;
    const scope = sessionScope;
    if (!scope) return;
    if (!details[scope]) return;
    const tabs = (session.artifacts ?? [])
      .filter((item) => item.open === "auto" && (!item.sessionId || item.sessionId === session.id))
      .flatMap((item) => {
        const tab = tabFromArtifact(item);
        return tab ? [tab] : [];
      });
    if (!tabs.length) return;
    setContentBySession((prev) => {
      const current = prev[scope] ?? EMPTY_CONTENT;
      const next = tabs.reduce((state, tab) => addTabQuietly(state, tab), current);
      return next === current ? prev : { ...prev, [scope]: next };
    });
  }, [session, sessionScope, details]);

  // A note's artifacts (HTML files attached to it) follow the note the same way a session's do.
  useEffect(() => {
    if (!noteKey || !noteDetail) return;
    const artifacts = noteDetail.artifacts ?? [];
    setContentBySession((prev) => {
      const current = prev[noteKey] ?? EMPTY_CONTENT;
      const next = mergeArtifacts(current, artifacts);
      return next === current ? prev : { ...prev, [noteKey]: next };
    });
  }, [noteKey, noteDetail]);

  const contentState = activeScope ? (contentBySession[activeScope] ?? EMPTY_CONTENT) : EMPTY_CONTENT;

  // ---- the location is the history record -------------------------------------------------------
  // What is visible, in one object: the conversation (agent · runtime · session), a page behind it,
  // and the content panel with its active tab. `route` is derived, never stored separately, so the URL
  // cannot disagree with the window.
  const activeTabId =
    contentState.activeId && contentState.tabs.some((tab) => tab.id === contentState.activeId)
      ? contentState.activeId
      : undefined;
  const route = useMemo<AppRoute>(() => {
    if (view === "note") {
      if (!noteId) return {};
      const next: AppRoute = { note: noteId };
      if (narrow && screen === "tree" && !popout) next.screen = "tree";
      if (panelOpen && (popout || !narrow || screen === "detail")) {
        next.panel = true;
        next.tab = pendingTabId ?? activeTabId ?? "home";
      }
      if (popout) next.popout = true;
      return next;
    }
    if (view === "agent") {
      const next: AppRoute = agentPageId ? { page: agentPageId, ...(threadId ? { thread: threadId } : {}) } : {};
      if (popout) next.popout = true;
      return next;
    }
    if (view !== "chat") {
      const next: AppRoute = { view };
      if (popout) next.popout = true;
      return next;
    }
    const next: AppRoute = { agent: agentId, runtime: runtimeId, session: sessionId };
    if (narrow && screen === "tree" && !popout) next.screen = "tree";
    if (panelOpen && sessionId && (popout || !narrow || screen === "detail")) {
      next.panel = true;
      next.tab = pendingTabId ?? activeTabId ?? "home";
    }
    if (popout) next.popout = true;
    return next;
  }, [view, noteId, agentPageId, threadId, agentId, runtimeId, sessionId, narrow, screen, panelOpen, pendingTabId, activeTabId, popout]);

  /**
   * Open the current route in its own window. The location is the record, so the new window needs no
   * shared state: the macOS shell gets a same-origin BrowserWindow from the main process; a browser
   * window opens as a separate tab/window on the same origin.
   */
  const openSessionWindow = useCallback(() => {
    const href = `${window.location.origin}${window.location.pathname}${writeRoute({ ...route, popout: true })}`;
    const bridge = desktopBridge();
    if (bridge?.openWindow) bridge.openWindow(href);
    else window.open(href, "_blank", "noopener,noreferrer");
  }, [route]);

  // The entry the window opened on belongs to the app; a deep link keeps its own query.
  useEffect(() => {
    if (window.history.state?.aviary !== 1) {
      window.history.replaceState(
        { aviary: 1, entry: "replace" },
        "",
        `${window.location.pathname}${window.location.search}`,
      );
    }
  }, []);

  // State → location. A handler that navigates marks the next write a push; everything else (the
  // initial selection, a fallback, a breakpoint) corrects the current entry in place.
  useEffect(() => {
    // A window opened on a ?note= link waits for the notes launch decision, so the deep link is not
    // replaced by a fallback conversation while the notes list is still being read.
    if (initialRoute.current.note && !selfListed) return;
    // Notes live outside the fleet: a note route or the user page still writes with no agents to show.
    if (!agents.length && !((view === "note" && noteId) || view === "you")) return;
    const search = writeRoute(route);
    if (search === window.location.search) {
      pendingPush.current = false;
      return;
    }
    const push = pendingPush.current;
    window.history[push ? "pushState" : "replaceState"](
      { aviary: 1, entry: push ? "push" : "replace" },
      "",
      `${window.location.pathname}${search}`,
    );
    pendingPush.current = false;
  }, [route, agents.length, view, noteId, selfListed]);

  const panelOpenRef = useRef(false);
  useEffect(() => {
    panelOpenRef.current = panelOpen;
  }, [panelOpen]);
  // Back/Forward: the location names the state, so apply it without writing another entry.
  useEffect(() => {
    const onPop = () => {
      pendingPush.current = false;
      const next = readRoute(window.location.search);
      if (next.note) {
        setThreadId(undefined);
        setNoteId(next.note);
        setView("note");
        setNotesOpen(true);
        persistNotes({ expanded: true, selected: next.note });
        const tree = Boolean(!popout && narrow && next.screen === "tree" && !next.panel);
        if (narrow) setScreen(popout || !tree ? "detail" : "tree");
        const scope = noteScope(next.note);
        if (next.panel) {
          claimedContent.current.add(scope);
          if (!next.tab || next.tab === "home") clearActiveTab(scope);
          else setPendingTabId(next.tab);
          setPanelOpen(true);
        } else {
          setPendingTabId(undefined);
          setPanelOpen(false);
        }
        return;
      }
      if (next.view) {
        setThreadId(undefined);
        setView(next.view);
        setPanelOpen(false);
        if (narrow) setScreen("detail");
        return;
      }
      if (next.page && agents.some((agent) => agent.id === next.page)) {
        setAgentPageId(next.page);
        setThreadId(next.thread);
        setView("agent");
        setPanelOpen(false);
        if (narrow) setScreen("detail");
        return;
      }
      setView("chat");
      setThreadId(undefined);
      setNoteId(undefined);
      if (readNotesPreference(userId).selected) persistNotes({ selected: undefined });
      if (next.agent) setAgentId(next.agent);
      if (next.runtime) setRuntimeId(next.runtime);
      const tree = Boolean(!popout && narrow && (next.screen === "tree" || !next.session));
      if (narrow) setScreen(popout || !tree ? "detail" : "tree");
      // A tree entry keeps the conversation the window was on — that is the row focus returns to — and
      // the sync effect writes it back. A detail entry names its own session.
      if (!tree && next.session) setSessionId(next.session);
      if (next.panel && next.session) {
        const home = !next.tab || next.tab === "home";
        const scopeAgent = next.agent ?? agentId;
        const scopeRuntime = next.runtime ?? runtimeId;
        const scope = scopeAgent && scopeRuntime ? readKey(scopeAgent, scopeRuntime, next.session) : undefined;
        if (home) {
          if (scope) {
            claimedContent.current.add(scope);
            clearActiveTab(scope);
          }
        } else {
          setPendingTabId(next.tab);
        }
        setPanelOpen(true);
      } else {
        setPendingTabId(undefined);
        setPanelOpen(false);
        if (panelOpenRef.current) wantContentFocus.current = true;
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [narrow, agents, agentId, runtimeId, clearActiveTab, popout, userId, persistNotes, me.user.role]);

  // A tab named by the URL becomes active once the session has projected it; the pending id then
  // leaves the URL for the tab that is actually showing. A tab the session does not have falls back
  // to home instead of pinning a dead id.
  useEffect(() => {
    if (!pendingTabId || !activeScope) return;
    // A deep link to a note's tab belongs to the note, never the fallback conversation rendered while
    // the notes list and note detail load. A dead note id has no target once launch is done: drop it.
    if (initialRoute.current.note && view !== "note") {
      if (noteLaunchDone.current && noteLaunchTarget.current === undefined) setPendingTabId(undefined);
      return;
    }
    const state = contentBySession[activeScope] ?? EMPTY_CONTENT;
    const known = state.tabs.find((tab) => tab.id === pendingTabId);
    if (known) {
      claimedContent.current.add(activeScope);
      setContentBySession((prev) => {
        const current = prev[activeScope] ?? EMPTY_CONTENT;
        const next = activateTab(current, pendingTabId);
        return next === current ? prev : { ...prev, [activeScope]: next };
      });
      setPendingTabId(undefined);
      return;
    }
    const resolved = tabFromRouteId(pendingTabId, activeSession);
    if (resolved) {
      const closed = new Set(state.closed ?? []);
      // A tab the human closed stays closed, even when a history entry or stale URL names it.
      if (closed.has(pendingTabId) || closed.has(resolved.id)) {
        claimedContent.current.add(activeScope);
        clearActiveTab(activeScope);
        return;
      }
      claimedContent.current.add(activeScope);
      setContentBySession((prev) => {
        const current = prev[activeScope] ?? EMPTY_CONTENT;
        const next = openTab(current, resolved);
        return next === current ? prev : { ...prev, [activeScope]: next };
      });
      setPendingTabId(undefined);
      return;
    }
    if (activeObserved) {
      // the URL named a tab this note/session does not have: home is the fallback
      claimedContent.current.add(activeScope);
      clearActiveTab(activeScope);
    }
  }, [pendingTabId, activeScope, contentBySession, activeSession, activeObserved, clearActiveTab, view]);


  /**
   * The palette is the window's index: actions first, then the two ways to start somewhere (a new
   * session, an agent's newest conversation), then every loaded session for the archive search.
   */
  const commands = useMemo<CommandItem[]>(() => {
    const items: CommandItem[] = [];
    items.push({
      id: "action-settings",
      group: "Actions",
      label: "Open settings",
      detail: "your account, appearance, passkeys",
      hint: "settings",
      icon: "settings",
      keywords: "preferences profile account passkey sign out security appearance theme text size",
      run: openSettings,
    });
    if (me.user.role === "admin") {
      items.push({
        id: "action-admin",
        group: "Actions",
        label: "Open administration console",
        detail: "opens in a browser tab — overview, agents, users, access & interests",
        hint: "admin",
        icon: "settings",
        keywords:
          "admin aviary a2a roster matrix access interests sharing skills expertise agent people grants members roles enroll runtime invitation link onboarding",
        run: openAdmin,
      });
    }
    const nextScheme = appearance.scheme === "dark" ? "light" : "dark";
    items.push({
      id: "action-theme",
      group: "Actions",
      label: `Switch to ${nextScheme} theme`,
      detail: "appearance",
      hint: "theme",
      icon: nextScheme === "dark" ? "moon" : "sun",
      keywords: "light dark system appearance",
      run: appearance.toggleScheme,
    });
    items.push({
      id: "action-privacy",
      group: "Actions",
      label: privacyMode === "public" ? "Return to private mode" : "Enter public mode",
      detail:
        privacyMode === "public"
          ? `${sensitiveCount} sensitive session${sensitiveCount === 1 ? "" : "s"} hidden`
          : "hide sensitive sessions",
      hint: "privacy",
      icon: privacyMode === "public" ? "eye" : "eyeOff",
      keywords: "privacy public private nsfw intimate sensitive hide show discreet",
      run: togglePrivacyMode,
    });
    if (activeSession && activeScope) {
      const sensitiveNow = view === "note" ? noteSensitive : selectedSensitive;
      items.push({
        id: "action-sensitive",
        group: "Actions",
        label: sensitiveNow ? "Mark this session as normal" : "Mark this session as NSFW or intimate",
        detail:
          view === "note"
            ? `notes to self · ${noteTitle(activeSession.title)}`
            : `${agent?.name ?? "agent"} · ${displayTitle(activeSession.title)}`,
        hint: "nsfw",
        icon: sensitiveNow ? "eye" : "eyeOff",
        keywords: "privacy nsfw intimate sensitive hide mark session",
        run: () => setSessionSensitive(activeScope, !sensitiveNow),
      });
    }
    if (activeSession && contentState.tabs.length > 0) {
      items.push({
        id: "action-panel",
        group: "Actions",
        label: panelOpen ? "Close the content panel" : "Open the content panel",
        detail: `${contentState.tabs.length} tab${contentState.tabs.length === 1 ? "" : "s"}`,
        hint: "panel",
        icon: "panel",
        keywords: "documents artifacts files panel",
        run: toggleContent,
      });
    }
    if (view !== "note" && session && runtime?.capabilities.interrupt && session.status === "running") {
      items.push({
        id: "action-stop",
        group: "Actions",
        label: "Stop the running turn",
        detail: `${agent?.name ?? "agent"} · ${displayTitle(session.title)}`,
        hint: "stop",
        icon: "stop",
        keywords: "cancel interrupt stop",
        run: () => {
          void onStop();
        },
      });
    }

    for (const candidate of agents) {
      for (const target of candidate.runtimes.filter((item) => item.capabilities.createSession === true)) {
        items.push({
          id: `new-${candidate.id}-${target.id}`,
          group: "New session",
          label: `New session — ${candidate.name}`,
          detail: `${target.kind} · ${target.instance} · ${target.host}`,
          hint: "create",
          icon: "plus",
          tags: candidate.tags ?? [],
          keywords: `new session create start ${candidate.name} ${candidate.id} ${target.kind} ${target.instance} ${target.host}`,
          run: () => {
            void onCreate(candidate.id, target.id);
          },
        });
      }
    }

    if (notesAvailable && onCreateNote) {
      items.push({
        id: "new-note",
        group: "New note",
        label: "New note",
        detail: "notes to self · only you can see it",
        hint: "create",
        icon: "note",
        keywords: "new note notes to self scratchpad journal write personal",
        run: () => {
          void onCreateNote();
        },
      });
    }

    if (notesAvailable) {
      const userSessionCount = Object.values(visibleByRuntime).reduce(
        (sum, list) => sum + list.filter((item) => sessionKind(item) === "user").length,
        0,
      );
      items.push({
        id: "user-page",
        group: "Actions",
        label: "Your page",
        detail: `your sessions · ${userSessionCount} session${userSessionCount === 1 ? "" : "s"} · display name`,
        hint: "you",
        icon: "people",
        keywords: "your page profile display name sessions with agents notes to self user me account identity",
        run: openUserPage,
      });
    }

    for (const candidate of agents) {
      const entries = candidate.runtimes.flatMap((target) =>
        (visibleByRuntime[key(candidate.id, target.id)] ?? []).map((item) => ({ session: item, runtime: target })),
      );
      const tags = candidate.tags ?? [];
      items.push({
        id: `agent-${candidate.id}`,
        group: "Agents",
        label: candidate.name,
        detail: `${entries.length ? `overview · ${entries.length} session${entries.length === 1 ? "" : "s"}` : "overview · no sessions"}${
          tags.length ? ` · ${tags.join(" · ")}` : ""
        }`,
        hint: `${candidate.runtimes.length} runtime${candidate.runtimes.length === 1 ? "" : "s"}`,
        icon: "branch",
        tags,
        keywords: `agent overview open ${candidate.id} ${candidate.name} ${candidate.runtimes.map((target) => `${target.kind} ${target.instance} ${target.host}`).join(" ")}`,
        run: () => openAgentPage(candidate.id),
      });
    }

    // Tags are an index of the fleet by purpose. Choosing one does not run anything: it puts `#tag`
    // in the field and keeps the palette open, so what follows is narrowed to that tag's agents,
    // their new-session rows and their conversations.
    const tagIndex = new Map<string, { label: string; names: string[] }>();
    for (const candidate of agents) {
      for (const tag of candidate.tags ?? []) {
        const id = tag.toLowerCase();
        const entry = tagIndex.get(id);
        if (entry) entry.names.push(candidate.name);
        else tagIndex.set(id, { label: tag, names: [candidate.name] });
      }
    }
    for (const { label, names } of [...tagIndex.values()].sort((a, b) => a.label.localeCompare(b.label))) {
      items.push({
        id: `tag-${label.toLowerCase()}`,
        group: "Tags",
        label: `#${label}`,
        detail: `${names.length} agent${names.length === 1 ? "" : "s"} · ${names.slice(0, 3).join(", ")}${names.length > 3 ? "…" : ""}`,
        icon: "tag",
        keywords: `tag ${label}`,
        applyQuery: `#${label}`,
        run: () => undefined,
      });
    }

    const atOf = (line: { kind: "session"; entry: { session: Session } } | { kind: "note"; note: { updatedAt: string } }) =>
      line.kind === "session" ? String(line.entry.session.updatedAt ?? line.entry.session.asOf) : String(line.note.updatedAt);
    const primaryOf = (line: { kind: "session"; entry: { session: Session } } | { kind: "note"; note: { updatedAt: string } }) =>
      line.kind === "session" && line.entry.session.primary;
    const archive = [
      ...agents.flatMap((candidate) =>
        candidate.runtimes.flatMap((target) =>
          (visibleByRuntime[key(candidate.id, target.id)] ?? []).map((session) => ({
            kind: "session" as const,
            entry: { session, agent: candidate, runtime: target },
          })),
        ),
      ),
      ...visibleNotes.map((note) => ({ kind: "note" as const, note })),
    ]
      .sort((a, b) => {
        const ap = primaryOf(a);
        const bp = primaryOf(b);
        if (ap !== bp) return ap ? -1 : 1;
        return atOf(b).localeCompare(atOf(a));
      });
    const seen = new Set<string>();
    for (const line of archive) {
      if (line.kind === "note") {
        const note = line.note;
        items.push({
          id: `note-${note.id}`,
          group: "Sessions",
          label: noteTitle(note.title),
          detail: `you · ${whenStamp(note.updatedAt, now)}`,
          hint: view === "note" && noteId === note.id ? "current" : undefined,
          icon: "thread",
          keywords: `you notes to self note ${note.title} ${note.preview ?? ""}`,
          run: () => openNote(note.id),
        });
        continue;
      }
      const entry = line.entry;
      const scope = readKey(entry.agent.id, entry.runtime.id, entry.session.id);
      if (seen.has(scope)) continue;
      seen.add(scope);
      items.push({
        id: `session-${scope}`,
        group: "Sessions",
        label: displayTitle(entry.session.title),
        detail: `${entry.agent.name} · ${whenOf(entry.session, now)}`,
        hint:
          entry.session.id === sessionId && entry.agent.id === agentId && entry.runtime.id === runtimeId
            ? "current"
            : entry.session.status === "running"
              ? "thinking"
              : undefined,
        icon: "thread",
        tags: entry.agent.tags ?? [],
        keywords: `${entry.agent.name} ${entry.agent.id} ${entry.runtime.kind} ${entry.runtime.instance} ${entry.session.id} ${entry.session.title ?? ""}`,
        run: () => openSession(entry.agent.id, entry.runtime.id, entry.session.id),
      });
    }
    return items;
  }, [
    agents,
    visibleByRuntime,
    session,
    sessionScope,
    sessionId,
    agent,
    runtime,
    contentState.tabs.length,
    panelOpen,
    appearance.scheme,
    appearance.toggleScheme,
    now,
    privacyMode,
    sensitiveCount,
    selectedSensitive,
    togglePrivacyMode,
    setSessionSensitive,
    openSettings,
    openAdmin,
    openSession,
    openAgentPage,
    openUserPage,
    onCreate,
    onStop,
    toggleContent,
    visibleNotes,
    notesAvailable,
    noteId,
    view,
    onCreateNote,
    openNote,
    activeSession,
    activeScope,
    noteSensitive,
  ]);
  const contentActions = activeSession
    ? {
        open: panelOpen,
        count: contentState.tabs.length,
        onToggle: toggleContent,
        onOpenLink: openLink,
        onOpenAttachment: openAttachment,
        onOpenArtifact: openArtifact,
      }
    : undefined;

  /**
   * The transcript the harness sends is a window; this asks for the page before the oldest line on
   * screen. Pages accumulate, so a poll that follows cannot take the older lines away again.
   */
  const loadEarlier = useCallback(async (background = false) => {
    if (!agentId || !runtimeId || !sessionId || !sessionScope || paging === sessionScope) return;
    const cursor = session?.cursor;
    if (!cursor) return;
    setPaging(sessionScope);
    if (!background) setPagingErrors((prev) => ({ ...prev, [sessionScope]: undefined }));
    try {
      const page = await connector.getSession(agentId, runtimeId, sessionId, cursor);
      setEarlier((prev) => {
        const current = prev[sessionScope];
        return {
          ...prev,
          [sessionScope]: {
            // the page just read is older than every page already held: it goes in front
            items: mergeTranscript(page.items, current?.items ?? []),
            hasMore: Boolean(page.hasMore && page.cursor),
            ...(page.cursor ? { cursor: page.cursor } : {}),
          },
        };
      });
      if (!background) setPagingErrors((prev) => ({ ...prev, [sessionScope]: undefined }));
    } catch (e: unknown) {
      // the transcript already on screen is still good; the button stays, with the reason beside it
      if (!background) {
        setPagingErrors((prev) => ({
          ...prev,
          [sessionScope]: `could not read earlier history — ${String((e as Error)?.message ?? e)}`,
        }));
      }
    } finally {
      setPaging((current) => current === sessionScope ? undefined : current);
    }
  }, [connector, agentId, runtimeId, sessionId, sessionScope, session?.cursor, paging]);

  // The newest page paints first; the pages behind it are fetched quietly, a couple at a time, so the
  // reader can scroll up without waiting for a button. The manual button remains for the rest.
  const prefetched = useRef<Record<string, number>>({});
  useEffect(() => {
    if (!prefetchPages || !agentId || !runtimeId || !sessionId || !sessionScope) return;
    if (!session?.hasMore || !session.cursor || paging === sessionScope) return;
    const done = prefetched.current[sessionScope] ?? 0;
    if (done >= prefetchPages) return;
    const timer = window.setTimeout(() => {
      prefetched.current[sessionScope] = done + 1;
      void loadEarlier(true);
    }, prefetchDelayMs);
    return () => window.clearTimeout(timer);
  }, [prefetchPages, prefetchDelayMs, agentId, runtimeId, sessionId, sessionScope, session?.hasMore, session?.cursor, paging, loadEarlier]);

  // While the open turn runs, the pane refreshes itself: a thinking bubble that never resolves is worse
  // than no bubble. It also refreshes for a while after a message is delivered, because a harness may
  // take a moment to say it is running.
  const running = session?.status === "running";
  // the page is waiting for the bridge to acknowledge a line; keep reading so the transition to
  // thinking (or a refusal) is seen without waiting for the next fleet poll. Focusing ends when the
  // send's answer (or refusal) arrives, never because the session was already running: a steer into a
  // running turn is still a message being sent.
  const focusingNow = Boolean(sessionScope && (focusing[sessionScope] ?? 0) > 0);
  // a turn that has ended is no longer "stopping", whatever the last click said
  useEffect(() => {
    if (!sessionScope || session?.status === "running") return;
    setStopping((prev) => {
      if (!prev[sessionScope]) return prev;
      const next = { ...prev };
      delete next[sessionScope];
      return next;
    });
  }, [sessionScope, session?.status]);
  const lastSent = sessionScope ? sentAt[sessionScope] ?? 0 : 0;
  const warm = lastSent > 0 && lastSent + settleMs > Date.now();
  /** was the turn running on the previous read, per session? a true→false edge gets one last reply read */
  const wasRunning = useRef<Record<string, boolean>>({});
  useEffect(() => {
    if (!agentId || !runtimeId || !sessionId || !sessionScope) return;
    // A harness can flip a turn to idle a moment before its last assistant line is projected. The
    // poll used to stop on that edge and the reply was never fetched (observed 2026-12-08): read
    // once immediately and once after the last write has had time to land.
    const ended = Boolean(wasRunning.current[sessionScope]) && !running;
    wasRunning.current[sessionScope] = running;
    let live = true;
    let busy = false;
    let queued = false;
    const k = key(agentId, runtimeId);
    const tick = async () => {
      // A large session can take tens of seconds; a 5 s interval must not stack reads on the same
      // transcript. The next tick runs after this one settles.
      if (busy) return;
      busy = true;
      try {
        const listSeq = ++listSequence.current;
        const list = await connector.listSessions(agentId, runtimeId);
        if (!live) return;
        publishList(k, listSeq, list);
        const seq = ++transcriptSequence.current;
        const full = await connector.getSession(agentId, runtimeId, sessionId);
        if (!live) return;
        publishTranscript(sessionScope, seq, full, list.find((s) => s.id === sessionId)?.updatedAt);
      } catch {
        // a failed poll keeps what is on screen; the next one tries again
      } finally {
        busy = false;
        if (live && queued) {
          queued = false;
          void tick();
        }
      }
    };
    const request = () => {
      if (busy) queued = true;
      else void tick();
    };
    requestSessionRefresh.current = request;
    const active = running || focusingNow || warm;
    if (active || ended) void tick();
    const timer = active ? setInterval(tick, pollMs) : undefined;
    // The last reply may land after the status; if the immediate read is slow, queue the next one.
    const finalRead = ended && !active ? setTimeout(request, finalReadMs) : undefined;
    // the settle window ends by itself: no turn is running, so nothing else would ask for a re-render
    const cool = !running && warm
      ? setTimeout(() => setSentAt((prev) => ({ ...prev, [sessionScope]: 0 })), Math.max(0, lastSent + settleMs - Date.now()))
      : undefined;
    return () => {
      live = false;
      requestSessionRefresh.current = undefined;
      if (timer !== undefined) clearInterval(timer);
      if (finalRead !== undefined) clearTimeout(finalRead);
      if (cool) clearTimeout(cool);
    };
  }, [connector, agentId, runtimeId, sessionId, sessionScope, running, focusingNow, warm, lastSent, pollMs, settleMs, finalReadMs, publishList, publishTranscript]);

  useEffect(() => {
    if (refreshTick > 0) requestSessionRefresh.current?.();
  }, [refreshTick]);

  /**
   * Artifacts are read with the transcript, not pushed by the list: an agent can write a file after the
   * last poll. The panel is a live surface while it is open — a document may change in place, and a
   * background writer produces no turn events — so it re-reads on open and then every 3 s; the SSE host
   * events still make anything a running turn writes appear immediately.
   */
  useEffect(() => {
    if (!panelOpen) return;
    setRefreshTick((tick) => tick + 1);
    const timer = setInterval(() => setRefreshTick((tick) => tick + 1), 3000);
    return () => clearInterval(timer);
  }, [panelOpen]);

  const blockedReason = runtimeBlockReason(runtime);

  /**
   * An artifact that opted into `aviary-input` can say one line. It takes the composer's own path and
   * the same gate: Aviary writes only to a session it owns (not a Feishu or another surface's chat),
   * and not to an unreachable runtime. The line is the reader's, because that is who is playing.
   */
  const onArtifactSend = useCallback(
    (text: string): boolean => {
      if (view === "note") {
        if (!noteSession || !composerState(noteSession).enabled) return false;
        onSend(text);
        return true;
      }
      if (!session || blockedReason || !composerState(session).enabled) return false;
      onSend(text);
      return true;
    },
    [view, noteSession, session, blockedReason, onSend],
  );

  /**
   * Mid-turn events: the DSH plugin streams them over SSE through the bridge. A `say` is appended to the
   * open transcript immediately; polling stays as the fallback for harnesses without a stream and for a
   * dropped connection. The say is also in the next transcript read, so the two paths cannot double it.
   */
  // The stream is one fleet-wide EventSource: the bridge relays every runtime's events, each tagged
  // with its agent, so the rail and agent rows stay live for agents that are not selected. Polling
  // stays as the fallback for a dropped connection or a harness without a stream.
  const liveSelection = useRef({ agentId, runtimeId, sessionId, sessionScope });
  liveSelection.current = { agentId, runtimeId, sessionId, sessionScope };
  const streamCursor = useRef(readStreamCursor(userId));
  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    const since = streamCursor.current;
    const source = new EventSource(since > 0 ? `/api/events?since=${encodeURIComponent(String(since))}` : "/api/events");
    const rememberCursor = (event: Event) => {
      try {
        const payload = JSON.parse(String((event as MessageEvent).data ?? "")) as { seq?: number };
        const seq = Number(payload?.seq);
        if (Number.isFinite(seq) && seq > streamCursor.current) {
          streamCursor.current = seq;
          writeStreamCursor(userId, seq);
        }
      } catch {
        /* a ping or malformed frame does not move the cursor */
      }
    };
    let queued: ReturnType<typeof setTimeout> | undefined;
    const queueSessionRefresh = () => {
      if (queued) return;
      queued = setTimeout(() => {
        queued = undefined;
        setRefreshTick((tick) => tick + 1);
      }, 150);
    };
    const listQueues = new Map<string, ReturnType<typeof setTimeout>>();
    const queueListRefresh = (agent: string) => {
      if (listQueues.has(agent)) return;
      listQueues.set(
        agent,
        setTimeout(() => {
          listQueues.delete(agent);
          void refreshLists([agent]);
        }, 150),
      );
    };
    const applySessionEvent = (id: string, eventAgent: string, update: (session: Session) => Session) => {
      // A stream event names its agent, not its runtime: update every runtime of that agent that holds
      // the session and fence all of their in-flight reads.
      const pairs = (agentsRef.current.find((candidate) => candidate.id === eventAgent)?.runtimes ?? []).map(
        (target) => ({ rk: key(eventAgent, target.id), scope: readKey(eventAgent, target.id, id) }),
      );
      const selected = liveSelection.current;
      if (
        selected.agentId === eventAgent &&
        selected.runtimeId &&
        !pairs.some((pair) => pair.rk === key(eventAgent, selected.runtimeId!))
      ) {
        pairs.push({ rk: key(eventAgent, selected.runtimeId), scope: readKey(eventAgent, selected.runtimeId, id) });
      }
      if (!pairs.length) return;
      for (const pair of pairs) {
        appliedList.current[pair.rk] = ++listSequence.current;
        appliedTranscript.current[pair.scope] = ++transcriptSequence.current;
      }
      setByRuntime((prev) => {
        let touched = false;
        const next = { ...prev };
        for (const pair of pairs) {
          const rows = next[pair.rk];
          if (!rows?.some((row) => row.id === id)) continue;
          next[pair.rk] = rows.map((row) => (row.id === id ? update(row) : row));
          touched = true;
        }
        return touched ? next : prev;
      });
      setDetails((prev) => {
        let touched = false;
        const next = { ...prev };
        for (const pair of pairs) {
          if (!next[pair.scope]) continue;
          next[pair.scope] = update(next[pair.scope]);
          touched = true;
        }
        return touched ? next : prev;
      });
      if (selected.agentId === eventAgent && selected.sessionId === id) queueSessionRefresh();
    };
    const agentOf = (payload: { agent?: string }) =>
      typeof payload.agent === "string" && payload.agent ? payload.agent : liveSelection.current.agentId;
    let disconnected = false;
    const onStreamError = () => {
      disconnected = true;
    };
    const onStreamOpen = () => {
      if (!disconnected) return;
      disconnected = false;
      // Reconcile the snapshot after a reconnect even though the stream replays its durable log;
      // the log can cover a short gap while a full read catches anything the harness did not emit.
      void refreshLists();
      setRefreshTick((tick) => tick + 1);
    };
    source.addEventListener("error", onStreamError);
    source.addEventListener("open", onStreamOpen);
    const onSync = (event: Event) => {
      rememberCursor(event);
    };
    const onReset = (event: Event) => {
      // A reset means the log no longer covers the old cursor; take the server's new tail even when
      // it is lower than the cursor we were holding, otherwise reloads would keep sending a dead one.
      try {
        const payload = JSON.parse(String((event as MessageEvent).data ?? "")) as { seq?: number };
        const seq = Number(payload?.seq);
        if (Number.isFinite(seq) && seq >= 0) {
          streamCursor.current = seq;
          writeStreamCursor(userId, seq);
        }
      } catch {
        /* leave the cursor to be replaced by the next event */
      }
      void refreshLists();
      setRefreshTick((tick) => tick + 1);
    };
    source.addEventListener("aviary/sync", onSync);
    source.addEventListener("aviary/reset", onReset);
    const onSay = (event: Event) => {
      try {
        rememberCursor(event);
        const payload = JSON.parse((event as MessageEvent).data) as { sessionId?: string; item?: SessionItem; agent?: string };
        const item = payload.item;
        const selected = liveSelection.current;
        if (!item || !selected.sessionScope || payload.sessionId !== selected.sessionId) return;
        if (agentOf(payload) !== selected.agentId) return;
        setDetails((prev) => {
          const current = prev[selected.sessionScope!];
          if (!current || current.items.some((existing) => existing.id === item.id)) return prev;
          return { ...prev, [selected.sessionScope!]: { ...current, items: mergeTranscript(current.items, [item]) } };
        });
      } catch {
        /* a malformed event is dropped; the transcript read remains the authority */
      }
    };
    source.addEventListener("aviary/say", onSay);
    // Closing is an agent action on any session of the fleet, not only the one on screen: update the
    // tree in place so the rail drops it without waiting for a reload.
    const onClosed = (event: Event) => {
      try {
        rememberCursor(event);
        const payload = JSON.parse((event as MessageEvent).data) as { sessionId?: string; closed?: boolean; agent?: string };
        const { sessionId: id, closed } = payload;
        const agent = agentOf(payload);
        if (!id || typeof closed !== "boolean" || !agent) return;
        applySessionEvent(id, agent, (session) => ({ ...session, closed }));
      } catch {
        /* a malformed event is dropped */
      }
    };
    source.addEventListener("aviary/closed", onClosed);
    // A task progress update is per task id; it replaces that task in the session's list and leaves
    // its siblings alone. Removed tasks leave immediately.
    const onProgress = (event: Event) => {
      try {
        rememberCursor(event);
        const payload = JSON.parse((event as MessageEvent).data) as {
          sessionId?: string;
          task?: TaskProgress;
          taskId?: string;
          removed?: boolean;
          agent?: string;
        };
        if (!payload.sessionId) return;
        const agent = agentOf(payload);
        if (!agent) return;
        const { sessionId: id, task, taskId, removed } = payload;
        if (removed === true && typeof taskId === "string") {
          applySessionEvent(id, agent, (session) => ({ ...session, progress: (session.progress ?? []).filter((item) => item.id !== taskId) }));
        } else if (typeof task?.id === "string") {
          applySessionEvent(id, agent, (session) => {
            const list = session.progress ?? [];
            const progress = list.some((item) => item.id === task.id)
              ? list.map((item) => item.id === task.id ? task : item)
              : [...list, task];
            return { ...session, progress };
          });
        }
      } catch {
        /* a malformed event is dropped */
      }
    };
    source.addEventListener("aviary/progress", onProgress);
    // Canonical deltas projected by the plugin: a new/updated item is applied in place and a row
    // update moves status/title/progress in every runtime list that holds the session.
    const onItem = (event: Event) => {
      try {
        rememberCursor(event);
        const payload = JSON.parse((event as MessageEvent).data) as {
          sessionId?: string;
          items?: SessionItem[];
          title?: string;
          agent?: string;
        };
        const selected = liveSelection.current;
        const agent = agentOf(payload);
        if (!selected.sessionScope || !payload.sessionId || payload.sessionId !== selected.sessionId) return;
        if (agent !== selected.agentId) return;
        if (!payload.items?.length && !payload.title) return;
        appliedTranscript.current[selected.sessionScope] = ++transcriptSequence.current;
        setDetails((prev) => {
          const current = prev[selected.sessionScope!];
          if (!current) return prev;
          const items = payload.items?.length ? mergeTranscript(current.items, payload.items) : current.items;
          const next = { ...current };
          delete next.lastError;
          if (payload.title) next.title = payload.title;
          if (payload.items?.length) next.items = items;
          return { ...prev, [selected.sessionScope!]: next };
        });
      } catch {
        /* a malformed delta is dropped; the next transcript read remains the authority */
      }
    };
    source.addEventListener("aviary/item", onItem);
    const onRow = (event: Event) => {
      try {
        rememberCursor(event);
        const payload = JSON.parse((event as MessageEvent).data) as {
          sessionId?: string;
          session?: Session;
          agent?: string;
        };
        const agent = agentOf(payload);
        const row = payload.session;
        if (!agent || !payload.sessionId || !row || typeof row !== "object") return;
        const { items: _items, artifacts: _artifacts, approvals: _approvals, ...meta } = row;
        const merge = (current: Session): Session => {
          const next = { ...current };
          delete next.lastError;
          delete next.closed;
          Object.assign(next, meta);
          if (row.lastError) next.lastError = row.lastError;
          if (row.closed) next.closed = true;
          return next;
        };
        const pairs = (agentsRef.current.find((candidate) => candidate.id === agent)?.runtimes ?? []).map(
          (target) => ({ rk: key(agent, target.id), scope: readKey(agent, target.id, payload.sessionId!) }),
        );
        for (const pair of pairs) appliedList.current[pair.rk] = ++listSequence.current;
        setByRuntime((prev) => {
          let touched = false;
          const next = { ...prev };
          for (const pair of pairs) {
            const rows = next[pair.rk];
            if (!rows?.some((candidate) => candidate.id === payload.sessionId)) continue;
            next[pair.rk] = rows.map((candidate) => (candidate.id === payload.sessionId ? merge(candidate) : candidate));
            touched = true;
          }
          return touched ? next : prev;
        });
        setDetails((prev) => {
          let touched = false;
          const next = { ...prev };
          for (const pair of pairs) {
            if (!next[pair.scope]) continue;
            next[pair.scope] = merge(next[pair.scope]);
            touched = true;
          }
          return touched ? next : prev;
        });
      } catch {
        /* a malformed row delta is dropped; the next list read remains the authority */
      }
    };
    source.addEventListener("aviary/row", onRow);
    // Host events arrive at message/tool granularity, not tokens. Any session of any agent moved: refresh
    // that agent's list (150 ms debounce), and the open transcript when it is the one on screen.
    const onHost = (event: Event) => {
      try {
        rememberCursor(event);
        const payload = JSON.parse((event as MessageEvent).data) as { sessionId?: string; agent?: string };
        if (!payload.sessionId) return;
        const agent = agentOf(payload);
        if (!agent) return;
        queueListRefresh(agent);
        const selected = liveSelection.current;
        if (agent === selected.agentId && payload.sessionId === selected.sessionId) queueSessionRefresh();
      } catch {
        /* a malformed event is dropped */
      }
    };
    const hostTypes = [
      "user/message",
      "assistant/message",
      "tool/start",
      "tool/result",
      "turn/start",
      "turn/end",
      "session/title",
      "approval/request",
    ];
    for (const type of hostTypes) source.addEventListener(type, onHost);
    return () => {
      source.removeEventListener("error", onStreamError);
      source.removeEventListener("open", onStreamOpen);
      source.removeEventListener("aviary/sync", onSync);
      source.removeEventListener("aviary/reset", onReset);
      source.removeEventListener("aviary/say", onSay);
      source.removeEventListener("aviary/closed", onClosed);
      source.removeEventListener("aviary/progress", onProgress);
      source.removeEventListener("aviary/item", onItem);
      source.removeEventListener("aviary/row", onRow);
      for (const type of hostTypes) source.removeEventListener(type, onHost);
      if (queued) clearTimeout(queued);
      for (const timer of listQueues.values()) clearTimeout(timer);
      listQueues.clear();
      source.close();
    };
  }, [refreshLists]);

  const themeSubject = view === "note" ? noteSession : threadView ? threadSession : session;
  const themeAgent = view === "note" ? undefined : threadView ? agentPage : agent;
  const themeScope = view === "note" ? activeScope : threadView ? undefined : activeScope;
  // Read a scope's stored colour on its first render, not only through the effect below: a session
  // opening with a remembered pick must not paint one frame in the agent's hue before swapping.
  const rememberedHue = (scope: string | undefined) =>
    scope ? (scope in userHues ? userHues[scope] : readChatHue(scope, userId)) : undefined;
  const theme = resolveSessionTheme(themeSubject, themeAgent, rememberedHue(themeScope));
  const pickedHue = rememberedHue(activeScope);
  const pickTheme = useCallback(
    (hue: number | undefined) => {
      if (!activeScope) return;
      writeChatHue(activeScope, hue, userId);
      // colours are remembered per session/note; the ones already visited keep their choice in memory too
      setUserHues((prev) => ({ ...prev, [activeScope]: hue }));
    },
    [activeScope, userId],
  );

  // Closing is the same visibility flag wherever it is asked for: the home tab, the rail's hover
  // actions, the pinned shelf or an agent's card. The bridge/plugin persists it; this window updates
  // its own tree so the rail responds immediately, and the SSE event agrees.
  const toggleSessionClosed = useCallback(
    async (
      targetAgentId: string,
      targetRuntimeId: string,
      targetSessionId: string,
      closed: boolean,
    ): Promise<boolean> => {
      if (!targetAgentId || !targetRuntimeId || !targetSessionId || !connector.setSessionClosed) return false;
      const ok = await connector.setSessionClosed(targetAgentId, targetRuntimeId, targetSessionId, closed);
      if (!ok) return false;
      const runtimeKey = key(targetAgentId, targetRuntimeId);
      const targetScope = readKey(targetAgentId, targetRuntimeId, targetSessionId);
      appliedList.current[runtimeKey] = ++listSequence.current;
      appliedTranscript.current[targetScope] = ++transcriptSequence.current;
      setByRuntime((prev) => {
        const list = prev[runtimeKey];
        if (!list?.some((session) => session.id === targetSessionId)) return prev;
        return {
          ...prev,
          [runtimeKey]: list.map((session) =>
            session.id === targetSessionId ? { ...session, closed } : session,
          ),
        };
      });
      setDetails((prev) =>
        prev[targetScope] ? { ...prev, [targetScope]: { ...prev[targetScope], closed } } : prev,
      );
      return true;
    },
    [connector],
  );
  const setSessionClosed = useCallback(
    (closed: boolean): Promise<boolean> => {
      if (!agentId || !runtimeId || !sessionId) return Promise.resolve(false);
      return toggleSessionClosed(agentId, runtimeId, sessionId, closed);
    },
    [agentId, runtimeId, sessionId, toggleSessionClosed],
  );
  // A note closes the same way a chat does: one visibility flag, persisted by the bridge and
  // reflected in this window's tree at once. It is reversible and never a deletion.
  const toggleNoteClosed = useCallback(
    async (targetNoteId: string, closed: boolean): Promise<boolean> => {
      if (!targetNoteId || !connector.setSelfSessionClosed) return false;
      const ok = await connector.setSelfSessionClosed(targetNoteId, closed);
      if (!ok) return false;
      const targetScope = noteScope(targetNoteId);
      appliedList.current[NOTE_RUNTIME_KEY] = ++listSequence.current;
      appliedTranscript.current[targetScope] = ++transcriptSequence.current;
      setByRuntime((prev) => {
        const list = prev[NOTE_RUNTIME_KEY];
        if (!list?.some((session) => session.id === targetNoteId)) return prev;
        return {
          ...prev,
          [NOTE_RUNTIME_KEY]: list.map((session) =>
            session.id === targetNoteId ? { ...session, closed } : session,
          ),
        };
      });
      setDetails((prev) =>
        prev[targetScope] ? { ...prev, [targetScope]: { ...prev[targetScope], closed } } : prev,
      );
      return true;
    },
    [connector],
  );

  // A session's title is Aviary's own display label over the harness's title: the bridge stores it,
  // and the same update lands on the list row and the open detail so every surface agrees at once.
  const renameSessionTitle = useCallback(
    async (
      targetAgentId: string,
      targetRuntimeId: string,
      targetSessionId: string,
      title: string,
    ): Promise<string> => {
      if (!targetAgentId || !targetRuntimeId || !targetSessionId || !connector.renameSession) {
        throw new Error("renaming is not available in this window");
      }
      const saved = await connector.renameSession(targetAgentId, targetRuntimeId, targetSessionId, title);
      const runtimeKey = key(targetAgentId, targetRuntimeId);
      const targetScope = readKey(targetAgentId, targetRuntimeId, targetSessionId);
      appliedList.current[runtimeKey] = ++listSequence.current;
      appliedTranscript.current[targetScope] = ++transcriptSequence.current;
      setByRuntime((prev) => {
        const list = prev[runtimeKey];
        if (!list?.some((session) => session.id === targetSessionId)) return prev;
        return {
          ...prev,
          [runtimeKey]: list.map((session) =>
            session.id === targetSessionId ? { ...session, title: saved } : session,
          ),
        };
      });
      setDetails((prev) =>
        prev[targetScope] ? { ...prev, [targetScope]: { ...prev[targetScope], title: saved } } : prev,
      );
      return saved;
    },
    [connector],
  );
  const renameActiveSession = useCallback(
    (title: string): Promise<string> => {
      if (!agentId || !runtimeId || !sessionId) return Promise.reject(new Error("no session is open"));
      return renameSessionTitle(agentId, runtimeId, sessionId, title);
    },
    [agentId, runtimeId, sessionId, renameSessionTitle],
  );

  // The phone's push: the detail slides over the tree, the content sheet slides over the detail. The
  // timers match the CSS push; reduced motion closes instantly.
  const motionMs = useMemo(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return 280;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 280;
  }, []);
  const detailOpen = popout || !narrow || screen === "detail";
  const detailMotion = useSlide(detailOpen, motionMs);
  const panelActive = Boolean(
    panelOpen &&
      activeSession &&
      (view === "chat" || view === "note") &&
      (popout || !(narrow && screen !== "detail")),
  );
  const panelMotion = useSlide(panelActive, narrow ? motionMs : 0);
  // `is-leaving` is reserved by the old tree-thread rule (tests reject it in CSS); the pane names
  // its push phases after what the eye sees.
  const slideClass = (phase: "idle" | "entering" | "leaving") =>
    phase === "entering" ? " is-sliding-in" : phase === "leaving" ? " is-sliding-out" : "";

  return (
    <UserProvider user={me.user}>
      <div
        className={`app${popout ? " is-popout" : ""}${railFolded ? " is-rail-collapsed" : ""}${railAnimating ? " is-rail-animating" : ""}${panelOpen && wide && activeSession && (view === "chat" || view === "note") ? " has-panel" : ""}${narrow && screen === "detail" ? " is-detail" : ""}`}
        style={{ "--rail-w": `${appearance.railWidth}px`, "--panel-w": `${effectivePanelWidth}px` } as CSSProperties}
      >
      {!popout && (
        <PaneResizer
          side="rail"
          width={railFolded ? RAIL_COLLAPSED_WIDTH : appearance.railWidth}
          onChange={resizeRail}
          min={railFolded ? RAIL_COLLAPSED_WIDTH : RAIL_MIN}
          max={RAIL_MAX}
          defaultValue={RAIL_DEFAULT}
          label="resize the agent list"
          testId="rail-resizer"
          onDragStart={onRailDragStart}
          onDragEnd={onRailDragEnd}
        />
      )}
      {!popout && (
      <AgentTree
        agents={visibleAgents}
        sessions={rail}
        selectedAgent={view === "note" ? undefined : agentId}
        selectedSession={view === "note" ? undefined : sessionId}
        attention={attention}
        unread={unreadAgents}
        sessionUnread={unread}
        expanded={expanded}
        error={error}
        loading={fleetLoading}
        onToggle={onToggle}
        onSelect={openSession}
        onCreate={connector.createSession ? onCreate : undefined}
        creating={creating}
        now={now}
        inert={narrow && screen === "detail"}
        user={me.user}
        scheme={scheme}
        onToggleScheme={appearance.toggleScheme}
        collapsed={railFolded}
        topStrip={!narrow}
        onExpand={railFolded ? expandRail : undefined}
        onOpenAccount={openSettings}
        onOpenSettings={openSettings}
        onOpenCommand={() => setCommandOpen(true)}
        onOpenAgent={openAgentPage}
        privacyMode={privacyMode}
        onTogglePrivacy={togglePrivacyMode}
        privateAgents={privateAgents}
        sensitiveSessions={sensitiveSessions}
        pinned={pinnedEntries}
        pinnedScopes={pinnedSessions}
        onTogglePin={togglePinnedSession}
        onToggleClosed={connector.setSessionClosed ? toggleSessionClosed : undefined}
        onToggleNotePin={togglePinnedNote}
        onToggleNoteClosed={connector.setSelfSessionClosed ? toggleNoteClosed : undefined}
        notes={visibleNoteSessions}
        notesAvailable={notesAvailable}
        notesOpen={notesOpen}
        selectedNote={view === "note" ? noteId : undefined}
        notesLoading={notesLoading}
        notesError={notesError}
        noteCreating={noteCreating}
        onToggleNotes={toggleNotes}
        onSelectNote={openNote}
        onCreateNote={connector.createSelfSession ? onCreateNote : undefined}
        onOpenUserPage={openUserPage}
      />
      )}
      <main
        className={`right${view === "chat" || view === "note" || threadView ? ` chat-theme${theme.hue !== undefined ? " is-tinted" : ""}` : ""}${slideClass(detailMotion.phase)}`}
        aria-label="session"
        hidden={!popout && narrow && !detailMotion.mounted}
        aria-hidden={!popout && narrow && detailMotion.phase === "leaving" ? true : undefined}
        style={view === "chat" || view === "note" || threadView ? themeStyle(theme, scheme) : undefined}
      >
        {/* Settings has no conversation header of its own; its back bar lives at the top of the
            pushed pane so it slides with it. Chat and the agent page carry their own. */}
        {narrow && screen === "detail" && view === "settings" && (
          <DetailBar label="settings" onBack={closePage} />
        )}
        {view === "settings" ? (
          <Settings
            me={me}
            controlPlaneUrl={me.controlPlaneUrl}
            onOpenAdmin={me.user.role === "admin" ? openAdmin : undefined}
            agents={agents}
            hiddenAgents={hiddenAgents}
            onAgentVisible={setAgentVisible}
            privacyMode={privacyMode}
            onPrivacyMode={setPrivacyMode}
            schemeChoice={appearance.schemeChoice}
            onScheme={appearance.setSchemeChoice}
            typeScale={appearance.typeScale}
            onTypeScale={appearance.setTypeScale}
            accentHue={appearance.accentHue}
            onAccentHue={appearance.setAccentHue}
            onClose={closePage}
          />
        ) : view === "agent" && agentPage ? (
          threadId && threadSession ? (
            <AgentThread
              session={threadSession}
              agent={agentPage}
              agents={agents}
              user={me.user}
              now={now}
              loading={threadLoading}
              error={threadError}
              onRetry={() => setThreadRetry((tick) => tick + 1)}
              onBack={closeThread}
              compact={narrow}
            />
          ) : (
            <AgentPage
              key={agentPage.id}
              agent={agentPage}
              agents={agents}
              sessions={visibleByRuntimeWithProgress}
              unread={unread}
              now={now}
              onOpenSession={(runtimeId, sessionId) => openSession(agentPage.id, runtimeId, sessionId)}
              onBack={closeAgentPage}
              onTagsChange={connector.setAgentTags ? (tags) => onAgentTags(agentPage.id, tags) : undefined}
              privateSessions={sensitiveSessions}
              agentAura={privacyMode === "private" && Boolean(privateAgents[agentPage.id])}
              pinnedScopes={pinnedSessions}
              onTogglePin={(runtimeId, sessionId) => togglePinnedSession(agentPage.id, runtimeId, sessionId)}
              onToggleClosed={
                connector.setSessionClosed
                  ? (runtimeId, sessionId, closed) =>
                      toggleSessionClosed(agentPage.id, runtimeId, sessionId, closed)
                  : undefined
              }
              threads={me.user.role === "admin" ? agentThreads[agentPage.id] : undefined}
              threadsLoading={me.user.role === "admin" && threadsLoading}
              threadsError={me.user.role === "admin" ? threadsError : undefined}
              onRetryThreads={me.user.role === "admin" ? () => setThreadsRetry((tick) => tick + 1) : undefined}
              onOpenThread={me.user.role === "admin" ? openThread : undefined}
            />
          )
        ) : view === "you" ? (
          <UserPage
            user={me.user}
            notes={visibleNotes}
            agents={agents}
            sessions={visibleByRuntimeWithProgress}
            now={now}
            onOpenSession={openSession}
            onBack={closePage}
            onDisplayNameChange={connector.updateMe ? onDisplayNameChange : undefined}
          />
        ) : view === "note" ? (
          noteSession ? (
            // the standard session surface with the owner in the header and no turn state behind it
            <SessionDetail
              key={noteKey}
              session={noteSession}
              user={me.user}
              now={now}
              onDecide={() => undefined}
              onSend={onSend}
              onResendItem={resendOutboxLine}
              onCancelItem={cancelOutboxLine}
              compact={narrow}
              onBack={narrow && !popout && screen === "detail" ? backToTree : undefined}
              content={contentActions}
              autoFocus={freshNote === noteId}
              draftKey={noteKey}
              onOpenWindow={popout ? undefined : openSessionWindow}
              sensitive={noteSensitive}
              sensitiveLabel={noteSensitiveLabel}
              onToggleSensitive={noteKey ? () => setSessionSensitive(noteKey, !noteSensitive) : undefined}
              self
              untitledLabel="Untitled note"
              markdownUser
              audioInput
              filesInput
              placeholder="write a note…"
            />
          ) : (
            <>
              {narrow && screen === "detail" && <DetailBar label="note" onBack={backToTree} />}
              <p
                className="empty note-fallback"
                role={noteErrorText ? "alert" : "status"}
                aria-live={noteErrorText ? undefined : "polite"}
                data-testid={noteErrorText ? "note-error-state" : "note-loading"}
              >
                {noteErrorText ?? "loading note…"}
                {noteErrorText && noteId && (
                  <button type="button" className="transcript-retry" onClick={() => retryTranscript()}>
                    try again
                  </button>
                )}
              </p>
            </>
          )
        ) : session ? (
          // keyed by session: the field, the open commands and the scroll position belong to one session
          <SessionDetail
            key={sessionScope}
            session={session}
            agent={agent}
            agents={agents}
            runtime={runtime}
            /* one header on every screen: the phone compacts agent and session into one row instead
               of stacking a back bar above the conversation's own header */
            compact={narrow}
            onBack={narrow && !popout && screen === "detail" ? backToTree : undefined}
            user={me.user}
            avatarHue={agent ? resolveAvatar(agent).hue : undefined}
            avatarInitials={agent ? resolveAvatar(agent).initials : undefined}
            avatarImage={agent ? resolveAvatar(agent).image : undefined}
            now={now}
            onDecide={onDecide}
            onSend={onSend}
            onResendItem={resendOutboxLine}
            onCancelItem={cancelOutboxLine}
            draftKey={sessionScope}
            onOpenWindow={popout ? undefined : openSessionWindow}
            onAcknowledgeError={
              sessionScope && visibleTurnError
                ? () => acknowledgeFailedTurn(sessionScope, visibleTurnError, session?.updatedAt)
                : undefined
            }
            onStop={runtime?.capabilities.interrupt && session.acceptsTurns ? onStop : undefined}
            stopping={Boolean(sessionScope && stopping[sessionScope])}
            notice={
              runtime && !runtime.reachable ? (
                <UnreachableBanner kind={runtime.kind} host={runtime.host} lastSeenAt={runtime.lastSeenAt} now={now} />
              ) : undefined
            }
            blockedReason={blockedReason}
            content={contentActions}
            /* a session made a moment ago opens with the field ready for its first words */
            autoFocus={Boolean(sessionScope && made.has(sessionScope))}
            steerNote={sessionScope ? steers[sessionScope] : undefined}
            onLoadEarlier={loadEarlier}
            loadingEarlier={paging === sessionScope}
            transcript={{ loading: transcriptLoading, error: transcriptError, onRetry: retryTranscript }}
            historyError={sessionScope ? pagingErrors[sessionScope] : undefined}
            sensitive={selectedSensitive}
            sensitiveLabel={selectedSensitiveLabel}
            onToggleSensitive={
              sessionScope ? () => setSessionSensitive(sessionScope, !selectedSensitive) : undefined
            }
            agentAura={privacyMode === "private" && Boolean(agent && privateAgents[agent.id])}
          />
        ) : fleetLoading ? (
          <p className="empty" role="status" aria-live="polite" data-testid="loading-detail">
            loading sessions…
          </p>
        ) : privacyMode === "public" && sensitiveCount > 0 && !sessionId ? (
          <p className="empty" data-testid="public-mode-empty">
            nothing visible in public mode — {sensitiveCount} sensitive session{sensitiveCount === 1 ? "" : "s"} hidden
          </p>
        ) : (
          <p className="empty">select a session</p>
        )}
      </main>
      {/* The panel is a column on a wide window and a sheet below it; the same component and tabs.
          It exists over a conversation or a note, never over the tree or settings. */}
      {activeSession &&
        (view === "chat" || view === "note") &&
        (popout || !(narrow && screen !== "detail")) &&
        panelMotion.mounted && (
        <ContentPanel
          key={activeScope}
          tabs={contentState.tabs}
          activeId={activeTabId}
          home={
            view === "chat" && agent && session
              ? {
                  agent,
                  session,
                  runtime,
                  now,
                  status: agentState,
                  progress: session.progress,
                  theme,
                  pickedHue,
                  inheritedHue: agent.theme?.hue,
                  onPickTheme: pickTheme,
                  onSetClosed: setSessionClosed,
                  onRename: connector.renameSession ? renameActiveSession : undefined,
                  artifacts: session.artifacts,
                  onOpenArtifact: openArtifact,
                  onOpenAgent: () => openAgentPage(agent.id),
                  agentAura: privacyMode === "private" && Boolean(privateAgents[agent.id]),
                }
              : view === "note" && noteSession && noteId
                ? {
                    self: true,
                    user: me.user,
                    session: noteSession,
                    now,
                    theme,
                    pickedHue,
                    onPickTheme: pickTheme,
                    artifacts: noteSession.artifacts,
                    onOpenArtifact: openArtifact,
                    onOpenAgent: () => openUserPage(),
                    onSetClosed: connector.setSelfSessionClosed
                      ? (closed: boolean) => toggleNoteClosed(noteId, closed)
                      : undefined,
                    onRename: (title: string) => onRenameNote(noteId, title),
                    onTagsChange: (tags: string[]) => onNoteTags(noteId, tags),
                    onDelete: () => onDeleteNote(noteId),
                    untitledLabel: "Untitled note",
                  }
                : undefined
          }
          homeActive={!activeTabId}
          onHome={selectHome}
          title={view === "note" ? noteTitle(noteSession?.title) : displayTitle(session?.title ?? "")}
          docked={wide}
          width={effectivePanelWidth}
          max={panelMax}
          motion={panelMotion.phase}
          onActivate={activateContent}
          onCloseTab={closeContentTab}
          onCloseTabs={closeContentTabs}
          onOpen={openContent}
          onClose={closeContent}
          onResize={resizePanel}
          onArtifactSend={onArtifactSend}
          onDropFiles={activeScope ? openLocalFiles : undefined}
          running={view === "chat" && session?.status === "running"}
        />
      )}
      {!popout && !narrow && (
        <IconButton
          icon="sidebar"
          label={railFolded ? "expand sidebar" : "collapse sidebar"}
          expanded={!railFolded}
          title={railFolded ? "Expand sidebar" : "Collapse sidebar"}
          iconSize={16}
          onClick={toggleRail}
          testId={railFolded ? "rail-expand" : "rail-collapse"}
          className="rail-toggle"
        />
      )}
      {commandOpen && <CommandPalette commands={commands} onClose={() => setCommandOpen(false)} />}
      </div>
    </UserProvider>
  );
}

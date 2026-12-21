// The rail's last observation, kept in this browser so a refresh paints the fleet before the network
// answers. It is a cache of the harness's list projections, never a source: the next read replaces it,
// and a transcript is always read fresh (a list has none). Scoped per user like every other browser
// copy; a browser that refuses storage still works for this visit, and a malformed value is "nothing
// saved", not a crash.

import type { Agent, Runtime, Session } from "../types";
import { readKey, writeKey } from "./localStore";

const FLEET = "fleet";
const VERSION = 1;
/** One agent can own hundreds of sessions; the rail only shows a handful, the agent page a list. */
const MAX_SESSIONS_PER_RUNTIME = 500;
/** Leave room in a browser's storage for preferences, reads and the content panel's descriptors. */
const MAX_BYTES = 3_500_000;

const scopedKey = (userId: string) => `aviary.user.${userId}.${FLEET}`;

export interface StoredFleet {
  version: 1;
  /** when this browser last saw the fleet; not a claim about the harness now */
  at: string;
  agents: Agent[];
  sessions: Record<string, Session[]>;
  /** the signed-in person's own self sessions (notes to self), beside the fleet lists */
  self?: Session[];
  /** the tree groups the human had open, by agent id */
  expanded: string[];
}

/** The storage key for one user's cached fleet. */
export function fleetCacheKey(userId: string): string {
  return scopedKey(userId);
}

function cleanRuntime(value: unknown): Runtime | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const runtime = value as Record<string, unknown>;
  if (typeof runtime.id !== "string" || !runtime.id) return undefined;
  if (typeof runtime.kind !== "string" || typeof runtime.host !== "string") return undefined;
  if (typeof runtime.instance !== "string" || typeof runtime.endpoint !== "string") return undefined;
  if (typeof runtime.reachable !== "boolean") return undefined;
  if (!runtime.capabilities || typeof runtime.capabilities !== "object" || Array.isArray(runtime.capabilities)) {
    return undefined;
  }
  return value as Runtime;
}

function cleanAgent(value: unknown): Agent | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const agent = value as Record<string, unknown>;
  if (typeof agent.id !== "string" || !agent.id) return undefined;
  if (typeof agent.name !== "string") return undefined;
  if (!Array.isArray(agent.runtimes)) return undefined;
  const runtimes = agent.runtimes.map(cleanRuntime).filter((runtime): runtime is Runtime => Boolean(runtime));
  if (!runtimes.length) return undefined;
  return { ...(value as Agent), runtimes };
}

function cleanSession(value: unknown): Session | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const session = value as Record<string, unknown>;
  if (typeof session.id !== "string" || !session.id) return undefined;
  if (typeof session.title !== "string") return undefined;
  if (typeof session.primary !== "boolean" || typeof session.acceptsTurns !== "boolean") return undefined;
  if (typeof session.origin !== "string") return undefined;
  if (typeof session.createdAt !== "string" || typeof session.asOf !== "string") return undefined;
  return {
    ...(value as Session),
    // a list projection has no transcript, and this browser never caches one under this key
    items: [],
    artifacts: Array.isArray(session.artifacts) ? (session.artifacts as Session["artifacts"]) : [],
    approvals: Array.isArray(session.approvals) ? (session.approvals as Session["approvals"]) : [],
  };
}

function cleanList(value: unknown): Session[] {
  if (!Array.isArray(value)) return [];
  return value
    .map(cleanSession)
    .filter((session): session is Session => Boolean(session))
    .slice(0, MAX_SESSIONS_PER_RUNTIME);
}

/** This user's last fleet, as fresh objects; no cache, no user, or a malformed value means none. */
export function readFleetCache(userId?: string): StoredFleet | undefined {
  try {
    if (typeof window === "undefined" || !userId) return undefined;
    const raw = readKey(scopedKey(userId));
    if (!raw) return undefined;
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    if (value.version !== VERSION) return undefined;
    const agents = Array.isArray(value.agents)
      ? value.agents.map(cleanAgent).filter((agent): agent is Agent => Boolean(agent))
      : [];
    if (!agents.length) return undefined;
    const known = new Set(agents.flatMap((agent) => agent.runtimes.map((runtime) => `${agent.id}/${runtime.id}`)));
    const sessions: Record<string, Session[]> = {};
    if (value.sessions && typeof value.sessions === "object" && !Array.isArray(value.sessions)) {
      for (const [key, list] of Object.entries(value.sessions)) {
        if (!known.has(key)) continue;
        sessions[key] = cleanList(list);
      }
    }
    const ids = new Set(agents.map((agent) => agent.id));
    const expanded = Array.isArray(value.expanded)
      ? [...new Set(value.expanded.filter((id): id is string => typeof id === "string" && ids.has(id)))]
      : [];
    const self = Array.isArray(value.self) ? cleanList(value.self) : undefined;
    return {
      version: VERSION,
      at: typeof value.at === "string" ? value.at : "",
      agents,
      sessions,
      ...(self ? { self } : {}),
      expanded,
    };
  } catch {
    return undefined;
  }
}

/**
 * Replace the cached fleet. Only the current roster's lists are kept; list rows are projections and
 * any transcript they accidentally carry is dropped. A quota error is not the UI's to report.
 */
export function writeFleetCache(
  fleet: {
    agents: Agent[];
    sessions: Record<string, Session[]>;
    /** self sessions (notes to self), cached without their items beside the fleet lists */
    self?: Session[];
    expanded: Iterable<string>;
  },
  userId?: string,
): void {
  try {
    if (typeof window === "undefined" || !userId || !fleet.agents.length) return;
    const known = new Set(fleet.agents.flatMap((agent) => agent.runtimes.map((runtime) => `${agent.id}/${runtime.id}`)));
    const sessions: Record<string, Session[]> = {};
    for (const [key, list] of Object.entries(fleet.sessions)) {
      if (!known.has(key) || !Array.isArray(list)) continue;
      sessions[key] = list.slice(0, MAX_SESSIONS_PER_RUNTIME).map((session) => ({ ...session, items: [] }));
    }
    const ids = new Set(fleet.agents.map((agent) => agent.id));
    const self = Array.isArray(fleet.self)
      ? fleet.self.slice(0, MAX_SESSIONS_PER_RUNTIME).map((session) => ({ ...session, items: [] }))
      : undefined;
    const value: StoredFleet = {
      version: VERSION,
      at: new Date().toISOString(),
      agents: fleet.agents,
      sessions,
      ...(self ? { self } : {}),
      expanded: [...new Set(fleet.expanded)].filter((id) => ids.has(id)),
    };
    const serialized = JSON.stringify(value);
    if (serialized.length > MAX_BYTES) return;
    writeKey(scopedKey(userId), serialized);
  } catch {
    /* a browser that refuses to remember is not an error the UI should report */
  }
}

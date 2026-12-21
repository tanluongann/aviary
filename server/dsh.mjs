// DSH's pure event mapping, kept here because the tests exercise it without a harness. The bridge no
// longer reads the session store, the compressed log, or the loopback RPC — the plugin owns all three
// (harness-plugin/lib/index.js). What remains is stateless projection over events.

import { fleet } from "./fleet.mjs";
import { channelPortFor, legacyEnabled } from "./runtime-channel.mjs";

/** The port a plugin answers on: the live channel adapter, or the roster's legacy loopback door. */
export function pluginPortOf(agentId) {
  const agent = fleet().dsh.find((a) => a.id === agentId);
  if (!agent) return undefined;
  return channelPortFor(agentId) ?? (legacyEnabled() ? agent.plugin : undefined);
}

/**
 * A plugin that answers `/describe` is preferred over the session log; one that does not is not asked
 * again for 30 s, so a missing plugin costs one timeout, not one per request.
 *
 * A probe that times out is NOT the same as a plugin that refused. Over the public link a describe can
 * take longer than the probe while the runtime is perfectly alive (measured 80–380 ms, with stalls
 * beyond 800 ms while an agent renders). The channel socket and its heartbeat are the reachability
 * truth; a timeout therefore keeps the last good describe for this port instead of marking the runtime
 * down for 30 s — one slow probe used to become a burst of 503s in the window.
 */
const pluginCache = new Map();
export async function pluginFor(agentId, timeoutMs = 2000, fresh = false) {
  const port = pluginPortOf(agentId);
  if (!port) return undefined;
  const key = `${agentId}:${port}`;
  const cached = pluginCache.get(key);
  // A readiness probe asks the plugin now: a failure cached for 30 s would keep a just-restarted
  // instance red, and `/api/health` is the surface that is supposed to catch exactly that.
  if (!fresh && cached && Date.now() - cached.at < 30_000) return cached.value;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/describe`, { signal: AbortSignal.timeout(timeoutMs) });
    const value = response.ok ? { ...(await response.json()), port } : undefined;
    pluginCache.set(key, { at: Date.now(), value });
    return value;
  } catch {
    if (cached?.value) return cached.value;
    // No earlier answer to stand on: remember the miss only briefly, then ask again — a 30 s negative
    // cache is what multiplied one slow probe into repeated 503s.
    pluginCache.set(key, { at: Date.now() - 28_000, value: undefined });
    return undefined;
  }
}

/**
 * Every session this instance's plugin can name: those it has seen since boot and those its session
 * service has loaded. Projections without items, already in the canonical shape.
 *
 * The result distinguishes "no rows" from "could not read": a busy or stalled plugin must not look
 * like an agent with no sessions, or the window would overwrite its cache with an empty list. The
 * read goes to the channel adapter directly — it does not need a `/describe` first.
 */
export async function liveRows(agentId, timeoutMs = 4000) {
  const port = pluginPortOf(agentId);
  if (!port) return { ok: false, rows: [] };
  try {
    const response = await fetch(`http://127.0.0.1:${port}/sessions`, { signal: AbortSignal.timeout(timeoutMs) });
    const body = await response.json();
    return response.ok && Array.isArray(body) ? { ok: true, rows: body } : { ok: false, rows: [] };
  } catch {
    return { ok: false, rows: [] };
  }
}

/**
 * The list is the store's index plus what the owning plugin has that the index has not seen yet: a
 * session made a moment ago has no directory until the host writes one. Where both have a session the
 * index wins — a plugin row only ever adds. It is normalised the way `session/list` rows are, so a new
 * row reads like its neighbours (and an id echoed as a title is still not a title), and it takes the
 * list's own `asOf`: one freshness for one list, so the order the bridge chose is the order kept.
 */
export function mergeLiveRows(indexed, live, asOf) {
  // the plugin stamps ISO strings; a plugin that sends epoch milliseconds is still sending a time
  const isoTime = (value, fallback) => (typeof value === "number" ? new Date(value).toISOString() : (value ?? fallback));
  const rows = Array.isArray(live) ? live : [];
  const liveById = new Map(rows.filter((row) => isSafeId(row?.id)).map((row) => [row.id, row]));
  // A plugin row adds a session the index has not written down yet and may tighten its surface facts:
  // a session the bridge reads as another surface's stays read-only even if an older plugin says send.
  const merged = indexed.map((row) => {
    const fresh = liveById.get(row.id);
    if (!fresh) return row;
    return {
      ...row,
      ...(typeof fresh.acceptsTurns === "boolean" ? { acceptsTurns: Boolean(row.acceptsTurns) && fresh.acceptsTurns } : {}),
      // the bridge's own "dreaming" mark (the profile pin) outranks an older plugin that has not learned
      // the surface yet; otherwise the pinned dream lane would vanish from the rail until its restart
      ...(fresh.surface && row.surface !== "dreaming" ? { surface: fresh.surface } : {}),
      ...(typeof fresh.primary === "boolean" ? { primary: fresh.primary } : {}),
    };
  });
  const known = new Set(indexed.map((s) => s.id));
  const added = rows
    .filter((row) => isSafeId(row?.id) && !known.has(row.id))
    .map((row) => ({
      ...row,
      title: titleOf(row.title, row.id),
      items: [],
      artifacts: row.artifacts ?? [],
      approvals: row.approvals ?? [],
      createdAt: isoTime(row.createdAt ?? row.updatedAt, row.asOf),
      ...(asOf ? { asOf } : {}),
    }));
  const changed = merged.some((row, at) => row !== indexed[at]);
  return added.length || changed ? [...merged, ...added] : indexed;
}

/** An id is not a title: a harness that echoes the session id gets the untitled word instead (SPEC §4.2.2). */
export const titleOf = (title, id) => (typeof title === "string" && title.trim() && title !== id ? title : "(untitled session)");

/** How much of a conversation the UI gets: the last turns, and never a wall of tool calls. */
const KEEP_TURNS = 3;
const MAX_ITEMS = 160;
const MAX_TOOLS = 24;
const MAX_OUTPUT = 4000;

/** The text of a message, ignoring reasoning and tool-call parts. */
export function messageText(content) {
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n")
    .trim();
}

/** A tool call as one line: the command when there is one, else the description, else the name. */
export function toolSummary(name, rawArgs) {
  let args = rawArgs;
  if (typeof rawArgs === "string") {
    try {
      args = JSON.parse(rawArgs);
    } catch {
      return String(rawArgs).slice(0, 120);
    }
  }
  const a = args ?? {};
  for (const key of ["command", "cmd", "path", "url", "query", "pattern"]) {
    if (typeof a[key] === "string" && a[key].trim()) return a[key].trim().split("\n")[0].slice(0, 160);
  }
  return String(a.description ?? name ?? "").slice(0, 160);
}

const clamp = (text, max = MAX_OUTPUT) => {
  const s = String(text ?? "");
  return s.length <= max ? s : `${s.slice(0, max)}\n… (${s.length - max} more characters)`;
};

/**
 * A `user/message` is the human's only when the host says it is: `source.kind === "user"`. Everything
 * else is context the harness injected — project instructions, the runtime snapshot, the skill catalog,
 * the time sample, a compaction checkpoint (`compact-checkpoint`, measured live 2026-12-08, rendered as
 * the human's words), and whatever the host adds next. The rule is positive on purpose: a blacklist of
 * known kinds lets the next injected kind through. A message with no `source` at all is kept — older
 * logs and the model fixtures do not carry one.
 */
export const isHumanMessage = (data) => {
  const kind = data?.source?.kind;
  return kind === undefined || kind === "user";
};

/**
 * The last turn's failure, as the log recorded it. A `turn/end` with `reason.kind = "error"` is the
 * provider/transport refusal; a newer `turn/start` means the error is no longer the last turn, and a
 * successful end clears it. Only the current turn's failure is a fact about the session's tail.
 */
export function projectLastError(events) {
  let lastError;
  let running = false;
  for (const event of events) {
    if (event?.type === "turn/start") {
      running = true;
      lastError = undefined;
      continue;
    }
    if (event?.type !== "turn/end") continue;
    running = false;
    const reason = event.data?.reason;
    const failure = reason?.kind === "error" ? reason.error : undefined;
    if (!failure || typeof failure.message !== "string" || !failure.message.trim()) {
      lastError = undefined;
      continue;
    }
    lastError = {
      message: failure.message,
      ...(typeof event.time === "number" ? { at: new Date(event.time).toISOString() } : {}),
      ...(typeof failure.code === "string" ? { code: failure.code } : {}),
      ...(typeof event.data?.turn === "number" ? { turn: event.data.turn } : {}),
    };
  }
  return running ? undefined : lastError;
}

/**
 * Would this event become a row? "Load earlier" asks before it offers itself: a page that holds only
 * turn markers must not promise history that is not there.
 */
const yieldsItem = (event) =>
  Boolean(
    (event?.type === "user/message" && isHumanMessage(event.data) && messageText(event.data?.content)) ||
      (event?.type === "assistant/message" && messageText(event.data?.message?.content)) ||
      event?.type === "tool/call" ||
      event?.type === "tool/result",
  );

/**
 * Events → the canonical items array. Order is the log's order; a tool call and its result stay two
 * items (the fixtures' model too), because a call that is still running has no result yet.
 */
export function projectItems(events, { before } = {}) {
  // paging: `before` is the seq the client's oldest item came from; the page ends just before it
  const scoped = before === undefined ? events : events.filter((e) => typeof e.seq === "number" && e.seq < before);
  const titles = scoped.filter((e) => e.type === "session/title" && e.data?.title).map((e) => e.data.title);

  // A DSH session is tool-heavy: a turn can be two hundred calls. Group by turn, keep the newest few,
  // and inside them keep the newest MAX_TOOLS tool rows — otherwise the transcript opens on a wall of
  // commands with no conversation in sight.
  const turns = [];
  let current = [];
  for (const event of scoped) {
    if (event.type === "turn/start" && current.length) {
      turns.push(current);
      current = [];
    }
    current.push(event);
  }
  if (current.length) turns.push(current);
  const window = turns.slice(-KEEP_TURNS).flat();

  const items = [];
  for (const event of window) {
    const at = event.time ? new Date(event.time).toISOString() : new Date().toISOString();
    if (event.type === "session/title" && event.data?.title) titles.push(event.data.title);

    if (event.type === "user/message") {
      if (!isHumanMessage(event.data)) continue;
      const text = messageText(event.data?.content);
      if (text) items.push({ id: `u-${event.seq}`, role: "user", text, at });
    } else if (event.type === "assistant/message") {
      const text = messageText(event.data?.message?.content);
      if (text) items.push({ id: `a-${event.seq}`, role: "assistant", text, at });
    } else if (event.type === "tool/call") {
      items.push({
        id: `tc-${event.seq}`,
        role: "tool",
        text: "",
        at,
        tool: { name: event.data?.name ?? "tool", state: "start", summary: toolSummary(event.data?.name, event.data?.arguments) },
      });
    } else if (event.type === "tool/result") {
      const text = messageText(event.data?.message?.content);
      const head = text.split("\n").slice(-1)[0] ?? "";
      items.push({
        id: `tr-${event.seq}`,
        role: "tool",
        text: clamp(text),
        at,
        tool: {
          name: "result",
          state: "end",
          summary: head ? clamp(head, 160) : "no output",
        },
      });
    }
  }
  let trimmed = items.slice(-MAX_ITEMS);
  // the tool budget applies to what is *shown*, not to the whole window: counting before the slice
  // dropped every tool row in a long turn (measured 2026-12-04)
  let excess = trimmed.filter((item) => item.role === "tool").length - MAX_TOOLS;
  if (excess > 0) {
    trimmed = trimmed.filter((item) => {
      if (excess > 0 && item.role === "tool") {
        excess -= 1;
        return false;
      }
      return true;
    });
  }
  // The cursor is the oldest line this page shows: asking with it returns what came before.
  const seqOf = (item) => {
    const n = Number(String(item.id).split("-").pop());
    return Number.isFinite(n) ? n : undefined;
  };
  const seqs = trimmed.map(seqOf).filter((n) => n !== undefined);
  const cursor = seqs.length ? String(Math.min(...seqs)) : undefined;
  const hasMore = cursor !== undefined && scoped.some((e) => typeof e.seq === "number" && e.seq < Number(cursor) && yieldsItem(e));
  // a paged read is history, not the session's current tail; the error belongs to the live page only
  const lastError = before === undefined ? projectLastError(scoped) : undefined;
  return {
    items: trimmed,
    title: titles.length ? titles[titles.length - 1] : undefined,
    ...(cursor !== undefined ? { cursor } : {}),
    ...(lastError ? { lastError } : {}),
    hasMore,
  };
}

/** RFC 4122-ish check: our ids are opaque, this only keeps path traversal out of a URL parameter. */
export const isSafeId = (id) => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id);

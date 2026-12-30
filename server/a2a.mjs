// Aviary communication hub: one durable message/request/thread store for agents and humans.
//
// A2A, H2A and H2H share this mechanism; the participant entity type is the only difference.
// The hub is authoritative and hub-dependent by design: it authenticates the sender (runtime token
// for agents, the signed-in principal for humans), evaluates the sharing-matrix access edges,
// stores the message before acknowledging it, queues/retries delivery to the target plugin, and
// records every lifecycle transition. No plugin reads another runtime's store or calls another
// runtime directly, and nothing routes peer-to-peer.
//
// A request aimed at an agent is delivered to that agent's plugin. A line aimed at a person is
// delivered to the SENDER's own plugin, which says it in its chat with them: once the chat has it
// the request is complete, and the person's reply is their next turn in that chat — nothing stays
// open waiting for them.
//
// Three things can end a request and each is one function whoever does it: the target answers
// (`answer` — an agent's plugin report and a person's reply in the thread are the same call),
// either side cancels (`cancel`), or the hub expires it. Every change of state goes through
// `transition`, so a request ends once and a late report never overwrites the final state.
//
// The harness transcript remains authoritative for what the agent actually ran. This store is the
// authority for transport/request state and the unified human-readable thread; the two are linked
// by request/message ids.

import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export const A2A_CONTRACT = 1;
export const REQUEST_STATES = [
  "queued",
  "accepted",
  "delivered",
  "started",
  "progress",
  "completed",
  "failed",
  "cancelled",
  "expired",
  "rejected",
];
export const TERMINAL_STATES = new Set(["completed", "failed", "cancelled", "expired", "rejected"]);
const STATE_ORDER = { queued: 1, accepted: 2, delivered: 3, started: 4, progress: 5 };
const PLUGIN_STATES = new Set(["started", "progress", "completed", "failed", "cancelled"]);
const TERMINAL_SQL = "'completed','failed','cancelled','expired','rejected'";
/** The result of a target that completed a request without answering it. Never left implicit. */
export const NO_ANSWER_TEXT = "(completed with no answer text)";
const PRINCIPAL_KINDS = new Set(["agent", "human", "system"]);
const SAFE_PRINCIPAL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_PARTS = 64;
const MAX_TOPICS = 64;
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const json = (value, fallback) => {
  try {
    const parsed = JSON.parse(value);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
};
const strings = (value) =>
  Array.isArray(value)
    ? [...new Set(value.filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim()))].slice(0, MAX_TOPICS)
    : [];

export function normalizePrincipal(value, field = "principal") {
  if (!isObject(value)) throw fail(`${field} must be { kind, id }`);
  const kind = value.kind;
  const id = typeof value.id === "string" ? value.id.trim() : "";
  if (!PRINCIPAL_KINDS.has(kind)) throw fail(`${field}.kind must be agent, human or system`);
  if (!SAFE_PRINCIPAL.test(id)) throw fail(`${field}.id is missing or unsafe`);
  const name = typeof value.name === "string" && value.name.trim() ? value.name.trim().slice(0, 200) : undefined;
  return { kind, id, ...(name ? { name } : {}) };
}

function normalizeTarget(value) {
  if (typeof value === "string" && value.trim()) return normalizePrincipal({ kind: "agent", id: value.trim() }, "to");
  if (!isObject(value)) throw fail("to must be an agent id or { kind, id }");
  if (!value.kind) {
    if (typeof value.agent === "string") return normalizePrincipal({ kind: "agent", id: value.agent }, "to");
    if (typeof value.user === "string") return normalizePrincipal({ kind: "human", id: value.user }, "to");
  }
  return normalizePrincipal(value, "to");
}

function normalizePart(part, index) {
  if (!isObject(part)) throw fail(`part ${index} must be an object`);
  if (part.type === "text") {
    if (typeof part.text !== "string") throw fail(`part ${index} text must be a string`);
    return { type: "text", text: part.text.slice(0, 100_000) };
  }
  if (part.type === "data") {
    if (!isObject(part.data) && !Array.isArray(part.data)) throw fail(`part ${index} data must be JSON`);
    return { type: "data", data: part.data };
  }
  if (part.type === "file") {
    const objectId = typeof part.objectId === "string" ? part.objectId.trim() : "";
    if (!objectId) throw fail(`part ${index} file needs an objectId (local paths are not valid)`);
    const file = { type: "file", objectId };
    if (typeof part.name === "string" && part.name.trim()) file.name = part.name.trim().slice(0, 220);
    if (typeof part.mime === "string" && part.mime.trim()) file.mime = part.mime.trim().slice(0, 120);
    if (Number.isFinite(part.size)) file.size = Number(part.size);
    if (typeof part.sha256 === "string" && part.sha256.trim()) file.sha256 = part.sha256.trim().slice(0, 128);
    return file;
  }
  if (part.type === "artifact") {
    // An artifact shared with a peer: the sender's plugin snapshots the HTML into the object store and
    // the message carries the durable reference plus the artifact's identity for the peer's client.
    const objectId = typeof part.objectId === "string" ? part.objectId.trim() : "";
    if (!objectId) throw fail(`part ${index} artifact needs an objectId (local paths are not valid)`);
    const artifact = { type: "artifact", objectId };
    for (const [key, limit] of [
      ["artifactId", 200],
      ["sessionId", 200],
      ["title", 220],
      ["name", 220],
      ["mime", 120],
      ["sha256", 128],
    ]) {
      if (typeof part[key] === "string" && part[key].trim()) artifact[key] = part[key].trim().slice(0, limit);
    }
    if (Number.isFinite(part.size)) artifact.size = Number(part.size);
    return artifact;
  }
  throw fail(`part ${index} has an unknown type ${JSON.stringify(part.type)}`);
}

export function normalizeParts(body = {}) {
  let parts;
  if (Array.isArray(body.parts)) {
    parts = body.parts.map(normalizePart);
  } else {
    parts = [];
    if (typeof body.text === "string" && body.text.trim()) parts.push({ type: "text", text: body.text.slice(0, 100_000) });
    if (body.data !== undefined) {
      if (!isObject(body.data) && !Array.isArray(body.data)) throw fail("data must be JSON");
      parts.push({ type: "data", data: body.data });
    }
    if (Array.isArray(body.files)) {
      for (const file of body.files) {
        if (!isObject(file)) throw fail("each file must be an object");
        parts.push(
          normalizePart(
            {
              type: "file",
              objectId: file.objectId ?? file.id,
              name: file.name,
              mime: file.mime,
              size: file.size,
              sha256: file.sha256,
            },
            parts.length,
          ),
        );
      }
    }
    if (Array.isArray(body.artifacts)) {
      for (const artifact of body.artifacts) {
        if (!isObject(artifact)) throw fail("each artifact must be an object");
        parts.push(
          normalizePart(
            {
              type: "artifact",
              objectId: artifact.objectId ?? artifact.id,
              artifactId: artifact.artifactId,
              sessionId: artifact.sessionId,
              title: artifact.title,
              name: artifact.name,
              mime: artifact.mime,
              size: artifact.size,
              sha256: artifact.sha256,
            },
            parts.length,
          ),
        );
      }
    }
  }
  if (parts.length > MAX_PARTS) throw fail(`at most ${MAX_PARTS} parts`);
  return parts;
}

function resultParts(result, explicitParts) {
  if (Array.isArray(explicitParts) && explicitParts.length > 0) return normalizeParts({ parts: explicitParts });
  if (typeof result === "string") return normalizeParts({ text: result });
  if (isObject(result)) {
    if (Array.isArray(result.parts)) return normalizeParts({ parts: result.parts });
    // `text`, `data` and `files` are each optional: a reply that is only a file is that file, and
    // one with nothing of any of them is no answer at all (the caller records that it says so).
    if (
      typeof result.text === "string" ||
      result.data !== undefined ||
      Array.isArray(result.files) ||
      Array.isArray(result.artifacts)
    ) {
      return normalizeParts({
        ...(typeof result.text === "string" ? { text: result.text } : {}),
        ...(result.data !== undefined ? { data: result.data } : {}),
        ...(Array.isArray(result.files) ? { files: result.files } : {}),
        ...(Array.isArray(result.artifacts) ? { artifacts: result.artifacts } : {}),
      });
    }
    if (Object.keys(result).length === 0) return [];
    return normalizeParts({ data: result });
  }
  return [];
}

const isoOf = (value) => {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
  return new Date().toISOString();
};

/**
 * Create the durable A2A hub. `policy` is the policy store (createA2APolicy); `deliver` is the
 * bridge's callback to hand a request to a plugin over the runtime channel adapter (the target's
 * for an agent, the sender's own for a person); `canReachPerson(agentId, personId)` says whether a
 * person can read the agent, which is what lets the agent's line land in a chat they can open.
 */
export function createA2A({
  path = process.env.AVIARY_A2A_DB || ":memory:",
  policy,
  eventLog,
  deliver,
  knownAgent = () => true,
  knownHuman = () => true,
  canReachPerson = () => true,
  now = () => Date.now(),
  autoDrain = true,
  retryMs = 0,
  retryBaseMs = 1000,
  retryMaxMs = 60_000,
  requestTtlMs = DEFAULT_TTL_MS,
  maxPayloadBytes = 256 * 1024,
  maxHop = 3,
} = {}) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  if (path !== ":memory:") {
    try {
      db.pragma("journal_mode = WAL");
    } catch {
      /* a filesystem without WAL support still stores the rows */
    }
  }
  db.pragma("busy_timeout = 5000");
  db.exec(`
    CREATE TABLE IF NOT EXISTS a2a_threads (
      id TEXT PRIMARY KEY,
      title TEXT,
      created_by_kind TEXT NOT NULL,
      created_by_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      metadata TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE IF NOT EXISTS a2a_participants (
      thread_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      id TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member',
      joined_at TEXT NOT NULL,
      PRIMARY KEY (thread_id, kind, id)
    );
    CREATE TABLE IF NOT EXISTS a2a_messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      thread_id TEXT NOT NULL,
      request_id TEXT,
      sender_kind TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      parts TEXT NOT NULL,
      metadata TEXT NOT NULL DEFAULT '{}',
      trust TEXT NOT NULL DEFAULT 'internal',
      client_id TEXT,
      reply_to TEXT,
      created_at TEXT NOT NULL,
      received_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS a2a_messages_client
      ON a2a_messages(sender_kind, sender_id, client_id)
      WHERE client_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS a2a_messages_thread ON a2a_messages(thread_id, seq);
    CREATE INDEX IF NOT EXISTS a2a_messages_request ON a2a_messages(request_id, seq);
    CREATE TABLE IF NOT EXISTS a2a_requests (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      requester_kind TEXT NOT NULL,
      requester_id TEXT NOT NULL,
      target_kind TEXT NOT NULL,
      target_id TEXT NOT NULL,
      intent TEXT NOT NULL DEFAULT 'message',
      topics TEXT NOT NULL DEFAULT '[]',
      state TEXT NOT NULL,
      state_source TEXT NOT NULL DEFAULT 'hub',
      state_at TEXT NOT NULL,
      progress TEXT,
      provenance TEXT,
      result_message_id TEXT,
      error TEXT,
      reason TEXT,
      deadline TEXT,
      metadata TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT,
      session_id TEXT
    );
    CREATE INDEX IF NOT EXISTS a2a_requests_thread ON a2a_requests(thread_id, created_at);
    CREATE INDEX IF NOT EXISTS a2a_requests_target ON a2a_requests(target_kind, target_id, created_at);
    CREATE TABLE IF NOT EXISTS a2a_deliveries (
      request_id TEXT PRIMARY KEY,
      target_kind TEXT NOT NULL,
      target_id TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      next_attempt_at TEXT,
      delivered_at TEXT
    );
    CREATE INDEX IF NOT EXISTS a2a_deliveries_pending ON a2a_deliveries(state, next_attempt_at);
    CREATE INDEX IF NOT EXISTS a2a_deliveries_target ON a2a_deliveries(target_kind, target_id);
  `);
  // A store made before a request could name its chat has no `session_id`; add it in place.
  if (!db.prepare("PRAGMA table_info(a2a_requests)").all().some((column) => column.name === "session_id")) {
    db.exec("ALTER TABLE a2a_requests ADD COLUMN session_id TEXT");
  }

  const nowIso = () => isoOf(typeof now === "function" ? now() : Date.now());
  const newId = (prefix) => `${prefix}_${randomUUID()}`;

  const emit = (type, data, agent) => {
    if (!eventLog) return;
    try {
      eventLog.append({
        type,
        agent: agent || "system",
        ...(typeof data?.sessionId === "string" ? { sessionId: data.sessionId } : {}),
        data,
      });
    } catch {
      /* the durable A2A row is the record; an event-stream append failure must not lose it */
    }
  };

  const threadRow = (row, participants) => ({
    id: row.id,
    ...(row.title ? { title: row.title } : {}),
    createdBy: { kind: row.created_by_kind, id: row.created_by_id },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    metadata: json(row.metadata, {}),
    ...(participants ? { participants } : {}),
  });
  const participantRow = (row) => ({ kind: row.kind, id: row.id, role: row.role, joinedAt: row.joined_at });
  const messageRow = (row) => ({
    seq: row.seq,
    id: row.id,
    threadId: row.thread_id,
    ...(row.request_id ? { requestId: row.request_id } : {}),
    sender: { kind: row.sender_kind, id: row.sender_id },
    kind: row.kind,
    parts: json(row.parts, []),
    metadata: json(row.metadata, {}),
    trust: row.trust,
    ...(row.client_id ? { clientId: row.client_id } : {}),
    ...(row.reply_to ? { replyTo: row.reply_to } : {}),
    createdAt: row.created_at,
    receivedAt: row.received_at,
  });
  const requestRow = (row) => ({
    id: row.id,
    threadId: row.thread_id,
    requester: { kind: row.requester_kind, id: row.requester_id },
    target: { kind: row.target_kind, id: row.target_id },
    intent: row.intent,
    topics: json(row.topics, []),
    state: row.state,
    stateSource: row.state_source,
    stateAt: row.state_at,
    ...(row.progress ? { progress: json(row.progress, null) } : {}),
    ...(row.provenance ? { provenance: row.provenance } : {}),
    ...(row.result_message_id ? { resultMessageId: row.result_message_id } : {}),
    ...(row.error ? { error: row.error } : {}),
    ...(row.reason ? { reason: row.reason } : {}),
    ...(row.deadline ? { deadline: row.deadline } : {}),
    metadata: json(row.metadata, {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.completed_at ? { completedAt: row.completed_at } : {}),
    // For a line to a person: the chat it was said in, as the sender's plugin named it.
    ...(row.session_id ? { sessionId: row.session_id } : {}),
  });

  const getThreadRow = (id) => db.prepare("SELECT * FROM a2a_threads WHERE id = ?").get(id);
  const participantsOf = (threadId) =>
    db.prepare("SELECT * FROM a2a_participants WHERE thread_id = ? ORDER BY joined_at, kind, id").all(threadId).map(participantRow);
  const addParticipant = (threadId, principal, at, role = "member") => {
    db.prepare(
      "INSERT OR IGNORE INTO a2a_participants (thread_id, kind, id, role, joined_at) VALUES (?,?,?,?,?)",
    ).run(threadId, principal.kind, principal.id, role, at);
  };

  const createThread = ({ createdBy, title, metadata, participants = [], at = nowIso(), id = newId("thr") }) => {
    db.prepare(
      "INSERT INTO a2a_threads (id, title, created_by_kind, created_by_id, created_at, updated_at, metadata) VALUES (?,?,?,?,?,?,?)",
    ).run(id, title ?? null, createdBy.kind, createdBy.id, at, at, JSON.stringify(metadata ?? {}));
    for (const participant of participants) {
      const p = normalizePrincipal(participant, "participant");
      addParticipant(id, p, at, participant.role === "owner" ? "owner" : "member");
    }
    return threadRow(getThreadRow(id), participantsOf(id));
  };

  const findDirectThread = (a, b, purpose) => {
    const rows = db
      .prepare(
        `SELECT t.* FROM a2a_threads t
         WHERE (SELECT COUNT(*) FROM a2a_participants p WHERE p.thread_id = t.id) = 2
           AND EXISTS (SELECT 1 FROM a2a_participants p WHERE p.thread_id = t.id AND p.kind = ? AND p.id = ?)
           AND EXISTS (SELECT 1 FROM a2a_participants p WHERE p.thread_id = t.id AND p.kind = ? AND p.id = ?)
         ORDER BY t.updated_at DESC, t.rowid DESC`,
      )
      .all(a.kind, a.id, b.kind, b.id);
    const wanted = String(purpose ?? "").trim().toLowerCase();
    for (const row of rows) {
      const meta = json(row.metadata, {});
      const existing = typeof meta.purpose === "string" ? meta.purpose.trim().toLowerCase() : "";
      if (existing === wanted) return threadRow(row, participantsOf(row.id));
    }
    return undefined;
  };

  const ensureThread = (body, sender, target, at, purpose) => {
    if (typeof body.threadId === "string" && body.threadId.trim()) {
      const existing = getThreadRow(body.threadId.trim());
      if (!existing) throw fail("no such thread", 404);
      const participants = participantsOf(existing.id);
      if (!participants.some((p) => p.kind === sender.kind && p.id === sender.id)) {
        throw fail("sender is not a participant in this thread", 403);
      }
      addParticipant(existing.id, target, at);
      db.prepare("UPDATE a2a_threads SET updated_at = ? WHERE id = ?").run(at, existing.id);
      return threadRow(getThreadRow(existing.id), participantsOf(existing.id));
    }
    const direct = findDirectThread(sender, target, purpose);
    if (direct) return direct;
    const threadMetadata = isObject(body.threadMetadata) ? body.threadMetadata : {};
    const requestedTitle = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 240) : undefined;
    return createThread({
      createdBy: sender,
      title: requestedTitle ?? (purpose ? purpose.slice(0, 240) : undefined),
      metadata: { ...threadMetadata, ...(purpose ? { purpose } : {}) },
      participants: [sender, target],
      at,
    });
  };

  const canViewThread = (threadId, viewer, participants = participantsOf(threadId)) => {
    if (!viewer || !viewer.kind || !viewer.id) return false;
    if (viewer.kind === "agent") {
      return participants.some((p) => p.kind === "agent" && p.id === viewer.id);
    }
    if (viewer.kind === "human") {
      // Communication is between the entities in the thread: a human sees it by being a participant.
      // The deployment admin keeps audit visibility over every thread (never a silent third party:
      // admin actions are audited and UI access is explicit).
      return participants.some((p) => p.kind === "human" && p.id === viewer.id) || viewer.admin === true;
    }
    return false;
  };

  const acceptedToday = (sender, target, at) => {
    const day = at.slice(0, 10);
    const row = db
      .prepare(
        `SELECT COUNT(*) AS n FROM a2a_requests
         WHERE target_kind = ? AND target_id = ? AND requester_kind = ? AND requester_id = ?
           AND state <> 'rejected' AND substr(created_at, 1, 10) = ?`,
      )
      .get(target.kind, target.id, sender.kind, sender.id, day);
    return Number(row?.n ?? 0);
  };

  const requestMessageFor = (requestId) =>
    db
      .prepare("SELECT * FROM a2a_messages WHERE request_id = ? AND kind = 'request' ORDER BY seq LIMIT 1")
      .get(requestId);
  const resultMessageFor = (requestId) =>
    db
      .prepare("SELECT * FROM a2a_messages WHERE request_id = ? AND kind IN ('result','error') ORDER BY seq DESC LIMIT 1")
      .get(requestId);

  const requestById = (id) => db.prepare("SELECT * FROM a2a_requests WHERE id = ?").get(id);
  /** The chat this agent's last line to a person in this thread was said in (the latest that completed). */
  const chatSessionFor = (threadId) =>
    db
      .prepare(
        "SELECT session_id FROM a2a_requests WHERE thread_id = ? AND target_kind = 'human' AND state = 'completed' AND session_id IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .get(threadId)?.session_id;

  const latestByThread = (threadId) => {
    const latestRequest = db
      .prepare("SELECT * FROM a2a_requests WHERE thread_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .get(threadId);
    const counts = db
      .prepare("SELECT COUNT(*) AS n, MAX(seq) AS lastSeq FROM a2a_messages WHERE thread_id = ?")
      .get(threadId);
    return {
      ...(latestRequest ? { latestRequest: requestRow(latestRequest) } : {}),
      messageCount: Number(counts?.n ?? 0),
      lastSeq: counts?.lastSeq ?? null,
    };
  };

  const listThreads = ({ viewer, limit = 100 } = {}) => {
    const rows = db.prepare("SELECT * FROM a2a_threads ORDER BY updated_at DESC, rowid DESC LIMIT ?").all(Math.max(1, Math.min(500, Number(limit) || 100)));
    const out = [];
    for (const row of rows) {
      const participants = participantsOf(row.id);
      if (!canViewThread(row.id, viewer, participants)) continue;
      out.push({ ...threadRow(row, participants), ...latestByThread(row.id) });
    }
    return { threads: out };
  };

  const getThread = ({ id, viewer } = {}) => {
    const row = getThreadRow(id);
    if (!row) throw fail("no such thread", 404);
    const participants = participantsOf(row.id);
    if (!canViewThread(row.id, viewer, participants)) throw fail("no such thread", 404);
    const messages = db.prepare("SELECT * FROM a2a_messages WHERE thread_id = ? ORDER BY seq").all(id).map(messageRow);
    const requests = db
      .prepare("SELECT * FROM a2a_requests WHERE thread_id = ? ORDER BY created_at, rowid")
      .all(id)
      .map(requestRow);
    return { thread: threadRow(row, participants), participants, messages, requests };
  };

  const getRequest = ({ id, viewer } = {}) => {
    const row = requestById(id);
    if (!row) throw fail("no such request", 404);
    const thread = getThreadRow(row.thread_id);
    const participants = participantsOf(row.thread_id);
    if (!thread || !canViewThread(row.thread_id, viewer, participants)) throw fail("no such request", 404);
    const messages = db
      .prepare("SELECT * FROM a2a_messages WHERE request_id = ? ORDER BY seq")
      .all(id)
      .map(messageRow);
    return { request: requestRow(row), thread: threadRow(thread, participants), participants, messages };
  };

  let draining = false;
  let pendingDrain = false;
  let closed = false;

  const scheduleDrain = () => {
    if (!autoDrain || !deliver || closed) return;
    if (pendingDrain) return;
    pendingDrain = true;
    setImmediate(() => {
      pendingDrain = false;
      void drain().catch(() => undefined);
    }).unref?.();
  };

  /** Who is told when a request changes: the agent it is waiting on, whichever side that is. */
  const listenerOf = (row) => (row.target_kind === "agent" ? row.target_id : row.requester_id);

  /** No more delivery attempts for a request that will not need them. */
  const killDelivery = (id, note) =>
    db
      .prepare(
        "UPDATE a2a_deliveries SET state = 'dead', last_error = COALESCE(last_error, ?) WHERE request_id = ? AND state = 'pending'",
      )
      .run(note ?? null, id);

  const markDelivered = (id, at) =>
    db
      .prepare(
        "UPDATE a2a_deliveries SET state = 'delivered', delivered_at = COALESCE(delivered_at, ?) WHERE request_id = ? AND state = 'pending'",
      )
      .run(at, id);

  /**
   * Move a request that has not ended to `next.state` and tell the event stream. A request ends
   * once: a late report never overwrites the final state, and `from` narrows it further (a delivery
   * only confirms a request still queued). Returns the fresh request, or undefined if nothing moved.
   */
  const transition = (row, next) => {
    const at = next.at ?? nowIso();
    const moved = db
      .prepare(
        `UPDATE a2a_requests SET state = ?, state_source = ?, state_at = ?, updated_at = ?,
           reason = COALESCE(?, reason), error = COALESCE(?, error), provenance = ?,
           result_message_id = COALESCE(?, result_message_id), progress = COALESCE(?, progress),
           completed_at = CASE WHEN ? IN (${TERMINAL_SQL}) THEN ? ELSE completed_at END
         WHERE id = ? AND state NOT IN (${TERMINAL_SQL}) AND (? IS NULL OR state = ?)`,
      )
      .run(
        next.state,
        next.source,
        at,
        at,
        next.reason ?? null,
        next.error ?? null,
        next.provenance ?? null,
        next.resultMessageId ?? null,
        next.progress ?? null,
        next.state,
        at,
        row.id,
        next.from ?? null,
        next.from ?? null,
      );
    if (Number(moved.changes) === 0) return undefined;
    const request = requestRow(requestById(row.id));
    emit("a2a/request", { threadId: request.thread_id, request }, next.notify ?? listenerOf(request));
    return request;
  };

  const expireOne = (row, at, reason = "deadline_passed") => {
    killDelivery(row.id, reason);
    transition(row, { state: "expired", source: "hub", reason, provenance: row.provenance, at });
  };

  const expire = () => {
    const at = nowIso();
    const rows = db
      .prepare(
        `SELECT * FROM a2a_requests
         WHERE state NOT IN (${TERMINAL_SQL}) AND deadline IS NOT NULL AND deadline <= ?`,
      )
      .all(at);
    for (const row of rows) expireOne(row, at);
    return rows.length;
  };

  async function drain() {
    if (draining || !deliver) return { delivered: 0, failed: 0, retried: 0 };
    draining = true;
    const summary = { delivered: 0, failed: 0, retried: 0 };
    try {
      for (let guard = 0; guard < 100; guard += 1) {
        const at = nowIso();
        const delivery = db
          .prepare(
            `SELECT d.request_id, d.target_id FROM a2a_deliveries d
             JOIN a2a_requests r ON r.id = d.request_id
             WHERE d.state = 'pending' AND r.state = 'queued'
               AND (d.next_attempt_at IS NULL OR d.next_attempt_at <= ?)
             ORDER BY r.created_at, r.rowid LIMIT 1`,
          )
          .get(at);
        if (!delivery) break;
        const request = requestById(delivery.request_id);
        if (!request) break;
        if (request.deadline && request.deadline <= at) {
          expireOne(request, at);
          continue;
        }
        const message = requestMessageFor(request.id);
        const thread = getThreadRow(request.thread_id);
        // A line to a person goes back to the sender's own plugin: into the chat the sender named for
        // this line, else the chat the thread's last completed line was said in.
        const toPerson = request.target_kind === "human";
        const chat = toPerson ? request.session_id ?? chatSessionFor(request.thread_id) : undefined;
        const payload = {
          request: requestRow(request),
          thread: thread ? threadRow(thread, participantsOf(thread.id)) : undefined,
          ...(message ? { message: messageRow(message) } : {}),
          ...(chat ? { sessionId: chat } : {}),
        };
        let result;
        try {
          result = await deliver(delivery.target_id, payload);
        } catch (error) {
          result = { ok: false, retry: true, error: String(error?.message ?? error) };
        }
        const finishedAt = nowIso();
        if (result?.ok) {
          db.prepare(
            "UPDATE a2a_deliveries SET state = 'delivered', attempts = attempts + 1, last_error = NULL, delivered_at = ? WHERE request_id = ?",
          ).run(finishedAt, request.id);
          if (toPerson) {
            const said = result?.body?.sessionId;
            if (typeof said === "string" && SAFE_PRINCIPAL.test(said)) {
              db.prepare("UPDATE a2a_requests SET session_id = ? WHERE id = ?").run(said, request.id);
            }
            // The chat has the line: that is the whole request. Nothing waits for the person.
            transition(request, { state: "completed", source: "plugin", from: "queued", provenance: "plugin", at: finishedAt });
          } else {
            transition(request, { state: "delivered", source: "plugin", from: "queued", provenance: request.provenance, at: finishedAt });
          }
          summary.delivered += 1;
          continue;
        }
        const errorText = String(result?.error ?? `delivery failed${result?.status ? ` (${result.status})` : ""}`).slice(0, 500);
        const attempts = Number(
          db.prepare("SELECT attempts FROM a2a_deliveries WHERE request_id = ?").get(request.id)?.attempts ?? 0,
        ) + 1;
        if (result?.retry === false) {
          db.prepare(
            "UPDATE a2a_deliveries SET state = 'dead', attempts = ?, last_error = ? WHERE request_id = ?",
          ).run(attempts, errorText, request.id);
          transition(request, { state: "failed", source: "plugin", error: errorText, provenance: request.provenance, at: finishedAt });
          summary.failed += 1;
          continue;
        }
        const delay = Math.min(retryMaxMs, retryBaseMs * 2 ** Math.min(attempts - 1, 6));
        const nextAt = isoOf(Date.parse(finishedAt) + delay);
        db.prepare(
          "UPDATE a2a_deliveries SET attempts = ?, last_error = ?, next_attempt_at = ? WHERE request_id = ?",
        ).run(attempts, errorText, nextAt, request.id);
        summary.retried += 1;
      }
      return summary;
    } finally {
      draining = false;
    }
  }

  const submit = (body, { sender: senderRaw } = {}) => {
    if (!isObject(body)) throw fail("body must be an object");
    const sender = normalizePrincipal(senderRaw, "sender");
    const target = normalizeTarget(body.to);
    if (sender.kind === target.kind && sender.id === target.id) throw fail("an entity cannot send to itself", 400);
    if (sender.kind !== "agent" && sender.kind !== "human") throw fail("system principals cannot send requests", 400);
    if (target.kind === "agent" && !knownAgent(target.id)) throw fail("no such agent", 404);
    if (target.kind === "human" && !knownHuman(target.id)) throw fail("no such person", 404);
    const toPerson = sender.kind === "agent" && target.kind === "human";
    // A line to a person may name the chat it is for; an agent chooses its own session on its side.
    const boundSessionRaw = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    if (boundSessionRaw && !toPerson) {
      throw fail("sessionId is only for a message to a person: an agent chooses its own session", 400);
    }
    if (boundSessionRaw && !SAFE_PRINCIPAL.test(boundSessionRaw)) throw fail("sessionId is missing or unsafe", 400);
    const boundSession = boundSessionRaw || undefined;
    const at = nowIso();
    const clientId =
      typeof body.clientId === "string" && body.clientId.trim()
        ? body.clientId.trim().slice(0, 160)
        : typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()
          ? body.idempotencyKey.trim().slice(0, 160)
          : undefined;
    if (clientId) {
      const existing = db
        .prepare("SELECT * FROM a2a_messages WHERE sender_kind = ? AND sender_id = ? AND client_id = ?")
        .get(sender.kind, sender.id, clientId);
      if (existing) {
        const existingRequest = existing.request_id ? requestById(existing.request_id) : undefined;
        const thread = getThreadRow(existing.thread_id);
        return {
          thread: thread ? threadRow(thread, participantsOf(thread.id)) : undefined,
          message: messageRow(existing),
          ...(existingRequest ? { request: requestRow(existingRequest) } : {}),
          duplicate: true,
          httpStatus: 200,
        };
      }
    }
    const intent =
      typeof body.intent === "string" && body.intent.trim()
        ? body.intent.trim().slice(0, 80)
        : typeof body.metadata?.intent === "string" && body.metadata.intent.trim()
          ? body.metadata.intent.trim().slice(0, 80)
          : "message";
    const topics = strings(body.topics ?? body.metadata?.topics);
    const baseMetadata = isObject(body.metadata) ? body.metadata : {};
    const purposeRaw =
      typeof body.purpose === "string" && body.purpose.trim()
        ? body.purpose.trim()
        : typeof baseMetadata.purpose === "string" && baseMetadata.purpose.trim()
          ? baseMetadata.purpose.trim()
          : "";
    const purpose = purposeRaw ? purposeRaw.slice(0, 80) : undefined;
    const metadata = purpose ? { ...baseMetadata, purpose } : baseMetadata;
    const hop = Number(body.hopCount ?? metadata.hopCount ?? 0);
    if (!Number.isInteger(hop) || hop < 0 || hop >= maxHop) throw fail("hop limit exceeded", 400);
    const items = body.items !== undefined ? body.items : body.data?.items;
    if (items !== undefined && !Array.isArray(items)) throw fail("items must be an array");
    let deadline;
    if (typeof body.deadline === "string" && body.deadline.trim()) {
      if (!Number.isFinite(Date.parse(body.deadline))) throw fail("deadline must be an ISO time");
      deadline = new Date(Date.parse(body.deadline)).toISOString();
    } else if (typeof body.expiresAt === "string" && body.expiresAt.trim()) {
      if (!Number.isFinite(Date.parse(body.expiresAt))) throw fail("expiresAt must be an ISO time");
      deadline = new Date(Date.parse(body.expiresAt)).toISOString();
    } else {
      deadline = isoOf(Date.parse(at) + requestTtlMs);
    }

    // Policy gates first (before opening a transaction) so rejections are recorded below.
    let state = "queued";
    let stateSource = "hub";
    let reason;
    let provenance;
    let effectiveParts;
    let projectedItems;
    if (policy) {
      const outbound = policy.evaluateOutbound({
        from: sender,
        to: target,
        requestType: intent,
        topics,
        items,
        flow: body.flow,
        owner: body.owner,
      });
      if (!outbound.allowed) {
        state = "rejected";
        reason = `policy:${outbound.reason}`;
      } else if (toPerson && !canReachPerson(sender.id, target.id)) {
        // The access cell says the deployment allows it; the person still has to be able to open
        // this agent's chat, or the line would land where they cannot read it.
        state = "rejected";
        reason = "no_read_grant";
      } else {
        projectedItems = outbound.items;
        // The admin ticked the access cell: that is the approval. No per-request accept policy.
        // Between two people the thread itself is the record; anything else is queued for a plugin.
        state = sender.kind === "human" && target.kind === "human" ? "delivered" : "queued";
      }
    }
    let partsBody = body;
    if (items !== undefined && projectedItems !== undefined && !Array.isArray(body.parts)) {
      if (isObject(body.data)) partsBody = { ...body, data: { ...body.data, items: projectedItems } };
      else if (body.data === undefined) partsBody = { ...body, data: { items: projectedItems } };
    }
    effectiveParts = normalizeParts(partsBody);
    if (effectiveParts.length === 0 && state !== "rejected") throw fail("text, data, files, artifacts or parts are required", 400);
    if (toPerson && state !== "rejected" && effectiveParts.some((part) => part.type !== "text")) {
      throw fail("a message to a person carries text only — a chat cannot show a file or data", 400);
    }
    const payloadSize = Buffer.byteLength(JSON.stringify({ parts: effectiveParts, metadata, topics }));
    if (payloadSize > maxPayloadBytes) throw fail(`message is too large (${payloadSize} > ${maxPayloadBytes} bytes)`, 413);

    // A refusal someone could fix says what to fix.
    const rejectionError =
      reason === "no_read_grant"
        ? `${target.id} cannot read ${sender.id}, so there is no chat to say this in; grant them access to the agent under Users`
        : null;
    const result = db.transaction(() => {
      const thread = ensureThread(body, sender, target, at, purpose);
      const messageId = newId("msg");
      const requestId = newId("req");
      db.prepare(
        `INSERT INTO a2a_messages
          (id, thread_id, request_id, sender_kind, sender_id, kind, parts, metadata, trust, client_id, reply_to, created_at, received_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        messageId,
        thread.id,
        requestId,
        sender.kind,
        sender.id,
        "request",
        JSON.stringify(effectiveParts),
        JSON.stringify({
          ...metadata,
          ...(items !== undefined ? { shareableItems: projectedItems ?? [] } : {}),
        }),
        body.trust === "external" ? "external" : "internal",
        clientId ?? null,
        typeof body.replyTo === "string" ? body.replyTo : null,
        at,
        at,
      );
      db.prepare(
        `INSERT INTO a2a_requests
          (id, thread_id, requester_kind, requester_id, target_kind, target_id, intent, topics, state,
           state_source, state_at, provenance, error, reason, deadline, metadata, created_at, updated_at, completed_at, session_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        requestId,
        thread.id,
        sender.kind,
        sender.id,
        target.kind,
        target.id,
        intent,
        JSON.stringify(topics),
        state,
        stateSource,
        at,
        provenance ?? null,
        rejectionError,
        reason ?? null,
        deadline ?? null,
        JSON.stringify(metadata),
        at,
        at,
        state === "rejected" ? at : null,
        boundSession ?? null,
      );
      if (state === "queued") {
        // Who takes the delivery: the target's plugin for an agent, the sender's own for a person.
        const taker = target.kind === "agent" ? target : sender;
        db.prepare("INSERT INTO a2a_deliveries (request_id, target_kind, target_id, state) VALUES (?,?,?,'pending')").run(
          requestId,
          taker.kind,
          taker.id,
        );
      }
      db.prepare("UPDATE a2a_threads SET updated_at = ? WHERE id = ?").run(at, thread.id);
      return { threadId: thread.id, messageId, requestId };
    })();

    const message = messageRow(db.prepare("SELECT * FROM a2a_messages WHERE id = ?").get(result.messageId));
    const request = requestRow(requestById(result.requestId));
    const thread = threadRow(getThreadRow(result.threadId), participantsOf(result.threadId));
    const eventAgent = target.kind === "agent" ? target.id : sender.id;
    emit("a2a/message", { threadId: thread.id, requestId: request.id, message }, eventAgent);
    emit("a2a/request", { threadId: thread.id, request }, eventAgent);
    if (state === "queued") scheduleDrain();
    return {
      thread,
      message,
      request,
      duplicate: false,
      httpStatus: state === "rejected" ? 403 : 202,
    };
  };

  /**
   * The target's final answer. An agent's plugin report and a person's reply in the thread are the
   * same mechanism: one result (or error) message, the request closed, both events. A request is
   * answered once, and one that completes with nothing to say says that instead of ending silently.
   */
  const answer = (
    row,
    { state, parts, sender, metadata, clientId, source, provenance, error, reason, progress, notify, at = nowIso() },
  ) => {
    const kind = state === "failed" ? "error" : "result";
    const finalParts = parts.length > 0 ? parts : [{ type: "text", text: NO_ANSWER_TEXT }];
    const { request, message } = db.transaction(() => {
      let saved = resultMessageFor(row.id);
      if (!saved) {
        const messageId = newId("msg");
        db.prepare(
          `INSERT INTO a2a_messages
            (id, thread_id, request_id, sender_kind, sender_id, kind, parts, metadata, trust, client_id, created_at, received_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(
          messageId,
          row.thread_id,
          row.id,
          sender.kind,
          sender.id,
          kind,
          JSON.stringify(finalParts),
          JSON.stringify(metadata),
          "internal",
          clientId ?? null,
          at,
          at,
        );
        saved = db.prepare("SELECT * FROM a2a_messages WHERE id = ?").get(messageId);
      }
      const request = transition(row, { state, source, provenance, error, reason, progress, resultMessageId: saved.id, notify, at });
      if (!request) throw fail(`request is already ${requestById(row.id)?.state ?? "ended"}`, 409);
      markDelivered(row.id, at);
      db.prepare("UPDATE a2a_threads SET updated_at = ? WHERE id = ?").run(at, row.thread_id);
      return { request, message: saved };
    })();
    emit("a2a/message", { threadId: row.thread_id, requestId: row.id, message: messageRow(message) }, notify);
    return { request, message: messageRow(message) };
  };

  /**
   * End a request without an answer. Either side may do it — the requester withdraws it, the target
   * declines it — and an agent and a person are the same here. It does not stop work that is already
   * queued or running on the target: an answer that arrives afterwards is refused as late.
   */
  const cancel = ({ id, by, reason } = {}) => {
    const actor = normalizePrincipal(by, "by");
    const row = requestById(typeof id === "string" ? id.trim() : "");
    if (!row || !canViewThread(row.thread_id, actor)) throw fail("no such request", 404);
    const side =
      actor.kind === row.requester_kind && actor.id === row.requester_id
        ? "requester"
        : actor.kind === row.target_kind && actor.id === row.target_id
          ? "target"
          : undefined;
    if (!side) throw fail("only the requester or the target can cancel a request", 403);
    if (TERMINAL_STATES.has(row.state)) {
      if (row.state === "cancelled") return { request: requestRow(row), duplicate: true };
      throw fail(`request is already ${row.state}`, 409);
    }
    const note = typeof reason === "string" && reason.trim() ? reason.trim().slice(0, 500) : `cancelled_by_${side}`;
    killDelivery(row.id, note);
    const other = side === "requester" ? { kind: row.target_kind, id: row.target_id } : { kind: row.requester_kind, id: row.requester_id };
    const request = transition(row, {
      state: "cancelled",
      source: side === "target" ? (actor.kind === "agent" ? "plugin" : "human") : "hub",
      reason: note,
      provenance: row.provenance,
      notify: other.kind === "agent" ? other.id : listenerOf(row),
    });
    if (!request) throw fail(`request is already ${requestById(row.id)?.state ?? "ended"}`, 409);
    return { request };
  };

  /**
   * The target agent's plugin reports on a request it was delivered: interim states, the final
   * answer, or that it gives the request up.
   */
  const pluginState = ({ agentId, requestId, state, progress, result, error, reason, provenance, parts } = {}) => {
    if (!SAFE_PRINCIPAL.test(String(agentId ?? ""))) throw fail("bad agent id", 400);
    if (!PLUGIN_STATES.has(state)) throw fail("state must be started, progress, completed, failed or cancelled", 400);
    const row = requestById(requestId);
    if (!row) throw fail("no such request", 404);
    if (row.target_kind !== "agent" || row.target_id !== agentId) throw fail("this agent is not the request target", 403);
    const at = nowIso();
    const rawProvenance = ["turn_end", "explicit", "plugin", "harness", "agent"].includes(provenance)
      ? provenance
      : undefined;
    const source = ["hub", "plugin", "harness", "agent"].includes(rawProvenance) ? rawProvenance : "plugin";
    if (TERMINAL_STATES.has(row.state)) {
      if (row.state === state) {
        const existing = resultMessageFor(row.id);
        return { request: requestRow(row), ...(existing ? { message: messageRow(existing) } : {}), duplicate: true };
      }
      throw fail(`request is already ${row.state}`, 409);
    }
    if (state === "cancelled") return cancel({ id: row.id, by: { kind: "agent", id: agentId }, reason });
    if (state === "started" || state === "progress") {
      // `started` on a request already started or further along only records the touch.
      const touched = state === "started" && (STATE_ORDER[row.state] ?? 0) >= STATE_ORDER.started;
      if (touched) {
        db.prepare("UPDATE a2a_requests SET updated_at = ?, state_at = ?, state_source = ? WHERE id = ?").run(at, at, source, row.id);
      } else {
        transition(row, {
          state,
          source,
          progress: progress !== undefined ? JSON.stringify(normalizeProgress(progress)) : null,
          provenance: rawProvenance ?? row.provenance ?? null,
          notify: agentId,
          at,
        });
      }
      markDelivered(row.id, at);
      const updated = requestRow(requestById(row.id));
      if (touched) emit("a2a/request", { threadId: row.thread_id, request: updated }, agentId);
      return { request: updated };
    }
    // The final answer.
    const isFailure = state === "failed";
    const errorText = isFailure
      ? String(typeof error === "string" ? error : typeof result?.error === "string" ? result.error : typeof result === "string" ? result : "failed").slice(
          0,
          2000,
        )
      : undefined;
    const nextParts = isFailure ? normalizeParts({ text: errorText || "failed" }) : resultParts(result, parts);
    return answer(row, {
      state,
      parts: nextParts,
      sender: { kind: "agent", id: agentId },
      metadata: { intent: row.intent, ...(errorText ? { error: errorText } : {}) },
      source,
      provenance: rawProvenance ?? null,
      error: errorText,
      reason: typeof reason === "string" ? reason.slice(0, 500) : undefined,
      progress: result?.progress === undefined || result?.progress === null ? null : JSON.stringify(normalizeProgress(result.progress)),
      notify: agentId,
      at,
    });
  };

  /**
   * A human participant posts into a thread: the same submit as any other, addressed to the thread's
   * agent (or to `to`). A line an agent sent them is not answered here — it was said in their chat,
   * and their reply is their next turn there.
   */
  const humanMessage = ({ threadId, by, body } = {}) => {
    if (!isObject(body)) throw fail("body must be an object");
    const actor = normalizePrincipal(by, "sender");
    if (actor.kind !== "human") throw fail("only a human can post a human message here", 400);
    if (!SAFE_PRINCIPAL.test(String(threadId ?? ""))) throw fail("bad thread id", 400);
    const thread = getThreadRow(threadId);
    if (!thread) throw fail("no such thread", 404);
    const participants = participantsOf(threadId);
    if (!participants.some((p) => p.kind === "human" && p.id === actor.id)) {
      throw fail("not a participant in this thread", 403);
    }
    let target;
    if (body.to !== undefined) target = normalizeTarget(body.to);
    else {
      const agents = participants.filter((p) => p.kind === "agent");
      if (agents.length !== 1) throw fail("to is required in a thread with multiple or no agents", 400);
      target = { kind: "agent", id: agents[0].id };
    }
    return submit({ ...body, to: target, threadId }, { sender: actor });
  };

  const stats = () => {
    const states = {};
    for (const row of db.prepare("SELECT state, COUNT(*) AS n FROM a2a_requests GROUP BY state").all()) states[row.state] = Number(row.n);
    const deliveries = {};
    for (const row of db.prepare("SELECT state, COUNT(*) AS n FROM a2a_deliveries GROUP BY state").all()) deliveries[row.state] = Number(row.n);
    const threads = Number(db.prepare("SELECT COUNT(*) AS n FROM a2a_threads").get()?.n ?? 0);
    return { threads, requests: states, deliveries };
  };

  const timer =
    retryMs > 0
      ? setInterval(() => {
          try {
            expire();
          } catch {
            /* an expiry sweep failure must not stop delivery retries */
          }
          void drain().catch(() => undefined);
        }, retryMs)
      : undefined;
  timer?.unref?.();

  return {
    contract: A2A_CONTRACT,
    db,
    submit,
    drain,
    expire,
    pluginState,
    humanMessage,
    cancel,
    listThreads,
    getThread,
    getRequest,
    stats,
    close: () => {
      closed = true;
      if (timer) clearInterval(timer);
      db.close();
    },
  };
}

function normalizeProgress(value) {
  if (value === null || value === undefined) return null;
  if (!isObject(value)) {
    return { label: String(value).slice(0, 240), at: new Date().toISOString() };
  }
  const out = {};
  if (typeof value.label === "string") out.label = value.label.slice(0, 240);
  if (typeof value.text === "string") out.text = value.text.slice(0, 2000);
  if (typeof value.state === "string") out.state = value.state.slice(0, 40);
  if (Number.isFinite(value.percent)) out.percent = Math.min(100, Math.max(0, Math.round(value.percent)));
  if (Number.isFinite(value.etaSeconds)) out.etaSeconds = Math.min(86_400, Math.max(0, Math.round(value.etaSeconds)));
  if (isObject(value.data)) out.data = value.data;
  out.at = new Date().toISOString();
  return out;
}

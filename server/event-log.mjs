// The durable event log behind the browser sync stream.
//
// Every runtime event is appended here before any client sees it. The stream is then a cursor over
// this log: a reconnecting client sends the last `seq` it applied and receives only the events it
// missed, or an explicit reset when the cursor has fallen outside the retained window. This is the
// part of the delivery architecture that makes a dropped connection a resume instead of a blind
// refetch.

import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

const DEFAULT_RETENTION = 50_000;

/**
 * @param {{ path?: string, retention?: number }} [options]
 */
export function createEventLog({ path = ":memory:", retention = DEFAULT_RETENTION } = {}) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  if (path !== ":memory:") {
    try {
      db.pragma("journal_mode = WAL");
    } catch {
      /* a filesystem without WAL support still stores the events */
    }
  }
  db.pragma("busy_timeout = 5000");
  db.exec(`
    CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL,
      agent TEXT NOT NULL,
      session_id TEXT,
      at TEXT NOT NULL,
      data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS events_agent_seq ON events(agent, seq);
    CREATE INDEX IF NOT EXISTS events_session_seq ON events(session_id, seq);
  `);

  const insert = db.prepare(
    "INSERT INTO events (id, type, agent, session_id, at, data) VALUES (@id, @type, @agent, @session, @at, @data)",
  );
  const minSeq = db.prepare("SELECT MIN(seq) AS seq FROM events");
  const maxSeq = db.prepare("SELECT MAX(seq) AS seq FROM events");
  const tail = db.prepare(
    "SELECT seq, id, type, agent, session_id, at, data FROM events WHERE seq > ? ORDER BY seq ASC LIMIT ?",
  );
  const tailAgents = db.prepare(
    "SELECT seq, id, type, agent, session_id, at, data FROM events WHERE seq > ? AND agent IN (SELECT value FROM json_each(?)) ORDER BY seq ASC LIMIT ?",
  );
  const prune = db.prepare("DELETE FROM events WHERE seq <= ?");
  const listeners = new Set();

  const rowToEvent = (row) => ({
    seq: row.seq,
    id: row.id,
    type: row.type,
    agent: row.agent,
    ...(row.session_id ? { sessionId: row.session_id } : {}),
    at: row.at,
    data: JSON.parse(row.data),
  });

  function stats() {
    return {
      oldest: minSeq.get()?.seq ?? 0,
      latest: maxSeq.get()?.seq ?? 0,
    };
  }

  function append({ type, agent, data = {}, sessionId, at, id }) {
    if (!type || typeof type !== "string") throw new Error("an event needs a type");
    if (!agent || typeof agent !== "string") throw new Error("an event needs an agent");
    const eventId = typeof id === "string" && id ? id : `evt_${randomUUID()}`;
    const eventAt = typeof at === "string" && at ? at : new Date().toISOString();
    const info = insert.run({
      id: eventId,
      type,
      agent,
      session: typeof sessionId === "string" && sessionId ? sessionId : null,
      at: eventAt,
      data: JSON.stringify(data ?? {}),
    });
    const seq = Number(info.lastInsertRowid);
    if (retention > 0 && seq > retention) prune.run(seq - retention);
    const event = {
      seq,
      id: eventId,
      type,
      agent,
      ...(sessionId ? { sessionId } : {}),
      at: eventAt,
      data: data ?? {},
    };
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        /* one broken subscriber must not stop the log from accepting the next event */
      }
    }
    return event;
  }

  /**
   * Events after `after` for the allowed agents. `reset` is true when the cursor is unusable:
   * from the future (the log was replaced/reset) or before the retained window.
   */
  function replay({ after = 0, agents, limit = 10_000 } = {}) {
    const { oldest, latest } = stats();
    const allowed = agents instanceof Set ? [...agents] : Array.isArray(agents) ? agents : undefined;
    if (!Number.isFinite(after) || after < 0) {
      return { events: [], oldest, latest, reset: true };
    }
    if (after > latest) return { events: [], oldest, latest, reset: true };
    if (oldest > 0 && after < oldest - 1) {
      return { events: [], oldest, latest, reset: true };
    }
    let rows;
    if (allowed) {
      if (!allowed.length) rows = [];
      else rows = tailAgents.all(after, JSON.stringify(allowed), limit);
    } else {
      rows = tail.all(after, limit);
    }
    return { events: rows.map(rowToEvent), oldest, latest, reset: false };
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function close() {
    listeners.clear();
    db.close();
  }

  return { append, replay, stats, subscribe, close };
}

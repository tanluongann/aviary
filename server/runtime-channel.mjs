// The runtime channel: the bridge never dials an agent. A plugin opens ONE outbound WebSocket to
// /api/runtimes/channel with its runtime token, and the bridge answers the plugin's ordinary HTTP
// contract through a per-runtime loopback adapter. Every existing connector call site keeps fetching
// `http://127.0.0.1:<port>/...`; what changed is who owns the port — the bridge's adapter, not the
// agent host. That is the whole inversion: no SSH, no inbound port on an agent, one authenticated
// duplex connection per runtime.
//
// Frames are JSON:
//   bridge → plugin  { type: "call", id, method, path, headers, body(base64) }
//   plugin → bridge  { type: "reply", id, status, headers, body(base64) }
//                    { type: "error", id, error }
//                    { type: "event", event, data }
//                    { type: "hello", contract, agent?, runtime? }
//   bridge → plugin  { type: "welcome", contract, heartbeatMs }
//
// The plugin is the initiator and both directions are live, so a call and an event can cross at once.

import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { tokensPath, verifyToken } from "./runtime-tokens.mjs";

export const CHANNEL_PATH = "/api/runtimes/channel";
const HEARTBEAT_MS = 15_000;
const CALL_TIMEOUT_MS = 30_000;
const MESSAGE_TIMEOUT_MS = 60_000;
const ATTACHMENT_TIMEOUT_MS = 120_000;
const MAX_FRAME = 16 * 1024 * 1024;
const MAX_BODY = 12 * 1024 * 1024;
const HOP_BY_HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-authenticate", "proxy-authorization", "te", "trailer"]);

/** The legacy loopback/SSH path is a migration door, not a model. It is on unless explicitly turned off. */
export const legacyEnabled = () => process.env.AVIARY_LEGACY_PLUGINS !== "0";

/** The one channel the process serves; `channelPortFor` is what dsh.mjs and app.mjs resolve through. */
let current;

export function channelPortFor(agentId) {
  return current?.portFor(agentId);
}

export function runtimeConnected(agentId) {
  return Boolean(current?.connected(agentId));
}

export function createRuntimeChannel({ knownAgent = () => true, log = console, tokenPath = tokensPath(), heartbeatMs = HEARTBEAT_MS } = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME });
  const runtimes = new Map();
  const listeners = new Map();
  // Bridge-owned observers (push notifications) see every runtime's events even when no browser
  // stream is open. They are separate from a browser's per-agent subscription.
  const globalListeners = new Set();

  const subscribe = (agentId, write) => {
    const set = listeners.get(agentId) ?? new Set();
    set.add(write);
    listeners.set(agentId, set);
    return () => {
      set.delete(write);
      if (set.size === 0) listeners.delete(agentId);
    };
  };

  const subscribeAll = (write) => {
    globalListeners.add(write);
    return () => globalListeners.delete(write);
  };

  const fanOut = (agentId, event, data) => {
    const set = listeners.get(agentId);
    if (set) {
      for (const write of set) {
        try {
          write(event, data);
        } catch {
          /* a dead browser stream must not stop the runtime that produced the event */
        }
      }
    }
    for (const write of globalListeners) {
      try {
        write(agentId, event, data);
      } catch {
        /* a broken observer must not stop the runtime that produced the event */
      }
    }
  };

  const fail = (socket, status, error) => {
    const body = JSON.stringify({ error });
    try {
      socket.write(
        `HTTP/1.1 ${status} ${status === 401 ? "Unauthorized" : "Forbidden"}\r\n` +
          "content-type: application/json; charset=utf-8\r\n" +
          `content-length: ${Buffer.byteLength(body)}\r\n` +
          "connection: close\r\n\r\n" +
          body,
      );
    } catch {
      /* the peer went away while we were refusing it */
    }
    socket.destroy();
  };

  const bearer = (header) => {
    const match = /^Bearer\s+(\S+)$/i.exec(String(header ?? ""));
    return match?.[1];
  };

  /** The local side of the tunnel: the same contract the plugin served on its own port. */
  const startAdapter = (entry) => {
    const adapter = createServer(async (req, res) => {
      if (req.method === "GET" && (req.url === "/events" || req.url?.startsWith("/events?"))) {
        return openEvents(entry, req, res);
      }
      try {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > MAX_BODY) throw Object.assign(new Error("body too large"), { status: 413 });
          chunks.push(chunk);
        }
        const reply = await entry.call(
          {
            method: req.method,
            path: req.url,
            headers: {
              ...(req.headers.accept ? { accept: req.headers.accept } : {}),
              ...(req.headers["content-type"] ? { "content-type": req.headers["content-type"] } : {}),
              ...(req.headers.range ? { range: req.headers.range } : {}),
            },
            body: Buffer.concat(chunks).toString("base64"),
          },
          req.url?.includes("/attachments/")
            ? ATTACHMENT_TIMEOUT_MS
            : /\/messages(?:\?|$)/.test(req.url ?? "")
              ? MESSAGE_TIMEOUT_MS
              : CALL_TIMEOUT_MS,
        );
        const headers = {};
        for (const [name, value] of Object.entries(reply.headers ?? {})) {
          if (HOP_BY_HOP.has(name.toLowerCase()) || value === undefined) continue;
          headers[name] = value;
        }
        res.writeHead(reply.status, headers);
        res.end(reply.body ? Buffer.from(reply.body, "base64") : undefined);
      } catch (error) {
        const status = Number(error?.status) || (runtimes.get(entry.agentId) === entry ? 502 : 503);
        res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({ error: String(error?.message ?? error) }));
      }
    });
    adapter.on("error", (error) => log.warn?.(`aviary: runtime adapter failed: ${error?.message ?? error}`));
    adapter.listen(0, "127.0.0.1", () => {
      entry.port = adapter.address().port;
      log.info?.(`aviary: runtime ${entry.agentId} connected (${entry.runtime}, adapter :${entry.port})`);
    });
    entry.adapter = adapter;
  };

  const openEvents = (entry, req, res) => {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      connection: "keep-alive",
    });
    res.flushHeaders?.();
    res.write(": connected\n\n");
    const off = subscribe(entry.agentId, (event, data) => {
      if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    });
    const beat = setInterval(() => {
      if (!res.writableEnded) res.write(": beat\n\n");
    }, HEARTBEAT_MS);
    beat.unref?.();
    req.on("close", () => {
      clearInterval(beat);
      off();
    });
  };

  const dropEntry = (entry, reason) => {
    if (runtimes.get(entry.agentId) === entry) runtimes.delete(entry.agentId);
    for (const pending of entry.pending.values()) pending.reject(new Error("runtime disconnected"));
    entry.pending.clear();
    try {
      entry.adapter?.closeAllConnections?.();
      entry.adapter?.close();
    } catch {
      /* a closed adapter is already closed */
    }
    entry.adapter = undefined;
    entry.port = undefined;
    log.info?.(`aviary: runtime ${entry.agentId} ${reason}`);
  };

  const onMessage = (entry, raw) => {
    let message;
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (message?.type === "reply" || message?.type === "error") {
      const pending = entry.pending.get(String(message.id));
      if (!pending) return;
      entry.pending.delete(String(message.id));
      if (message.type === "error") pending.reject(new Error(String(message.error ?? "runtime error")));
      else {
        pending.resolve({
          status: Number(message.status) || 200,
          headers: message.headers && typeof message.headers === "object" ? message.headers : {},
          body: typeof message.body === "string" ? message.body : "",
        });
      }
      return;
    }
    if (message?.type === "event") {
      if (typeof message.event === "string") fanOut(entry.agentId, message.event, message.data ?? {});
      return;
    }
    if (message?.type === "hello") {
      // The token already names the agent; a hello that claims another one is a misconfigured plugin,
      // not a new identity. Refuse it rather than serving one agent's data under another's token.
      if (message.agent !== undefined && message.agent !== entry.agentId) {
        entry.socket.close(4001, "agent mismatch");
        return;
      }
      if (typeof message.runtime === "string") entry.runtime = message.runtime;
    }
  };

  const onConnection = (socket, record, token) => {
    const previous = runtimes.get(record.agent);
    if (previous) {
      previous.replaced = true;
      try {
        previous.socket.close(4000, "replaced by a new connection");
      } catch {
        /* already gone */
      }
      dropEntry(previous, "replaced");
    }
    const entry = {
      agentId: record.agent,
      runtime: record.runtime,
      token,
      socket,
      pending: new Map(),
      seq: 0,
      alive: true,
      port: undefined,
      adapter: undefined,
    };
    entry.call = (payload, timeoutMs) =>
      new Promise((resolve, reject) => {
        if (socket.readyState !== 1) return reject(new Error("runtime is not connected"));
        const id = String((entry.seq += 1));
        const timer = setTimeout(() => {
          entry.pending.delete(id);
          reject(new Error(`runtime did not answer ${payload.method} ${payload.path} in ${timeoutMs}ms`));
        }, timeoutMs);
        timer.unref?.();
        entry.pending.set(id, {
          resolve: (value) => {
            clearTimeout(timer);
            resolve(value);
          },
          reject: (error) => {
            clearTimeout(timer);
            reject(error);
          },
        });
        try {
          socket.send(JSON.stringify({ type: "call", id, ...payload }));
        } catch (error) {
          clearTimeout(timer);
          entry.pending.delete(id);
          reject(error);
        }
      });
    runtimes.set(entry.agentId, entry);
    startAdapter(entry);
    socket.send(JSON.stringify({ type: "welcome", contract: 1, heartbeatMs }));
    socket.on("message", (raw) => onMessage(entry, raw));
    socket.on("pong", () => {
      entry.alive = true;
    });
    socket.on("close", () => dropEntry(entry, "disconnected"));
    socket.on("error", (error) => log.warn?.(`aviary: runtime socket error: ${error?.message ?? error}`));
  };

  const handleUpgrade = (req, socket, head) => {
    const url = new URL(req.url, "http://bridge");
    if (url.pathname !== CHANNEL_PATH) {
      socket.destroy();
      return;
    }
    const token = bearer(req.headers.authorization);
    const record = verifyToken(token, tokenPath);
    if (!record) return fail(socket, 401, "a runtime token is required");
    if (!knownAgent(record.agent)) return fail(socket, 403, "this agent is not in the fleet roster");
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, record, token));
  };

  const heartbeat = setInterval(() => {
    for (const entry of runtimes.values()) {
      // Disabled or removed agents leave the channel like a revoked token: the live socket closes
      // within one beat instead of lingering until the plugin restarts.
      if (!knownAgent(entry.agentId)) {
        try {
          entry.socket.close(4004, "agent disabled");
        } catch {
          /* already gone */
        }
        continue;
      }
      // Revocation is checked on the lease, not only at the handshake: a revoked token closes its
      // socket within one beat instead of living until the plugin restarts.
      if (!verifyToken(entry.token, tokenPath)) {
        try {
          entry.socket.close(4003, "token revoked");
        } catch {
          /* already gone */
        }
        continue;
      }
      if (!entry.alive) {
        try {
          entry.socket.terminate();
        } catch {
          /* already gone */
        }
        continue;
      }
      entry.alive = false;
      try {
        entry.socket.ping();
      } catch {
        /* the close handler will clean up */
      }
    }
  }, heartbeatMs);
  heartbeat.unref?.();

  const channel = {
    handleUpgrade,
    portFor: (agentId) => runtimes.get(agentId)?.port,
    connected: (agentId) => runtimes.has(agentId),
    disconnect: (agentId, reason = "agent disabled") => {
      const entry = runtimes.get(agentId);
      if (!entry) return false;
      try {
        entry.socket.close(4004, reason);
      } catch {
        /* already gone */
      }
      dropEntry(entry, reason);
      return true;
    },
    subscribe,
    subscribeAll,
    entry: (agentId) => {
      const entry = runtimes.get(agentId);
      return entry ? { runtime: entry.runtime, port: entry.port, pending: entry.pending.size } : undefined;
    },
    close: () => {
      clearInterval(heartbeat);
      for (const entry of [...runtimes.values()]) {
        try {
          entry.socket.close(1001, "bridge stopping");
        } catch {
          /* already gone */
        }
        dropEntry(entry, "bridge stopping");
      }
      wss.close();
      if (current === channel) current = undefined;
    },
  };
  current = channel;
  return channel;
}

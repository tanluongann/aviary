// The DSH plugin's outbound side: with `bridge` + `token` configured it dials the bridge once and
// answers calls through the SAME handler the loopback server uses, so the contract cannot drift.

import { createServer } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apply } from "../harness-plugin/lib/index.js";

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

const queue = (socket: WebSocket) => {
  const messages: Array<Record<string, unknown>> = [];
  const waiters: Array<(message: Record<string, unknown>) => void> = [];
  socket.on("message", (raw) => {
    const message = JSON.parse(String(raw)) as Record<string, unknown>;
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else messages.push(message);
  });
  return () =>
    new Promise<Record<string, unknown>>((resolve) => {
      const message = messages.shift();
      if (message) resolve(message);
      else waiters.push(resolve);
    });
};

const root = mkdtempSync(join(tmpdir(), "dsh-dialout-"));
const profileDir = join(root, "profiles", "fennel");
mkdirSync(profileDir, { recursive: true });

let wss: WebSocketServer;
let socket: WebSocket;
let next: () => Promise<Record<string, unknown>>;
let stopPlugin = () => {};
let emit: (session: { sessionId: string; cwd?: string }, event: Record<string, unknown>) => void = () => {};

beforeAll(async () => {
  wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => wss.once("listening", () => resolve()));
  const wsPort = (wss.address() as AddressInfo).port;
  const accepted = new Promise<{ socket: WebSocket; headers: IncomingHttpHeaders }>((resolve) => {
    wss.once("connection", (client, request) => resolve({ socket: client, headers: request.headers }));
  });

  const effects: Array<() => void> = [];
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    profileContext: { name: "fennel", dir: profileDir, home: root },
    get(name: string) {
      if (name === "agents") return { get: () => undefined };
      if (name === "sessions") return { store: new Map() };
      if (name === "agentDefaultModel") return { currentSelection: () => undefined };
      return undefined;
    },
    effect(fn: () => unknown) {
      const release = fn();
      if (typeof release === "function") effects.push(release as () => void);
      return release;
    },
    on(_event: string, listener: (session: { sessionId: string }, event: Record<string, unknown>) => void) {
      emit = listener;
      return () => {};
    },
  };
  apply(ctx, {
    port: await freePort(),
    host: "127.0.0.1",
    bridge: `http://127.0.0.1:${wsPort}`,
    token: "avr_test",
    agent: "fennel",
    runtime: "dsh-fennel",
  });
  const connection = await accepted;
  expect(connection.headers.authorization).toBe("Bearer avr_test");
  socket = connection.socket;
  next = queue(socket);
  stopPlugin = () => effects.forEach((release) => release());
});

afterAll(() => {
  stopPlugin();
  try {
    socket?.terminate();
  } catch {
    /* already gone */
  }
  wss?.close();
  rmSync(root, { recursive: true, force: true });
});

describe("the DSH plugin dials out", () => {
  it("says hello with the runtime identity", async () => {
    expect(await next()).toMatchObject({ type: "hello", contract: 1, agent: "fennel", runtime: "dsh-fennel" });
  });

  it("answers a call through the same handler as the loopback route", async () => {
    socket.send(JSON.stringify({ type: "call", id: "c1", method: "GET", path: "/describe" }));
    const reply = await next();
    expect(reply).toMatchObject({ type: "reply", id: "c1", status: 200 });
    const body = JSON.parse(Buffer.from(String(reply.body), "base64").toString("utf8")) as {
      contract: number;
      agent: string;
      capabilities: string[];
    };
    expect(body.contract).toBe(1);
    expect(body.agent).toBe("fennel");
    expect(body.capabilities).toContain("sessions");
    expect((reply.headers as Record<string, string>)["content-type"]).toContain("application/json");
  });

  it("pushes an event when the harness emits one", async () => {
    emit(
      { sessionId: "aviary-dialout", cwd: join(root, "fennel") },
      { type: "user/message", seq: 1, time: Date.now(), data: { role: "user", source: { kind: "user" }, content: [{ type: "text", text: "hi" }] } },
    );
    const frame = await next();
    expect(frame).toMatchObject({ type: "event", event: "user/message" });
    expect(frame.data).toMatchObject({ sessionId: "aviary-dialout" });
    // The plugin follows the raw host event with canonical deltas for the item and the session row.
    const itemFrame = await next();
    expect(itemFrame).toMatchObject({ type: "event", event: "aviary/item" });
    expect((itemFrame.data as { items?: Array<{ id: string; text: string }> }).items?.[0]).toMatchObject({ text: "hi" });
    const rowFrame = await next();
    expect(rowFrame).toMatchObject({ type: "event", event: "aviary/row" });
    expect((rowFrame.data as { session?: { id: string } }).session?.id).toBe("aviary-dialout");
  });

  it("refuses a call for the event stream instead of hanging", async () => {
    socket.send(JSON.stringify({ type: "call", id: "c2", method: "GET", path: "/events" }));
    const reply = await next();
    expect(reply).toMatchObject({ type: "error", id: "c2" });
    expect(String(reply.error)).toContain("pushed");
  });

  it("answers a POST and its body through the channel", async () => {
    const body = Buffer.from(JSON.stringify({ id: "t1", label: "Working" })).toString("base64");
    socket.send(
      JSON.stringify({
        type: "call",
        id: "c3",
        method: "POST",
        path: "/sessions/aviary-dialout/progress",
        headers: { "content-type": "application/json" },
        body,
      }),
    );
    const eventFrame = await next();
    // the progress write emits its event on the same socket before the handler returns its reply
    expect(eventFrame).toMatchObject({ type: "event", event: "aviary/progress" });
    const reply = await next();
    expect(reply).toMatchObject({ type: "reply", id: "c3", status: 200 });
    const parsed = JSON.parse(Buffer.from(String(reply.body), "base64").toString("utf8")) as {
      task: { id: string; label: string };
    };
    expect(parsed.task).toMatchObject({ id: "t1", label: "Working" });
  });

  it("reconnects after the bridge drops the socket", async () => {
    // last: it replaces the shared socket with the reconnected one
    const accepted = new Promise<WebSocket>((resolve) => wss.once("connection", (client) => resolve(client)));
    socket.close();
    const again = await accepted;
    const againNext = queue(again);
    expect(await againNext()).toMatchObject({ type: "hello", agent: "fennel" });
    socket = again;
    next = againNext;
  });
});

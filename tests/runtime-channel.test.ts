// The runtime channel end to end: the plugin opens ONE outbound WSS with its token; the bridge answers
// its ordinary HTTP contract through a loopback adapter; events and replies cross back on the same
// socket. Nothing here dials the plugin.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { createRuntimeChannel } from "../server/runtime-channel.mjs";
import { issueToken, revokeTokens } from "../server/runtime-tokens.mjs";

const silence = { info() {}, warn() {} };

const waitFor = async <T>(probe: () => T | undefined, timeoutMs = 3000): Promise<T> => {
  const started = Date.now();
  for (;;) {
    const value = probe();
    if (value !== undefined) return value;
    if (Date.now() - started > timeoutMs) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

const once = (target: WebSocket, event: string) => new Promise<void>((resolve) => target.once(event, () => resolve()));

const closed = (target: WebSocket) =>
  new Promise<{ code: number; reason: string }>((resolve) =>
    target.once("close", (code, reason) => resolve({ code, reason: String(reason) })),
  );

/**
 * A socket with its messages queued from construction. The welcome arrives immediately after the
 * handshake; attaching a listener only after `open` loses it.
 */
const connect = (url: string, token: string) => {
  const socket = new WebSocket(url, { headers: { authorization: `Bearer ${token}` } });
  const queue: Record<string, unknown>[] = [];
  const waiters: Array<(message: Record<string, unknown>) => void> = [];
  socket.on("message", (raw) => {
    const message = JSON.parse(String(raw)) as Record<string, unknown>;
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else queue.push(message);
  });
  const next = () =>
    new Promise<Record<string, unknown>>((resolve) => {
      const message = queue.shift();
      if (message) resolve(message);
      else waiters.push(resolve);
    });
  return { socket, next };
};

const readUntil = async (reader: ReadableStreamDefaultReader<Uint8Array>, needle: string, timeoutMs = 3000) => {
  const decoder = new TextDecoder();
  let text = "";
  const started = Date.now();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return text;
    text += decoder.decode(value, { stream: true });
    if (text.includes(needle)) return text;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${needle}: ${text}`);
  }
};

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

const open = async (options: { heartbeatMs?: number; knownAgent?: (id: string) => boolean } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "runtime-channel-"));
  const tokenPath = join(dir, "tokens.json");
  const { token } = issueToken({ agent: "fennel", runtime: "dsh-fennel", path: tokenPath });
  const { knownAgent = (id: string) => id === "fennel", ...channelOptions } = options;
  const channel = createRuntimeChannel({ knownAgent, tokenPath, log: silence, ...channelOptions });
  const server = createServer((_req, res) => res.end("ok"));
  server.on("upgrade", channel.handleUpgrade);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const clients: WebSocket[] = [];
  const close = async () => {
    for (const client of clients) {
      try {
        client.terminate();
      } catch {
        /* already closed */
      }
    }
    channel.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  };
  return { token, tokenPath, channel, clients, close, url: `ws://127.0.0.1:${port}/api/runtimes/channel` };
};

const refused = (url: string, token?: string) =>
  new Promise<number | undefined>((resolve) => {
    const socket = new WebSocket(url, token ? { headers: { authorization: `Bearer ${token}` } } : undefined);
    socket.on("unexpected-response", (_request, response) => {
      resolve(response.statusCode);
      response.resume();
    });
    socket.on("error", () => resolve(undefined));
    socket.on("open", () => resolve(0));
  });

describe("the runtime channel", () => {
  it("refuses a connection without a runtime token", async () => {
    const fixture = await open();
    cleanup = fixture.close;
    expect(await refused(fixture.url)).toBe(401);
  });

  it("refuses a token for an agent outside the roster", async () => {
    const dir = mkdtempSync(join(tmpdir(), "runtime-channel-"));
    const tokenPath = join(dir, "tokens.json");
    const { token } = issueToken({ agent: "ghost", runtime: "dsh-ghost", path: tokenPath });
    const channel = createRuntimeChannel({ knownAgent: (id) => id === "fennel", tokenPath, log: silence });
    const server = createServer((_req, res) => res.end("ok"));
    server.on("upgrade", channel.handleUpgrade);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    cleanup = async () => {
      channel.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    };
    expect(await refused(`ws://127.0.0.1:${port}/api/runtimes/channel`, token)).toBe(403);
  });

  it("carries a call down and a reply back, then serves it on the adapter", async () => {
    const fixture = await open();
    cleanup = fixture.close;
    const { socket, next } = connect(fixture.url, fixture.token);
    fixture.clients.push(socket);
    await once(socket, "open");
    expect(await next()).toMatchObject({ type: "welcome", contract: 1 });

    const port = await waitFor(() => fixture.channel.portFor("fennel"));
    // the call is armed before the fetch, so a fast adapter cannot answer before the listener exists
    const call = next();
    const pending = fetch(`http://127.0.0.1:${port}/describe`);
    const message = await call;
    expect(message).toMatchObject({ type: "call", method: "GET", path: "/describe" });
    socket.send(
      JSON.stringify({
        type: "reply",
        id: message.id,
        status: 200,
        headers: { "content-type": "application/json" },
        body: Buffer.from(JSON.stringify({ contract: 1, agent: "fennel" })).toString("base64"),
      }),
    );
    const response = await pending;
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ contract: 1, agent: "fennel" });
  });

  it("pushes a plugin event to the adapter's event stream", async () => {
    const fixture = await open();
    cleanup = fixture.close;
    const { socket, next } = connect(fixture.url, fixture.token);
    fixture.clients.push(socket);
    await once(socket, "open");
    expect(await next()).toMatchObject({ type: "welcome" });
    const port = await waitFor(() => fixture.channel.portFor("fennel"));

    const response = await fetch(`http://127.0.0.1:${port}/events`);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body!.getReader();
    socket.send(
      JSON.stringify({ type: "event", event: "aviary/say", data: { sessionId: "s1", item: { id: "line-1", text: "hi" } } }),
    );
    const text = await readUntil(reader, "aviary/say");
    expect(text).toContain('"sessionId":"s1"');
    await reader.cancel();
  });

  it("unregisters the runtime when the socket closes", async () => {
    const fixture = await open();
    cleanup = fixture.close;
    const socket = new WebSocket(fixture.url, { headers: { authorization: `Bearer ${fixture.token}` } });
    fixture.clients.push(socket);
    await once(socket, "open");
    const port = await waitFor(() => fixture.channel.portFor("fennel"));
    expect(port).toBeGreaterThan(0);
    socket.close();
    await waitFor(() => (fixture.channel.connected("fennel") ? undefined : true));
    expect(fixture.channel.portFor("fennel")).toBeUndefined();
  });

  it("refuses a revoked token", async () => {
    const fixture = await open();
    cleanup = fixture.close;
    revokeTokens("fennel", fixture.tokenPath);
    expect(await refused(fixture.url, fixture.token)).toBe(401);
  });

  it("replaces an existing socket for the same runtime", async () => {
    const fixture = await open();
    cleanup = fixture.close;
    const first = connect(fixture.url, fixture.token);
    fixture.clients.push(first.socket);
    await once(first.socket, "open");
    await first.next();
    await waitFor(() => fixture.channel.portFor("fennel"));

    const gone = closed(first.socket);
    const second = connect(fixture.url, fixture.token);
    fixture.clients.push(second.socket);
    await once(second.socket, "open");
    expect(await gone).toMatchObject({ code: 4000 });
    expect(await second.next()).toMatchObject({ type: "welcome" });
    expect(await waitFor(() => fixture.channel.portFor("fennel"))).toBeGreaterThan(0);
    expect(fixture.channel.connected("fennel")).toBe(true);
  });

  it("closes a hello that claims another agent", async () => {
    const fixture = await open();
    cleanup = fixture.close;
    const { socket, next } = connect(fixture.url, fixture.token);
    fixture.clients.push(socket);
    await once(socket, "open");
    await next();
    const gone = closed(socket);
    socket.send(JSON.stringify({ type: "hello", contract: 1, agent: "coral" }));
    expect(await gone).toMatchObject({ code: 4001 });
  });

  it("closes a socket whose token is revoked on the lease", async () => {
    const fixture = await open({ heartbeatMs: 40 });
    cleanup = fixture.close;
    const { socket, next } = connect(fixture.url, fixture.token);
    fixture.clients.push(socket);
    await once(socket, "open");
    await next();
    const gone = closed(socket);
    revokeTokens("fennel", fixture.tokenPath);
    expect(await gone).toMatchObject({ code: 4003 });
  });

  it("disconnects a live runtime on demand with 4004 and drops its adapter", async () => {
    const fixture = await open();
    cleanup = fixture.close;
    const { socket, next } = connect(fixture.url, fixture.token);
    fixture.clients.push(socket);
    await once(socket, "open");
    await next();
    const port = await waitFor(() => fixture.channel.portFor("fennel"));
    expect(port).toBeGreaterThan(0);
    const gone = closed(socket);
    expect(fixture.channel.disconnect("fennel", "agent disabled")).toBe(true);
    expect(await gone).toMatchObject({ code: 4004, reason: "agent disabled" });
    expect(fixture.channel.connected("fennel")).toBe(false);
    expect(fixture.channel.portFor("fennel")).toBeUndefined();
    // a second disconnect has nothing left to close
    expect(fixture.channel.disconnect("fennel")).toBe(false);
    // and the adapter port is gone
    await expect(fetch(`http://127.0.0.1:${port}/describe`)).rejects.toThrow();
  });

  it("closes a live socket on the heartbeat when its agent is disabled", async () => {
    let allowed = true;
    const fixture = await open({ heartbeatMs: 40, knownAgent: (id) => allowed && id === "fennel" });
    cleanup = fixture.close;
    const { socket, next } = connect(fixture.url, fixture.token);
    fixture.clients.push(socket);
    await once(socket, "open");
    await next();
    await waitFor(() => fixture.channel.portFor("fennel"));
    const gone = closed(socket);
    allowed = false;
    expect(await gone).toMatchObject({ code: 4004 });
    // the client's close event can land before the server's own close handler drops the entry
    await waitFor(() => (fixture.channel.connected("fennel") ? undefined : true));
    expect(fixture.channel.connected("fennel")).toBe(false);
  });
});

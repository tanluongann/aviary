// @vitest-environment node
// The bridge's view of a connected plugin: reachability is the channel socket, and a slow `/describe`
// over a public link must not turn a live runtime into "unreachable" (which used to cache 30 s and
// produce a burst of 503s in the window).

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../server/fleet.mjs", () => ({
  fleet: () => ({ dsh: [{ id: "fennel", name: "Fennel", host: "agent-host" }], other: [] }),
}));

const { createRuntimeChannel } = await import("../server/runtime-channel.mjs");
const { issueToken } = await import("../server/runtime-tokens.mjs");
const { liveRows, pluginFor } = await import("../server/dsh.mjs");

const rows = [{ id: "s1", title: "one", updatedAt: "2026-12-14T00:00:00.000Z" }];

const waitFor = async <T>(probe: () => T | undefined, timeoutMs = 3000): Promise<T> => {
  const started = Date.now();
  for (;;) {
    const value = probe();
    if (value !== undefined) return value;
    if (Date.now() - started > timeoutMs) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

/** One connected runtime: a channel, a token, and a plugin that answers calls with configurable delays. */
const open = async () => {
  const dir = mkdtempSync(join(tmpdir(), "plugin-probe-"));
  const tokenPath = join(dir, "tokens.json");
  const { token } = issueToken({ agent: "fennel", runtime: "dsh-fennel", path: tokenPath });
  const channel = createRuntimeChannel({
    knownAgent: (id) => id === "fennel",
    tokenPath,
    log: { info() {}, warn() {} },
  });
  const server = createServer((_req, res) => res.end("ok"));
  server.on("upgrade", channel.handleUpgrade);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/runtimes/channel`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const waits: Record<string, number> = {};
  socket.on("message", (raw) => {
    const message = JSON.parse(String(raw)) as Record<string, unknown>;
    if (message.type !== "call") return;
    const path = String(message.path ?? "").split("?")[0];
    const body = path === "/describe" ? { contract: 1, primarySessionId: "s1" } : path === "/sessions" ? rows : undefined;
    if (body === undefined) return;
    const reply = () =>
      socket.send(
        JSON.stringify({
          type: "reply",
          id: message.id,
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from(JSON.stringify(body)).toString("base64"),
        }),
      );
    const wait = waits[path] ?? 0;
    if (wait) setTimeout(reply, wait);
    else reply();
  });
  await new Promise<void>((resolve) => socket.once("open", () => resolve()));
  await waitFor(() => channel.portFor("fennel"));
  cleanup = async () => {
    try {
      socket.terminate();
    } catch {
      /* already gone */
    }
    channel.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  };
  return { channel, waits };
};

describe("the bridge's plugin probe", () => {
  it("keeps the last good describe through a slow probe, and reads rows without one", async () => {
    const { channel, waits } = await open();

    const first = await pluginFor("fennel");
    expect(first).toMatchObject({ primarySessionId: "s1" });
    expect(first?.port).toBe(channel.portFor("fennel"));

    // A describe slower than the probe does not erase a runtime that already answered.
    waits["/describe"] = 250;
    const kept = await pluginFor("fennel", 50, true);
    expect(kept).toMatchObject({ primarySessionId: "s1" });
    expect(kept?.port).toBe(first?.port);

    // The store read goes to the channel adapter directly, so the slow describe does not block it.
    expect(await liveRows("fennel", 1000)).toEqual({ ok: true, rows });

    // A stalled list is a failed read, not an agent with no sessions (which would clear the cache).
    waits["/sessions"] = 250;
    expect(await liveRows("fennel", 50)).toEqual({ ok: false, rows: [] });
  });
});

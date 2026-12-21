// Regression tests for the DSH 0.3 canary: a symlinked profile workspace stores sessions under
// DSH's canonical workspace root, and a cold send must resume the named session (`resolveAgent`)
// instead of calling `create` (which in 0.3 only reuses a blank session and mints a new id).

import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { apply } from "../harness-plugin/lib/index.js";

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as import("node:net").AddressInfo;
      probe.close(() => resolve(port));
    });
  });

const storeDirName = (cwd: string) => `--${cwd.slice(1).replaceAll("/", "-")}--`;

type Message = { content: Array<{ type?: string; text?: string }> };
type FakeAgent = {
  id: string;
  status: string;
  followup(message: Message): void;
  steer(message: Message): void;
};

type Starts = {
  root: string;
  dshRoot: string;
  configuredWorkspace: string;
  realWorkspace: string;
  base: string;
  created: Array<{ sessionId: string; cwd?: string }>;
  resolved: string[];
  followups: Message[];
  live: Map<string, FakeAgent>;
  setResolve: (fn: ((sessionId: string) => Promise<unknown>) | undefined) => void;
  setCreateReturnsOther: (other: boolean) => void;
  request: (method: string, path: string, body?: unknown) => Promise<{ status: number; body: unknown }>;
  writeStoredSession: (id: string, where: "configured" | "canonical", text: string) => void;
  stop: () => Promise<void>;
};

const starts: Starts[] = [];

async function startPlugin(): Promise<Starts> {
  const root = mkdtempSync(join(tmpdir(), "dsh-plugin-resume-"));
  const profileDir = join(root, "profiles", "dusk");
  const realWorkspace = join(root, "workspace-real");
  mkdirSync(profileDir, { recursive: true });
  mkdirSync(realWorkspace, { recursive: true });
  const configuredWorkspace = join(root, "dusk");
  symlinkSync(realWorkspace, configuredWorkspace, "dir");

  const live = new Map<string, FakeAgent>();
  const created: Array<{ sessionId: string; cwd?: string }> = [];
  const resolved: string[] = [];
  const followups: Message[] = [];
  let resolveFn: ((sessionId: string) => Promise<unknown>) | undefined;
  let createReturnsOther = false;

  const agentFor = (id: string): FakeAgent => ({
    id,
    status: "idle",
    followup(message: Message) {
      followups.push(message);
    },
    steer(message: Message) {
      followups.push(message);
    },
  });

  const controller: Record<string, unknown> = {
    async create(requestShape: { sessionId: string; cwd?: string }) {
      created.push(requestShape);
      if (createReturnsOther) return { sessionId: "session-minted-by-create" };
      live.set(requestShape.sessionId, agentFor(requestShape.sessionId));
      return { sessionId: requestShape.sessionId };
    },
  };
  const syncResolve = () => {
    if (resolveFn) {
      controller.resolveAgent = (sessionId: string) => {
        resolved.push(sessionId);
        return resolveFn!(sessionId);
      };
    } else {
      delete controller.resolveAgent;
    }
  };

  const effects: Array<() => void> = [];
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    profileContext: { name: "dusk", dir: profileDir, home: root },
    get(name: string) {
      if (name === "agents") return { get: (id: string) => live.get(id) };
      if (name === "sessions") return { store: new Map() };
      if (name === "sessionController") return controller;
      return undefined;
    },
    effect(fn: () => unknown) {
      const release = fn();
      if (typeof release === "function") effects.push(release as () => void);
      return release;
    },
    on() {
      return () => {};
    },
  };

  const port = await freePort();
  apply(ctx, { port, host: "127.0.0.1" });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i += 1) {
    try {
      if ((await fetch(`${base}/describe`)).ok) break;
    } catch {
      /* not listening yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  const started: Starts = {
    root,
    dshRoot: root,
    configuredWorkspace,
    realWorkspace,
    base,
    created,
    resolved,
    followups,
    live,
    setResolve(fn) {
      resolveFn = fn;
      syncResolve();
    },
    setCreateReturnsOther(other) {
      createReturnsOther = other;
    },
    async request(method, path, body) {
      const response = await fetch(`${base}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const type = response.headers.get("content-type") ?? "";
      return { status: response.status, body: type.includes("json") ? await response.json() : await response.text() };
    },
    writeStoredSession(id, where, text) {
      const cwd = where === "canonical" ? realpathSync(realWorkspace) : configuredWorkspace;
      const dir = join(root, "sessions", storeDirName(cwd), id);
      mkdirSync(dir, { recursive: true });
      const events = [
        { type: "session/title", seq: 1, time: Date.now() - 4000, data: { title: `${id} title` } },
        { type: "user/message", seq: 2, time: Date.now() - 3000, data: { source: { kind: "user" }, content: [{ type: "text", text }] } },
        { type: "assistant/message", seq: 3, time: Date.now() - 2000, data: { message: { content: [{ type: "text", text: "old reply" }] } } },
      ];
      writeFileSync(
        join(dir, "session.v4.jsonl.zstd"),
        zstdCompressSync(Buffer.from(events.map((event) => JSON.stringify(event)).join("\n") + "\n")),
      );
    },
    async stop() {
      for (const release of effects) release();
      rmSync(root, { recursive: true, force: true });
    },
  };
  starts.push(started);
  return started;
}

afterEach(async () => {
  for (const started of starts.splice(0)) await started.stop();
});

describe("DSH 0.3 cold-session compatibility", () => {
  it("lists and reads sessions stored under both the configured and canonical workspace roots", async () => {
    const started = await startPlugin();
    expect(realpathSync(started.configuredWorkspace)).toBe(realpathSync(started.realWorkspace));
    expect(storeDirName(started.configuredWorkspace)).not.toBe(storeDirName(realpathSync(started.realWorkspace)));

    started.writeStoredSession("aviary-old-root", "configured", "old root message");
    started.writeStoredSession("aviary-canonical-root", "canonical", "canonical root message");

    const list = await started.request("GET", "/sessions");
    const rows = list.body as Array<{ id: string }>;
    expect(rows.map((row) => row.id)).toEqual(expect.arrayContaining(["aviary-old-root", "aviary-canonical-root"]));

    for (const [id, text] of [
      ["aviary-old-root", "old root message"],
      ["aviary-canonical-root", "canonical root message"],
    ] as const) {
      const read = await started.request("GET", `/sessions/${id}`);
      expect(read.status).toBe(200);
      expect(read.body).toMatchObject({ title: `${id} title` });
      expect((read.body as { items: Array<{ text: string }> }).items.map((item) => item.text)).toEqual([
        text,
        "old reply",
      ]);
    }
  });

  it("resumes a cold session under the canonical store through resolveAgent without calling create", async () => {
    const started = await startPlugin();
    const id = "aviary-canonical-send";
    started.writeStoredSession(id, "canonical", "before restart");
    started.setResolve(async (sessionId) => {
      expect(sessionId).toBe(id);
      // A resumed Agent carries the durable id; resolveAgent itself publishes it in a real host.
      return { agent: { id, status: "idle", followup(message: Message) { started.followups.push(message); }, steer() {} } };
    });

    const sent = await started.request("POST", `/sessions/${id}/messages`, { text: "after restart", mode: "turn" });
    expect(sent.status).toBe(200);
    expect(sent.body).toEqual({ accepted: true, mode: "turn" });
    expect(started.resolved).toEqual([id]);
    expect(started.created).toEqual([]);
    expect(started.followups).toHaveLength(1);
  });

  it("refuses a resolveAgent result for a different session instead of adopting it", async () => {
    const started = await startPlugin();
    const id = "aviary-wrong-resume";
    started.writeStoredSession(id, "canonical", "before");
    started.setResolve(async () => ({ agent: { id: "session-minted-elsewhere", status: "idle", followup() {}, steer() {} } }));

    const sent = await started.request("POST", `/sessions/${id}/messages`, { text: "hello", mode: "turn" });
    expect(sent.status).toBe(409);
    expect(sent.body).toMatchObject({ error: "this harness could not load that session" });
    expect(started.created).toEqual([]);
    expect(started.followups).toHaveLength(0);
  });

  it("rejects a legacy create that silently mints a different session", async () => {
    const started = await startPlugin();
    const id = "aviary-legacy-create";
    started.writeStoredSession(id, "configured", "before");
    started.setCreateReturnsOther(true);

    const sent = await started.request("POST", `/sessions/${id}/messages`, { text: "hello", mode: "turn" });
    expect(sent.status).toBe(409);
    expect(sent.body).toMatchObject({ error: "this harness could not load that session" });
    expect(started.created).toEqual([expect.objectContaining({ sessionId: id })]);
    expect(started.followups).toHaveLength(0);
  });

  it("keeps the older create path working when the host has no resolveAgent", async () => {
    const started = await startPlugin();
    const id = "aviary-legacy-ok";
    started.writeStoredSession(id, "configured", "before");

    const sent = await started.request("POST", `/sessions/${id}/messages`, { text: "hello", mode: "turn" });
    expect(sent.status).toBe(200);
    expect(started.created).toEqual([expect.objectContaining({ sessionId: id })]);
    expect(started.followups).toHaveLength(1);
  });
});

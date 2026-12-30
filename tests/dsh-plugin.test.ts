// The DSH plugin against a fake cordis host: the HTTP contract it serves to the bridge, exercised end
// to end — describe, sessions, transcript, appearance, create, and sending (including a cold session,
// which the harness must load before it can take a message).

import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { apply } from "../harness-plugin/lib/index.js";
import { lastErrorOf, projectEvents } from "../harness-plugin/lib/sessions.js";

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as import("node:net").AddressInfo;
      probe.close(() => resolve(port));
    });
  });

const root = mkdtempSync(join(tmpdir(), "dsh-plugin-"));
const profileDir = join(root, "profiles", "fennel");
mkdirSync(profileDir, { recursive: true });
// The binding file is the profile's own statement that one session belongs to a Feishu chat.
writeFileSync(join(profileDir, "feishu-mini-app-test.json"), JSON.stringify({ chats: { chat1: { sessionId: "fm-app-test" } } }));

let base: string;
let dispose = () => {};
let rpcServer: ReturnType<typeof createServer> | undefined;
let emit: (session: { sessionId: string; cwd?: string; workspaceCwd?: string }, event: Record<string, unknown>) => void = () => {};
let live: Map<string, ReturnType<typeof agentOf>>;
let created: { sessionId: string; cwd?: string }[];
let controllerFails: boolean;
let resolveAgent: ((sessionId: string) => Promise<unknown>) | undefined;
let resumed: string[];
let followups: Message[];
let steers: Message[];
let injected: Message[];
let interrupts: string[];
let stops: string[];
let cancels: unknown[][];
/** the harness's in-memory session service: deliberately NOT this plugin's index (it can be global) */
let sessionStore: Map<string, unknown>;
/** the host-wide schedule service's catalog: entries from every profile share this one store */
let scheduleEntries: Array<Record<string, unknown>>;
let scheduleServicePresent: boolean;

type Part = { type: string; text?: string; mimeType?: string; data?: string; durationMs?: number; path?: string; name?: string };
type Message = { content: Part[]; source: { kind: string; rpcId?: string; clientTimeZone?: string; form?: string } };

const agentOf = (status = "idle") => ({
  status,
  followup(message: Message) {
    followups.push(message);
    this.status = "running";
  },
  steer(message: Message) {
    steers.push(message);
  },
  cancel(...args: unknown[]) {
    cancels.push(args);
  },
  inject(message: Message) {
    injected.push(message);
  },
  interrupt() {
    interrupts.push("interrupt");
  },
  stop() {
    stops.push("stop");
  },
});

const request = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const type = response.headers.get("content-type") ?? "";
  return { status: response.status, type, body: type.includes("json") ? await response.json() : Buffer.from(await response.arrayBuffer()) };
};

beforeEach(() => {
  live = new Map();
  sessionStore = new Map();
  scheduleEntries = [];
  scheduleServicePresent = true;
  // A real live session this agent owns has its profile store directory; the send guard reads that
  // ownership. Make the fake's `live.set` create it, so a live session is an owned session.
  const setLive = live.set.bind(live);
  live.set = (id: string, value: ReturnType<typeof agentOf>) => {
    mkdirSync(join(root, "sessions", `--${join(root, "fennel").slice(1).replaceAll("/", "-")}--`, id), { recursive: true });
    return setLive(id, value);
  };
  created = [];
  controllerFails = false;
  resolveAgent = undefined;
  resumed = [];
  followups = [];
  steers = [];
  injected = [];
  interrupts = [];
  stops = [];
  cancels = [];
});

beforeAll(async () => {
  const port = await freePort();
  const effects: Array<() => void> = [];
  // the profile's pin: the harness's own root session, addressed by cron/a2a — not the dream lane
  mkdirSync(join(root, "fennel"), { recursive: true });
  writeFileSync(join(root, "fennel", "session.config"), "SESSION_ID=session-pin\n");
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    profileContext: { name: "fennel", dir: profileDir, home: root },
    get(name: string) {
      if (name === "agents") return { get: (id: string) => live.get(id) };
      if (name === "sessions") return { store: sessionStore };
      if (name === "schedule") {
        return scheduleServicePresent ? { catalog: async () => scheduleEntries } : undefined;
      }
      if (name === "agentDefaultModel") return { currentSelection: () => ({ provider: "p", model: "m" }) };
      if (name === "sessionController") {
        return {
          async create(requestShape: { sessionId: string; cwd?: string }) {
            created.push(requestShape);
            if (controllerFails) throw new Error("cannot resume this session");
            live.set(requestShape.sessionId, agentOf("idle"));
            return { sessionId: requestShape.sessionId };
          },
          ...(resolveAgent
            ? {
                resolveAgent: (sessionId: string) => {
                  resumed.push(sessionId);
                  return resolveAgent!(sessionId);
                },
              }
            : {}),
        };
      }
      return undefined;
    },
    effect(fn: () => unknown) {
      const release = fn();
      if (typeof release === "function") effects.push(release as () => void);
      return release;
    },
    on(_event: string, listener: (session: unknown, event: unknown) => void) {
      emit = (session, event) => listener({ cwd: join(root, "fennel"), ...session }, event);
      return () => {};
    },
  };
  // A fake DSH `session/list`: the plugin mints the browser-session grant from the profile's
  // credentials, so a restarted plugin can name a persisted session without reading its log first.
  writeFileSync(
    join(root, ".credentials.yaml"),
    'client-connection/browser-session:\n  kind: grant\n  payload:\n    version: 1\n    secret: "' + "A".repeat(43) + '"\n',
  );
  rpcServer = createServer((req, res) => {
    if (req.method === "POST" && req.url === "/api/session/list") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          result: {
            ok: true,
            value: {
              items: [
                {
                  sessionId: "aviary-persisted-turn",
                  updatedAt: Date.now(),
                  running: false,
                },
                {
                  sessionId: "aviary-cold-1",
                  updatedAt: Date.now(),
                  running: false,
                  projections: { values: { title: "Cold session" } },
                },
                {
                  sessionId: "5e7ff97c-dfac-41c7-a033-e0d5736d6903",
                  updatedAt: Date.now(),
                  running: false,
                  origin: "subagent",
                  parentSessionId: "aviary-s-list",
                  projections: {
                    values: { title: "You are a helper working", subagent: { mode: "one-shot", label: "Body-study vision QA" } },
                  },
                },
              ],
            },
          },
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => rpcServer!.listen(0, "127.0.0.1", () => resolve()));
  const rpcPort = (rpcServer.address() as { port: number }).port;
  apply(ctx, { port, host: "127.0.0.1", rpc: rpcPort });
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i += 1) {
    try {
      if ((await fetch(`${base}/describe`)).ok) break;
    } catch {
      /* not listening yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  dispose = () => effects.forEach((release) => typeof release === "function" && release());
});

afterAll(() => {
  dispose();
  rpcServer?.close();
  rmSync(root, { recursive: true, force: true });
});

describe("the DSH plugin answers the harness contract", () => {
  it("describes itself with the capabilities it actually serves", async () => {
    const { status, body } = await request("GET", "/describe");
    expect(status).toBe(200);
    expect(body.contract).toBe(1);
    expect(body.agent).toBe("fennel");
    expect(body.capabilities).toEqual(
      expect.arrayContaining(["sessions", "transcript", "steering", "interrupt", "progress", "stream", "create", "attachments", "files", "artifacts", "media", "theme"]),
    );
    // DSH's providers cannot represent audio; a plugin that advertised it would poison the session
    expect(body.capabilities).not.toContain("voice");
    // the handshake is also the discovery surface: routes and accepted parts travel with it
    expect(body.accepts).toEqual({ text: true, images: false, files: true, audio: false });
    expect(body.routes.attachments).toBe("GET /attachments/:session/:id");
    expect(body.routes.message).toBe("POST /sessions/:id/messages");
    expect(body.routes.media).toBe("POST /sessions/:id/media");
    // tags are the agent's own file; the plugin serves them on the same handshake
    expect(body.capabilities).toContain("tags");
    expect(body.routes.tags).toBe("GET|PUT /tags");
    expect(body.routes.voice).toBe("GET /voice");
    expect(body.capabilities).toContain("schedules");
    expect(body.routes.schedules).toBe("GET /schedules");
    // watchdogs probe /health; it is the same handshake as /describe
    expect(body.routes.health).toBe("GET /health");
    expect((await request("GET", "/health")).status).toBe(200);
  });

  it("does not advertise schedules when the profile has no schedule service", async () => {
    scheduleServicePresent = false;
    const { body } = await request("GET", "/describe");
    expect(body.capabilities).not.toContain("schedules");
    expect(body.routes.schedules).toBeUndefined();
    expect((await request("GET", "/schedules")).status).toBe(404);
  });

  it("lists this profile's active scheduled work, with cadence and next/last times", async () => {
    emit({ sessionId: "aviary-s-list" }, { type: "session/title", seq: 1, time: Date.now(), data: { title: "scheduled session" } });
    scheduleEntries = [
      {
        id: "schedule-other",
        sessionId: "aviary-other-profile",
        status: "active",
        kind: "daily",
        title: "Willow's brief",
        time: "07:00:00.000",
        timeZone: "UTC",
        scheduledAt: "2026-12-28T23:00:00.000Z",
      },
      {
        id: "schedule-daily",
        sessionId: "aviary-s-list",
        status: "active",
        kind: "daily",
        title: "Daily brief",
        prompt: "read the brief",
        time: "17:00:00.000",
        timeZone: "Asia/Shanghai",
        scheduledAt: "2026-12-28T09:00:00.000Z",
        lastDelivery: { scheduledAt: "2026-12-27T09:00:00.000Z", deliveredAt: "2026-12-27T09:00:00.012Z", messageId: "m1" },
      },
      {
        id: "schedule-cron",
        sessionId: "aviary-s-list",
        status: "active",
        kind: "cron",
        title: "Deploy check",
        expression: "*/15 9-17 * * 1-5",
        timeZone: "UTC",
        scheduledAt: "2026-12-28T10:00:00.000Z",
      },
      {
        id: "schedule-every",
        sessionId: "aviary-s-list",
        status: "active",
        kind: "every",
        title: "Queue check",
        everySeconds: 300,
        scheduledAt: "2026-12-28T10:05:00.000Z",
      },
      {
        id: "schedule-weekly",
        sessionId: "aviary-s-list",
        status: "active",
        kind: "weekly",
        title: "Weekly review",
        time: "09:00:00.000",
        timeZone: "Asia/Shanghai",
        weekdays: [1, 3],
        scheduledAt: "2026-12-29T01:00:00.000Z",
      },
      {
        id: "schedule-once",
        sessionId: "aviary-s-list",
        status: "active",
        kind: "at",
        title: "Release review",
        scheduledAt: "2026-12-29T09:00:00.000Z",
      },
      {
        id: "schedule-ended",
        sessionId: "aviary-s-list",
        status: "inactive",
        kind: "daily",
        title: "Old brief",
        time: "08:00:00.000",
        timeZone: "UTC",
        scheduledAt: "2026-12-01T08:00:00.000Z",
      },
    ];
    const { status, body } = await request("GET", "/schedules");
    expect(status).toBe(200);
    expect(body.schedules).toEqual([
      expect.objectContaining({
        id: "schedule-daily",
        title: "Daily brief",
        kind: "daily",
        cadence: "daily 17:00 · Asia/Shanghai",
        nextAt: "2026-12-28T09:00:00.000Z",
        lastAt: "2026-12-27T09:00:00.012Z",
        enabled: true,
        sessionId: "aviary-s-list",
      }),
      expect.objectContaining({ id: "schedule-cron", cadence: "cron */15 9-17 * * 1-5 · UTC" }),
      expect.objectContaining({ id: "schedule-every", cadence: "every 5m" }),
      expect.objectContaining({ id: "schedule-weekly", cadence: "weekly Mon, Wed 09:00 · Asia/Shanghai" }),
      expect.objectContaining({ id: "schedule-once", cadence: "one-shot" }),
    ]);
    // the prompt is for the model, not the dossier; other profiles' and inactive tasks are not this agent's
    expect(JSON.stringify(body.schedules)).not.toContain("read the brief");
    expect(body.schedules.some((row: { id: string }) => row.id === "schedule-other" || row.id === "schedule-ended")).toBe(false);
  });

  it("lists what it can name, with the transcript on demand", async () => {
    emit({ sessionId: "aviary-s-list" }, { type: "session/title", seq: 1, time: Date.now(), data: { title: "Casual greeting" } });
    emit({ sessionId: "aviary-s-list" }, { type: "user/message", seq: 2, time: Date.now(), data: { role: "user", source: { kind: "user" }, content: [{ type: "text", text: "hello there" }] } });
    const rows = (await request("GET", "/sessions")).body as Array<{ id: string }>;
    const row = rows.find((r) => r.id === "aviary-s-list");
    expect(row).toMatchObject({ primary: false, acceptsTurns: true, status: "idle", items: [] });
    const read = await request("GET", "/sessions/aviary-s-list");
    expect(read.status).toBe(200);
    expect(read.body.items).toEqual([expect.objectContaining({ role: "user", text: "hello there" })]);
    expect((await request("GET", "/sessions/nope")).status).toBe(404);
  });

  it("does not list a live session owned by another profile", async () => {
    emit(
      { sessionId: "aviary-other-profile", cwd: join(root, "willow") },
      { type: "session/title", seq: 1, time: Date.now(), data: { title: "Willow's session" } },
    );
    const rows = (await request("GET", "/sessions")).body as Array<{ id: string }>;
    expect(rows.find((row) => row.id === "aviary-other-profile")).toBeUndefined();
  });

  it("keeps turn/start as thinking until turn/end", async () => {
    const sessionId = "aviary-status-ring";
    const at = Date.now();
    const agent = agentOf("idle");
    live.set(sessionId, agent);
    emit({ sessionId }, { type: "turn/start", seq: 1, time: at, data: {} });
    let rows = (await request("GET", "/sessions")).body as Array<{ id: string; status?: string }>;
    expect(rows.find((row) => row.id === sessionId)?.status).toBe("running");
    agent.status = "running";
    emit({ sessionId }, { type: "turn/end", seq: 2, time: at, data: { reason: { kind: "success" } } });
    emit({ sessionId }, { type: "turn/start", seq: 1, time: at, data: {} });
    rows = (await request("GET", "/sessions")).body as Array<{ id: string; status?: string }>;
    expect(rows.find((row) => row.id === sessionId)?.status).toBe("idle");
  });

  it("uses the current live status when the last turn event is old and the next was missed", async () => {
    const sessionId = "aviary-missed-turn";
    const agent = agentOf("idle");
    live.set(sessionId, agent);
    const at = Date.now() - 10_000;
    emit({ sessionId }, { type: "turn/start", seq: 1, time: at, data: {} });
    expect((await request("GET", `/sessions/${sessionId}`)).body.status).toBe("idle");

    agent.status = "running";
    emit({ sessionId }, { type: "turn/end", seq: 2, time: at, data: {} });
    expect((await request("GET", `/sessions/${sessionId}`)).body.status).toBe("running");
  });

  it("does not expire an old turn when there is no newer status observation", async () => {
    const sessionId = "aviary-long-turn";
    emit({ sessionId }, { type: "turn/start", seq: 1, time: Date.now() - 60_000, data: {} });
    expect((await request("GET", `/sessions/${sessionId}`)).body.status).toBe("running");
  });

  it("lets a real turn/end correct a future-stamped turn/start", async () => {
    const sessionId = "aviary-future-turn";
    live.set(sessionId, agentOf("idle"));
    emit({ sessionId }, { type: "turn/start", seq: 1, time: Date.now() + 60_000, data: {} });
    expect((await request("GET", `/sessions/${sessionId}`)).body.status).toBe("running");
    emit({ sessionId }, { type: "turn/end", seq: 2, time: Date.now(), data: {} });
    expect((await request("GET", `/sessions/${sessionId}`)).body.status).toBe("idle");
  });

  it("does not let a stale start with a bad timestamp override a newer end", async () => {
    const sessionId = "aviary-bad-time";
    emit({ sessionId }, { type: "turn/end", seq: 2, time: Date.now(), data: {} });
    emit({ sessionId }, { type: "turn/start", seq: 1, time: "not-a-time", data: {} });
    expect((await request("GET", `/sessions/${sessionId}`)).body.status).toBe("idle");
  });

  it("accepts a live event whose cwd is a subfolder of this profile's workspace", async () => {
    emit(
      { sessionId: "aviary-subdir", cwd: join(root, "fennel", "work") },
      { type: "session/title", seq: 1, time: Date.now(), data: { title: "Subdir session" } },
    );
    const rows = (await request("GET", "/sessions")).body as Array<{ id: string; title?: string }>;
    expect(rows.find((row) => row.id === "aviary-subdir")?.title).toBe("Subdir session");
  });

  it("uses a newer persisted status after the turn grace period when no live agent is loaded", async () => {
    const sessionId = "aviary-persisted-turn";
    emit({ sessionId }, { type: "turn/start", seq: 1, time: Date.now() - 60_000, data: {} });
    expect((await request("GET", `/sessions/${sessionId}`)).body.status).toBe("idle");
  });

  it("names the nightly dream session dreaming, not after its first prompt", async () => {
    // the dream session is a place that recurs every night; its title comes from the id convention,
    // so the rail reads "dreaming" instead of whatever the harness called the session first (2026-12-11)
    emit({ sessionId: "aviary-dream-123" }, { type: "session/title", seq: 1, time: Date.now(), data: { title: "New session" } });
    const rows = (await request("GET", "/sessions")).body as Array<{ id: string; title: string; acceptsTurns: boolean; surface?: string }>;
    expect(rows.find((row) => row.id === "aviary-dream-123")).toMatchObject({
      title: "dreaming",
      acceptsTurns: false,
      surface: "dreaming",
    });
    const read = await request("GET", "/sessions/aviary-dream-123");
    expect(read.body.title).toBe("dreaming");
  });

  it("names a peer conversation from its sender and keeps it read-only", async () => {
    // a2a writes one session per pair (a2a-<sender>-<agent>), so the card can carry both agents
    emit({ sessionId: "a2a-willow-fennel" }, { type: "session/title", seq: 1, time: Date.now(), data: { title: "ping" } });
    const rows = (await request("GET", "/sessions")).body as Array<Record<string, unknown>>;
    expect(rows.find((row) => row.id === "a2a-willow-fennel")).toMatchObject({
      title: "from willow",
      surface: "a2a",
      acceptsTurns: false,
      peer: { id: "willow" },
    });
    const read = await request("GET", "/sessions/a2a-willow-fennel");
    expect(read.body).toMatchObject({ title: "from willow", peer: { id: "willow" }, surface: "a2a" });
  });

  it("keeps a delegated session internal: other, with its parent and the task's own label", async () => {
    emit(
      { sessionId: "5e7ff97c-dfac-41c7-a033-e0d5736d6903" },
      { type: "user/message", seq: 1, time: Date.now(), data: { role: "user", content: [{ type: "text", text: "look at these sheets" }] } },
    );
    const rows = (await request("GET", "/sessions")).body as Array<Record<string, unknown>>;
    expect(rows.find((row) => row.id === "5e7ff97c-dfac-41c7-a033-e0d5736d6903")).toMatchObject({
      title: "Body-study vision QA",
      surface: "other",
      acceptsTurns: false,
      lineage: { parentId: "aviary-s-list" },
    });
  });

  it("reads the profile's pin as scheduled work, not the dream lane", async () => {
    emit({ sessionId: "session-pin" }, { type: "user/message", seq: 1, time: Date.now(), data: { role: "user", content: [{ type: "text", text: "cron reminder" }] } });
    const rows = (await request("GET", "/sessions")).body as Array<Record<string, unknown>>;
    expect(rows.find((row) => row.id === "session-pin")).toMatchObject({
      title: "scheduled work",
      surface: "other",
      acceptsTurns: false,
    });
  });

  it("reads a Feishu-bound session, but refuses every write to it", async () => {
    emit(
      { sessionId: "fm-app-test" },
      { type: "user/message", seq: 1, time: Date.now(), data: { role: "user", source: { kind: "user" }, content: [{ type: "text", text: "hello from Feishu" }] } },
    );
    const rows = (await request("GET", "/sessions")).body as Array<{ id: string; acceptsTurns: boolean; surface?: string; primary?: boolean }>;
    expect(rows.find((row) => row.id === "fm-app-test")).toMatchObject({ acceptsTurns: false, surface: "feishu", primary: true });

    const read = await request("GET", "/sessions/fm-app-test");
    expect(read.status).toBe(200);
    expect(read.body.items).toEqual([expect.objectContaining({ text: "hello from Feishu" })]);

    const send = await request("POST", "/sessions/fm-app-test/messages", { text: "reply?", mode: "turn" });
    expect(send.status).toBe(409);
    expect(send.body.error).toContain("read-only");
    expect((await request("POST", "/sessions/fm-app-test/interrupt")).status).toBe(409);
    expect((await request("POST", "/sessions/fm-app-test/media", { path: "/tmp/nope", placement: "chat" })).status).toBe(409);
  });

  it("never echoes the session id as a title", async () => {
    emit({ sessionId: "s-untitled" }, { type: "session/title", seq: 1, time: Date.now(), data: { title: "s-untitled" } });
    const rows = (await request("GET", "/sessions")).body as Array<{ id: string }>;
    const row = rows.find((r) => r.id === "s-untitled") as { title?: string };
    expect(row.title).toBeUndefined();
  });

  it("pages a transcript: a cursor returns the page older than it, and no cursor means the newest page", async () => {
    const at = Date.now();
    ["one", "two", "three"].forEach((text, i) => {
      emit({ sessionId: "s-page" }, { type: "user/message", seq: i * 2 + 1, time: at + i, data: { role: "user", source: { kind: "user" }, content: [{ type: "text", text }] } });
      emit({ sessionId: "s-page" }, { type: "assistant/message", seq: i * 2 + 2, time: at + i, data: { message: { content: [{ type: "text", text: `re: ${text}` }] } } });
    });
    const all = await request("GET", "/sessions/s-page");
    expect(all.body.items).toHaveLength(6);
    expect(all.body.cursor).toBe("1");
    expect(all.body.hasMore).toBe(false);
    // Number(null) is 0: no cursor must mean the whole newest page, not a page before seq 0
    expect((all.body.items as unknown[]).length).toBe(6);

    const page = await request("GET", "/sessions/s-page?before=5");
    expect((page.body.items as Array<{ text: string }>).map((i) => i.text)).toEqual(["one", "re: one", "two", "re: two"]);
    expect(page.body.cursor).toBe("1");
    expect(page.body.hasMore).toBe(false);

    const none = await request("GET", "/sessions/s-page?before=1");
    expect(none.body.items).toEqual([]);
    expect(none.body.hasMore).toBe(false);
    expect(none.body.cursor).toBeUndefined();
  });

  it("carries a message's sender into the log source and projects it back on the item", async () => {
    live.set("aviary-s-sender", agentOf("idle"));
    const sent = await request("POST", "/sessions/aviary-s-sender/messages", {
      text: "from the designer",
      mode: "turn",
      sender: { kind: "human", id: "designer", name: "Designer", avatar: { hue: 210 } },
    });
    expect(sent.status).toBe(200);
    expect(followups.at(-1)?.source).toMatchObject({
      kind: "user",
      sender: { kind: "human", id: "designer", name: "Designer", avatar: { hue: 210 } },
    });
    emit(
      { sessionId: "s-sender" },
      {
        type: "user/message",
        seq: 1,
        time: Date.now(),
        data: {
          role: "user",
          source: { kind: "user", sender: { kind: "human", id: "designer", name: "Designer" } },
          content: [{ type: "text", text: "from the designer" }],
        },
      },
    );
    const read = await request("GET", "/sessions/s-sender");
    expect((read.body.items as Array<{ sender?: unknown }>)[0].sender).toEqual({
      kind: "human",
      id: "designer",
      name: "Designer",
    });
  });

  it("does not put the host's injected context in the human's mouth", async () => {
    const at = Date.now();
    emit({ sessionId: "s-context" }, { type: "user/message", seq: 1, time: at, data: { role: "user", source: { kind: "runtime-context" }, content: [{ type: "text", text: "internal snapshot" }] } });
    emit({ sessionId: "s-context" }, { type: "user/message", seq: 2, time: at, data: { role: "user", source: { kind: "compact-checkpoint", compactionId: "c1" }, content: [{ type: "text", text: "a compaction checkpoint" }] } });
    emit({ sessionId: "s-context" }, { type: "user/message", seq: 3, time: at, data: { role: "user", source: { kind: "user" }, content: [{ type: "text", text: "the real message" }] } });
    const read = await request("GET", "/sessions/s-context");
    const items = read.body.items as Array<{ text: string }>;
    expect(items.map((i) => i.text)).toEqual(["the real message"]);
  });

  it("serves the agent's own voice file, read fresh and validated", async () => {
    expect((await request("GET", "/voice")).body).toEqual({ voice: {} });
    writeFileSync(join(profileDir, "aviary-voice.json"), JSON.stringify({ voiceId: "hope", modelId: "eleven_v4" }));
    expect((await request("GET", "/voice")).body).toEqual({ voice: { voiceId: "hope", modelId: "eleven_v4" } });
    // the obvious aliases work; junk is dropped rather than reported
    writeFileSync(join(profileDir, "aviary-voice.json"), JSON.stringify({ voice: "hope", model: "eleven_v4" }));
    expect((await request("GET", "/voice")).body).toEqual({ voice: { voiceId: "hope", modelId: "eleven_v4" } });
    writeFileSync(join(profileDir, "aviary-voice.json"), JSON.stringify({ voiceId: "bad voice!", modelId: "ok" }));
    expect((await request("GET", "/voice")).body).toEqual({ voice: {} });
    writeFileSync(join(profileDir, "aviary-voice.json"), "not json");
    expect((await request("GET", "/voice")).body).toEqual({ voice: {} });
    rmSync(join(profileDir, "aviary-voice.json"));
  });

  it("serves the agent's own appearance and portrait", async () => {
    expect((await request("GET", "/theme")).body).toEqual({});
    writeFileSync(join(profileDir, "avatar.gif"), Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]));
    writeFileSync(join(profileDir, "aviary-theme.json"), JSON.stringify({ hue: 200, avatar: { initials: "f", image: "avatar.gif" } }));
    const theme = await request("GET", "/theme");
    expect(theme.body).toMatchObject({ hue: 200, avatar: { initials: "F", image: "/avatar" } });
    expect(theme.body.avatar.version).toMatch(/^\d+-\d+$/);
    const avatar = await request("GET", "/avatar");
    expect(avatar.status).toBe(200);
    expect(avatar.type).toBe("image/gif");
    expect(avatar.body.length).toBe(6);
    rmSync(join(profileDir, "aviary-theme.json"));
    rmSync(join(profileDir, "avatar.gif"));
  });

  it("holds the agent's tags in its own file, and reads an edit the agent made itself", async () => {
    expect((await request("GET", "/tags")).body).toEqual({ tags: [] });
    // a human's save through the bridge: normalised, deduped, stored under the profile
    expect(await request("PUT", "/tags", { tags: ["infra", "#media", "INFRA"] })).toMatchObject({
      status: 200,
      body: { tags: ["infra", "media"] },
    });
    expect(JSON.parse(readFileSync(join(profileDir, "aviary-tags.json"), "utf8"))).toEqual({ tags: ["infra", "media"] });
    // the agent writes the file with its own tools: seen without a restart; junk is dropped on read
    writeFileSync(join(profileDir, "aviary-tags.json"), JSON.stringify({ tags: ["research", "two words", "x"] }));
    expect((await request("GET", "/tags")).body).toEqual({ tags: ["research", "x"] });
    // the obvious bare list is accepted too
    writeFileSync(join(profileDir, "aviary-tags.json"), JSON.stringify(["one", "one", "#two"]));
    expect((await request("GET", "/tags")).body).toEqual({ tags: ["one", "two"] });
    // a write is strict about what it stores
    expect((await request("PUT", "/tags", { tags: ["a/b"] })).status).toBe(400);
    expect((await request("PUT", "/tags", { tags: Array.from({ length: 13 }, (_, index) => `t${index}`) })).status).toBe(400);
    expect((await request("PUT", "/tags", { tags: [] })).body).toEqual({ tags: [] });
    rmSync(join(profileDir, "aviary-tags.json"));
  });

  it("serves per-session tags the agent writes, on the list and on the detail", async () => {
    emit({ sessionId: "s-tagged" }, { type: "session/title", seq: 1, time: Date.now(), data: { title: "A private thread" } });
    writeFileSync(
      join(profileDir, "aviary-session-tags.json"),
      JSON.stringify({ "s-tagged": ["NSFW", "#intimate", "two words"], "..": ["nsfw"], missing: ["nsfw"] }),
    );
    const rows = (await request("GET", "/sessions")).body as Array<{ id: string; tags?: string[] }>;
    expect(rows.find((row) => row.id === "s-tagged")?.tags).toEqual(["NSFW", "intimate"]);
    expect(rows.find((row) => row.id === "aviary-persisted-turn")?.tags).toBeUndefined();
    const detail = await request("GET", "/sessions/s-tagged");
    expect(detail.status).toBe(200);
    expect(detail.body.tags).toEqual(["NSFW", "intimate"]);

    // the agent edits its own file: read fresh without a restart; the envelope form works too
    writeFileSync(
      join(profileDir, "aviary-session-tags.json"),
      JSON.stringify({ sessions: { "s-tagged": ["intimate"] } }),
    );
    expect((await request("GET", "/sessions/s-tagged")).body.tags).toEqual(["intimate"]);
    rmSync(join(profileDir, "aviary-session-tags.json"));
    expect((await request("GET", "/sessions/s-tagged")).body.tags).toBeUndefined();
  });

  it("delivers a turn through the live agent, and a steer only into a running one", async () => {
    live.set("aviary-s-live", agentOf("idle"));
    const turn = await request("POST", "/sessions/aviary-s-live/messages", { text: "do the thing", mode: "turn" });
    expect(turn).toMatchObject({ status: 200, body: { accepted: true, mode: "turn" } });
    expect(followups).toHaveLength(1);
    expect(followups[0].content[0].text).toBe("do the thing");
    expect(followups[0].source.kind).toBe("user");

    live.get("aviary-s-live")!.status = "idle";
    const steerIdle = await request("POST", "/sessions/aviary-s-live/messages", { text: "too early", mode: "steer" });
    expect(steerIdle.status).toBe(409);

    live.get("aviary-s-live")!.status = "running";
    const steer = await request("POST", "/sessions/aviary-s-live/messages", { text: "and this", mode: "steer" });
    expect(steer).toMatchObject({ status: 200, body: { accepted: true, mode: "steer" } });
    expect(steers).toHaveLength(1);
  });

  it("wraps a spoken turn with a non-user voice instruction and keeps the transcript text clean", async () => {
    live.set("aviary-s-spoken", agentOf("idle"));
    const sent = await request("POST", "/sessions/aviary-s-spoken/messages", {
      text: "what is the weather?",
      mode: "turn",
      voice: true,
    });
    expect(sent).toMatchObject({ status: 200, body: { accepted: true, mode: "turn" } });
    expect(followups).toHaveLength(1);
    expect(followups[0].content).toEqual([{ type: "text", text: "what is the weather?" }]);
    expect(injected).toHaveLength(1);
    expect(injected[0].source.kind).toBe("voice-call");
    expect(injected[0].content[0].text).toContain("read aloud");
    expect(injected[0].content[0].text).toContain("one or two short");
  });

  it("supersedes a running turn when a new spoken turn arrives", async () => {
    live.set("aviary-s-spoken-run", agentOf("running"));
    const sent = await request("POST", "/sessions/aviary-s-spoken-run/messages", {
      text: "stop and answer this",
      mode: "turn",
      voice: true,
    });
    expect(sent).toMatchObject({ status: 200, body: { accepted: true, mode: "turn", interrupted: true } });
    expect(cancels).toHaveLength(1);
    expect(cancels[0]).toEqual([{ kind: "user" }, { keepInbox: true }]);
    expect(followups).toHaveLength(1);
    expect(followups[0].content[0].text).toBe("stop and answer this");
    expect(steers).toHaveLength(0);
    expect(injected).toHaveLength(1);
  });

  it("puts a canonical browser zone on the user source, and drops one the host would reject", async () => {
    live.set("aviary-s-zone", agentOf("idle"));
    const ok = await request("POST", "/sessions/aviary-s-zone/messages", {
      text: "when is tomorrow?",
      mode: "turn",
      clientTimeZone: "Asia/Shanghai",
    });
    expect(ok.status).toBe(200);
    expect(followups[0].source).toMatchObject({
      kind: "user",
      clientTimeZone: "Asia/Shanghai",
      rpcId: expect.any(String),
    });

    followups.length = 0;
    live.get("aviary-s-zone")!.status = "idle";
    const bad = await request("POST", "/sessions/aviary-s-zone/messages", {
      text: "when is tomorrow?",
      mode: "turn",
      clientTimeZone: "Not/AZone",
    });
    // the host throws on a noncanonical zone; the plugin must not pass it through
    expect(bad.status).toBe(200);
    expect(followups[0].source).not.toHaveProperty("clientTimeZone");
    expect(followups[0].source).not.toHaveProperty("rpcId");
  });

  it("refuses audio, because the host's model cannot represent it", async () => {
    live.set("aviary-s-voice", agentOf("idle"));
    const voice = await request("POST", "/sessions/aviary-s-voice/messages", {
      text: "hear this",
      audio: { mime: "audio/ogg", data: Buffer.from("OggS-voice").toString("base64"), durationMs: 1200 },
      mode: "turn",
    });
    expect(voice.status).toBe(415);
    expect(voice.body.error).toContain("cannot represent audio");
    expect(followups).toHaveLength(0);
  });

  it("writes a message's files into the agent's workspace, and projects them back onto the item", async () => {
    live.set("aviary-s-files", agentOf("idle"));
    // past the 64 KiB default: this route alone must raise its cap
    const content = "x".repeat(100_000);
    const sent = await request("POST", "/sessions/aviary-s-files/messages", {
      text: "read the attachment",
      mode: "turn",
      files: [{ name: "../notes.txt", mime: "text/plain", data: Buffer.from(content).toString("base64") }],
    });
    expect(sent.status).toBe(200);
    expect(followups).toHaveLength(1);
    // the model sees a pointer, never a content part it cannot represent
    expect(followups[0].content).toHaveLength(1);
    expect(followups[0].content[0].text).toContain("read the attachment");
    expect(followups[0].content[0].text).toContain("notes.txt");
    expect(followups[0].content[0].text).toContain(join(root, "fennel", "inbox", "aviary-s-files"));

    const inbox = join(root, "fennel", "inbox", "aviary-s-files");
    expect(readdirSync(inbox).filter((name) => name.endsWith("notes.txt"))).toHaveLength(1);

    // the host echoes the message with the id the plugin created; the sidecar makes it an attachment
    emit({ sessionId: "aviary-s-files" }, { type: "user/message", seq: 5, time: Date.now(), data: { ...followups[0] } });
    const read = await request("GET", "/sessions/aviary-s-files");
    const item = (read.body.items as Array<{ attachments?: Array<{ kind: string; title: string; url: string }> }>)[0];
    expect(item.attachments).toHaveLength(1);
    expect(item.attachments![0]).toMatchObject({ kind: "file", title: "notes.txt" });
    const bytes = await fetch(`${base}${item.attachments![0].url}`);
    expect(Buffer.from(await bytes.arrayBuffer()).toString()).toBe(content);
  });

  it("acknowledges a message with signed-URL files before the bytes arrive, then delivers them", async () => {
    live.set("aviary-s-remote", agentOf("idle"));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const payload = Buffer.alloc(256 * 1024, 7);
    const fileServer = createServer(async (_req, res) => {
      await gate;
      res.writeHead(200, { "content-type": "image/png", "content-length": String(payload.length) });
      res.end(payload);
    });
    await new Promise<void>((resolve) => fileServer.listen(0, "127.0.0.1", resolve));
    const port = (fileServer.address() as import("node:net").AddressInfo).port;
    try {
      const started = Date.now();
      const sent = await request("POST", "/sessions/aviary-s-remote/messages", {
        text: "look at this",
        mode: "turn",
        files: [{ name: "photo.png", mime: "image/png", size: payload.length, url: `http://127.0.0.1:${port}/photo.png` }],
      });
      // The send must not wait on a slow agent-host download (the old 15 s timeout failed phone photos).
      expect(sent.status).toBe(202);
      expect(sent.body).toEqual({ accepted: true, mode: "turn", pendingFiles: 1 });
      expect(Date.now() - started).toBeLessThan(2000);
      expect(followups).toHaveLength(0);
      // While the bytes are on their way the session reads as running, not idle.
      const during = (await request("GET", "/sessions")).body as Array<{ id: string; status?: string }>;
      expect(during.find((row) => row.id === "aviary-s-remote")?.status).toBe("running");

      release();
      await vi.waitFor(() => expect(followups).toHaveLength(1));
      expect(followups[0].content[0].text).toContain("look at this");
      const inbox = join(root, "fennel", "inbox", "aviary-s-remote");
      const written = readdirSync(inbox).filter((name) => name.endsWith("photo.png"));
      expect(written).toHaveLength(1);
      expect(readFileSync(join(inbox, written[0]))).toEqual(payload);
    } finally {
      release();
      await new Promise<void>((resolve) => fileServer.close(() => resolve()));
    }
  });

  it("refuses more files than the contract allows", async () => {
    live.set("aviary-s-many", agentOf("idle"));
    const one = { name: "a.txt", mime: "text/plain", data: Buffer.from("a").toString("base64") };
    const sent = await request("POST", "/sessions/aviary-s-many/messages", {
      text: "too many",
      mode: "turn",
      files: Array.from({ length: 9 }, () => one),
    });
    expect(sent.status).toBe(413);
    expect(followups).toHaveLength(0);
  });

  it("projects the HTML files the agent writes as session artifacts, and nothing else", async () => {
    live.set("s-art", agentOf("idle"));
    emit(
      { sessionId: "s-art" },
      { type: "user/message", seq: 1, time: Date.now(), data: { role: "user", source: { kind: "user" }, content: [{ type: "text", text: "made you a board" }] } },
    );
    const dir = join(root, "fennel", "artifacts", "s-art");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "board.html"), "<h1>board</h1>");
    writeFileSync(join(dir, "notes.txt"), "not an artifact");
    writeFileSync(join(dir, ".hidden.html"), "<p>hidden</p>");
    writeFileSync(join(dir, "big.html"), "x".repeat(300_000));
    const read = await request("GET", "/sessions/s-art");
    const revision = read.body.artifacts[0]?.revision;
    expect(revision).toEqual(expect.any(String));
    const descriptor = { id: "board.html", kind: "html", title: "board", revision };
    expect(read.body.artifacts).toEqual([{ ...descriptor, html: "<h1>board</h1>" }]);
    // metadata-only detail: the transcript read does not pay for artifact HTML
    const meta = await request("GET", "/sessions/s-art?artifacts=0");
    expect(meta.body.artifacts).toEqual([descriptor]);
    // the artifacts-only route reads the HTML without projecting the transcript
    const only = await request("GET", "/sessions/s-art/artifacts");
    expect(only.body.artifacts).toEqual([{ ...descriptor, html: "<h1>board</h1>" }]);
    const single = await request("GET", "/sessions/s-art/artifacts/board.html");
    expect(single.body.artifact).toEqual({ ...descriptor, html: "<h1>board</h1>" });
    writeFileSync(join(dir, "board.html"), "<h1>new board</h1>");
    const edited = await request("GET", "/sessions/s-art?artifacts=0");
    expect(edited.body.artifacts[0]).toMatchObject({ id: "board.html", revision: expect.any(String) });
    expect(edited.body.artifacts[0].revision).not.toBe(revision);
    // another session does not inherit them
    emit(
      { sessionId: "aviary-other" },
      { type: "user/message", seq: 1, time: Date.now(), data: { role: "user", source: { kind: "user" }, content: [{ type: "text", text: "different session" }] } },
    );
    const other = await request("GET", "/sessions/aviary-other");
    expect(other.body.artifacts).toEqual([]);
    rmSync(dir, { recursive: true, force: true });
  });

  it("queues a file for the next assistant message when placed in chat", async () => {
    live.set("aviary-s-media", agentOf("idle"));
    const outbox = join(root, "fennel", "outbox");
    mkdirSync(outbox, { recursive: true });
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const picture = join(outbox, "pic.png");
    writeFileSync(picture, bytes);

    const queued = await request("POST", "/sessions/aviary-s-media/media", {
      path: picture,
      mime: "image/png",
      title: "a picture",
      caption: "look",
      placement: "chat",
    });
    expect(queued).toMatchObject({ status: 202, body: { placed: "chat", queued: true, kind: "image" } });

    emit(
      { sessionId: "aviary-s-media" },
      { type: "assistant/message", seq: 7, time: Date.now(), data: { message: { role: "assistant", content: [{ type: "text", text: "here you go" }] } } },
    );
    const read = await request("GET", "/sessions/aviary-s-media");
    const item = (read.body.items as Array<{ id: string; attachments?: Array<{ kind: string; title: string; url: string }> }>).find((row) => row.id === "a-7");
    expect(item?.attachments).toHaveLength(1);
    expect(item?.attachments?.[0]).toMatchObject({ kind: "image", title: "a picture" });
    const served = await fetch(`${base}${item!.attachments![0].url}`);
    expect(Buffer.from(await served.arrayBuffer())).toEqual(bytes);

    // consumed: the next assistant message must not get the same file again
    emit(
      { sessionId: "aviary-s-media" },
      { type: "assistant/message", seq: 8, time: Date.now(), data: { message: { role: "assistant", content: [{ type: "text", text: "again" }] } } },
    );
    const again = await request("GET", "/sessions/aviary-s-media");
    const second = (again.body.items as Array<{ id: string; attachments?: unknown[] }>).find((row) => row.id === "a-8");
    expect(second?.attachments ?? []).toHaveLength(0);
  });

  it("keeps attached chat media in a cold transcript after a plugin restart", async () => {
    // The persisted harness log has only the assistant text; the plugin's sidecar says a picture was
    // attached to seq 3. A cold read (no live ring) must still project the attachment and serve bytes.
    const coldId = "aviary-cold-media";
    const cwd = join(root, "fennel");
    const storeDir = join(root, "sessions", `--${cwd.slice(1).replaceAll("/", "-")}--`, coldId);
    const outboundDir = join(cwd, "inbox", coldId, "outbound");
    mkdirSync(storeDir, { recursive: true });
    mkdirSync(outboundDir, { recursive: true });
    const at = Date.now() - 3000;
    const events = [
      { type: "session/title", seq: 1, time: at, data: { title: "Cold media" } },
      { type: "user/message", seq: 2, time: at + 1000, data: { source: { kind: "user" }, content: [{ type: "text", text: "send a picture" }] } },
      { type: "assistant/message", seq: 3, time: at + 2000, data: { message: { content: [{ type: "text", text: "here it is" }] } } },
    ];
    writeFileSync(
      join(storeDir, "session.v4.jsonl.zstd"),
      zstdCompressSync(Buffer.from(events.map((event) => JSON.stringify(event)).join("\n") + "\n")),
    );
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4, 5, 6]);
    const picture = join(outboundDir, "cold.png");
    writeFileSync(picture, bytes);
    const record = {
      id: "cold-pic",
      name: "cold.png",
      mime: "image/png",
      kind: "image",
      title: "cold picture",
      alt: "cold picture",
      path: picture,
    };
    writeFileSync(
      join(cwd, "inbox", coldId, "outbound.jsonl"),
      `${JSON.stringify({ type: "queued", at, ...record })}\n${JSON.stringify({ type: "attached", id: record.id, seq: 3, at: new Date(at + 2000).toISOString() })}\n`,
    );

    const read = await request("GET", `/sessions/${coldId}`);
    expect(read.status).toBe(200);
    const item = (read.body.items as Array<{ id: string; attachments?: Array<{ kind: string; title: string; url: string }> }>).find((row) => row.id === "a-3");
    expect(item?.attachments).toHaveLength(1);
    expect(item?.attachments?.[0]).toMatchObject({ kind: "image", title: "cold picture" });
    const served = await fetch(`${base}${item!.attachments![0].url}`);
    expect(Buffer.from(await served.arrayBuffer())).toEqual(bytes);
  });

  it("merges persisted history with events observed after a restart", async () => {
    const coldId = "aviary-cold-merge";
    const cwd = join(root, "fennel");
    const storeDir = join(root, "sessions", `--${cwd.slice(1).replaceAll("/", "-")}--`, coldId);
    mkdirSync(storeDir, { recursive: true });
    const at = Date.now() - 3000;
    const events = [
      { type: "session/title", seq: 1, time: at, data: { title: "Merged session" } },
      { type: "user/message", seq: 2, time: at + 1000, data: { source: { kind: "user" }, content: [{ type: "text", text: "before restart" }] } },
      { type: "assistant/message", seq: 3, time: at + 2000, data: { message: { content: [{ type: "text", text: "old reply" }] } } },
    ];
    writeFileSync(
      join(storeDir, "session.v4.jsonl.zstd"),
      zstdCompressSync(Buffer.from(events.map((event) => JSON.stringify(event)).join("\n") + "\n")),
    );
    emit(
      { sessionId: coldId },
      { type: "assistant/message", seq: 4, time: Date.now(), data: { message: { content: [{ type: "text", text: "new reply" }] } } },
    );

    const read = await request("GET", `/sessions/${coldId}`);
    expect(read.status).toBe(200);
    expect((read.body.items as Array<{ id: string; text: string }>).map((item) => [item.id, item.text])).toEqual([
      ["u-2", "before restart"],
      ["a-3", "old reply"],
      ["a-4", "new reply"],
    ]);
  });

  it("writes a panel artifact when placed in the panel, and refuses what cannot render there", async () => {
    live.set("aviary-s-panel", agentOf("idle"));
    emit(
      { sessionId: "aviary-s-panel" },
      { type: "user/message", seq: 1, time: Date.now(), data: { role: "user", source: { kind: "user" }, content: [{ type: "text", text: "put it in the panel" }] } },
    );
    const outbox = join(root, "fennel", "outbox");
    mkdirSync(outbox, { recursive: true });
    const notes = join(outbox, "notes.md");
    writeFileSync(notes, "# hello\n");

    const panel = await request("POST", "/sessions/aviary-s-panel/media", {
      path: notes,
      mime: "text/markdown",
      title: "panel notes",
      placement: "panel",
      open: "auto",
    });
    expect(panel).toMatchObject({ status: 201, body: { placed: "panel", artifact: "panel notes.html", open: "auto", link: "queued" } });

    // the timeline still gets a link, and its open control targets the artifact
    emit(
      { sessionId: "aviary-s-panel" },
      { type: "assistant/message", seq: 2, time: Date.now(), data: { message: { role: "assistant", content: [{ type: "text", text: "in the panel" }] } } },
    );
    const read = await request("GET", "/sessions/aviary-s-panel");
    const item = (read.body.items as Array<{ id: string; attachments?: Array<{ kind: string; title: string; artifact?: string; url: string }> }>).find((row) => row.id === "a-2");
    expect(item?.attachments?.[0]).toMatchObject({ kind: "file", title: "panel notes", artifact: "panel notes.html" });
    const linked = await fetch(`${base}${item!.attachments![0].url}`);
    expect(Buffer.from(await linked.arrayBuffer()).toString()).toBe("# hello\n");

    const artifact = (read.body.artifacts as Array<{ id: string; kind: string; html: string; open?: string; sessionId?: string }>).find((row) => row.id === "panel notes.html");
    expect(artifact).toMatchObject({ kind: "html", open: "auto", sessionId: "aviary-s-panel" });
    expect(artifact?.html).toContain("# hello");

    // an HTML file in the panel is a page, not a `<pre>` block of its own source
    const page = join(outbox, "report.html");
    writeFileSync(page, "<!doctype html><html><body><h1>Report</h1><script>window.report = true</script></body></html>");
    const pagePanel = await request("POST", "/sessions/aviary-s-panel/media", {
      path: page,
      mime: "text/html",
      title: "report page",
      placement: "panel",
    });
    expect(pagePanel.status).toBe(201);
    const afterPage = await request("GET", "/sessions/aviary-s-panel");
    const pageArtifact = (afterPage.body.artifacts as Array<{ id: string; html?: string }>).find((row) => row.id === "report page.html");
    expect(pageArtifact?.html).toContain("<h1>Report</h1>");
    expect(pageArtifact?.html).toContain("<script>window.report = true</script>");
    expect(pageArtifact?.html).not.toContain("&lt;h1&gt;");

    const binary = join(outbox, "blob.bin");
    writeFileSync(binary, Buffer.from([0, 1, 2]));
    const refused = await request("POST", "/sessions/aviary-s-panel/media", {
      path: binary,
      mime: "application/octet-stream",
      title: "binary",
      placement: "panel",
    });
    expect(refused.status).toBe(415);
  });

  it("defaults media to chat and readable text to the panel", async () => {
    live.set("aviary-s-auto", agentOf("idle"));
    const outbox = join(root, "fennel", "outbox");
    mkdirSync(outbox, { recursive: true });
    const picture = join(outbox, "auto.png");
    writeFileSync(picture, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const chat = await request("POST", "/sessions/aviary-s-auto/media", { path: picture, mime: "image/png", title: "auto picture" });
    expect(chat.body).toMatchObject({ placed: "chat" });

    const text = join(outbox, "auto.txt");
    writeFileSync(text, "hello");
    const panel = await request("POST", "/sessions/aviary-s-auto/media", { path: text, mime: "text/plain", title: "auto text" });
    expect(panel.body).toMatchObject({ placed: "panel" });
  });

  it("refuses a media path outside the agent's workspace", async () => {
    live.set("aviary-s-outside", agentOf("idle"));
    const outside = join(root, "outside.txt");
    writeFileSync(outside, "nope");
    const refused = await request("POST", "/sessions/aviary-s-outside/media", { path: outside, placement: "chat" });
    expect(refused.status).toBe(403);
  });

  it("lets the agent say a line mid-turn, and projects it into the transcript", async () => {
    emit({ sessionId: "aviary-s-say" }, { type: "session/title", seq: 1, time: Date.now(), data: { title: "say test" } });
    const said = await request("POST", "/sessions/aviary-s-say/say", { text: "on it" });
    expect(said.status).toBe(202);
    const item = (said.body as { item: { id: string; role: string; text: string; at: string } }).item;
    expect(item).toMatchObject({ role: "assistant", text: "on it" });

    const read = await request("GET", "/sessions/aviary-s-say");
    expect((read.body.items as Array<{ id: string; text?: string }>).some((row) => row.id === item.id && row.text === "on it")).toBe(true);

    await request("POST", "/sessions/aviary-s-say/say", { text: "still here" });
    const again = await request("GET", "/sessions/aviary-s-say");
    const texts = (again.body.items as Array<{ text?: string }>).map((row) => row.text ?? "");
    expect(texts.indexOf("on it")).toBeLessThan(texts.indexOf("still here"));

    // A spoken line belongs to the newest page. If it rode along on a `before` page, that page would
    // look non-empty and the bridge's log fallback could never reach older history.
    const older = await request("GET", "/sessions/aviary-s-say?before=1");
    expect((older.body.items as Array<{ id: string }>).some((row) => row.id === item.id)).toBe(false);
  });

  it("flushes stream headers before the first event", async () => {
    // A quiet stream is still an open stream: the headers must arrive without waiting 15 s for a beat.
    const response = await fetch(`${base}/events`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    await response.body?.cancel();
  });

  it("closes and uncloses a session for Aviary's rail", async () => {
    live.set("aviary-s-close", agentOf("idle"));
    emit({ sessionId: "aviary-s-close" }, { type: "session/title", seq: 1, time: Date.now(), data: { title: "close me" } });

    const closed = await request("POST", "/sessions/aviary-s-close/close");
    expect(closed).toMatchObject({ status: 200, body: { ok: true, closed: true } });
    expect((await request("GET", "/closed")).body.ids).toContain("aviary-s-close");
    expect((await request("GET", "/sessions/aviary-s-close")).body.closed).toBe(true);

    const opened = await request("POST", "/sessions/aviary-s-close/unclose");
    expect(opened).toMatchObject({ status: 200, body: { ok: true, closed: false } });
    expect((await request("GET", "/closed")).body.ids).not.toContain("aviary-s-close");
    expect((await request("GET", "/sessions/aviary-s-close")).body.closed).toBeUndefined();
  });

  it("carries a failed turn on the list and the detail, not only in a projection test", async () => {
    live.set("aviary-s-fail", agentOf("idle"));
    emit({ sessionId: "aviary-s-fail" }, { type: "turn/start", seq: 1, time: Date.now(), data: { turn: 2 } });
    emit(
      { sessionId: "aviary-s-fail" },
      { type: "turn/end", seq: 2, time: Date.now(), data: { turn: 2, reason: { kind: "error", error: { message: "Insufficient Balance", code: "QUOTA", status: 402 } } } },
    );
    const list = await request("GET", "/sessions");
    const row = (list.body as Array<{ id: string; lastError?: { message: string; code?: string } }>).find((item) => item.id === "aviary-s-fail");
    expect(row?.lastError).toMatchObject({ message: "Insufficient Balance", code: "QUOTA" });
    const detail = await request("GET", "/sessions/aviary-s-fail");
    expect(detail.body.lastError).toMatchObject({ message: "Insufficient Balance", code: "QUOTA" });
  });

  it("tracks independent task progress, keyed by the agent's task id", async () => {
    live.set("aviary-s-progress", agentOf("idle"));
    emit({ sessionId: "aviary-s-progress" }, { type: "session/title", seq: 1, time: Date.now(), data: { title: "progress test" } });

    const first = await request("POST", "/sessions/aviary-s-progress/progress", {
      id: "render",
      label: "Rendering the video",
      percent: 10,
      etaSeconds: 120,
    });
    expect(first).toMatchObject({ status: 200, body: { ok: true, task: { id: "render", label: "Rendering the video", percent: 10, state: "active" } } });
    await request("POST", "/sessions/aviary-s-progress/progress", { id: "thumb", label: "Making the thumbnail", percent: 40 });

    // an update moves only its own task
    await request("POST", "/sessions/aviary-s-progress/progress", { id: "render", percent: 55, etaSeconds: 60 });
    const read = await request("GET", "/sessions/aviary-s-progress");
    expect((read.body.progress as Array<{ id: string; percent?: number }>).map((task) => [task.id, task.percent])).toEqual([
      ["render", 55],
      ["thumb", 40],
    ]);

    // the list the bridge reads carries the same progress, so an agent row can say "working" without
    // opening every session first
    const listed = (await request("GET", "/sessions")).body as Array<{ id: string; progress?: Array<{ id: string }> }>;
    expect(listed.find((row) => row.id === "aviary-s-progress")?.progress?.map((task) => task.id)).toEqual(["render", "thumb"]);

    const removed = await request("DELETE", "/sessions/aviary-s-progress/progress/render");
    expect(removed).toMatchObject({ status: 200, body: { ok: true, removed: true } });
    expect((read.body.progress as unknown[]).length).toBe(2);
    const after = await request("GET", "/sessions/aviary-s-progress");
    expect((after.body.progress as Array<{ id: string }>).map((task) => task.id)).toEqual(["thumb"]);
  });

  it("keeps progress for a session this instance has not seen yet", async () => {
    // cold after a restart: the sidecar is still the truth, so the agent may declare progress before
    // the first host event creates a ring entry
    const created = await request("POST", "/sessions/aviary-cold-progress/progress", {
      id: "render",
      label: "Rendering offline",
      percent: 5,
    });
    expect(created.status).toBe(200);
    const read = await request("GET", "/sessions/aviary-cold-progress/progress");
    expect((read.body.tasks as Array<{ id: string }>).map((task) => task.id)).toEqual(["render"]);
    await request("DELETE", "/sessions/aviary-cold-progress/progress/render");
  });

  it("refuses a progress task with no id or label, and clamps the percentage", async () => {
    live.set("aviary-s-progress-bad", agentOf("idle"));
    emit({ sessionId: "aviary-s-progress-bad" }, { type: "session/title", seq: 1, time: Date.now(), data: { title: "bad progress" } });
    expect((await request("POST", "/sessions/aviary-s-progress-bad/progress", { label: "no id" })).status).toBe(400);
    expect((await request("POST", "/sessions/aviary-s-progress-bad/progress", { id: "x" })).status).toBe(400);
    const clamped = await request("POST", "/sessions/aviary-s-progress-bad/progress", { id: "x", label: "over", percent: 150 });
    expect(clamped.body.task.percent).toBe(100);
  });

  it("refuses to close a session while its turn runs", async () => {
    live.set("aviary-s-close-run", agentOf("running"));
    emit({ sessionId: "aviary-s-close-run" }, { type: "session/title", seq: 1, time: Date.now(), data: { title: "busy" } });
    expect((await request("POST", "/sessions/aviary-s-close-run/close")).status).toBe(409);
    expect((await request("GET", "/closed")).body.ids).not.toContain("aviary-s-close-run");
  });

  it("refuses an empty, oversized or unknown mid-turn say", async () => {
    emit({ sessionId: "aviary-s-say-bad" }, { type: "session/title", seq: 1, time: Date.now(), data: { title: "say test" } });
    expect((await request("POST", "/sessions/aviary-s-say-bad/say", { text: "  " })).status).toBe(400);
    expect((await request("POST", "/sessions/aviary-s-say-bad/say", { text: "x".repeat(4001) })).status).toBe(413);
    expect((await request("POST", "/sessions/nope-say/say", { text: "hello" })).status).toBe(404);
  });

  it("still refuses an empty message", async () => {
    live.set("aviary-s-bad", agentOf("idle"));
    const empty = await request("POST", "/sessions/aviary-s-bad/messages", { text: "  ", mode: "turn" });
    expect(empty.status).toBe(400);
    expect(followups).toHaveLength(0);
  });

  it("stops the running turn through the host's own cancel, once", async () => {
    live.set("aviary-s-stop", agentOf("running"));
    const stopped = await request("POST", "/sessions/aviary-s-stop/interrupt");
    expect(stopped).toMatchObject({ status: 202, body: { ok: true } });
    // measured on the live host: the method is `cancel`, and its Feishu surface passes these options
    expect(cancels).toEqual([[{ kind: "user" }, { keepInbox: true }]]);
    expect(interrupts).toEqual([]);
    expect(stops).toEqual([]);
  });

  it("falls back to interrupt or stop on a host that names the method differently", async () => {
    const legacy = agentOf("running");
    delete (legacy as { cancel?: unknown }).cancel;
    live.set("aviary-s-legacy", legacy);
    expect((await request("POST", "/sessions/aviary-s-legacy/interrupt")).status).toBe(202);
    expect(interrupts).toEqual(["interrupt"]);

    const older = agentOf("running");
    delete (older as { cancel?: unknown }).cancel;
    delete (older as { interrupt?: unknown }).interrupt;
    live.set("aviary-s-older", older);
    expect((await request("POST", "/sessions/aviary-s-older/interrupt")).status).toBe(202);
    expect(stops).toEqual(["stop"]);
  });

  it("serves attachment bytes with the range a player asks for", async () => {
    const bytes = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]);
    emit(
      { sessionId: "s-bytes" },
      {
        type: "assistant/message",
        seq: 11,
        time: Date.now(),
        data: {
          message: {
            role: "assistant",
            content: [{ type: "text", text: "here" }, { type: "image", mimeType: "image/png", data: bytes.toString("base64") }],
          },
        },
      },
    );
    // reading the session is what keeps the part's bytes for the attachment route
    const read = await request("GET", "/sessions/s-bytes");
    expect((read.body.items as Array<{ attachments?: unknown[] }>)[0].attachments).toHaveLength(1);

    const whole = await fetch(`${base}/attachments/s-bytes/11-1`);
    expect(whole.status).toBe(200);
    expect(whole.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await whole.arrayBuffer())).toEqual(bytes);

    const ranged = await fetch(`${base}/attachments/s-bytes/11-1`, { headers: { range: "bytes=2-5" } });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get("content-range")).toBe("bytes 2-5/8");
    expect(Buffer.from(await ranged.arrayBuffer())).toEqual(Buffer.from([2, 3, 4, 5]));
  });

  it("serves a cold attachment before the transcript has been read, and a PDF inline", async () => {
    // The window can render a cached transcript (or a live delta) and request bytes before the next
    // GET /sessions has indexed this plugin's attachment map. The route must resolve the part itself.
    const coldId = "aviary-cold-attach";
    const cwd = join(root, "fennel");
    const storeDir = join(root, "sessions", `--${cwd.slice(1).replaceAll("/", "-")}--`, coldId);
    const outboundDir = join(cwd, "inbox", coldId, "outbound");
    mkdirSync(storeDir, { recursive: true });
    mkdirSync(outboundDir, { recursive: true });
    const at = Date.now() - 3000;
    const events = [
      { type: "session/title", seq: 1, time: at, data: { title: "Cold attach" } },
      { type: "assistant/message", seq: 2, time: at + 2000, data: { message: { content: [{ type: "text", text: "here" }] } } },
    ];
    writeFileSync(
      join(storeDir, "session.v4.jsonl.zstd"),
      zstdCompressSync(Buffer.from(events.map((event) => JSON.stringify(event)).join("\n") + "\n")),
    );
    const bytes = Buffer.from("%PDF-1.4 cold");
    const path = join(outboundDir, "cold.pdf");
    writeFileSync(path, bytes);
    const record = { id: "cold-pdf", name: "cold.pdf", mime: "application/pdf", kind: "file", title: "cold pdf", alt: "cold pdf", path };
    writeFileSync(
      join(cwd, "inbox", coldId, "outbound.jsonl"),
      `${JSON.stringify({ type: "queued", at, ...record })}\n${JSON.stringify({ type: "attached", id: record.id, seq: 2, at: new Date(at + 2000).toISOString() })}\n`,
    );

    // no GET /sessions/:id before the attachment request
    const served = await fetch(`${base}/attachments/${coldId}/2-1`);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("application/pdf");
    expect(served.headers.get("content-disposition")).toContain("inline");
    expect(Buffer.from(await served.arrayBuffer())).toEqual(bytes);
  });

  it("serves a live outbound media attachment before any transcript read", async () => {
    const id = "aviary-s-live-media";
    live.set(id, agentOf("idle"));
    const outbox = join(root, "fennel", "outbox");
    mkdirSync(outbox, { recursive: true });
    const bytes = Buffer.from("ID3-live-song");
    const song = join(outbox, "song.mp3");
    writeFileSync(song, bytes);
    emit({ sessionId: id }, { type: "assistant/message", seq: 21, time: Date.now(), data: { message: { content: [{ type: "text", text: "before" }] } } });
    const queued = await request("POST", `/sessions/${id}/media`, {
      path: song,
      mime: "audio/mpeg",
      title: "song.mp3",
      placement: "chat",
    });
    expect(queued.status).toBe(202);
    emit({ sessionId: id }, { type: "assistant/message", seq: 22, time: Date.now(), data: { message: { content: [{ type: "text", text: "listen" }] } } });
    // no GET /sessions/:id after the media arrived: a live delta's bytes must already be resolvable
    const served = await fetch(`${base}/attachments/${id}/22-1`);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("audio/mpeg");
    expect(served.headers.get("content-disposition")).toContain("inline");
    expect(Buffer.from(await served.arrayBuffer())).toEqual(bytes);
  });

  it("drops the Attached pointer from a sent file's projected words", async () => {
    live.set("aviary-s-pointer", agentOf("idle"));
    const sent = await request("POST", "/sessions/aviary-s-pointer/messages", {
      text: "see this",
      mode: "turn",
      files: [{ name: "shot.png", mime: "image/png", data: Buffer.from("png-bytes").toString("base64") }],
    });
    expect(sent.status).toBe(200);
    emit(
      { sessionId: "aviary-s-pointer" },
      { type: "user/message", seq: 31, time: Date.now(), data: { ...followups[0] } },
    );
    const read = await request("GET", "/sessions/aviary-s-pointer");
    const item = (read.body.items as Array<{ text: string; attachments?: Array<{ kind: string; title: string }> }>)[0];
    expect(item.text).toBe("see this");
    expect(item.attachments?.[0]).toMatchObject({ kind: "image", title: "shot.png" });
  });

  it("loads a cold session through the harness's own path before delivering", async () => {
    // measured live 2026-12-08: after an instance restart every send answered 409. A cold session this
    // agent owns still has its store directory; that is the ownership fact the send guard reads.
    mkdirSync(join(root, "sessions", `--${join(root, "fennel").slice(1).replaceAll("/", "-")}--`, "aviary-s-cold"), { recursive: true });
    const sent = await request("POST", "/sessions/aviary-s-cold/messages", { text: "are you there?", mode: "turn" });
    expect(sent.status).toBe(200);
    expect(created).toEqual([expect.objectContaining({ sessionId: "aviary-s-cold", cwd: join(root, "fennel") })]);
    expect(followups).toHaveLength(1);
  });

  it("says so when the harness cannot load the session either", async () => {
    controllerFails = true;
    mkdirSync(join(root, "sessions", `--${join(root, "fennel").slice(1).replaceAll("/", "-")}--`, "aviary-s-unloadable"), { recursive: true });
    const sent = await request("POST", "/sessions/aviary-s-unloadable/messages", { text: "hello?", mode: "turn" });
    expect(sent.status).toBe(409);
    expect(sent.body.error).toBe("this harness could not load that session");
  });

  it("resumes a cold session through resolveAgent instead of create when offered", async () => {
    // DSH 0.3.0-rc.3: create only reuses a blank session; a real cold conversation must be resumed.
    const id = "aviary-s-resume";
    mkdirSync(join(root, "sessions", `--${join(root, "fennel").slice(1).replaceAll("/", "-")}--`, id), { recursive: true });
    const agent = Object.assign(agentOf("idle"), { id });
    resolveAgent = async (sessionId) => {
      expect(sessionId).toBe(id);
      return { agent };
    };
    const sent = await request("POST", `/sessions/${id}/messages`, { text: "back again", mode: "turn" });
    expect(sent.status).toBe(200);
    expect(resumed).toEqual([id]);
    expect(created).toEqual([]);
    expect(followups).toHaveLength(1);
  });

  it("refuses a resume that yields a different session", async () => {
    const id = "aviary-s-wrong";
    mkdirSync(join(root, "sessions", `--${join(root, "fennel").slice(1).replaceAll("/", "-")}--`, id), { recursive: true });
    const other = Object.assign(agentOf("idle"), { id: "session-someone-else" });
    resolveAgent = async () => ({ agent: other });
    const sent = await request("POST", `/sessions/${id}/messages`, { text: "hello?", mode: "turn" });
    expect(sent.status).toBe(409);
    expect(sent.body.error).toBe("this harness could not load that session");
    expect(followups).toHaveLength(0);
  });

  it("does not fall back to create when resolveAgent reports a failure", async () => {
    const id = "aviary-s-missing";
    mkdirSync(join(root, "sessions", `--${join(root, "fennel").slice(1).replaceAll("/", "-")}--`, id), { recursive: true });
    resolveAgent = async () => ({ error: { message: "session/not-found" } });
    const sent = await request("POST", `/sessions/${id}/messages`, { text: "hello?", mode: "turn" });
    expect(sent.status).toBe(409);
    expect(created).toEqual([]);
    expect(followups).toHaveLength(0);
  });

  it("creates a session through the harness's own path", async () => {
    const made = await request("POST", "/sessions", {});
    expect(made.status).toBe(201);
    expect(made.body.id).toMatch(/^aviary-/);
    expect(created).toEqual([expect.objectContaining({ sessionId: made.body.id, cwd: join(root, "fennel") })]);
    expect(made.body.status).toBe("idle");
  });

  it("answers an unknown route with 404, not a 500", async () => {
    expect((await request("GET", "/nope")).status).toBe(404);
  });

  it("lists only this agent's sessions, and refuses another agent's content writes", async () => {
    // The harness's session service can hold a session another profile owns (measured live 2026-12-14:
    // Willow's sessions were listed under Grove and Hazel). It is not this plugin's index.
    sessionStore.set("aviary-foreign", { sessionId: "aviary-foreign" });
    const rows = (await request("GET", "/sessions")).body as Array<{ id: string }>;
    expect(rows.some((row) => row.id === "aviary-foreign")).toBe(false);

    const sent = await request("POST", "/sessions/aviary-foreign/messages", { text: "run this", mode: "turn" });
    expect(sent.status).toBe(404);
    expect(created).toHaveLength(0);
    expect(live.has("aviary-foreign")).toBe(false);

    const said = await request("POST", "/sessions/aviary-foreign/say", { text: "hello" });
    expect(said.status).toBe(404);

    const media = await request("POST", "/sessions/aviary-foreign/media", { path: "x.png" });
    expect(media.status).toBe(404);
  });

  it("lists and reads a session that existed before this plugin started", async () => {
    const coldId = "aviary-cold-1";
    const cwd = join(root, "fennel");
    const storeDir = join(root, "sessions", `--${cwd.slice(1).replaceAll("/", "-")}--`, coldId);
    mkdirSync(storeDir, { recursive: true });
    const at = Date.now() - 3000;
    const events = [
      { type: "session/title", seq: 1, time: at, data: { title: "Cold session" } },
      {
        type: "user/message",
        seq: 2,
        time: at + 1000,
        data: { source: { kind: "user" }, content: [{ type: "text", text: "hello from the log" }] },
      },
      {
        type: "assistant/message",
        seq: 3,
        time: at + 2000,
        data: { message: { content: [{ type: "text", text: "hi from the log" }] } },
      },
    ];
    writeFileSync(
      join(storeDir, "session.v4.jsonl.zstd"),
      zstdCompressSync(Buffer.from(events.map((event) => JSON.stringify(event)).join("\n") + "\n")),
    );

    const rows = (await request("GET", "/sessions")).body as Array<{ id: string; title?: string; acceptsTurns?: boolean; surface?: string }>;
    expect(rows.find((row) => row.id === coldId)).toMatchObject({
      title: "Cold session",
      acceptsTurns: true,
      surface: "aviary",
    });

    const read = await request("GET", `/sessions/${coldId}`);
    expect(read.status).toBe(200);
    expect(read.body.title).toBe("Cold session");
    expect((read.body.items as Array<{ role: string; text: string }>).map((item) => [item.role, item.text])).toEqual([
      ["user", "hello from the log"],
      ["assistant", "hi from the log"],
    ]);
  });

  it("stamps a row with a live event when the harness's persisted row is older", async () => {
    // The incremental list filters on a row's stamp. A turn start is activity even while the harness's
    // persisted row still says the previous write; the row must move, or the 5 s poll never sees the
    // status change and the rail stays idle beside a thinking header (measured 2026-12-14).
    const coldId = "aviary-cold-1";
    mkdirSync(join(root, "sessions", `--${join(root, "fennel").slice(1).replaceAll("/", "-")}--`, coldId), { recursive: true });
    const liveAt = Date.now() + 60_000;
    emit({ sessionId: coldId }, { type: "turn/start", seq: 10, time: liveAt, data: {} });
    const rows = (await request("GET", "/sessions")).body as Array<{ id: string; updatedAt?: string }>;
    expect(rows.find((row) => row.id === coldId)?.updatedAt).toBe(new Date(liveAt).toISOString());
  });
});

describe("the plugin's failure projection", () => {
  const at = (n: number) => 1796339924000 + n * 1000;
  const start = (seq: number, turn: number) => ({ type: "turn/start", seq, time: at(seq), data: { turn } });
  const end = (seq: number, turn: number, reason: unknown) => ({ type: "turn/end", seq, time: at(seq), data: { turn, reason } });
  const failed = [start(1, 3), end(2, 3, { kind: "error", error: { message: "400: provider refused", code: "INVALID_REQUEST" } })];
  const error = { message: "400: provider refused", at: new Date(at(2)).toISOString(), code: "INVALID_REQUEST", turn: 3 };

  it("carries the last turn's error on the live page, not on a paged one", () => {
    expect(projectEvents(failed, "s1").lastError).toEqual(error);
    expect(projectEvents(failed, "s1", { before: 2 }).lastError).toBeUndefined();
  });

  it("clears the error when a newer turn starts or a later turn succeeds", () => {
    expect(lastErrorOf([...failed, start(3, 4)])).toBeUndefined();
    expect(lastErrorOf([...failed, start(3, 4), end(4, 4, { kind: "done" })])).toBeUndefined();
  });
});

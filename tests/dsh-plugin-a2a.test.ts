// @vitest-environment node
// The DSH plugin's Aviary communication adapter: hub-delivered requests map into a pair session,
// lifecycle events go back to the hub with provenance, and the local agent-facing routes proxy the
// hub with the plugin's runtime token (the agent never handles another agent's identity).

import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { apply } from "../harness-plugin/lib/index.js";

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as import("node:net").AddressInfo;
      probe.close(() => resolve(port));
    });
  });

const root = mkdtempSync(join(tmpdir(), "dsh-plugin-a2a-"));
const profileDir = join(root, "profiles", "fennel");
mkdirSync(join(root, "fennel"), { recursive: true });
mkdirSync(profileDir, { recursive: true });
writeFileSync(join(profileDir, "session.config"), "SESSION_ID=session-pin\n");

type Message = { content: Array<{ type: string; text?: string }>; source?: { kind?: string; sender?: unknown } };
type Agent = {
  status: string;
  followup(message: Message): void;
  steer(message: Message): void;
  cancel?(...args: unknown[]): void;
};

let base = "";
let hubBase = "";
let dispose = () => {};
let live = new Map<string, Agent>();
let followups: Message[] = [];
let steers: Message[] = [];
let emitEvent: (session: { sessionId: string }, event: Record<string, unknown>) => void = () => {};
let created: Array<{ sessionId: string; cwd?: string }> = [];
let hubCalls: Array<{ method: string; path: string; auth?: string; body: any }> = [];
let hubReply: (method: string, path: string, body?: any) => { status: number; body: unknown } = () => ({
  status: 200,
  body: { ok: true },
});
let hubServer: ReturnType<typeof createServer>;

const agentOf = (status = "idle"): Agent => ({
  status,
  followup(message) {
    followups.push(message);
    this.status = "running";
  },
  steer(message) {
    steers.push(message);
  },
  cancel() {},
});

const request = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const type = response.headers.get("content-type") ?? "";
  return { status: response.status, body: type.includes("json") ? await response.json() : Buffer.from(await response.arrayBuffer()) };
};

const waitFor = async <T>(probe: () => T | undefined, timeoutMs = 1500): Promise<T> => {
  const started = Date.now();
  for (;;) {
    const found = probe();
    if (found !== undefined) return found;
    if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for the hub call");
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
};

beforeEach(() => {
  live = new Map();
  followups = [];
  steers = [];
  created = [];
  hubCalls = [];
  hubReply = () => ({ status: 200, body: { ok: true } });
});

beforeAll(async () => {
  const port = await freePort();
  const hubPort = await freePort();
  hubBase = `http://127.0.0.1:${hubPort}`;
  hubServer = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body: unknown;
      try {
        body = raw ? JSON.parse(raw) : undefined;
      } catch {
        body = raw;
      }
      const path = req.url ?? "/";
      hubCalls.push({ method: req.method ?? "GET", path, auth: req.headers.authorization, body });
      const result = hubReply(req.method ?? "GET", path, body);
      res.writeHead(result.status, { "content-type": "application/json" });
      res.end(JSON.stringify(result.body));
    });
  });
  await new Promise<void>((resolve) => hubServer.listen(hubPort, "127.0.0.1", () => resolve()));

  const effects: Array<() => void> = [];
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    profileContext: { name: "fennel", dir: profileDir, home: root },
    get(name: string) {
      if (name === "agents") return { get: (id: string) => live.get(id) };
      if (name === "sessionController") {
        return {
          async create(requestShape: { sessionId: string; cwd?: string }) {
            created.push(requestShape);
            live.set(requestShape.sessionId, agentOf("idle"));
            return { sessionId: requestShape.sessionId };
          },
          async resolveAgent(sessionId: string) {
            const agent = live.get(sessionId);
            return agent ? { agent } : { error: { message: "not loaded" } };
          },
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
      emitEvent = (session, event) => listener(session, event);
      return () => {};
    },
  };
  apply(ctx, { port, host: "127.0.0.1", bridge: hubBase, token: "avr_test_token" });
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i += 1) {
    try {
      if ((await fetch(`${base}/describe`)).ok) break;
    } catch {
      /* not listening yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  dispose = () => effects.forEach((release) => typeof release === "function" && release());
});

afterAll(() => {
  dispose();
  hubServer?.close();
  rmSync(root, { recursive: true, force: true });
});

describe("the DSH Aviary communication adapter", () => {
  it("advertises the adapter capability and routes on /describe", async () => {
    const { status, body } = await request("GET", "/describe");
    expect(status).toBe(200);
    expect(body.capabilities).toContain("a2a");
    expect(body.routes.a2aRequests).toBe("POST /a2a/requests");
    expect(body.routes.a2aToPerson).toBe("POST /a2a/to-person");
    expect(body.routes.a2aSend).toBe("POST /a2a/send");
    expect(body.routes.a2aReply).toBe("POST /a2a/requests/:id/reply");
    expect(body.a2a).toMatchObject({ contract: 1, completion: ["explicit", "turn_end"] });
  });

  it("delivers an inbound request into a pair session, is idempotent, and reports started and turn-end completion", async () => {
    const inbound = await request("POST", "/a2a/requests", {
      request: {
        id: "req_in_1",
        requester: { kind: "agent", id: "dusk" },
        target: { kind: "agent", id: "fennel" },
        intent: "message",
        topics: ["avatar"],
        state: "queued",
      },
      message: { kind: "request", parts: [{ type: "text", text: "please check the avatar" }] },
    });
    expect(inbound.status).toBe(202);
    expect(inbound.body).toMatchObject({ accepted: true, requestId: "req_in_1", state: "delivered" });
    expect(created).toContainEqual({ sessionId: "a2a-dusk-fennel", cwd: join(root, "fennel") });
    expect(followups).toHaveLength(1);
    const prompt = followups[0].content[0].text ?? "";
    expect(prompt).toContain("[Aviary request req_in_1]");
    expect(prompt).toContain("from: agent:dusk");
    expect(prompt).toContain("please check the avatar");
    // The prompt names a command the agent can actually type: the `aviary` client by its real path.
    expect(prompt).toMatch(/python3 \S+\/aviary\.py reply req_in_1 --text "<final answer>"/);
    expect(prompt).not.toMatch(/\ba2a (reply|progress|agents)\b/);
    expect(followups[0].source).toMatchObject({ kind: "user", sender: { kind: "agent", id: "dusk" } });

    const again = await request("POST", "/a2a/requests", {
      request: { id: "req_in_1", requester: { kind: "agent", id: "dusk" } },
      message: { parts: [{ type: "text", text: "duplicate" }] },
    });
    expect(again.status).toBe(202);
    expect(again.body).toMatchObject({ accepted: true, duplicate: true });
    expect(followups).toHaveLength(1);

    // The pair session is classified as a2a and read-only in the Aviary contract.
    const rows = (await request("GET", "/sessions")).body as Array<Record<string, unknown>>;
    expect(rows.find((row) => row.id === "a2a-dusk-fennel")).toMatchObject({
      surface: "a2a",
      acceptsTurns: false,
      title: "from dusk",
    });

    emitEvent({ sessionId: "a2a-dusk-fennel" }, { type: "turn/start", seq: 10, time: Date.now(), data: {} });
    const started = await waitFor(() =>
      hubCalls.find((call) => call.path === "/api/a2a/runtime/requests/req_in_1/state" && call.body?.state === "started"),
    );
    expect(started.auth).toBe("Bearer avr_test_token");
    expect(started.body).toMatchObject({ state: "started", provenance: "harness" });

    emitEvent(
      { sessionId: "a2a-dusk-fennel" },
      {
        type: "assistant/message",
        seq: 11,
        time: Date.now(),
        data: { message: { content: [{ type: "text", text: "The avatar is ready." }] } },
      },
    );
    emitEvent({ sessionId: "a2a-dusk-fennel" }, { type: "turn/end", seq: 12, time: Date.now(), data: { reason: { kind: "success" } } });
    const completed = await waitFor(() =>
      hubCalls.find((call) => call.path === "/api/a2a/runtime/requests/req_in_1/state" && call.body?.state === "completed"),
    );
    expect(completed.body).toMatchObject({
      state: "completed",
      provenance: "turn_end",
      result: { text: "The avatar is ready." },
    });
  });

  it("manages A2A sessions by purpose: lists, reuses fresh ones, creates new ones, and rotates closed ones", async () => {
    const send = (id: string, purpose: string, sender = "dusk") =>
      request("POST", "/a2a/requests", {
        request: {
          id,
          requester: { kind: "agent", id: sender },
          target: { kind: "agent", id: "fennel" },
          intent: "message",
          topics: [purpose],
          threadId: `thr_${purpose}`,
          metadata: { purpose },
        },
        thread: { id: `thr_${purpose}`, metadata: { purpose } },
        message: { kind: "request", parts: [{ type: "text", text: `work for ${purpose}` }] },
      });

    const first = await send("req_purpose_1", "avatar");
    expect(first.status).toBe(202);
    expect(created).toContainEqual({ sessionId: "a2a-dusk-fennel-avatar", cwd: join(root, "fennel") });
    expect(followups.at(-1)?.content[0].text).toContain("purpose: avatar");

    // A second request for the same purpose reuses the fresh open session instead of creating one.
    const second = await send("req_purpose_2", "avatar");
    expect(second.status).toBe(202);
    expect(created.filter((entry) => entry.sessionId === "a2a-dusk-fennel-avatar")).toHaveLength(1);
    expect(followups).toHaveLength(2);

    // A different purpose gets its own session.
    const third = await send("req_purpose_3", "fleet");
    expect(third.status).toBe(202);
    expect(created).toContainEqual({ sessionId: "a2a-dusk-fennel-fleet", cwd: join(root, "fennel") });

    const listed = await request("GET", "/a2a/sessions");
    expect(listed.status).toBe(200);
    expect(listed.body.sessions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "a2a-dusk-fennel-avatar", senderId: "dusk", purpose: "avatar", threadId: "thr_avatar" }),
        expect.objectContaining({ id: "a2a-dusk-fennel-fleet", purpose: "fleet" }),
      ]),
    );
    const rows = (await request("GET", "/sessions")).body as Array<Record<string, unknown>>;
    expect(rows.find((row) => row.id === "a2a-dusk-fennel-avatar")).toMatchObject({
      title: "from dusk · avatar",
      threadId: "thr_avatar",
    });

    // Closing the purpose session makes the next request for that purpose create a fresh one.
    const avatarAgent = live.get("a2a-dusk-fennel-avatar");
    if (avatarAgent) avatarAgent.status = "idle";
    const close = await request("POST", "/sessions/a2a-dusk-fennel-avatar/close", {});
    expect(close.status).toBe(200);
    const fourth = await send("req_purpose_4", "avatar");
    expect(fourth.status).toBe(202);
    expect(created).toContainEqual({ sessionId: "a2a-dusk-fennel-avatar-2", cwd: join(root, "fennel") });
  });

  it("takes any sender id the hub admits: the session name encodes it, every surface names the sender", async () => {
    const send = (id: string, sender: string) =>
      request("POST", "/a2a/requests", {
        request: { id, requester: { kind: "agent", id: sender }, target: { kind: "agent", id: "fennel" }, intent: "message" },
        message: { kind: "request", parts: [{ type: "text", text: `from ${sender}` }] },
      });

    // A deployment admin token, an agent with a dotted id, and an id that already reads like an escape.
    for (const [sender, token] of [
      ["aviary-ops", "aviary_2dops"],
      ["builder.x", "builder_2ex"],
      ["stats_2d", "stats_5f2d"],
    ]) {
      const inbound = await send(`req_id_${token}`, sender);
      expect(inbound.status).toBe(202);
      expect(inbound.body).toMatchObject({ accepted: true, state: "delivered" });
      expect(created).toContainEqual({ sessionId: `a2a-${token}-fennel`, cwd: join(root, "fennel") });
      expect(followups.at(-1)?.source).toMatchObject({ kind: "user", sender: { kind: "agent", id: sender } });
      expect(followups.at(-1)?.content[0].text).toContain(`from: agent:${sender}`);
    }
    expect(new Set(created.map((entry) => entry.sessionId)).size).toBe(3);

    const listed = await request("GET", "/a2a/sessions");
    expect(listed.body.sessions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "a2a-aviary_2dops-fennel", senderId: "aviary-ops" }),
        expect.objectContaining({ id: "a2a-builder_2ex-fennel", senderId: "builder.x" }),
        expect.objectContaining({ id: "a2a-stats_5f2d-fennel", senderId: "stats_2d" }),
      ]),
    );
    const rows = (await request("GET", "/sessions")).body as Array<Record<string, unknown>>;
    expect(rows.find((row) => row.id === "a2a-aviary_2dops-fennel")).toMatchObject({ surface: "a2a", acceptsTurns: false, title: "from aviary-ops" });
    expect(rows.find((row) => row.id === "a2a-builder_2ex-fennel")).toMatchObject({ title: "from builder.x" });
    expect(rows.find((row) => row.id === "a2a-stats_5f2d-fennel")).toMatchObject({ title: "from stats_2d" });

    // A second request from the same sender lands in the same pair session.
    const createdSoFar = created.length;
    expect((await send("req_id_again", "aviary-ops")).status).toBe(202);
    expect(created).toHaveLength(createdSoFar);

    // What the hub would never admit is still refused, before any session exists.
    const refused = await request("POST", "/a2a/requests", {
      request: { id: "req_id_bad", requester: { kind: "agent", id: "bad sender" } },
      message: { parts: [{ type: "text", text: "no" }] },
    });
    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({ error: "unsupported sender id" });
    expect(created).toHaveLength(createdSoFar);
  });

  it("lets the agent explicitly reply to a request, overriding the turn-end fallback", async () => {
    const inbound = await request("POST", "/a2a/requests", {
      request: {
        id: "req_in_2",
        requester: { kind: "agent", id: "willow" },
        target: { kind: "agent", id: "fennel" },
        intent: "message",
      },
      message: { parts: [{ type: "text", text: "long running work" }] },
    });
    expect(inbound.status).toBe(202);
    const reply = await request("POST", "/a2a/requests/req_in_2/reply", { text: "explicit final" });
    expect(reply.status).toBe(200);
    const reported = await waitFor(() =>
      hubCalls.find((call) => call.path === "/api/a2a/runtime/requests/req_in_2/state" && call.body?.state === "completed"),
    );
    expect(reported.body).toMatchObject({
      state: "completed",
      provenance: "explicit",
      result: { text: "explicit final" },
    });
    const before = hubCalls.length;
    emitEvent({ sessionId: "a2a-willow-fennel" }, { type: "turn/end", seq: 20, time: Date.now(), data: { reason: { kind: "success" } } });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(hubCalls.length).toBe(before);
  });

  it("proxies agent send/reply/progress/status/threads to the hub with the runtime token", async () => {
    hubReply = (method, path) => {
      if (method === "POST" && path === "/api/a2a/runtime/messages") {
        return {
          status: 202,
          body: { requestId: "req_out", messageId: "msg_out", threadId: "thr_out", state: "queued", duplicate: false },
        };
      }
      if (method === "GET" && path === "/api/a2a/runtime/requests/req_out") {
        return { status: 200, body: { request: { id: "req_out", state: "delivered" }, messages: [] } };
      }
      if (method === "GET" && path.startsWith("/api/a2a/runtime/threads")) {
        return { status: 200, body: { threads: [{ id: "thr_out" }] } };
      }
      if (method === "POST" && path.endsWith("/state")) {
        return { status: 200, body: { request: { id: "req_out", state: "progress" } } };
      }
      return { status: 404, body: { error: "no such path" } };
    };
    const sent = await request("POST", "/a2a/send", { to: "willow", text: "hello", topics: ["avatar"], clientId: "c-out" });
    expect(sent.status).toBe(202);
    expect(sent.body).toMatchObject({ requestId: "req_out", state: "queued" });
    expect(hubCalls.find((call) => call.path === "/api/a2a/runtime/messages")?.body).toMatchObject({
      to: "willow",
      text: "hello",
      clientId: "c-out",
    });
    expect(hubCalls.find((call) => call.path === "/api/a2a/runtime/messages")?.auth).toBe("Bearer avr_test_token");
    // A line to a person passes through with the chat it names; the plugin is not the authorizer.
    const toPerson = await request("POST", "/a2a/send", { to: { kind: "human", id: "avery" }, text: "hi", sessionId: "aviary_chat_7" });
    expect(toPerson.status).toBe(202);
    expect(hubCalls.filter((call) => call.path === "/api/a2a/runtime/messages").at(-1)?.body).toMatchObject({
      to: { kind: "human", id: "avery" },
      text: "hi",
      sessionId: "aviary_chat_7",
    });

    const status = await request("GET", "/a2a/requests/req_out");
    expect(status.status).toBe(200);
    expect(status.body.request).toMatchObject({ id: "req_out", state: "delivered" });

    const threads = await request("GET", "/a2a/threads?limit=5");
    expect(threads.body.threads).toEqual([{ id: "thr_out" }]);
    expect(hubCalls.some((call) => call.path === "/api/a2a/runtime/threads?limit=5")).toBe(true);

    const progress = await request("POST", "/a2a/requests/req_out/progress", { label: "rendering", percent: 25 });
    expect(progress.status).toBe(200);
    expect(hubCalls.find((call) => call.path === "/api/a2a/runtime/requests/req_out/state" && call.body?.state === "progress")?.body).toMatchObject({
      state: "progress",
      progress: { label: "rendering", percent: 25 },
    });
  });

  it("forwards the administration API with the runtime token, and nothing else", async () => {
    hubReply = (method, path) => {
      if (method === "PATCH" && path === "/api/admin/a2a/policy") {
        return { status: 200, body: { policy: { enabled: false } } };
      }
      if (method === "GET" && path === "/api/admin") {
        return { status: 200, body: { principal: { id: "fennel", admin: true } } };
      }
      return { status: 403, body: { error: "this token does not name an agent admin" } };
    };
    hubCalls.length = 0;
    const guide = await request("POST", "/a2a/admin", { method: "GET", path: "/api/admin" });
    expect(guide.status).toBe(200);
    expect(guide.body.principal).toMatchObject({ id: "fennel", admin: true });
    expect(hubCalls.find((call) => call.path === "/api/admin")?.auth).toBe("Bearer avr_test_token");

    const edit = await request("POST", "/a2a/admin", {
      method: "PATCH",
      path: "/api/admin/a2a/policy",
      body: { enabled: false },
    });
    expect(edit.status).toBe(200);
    expect(hubCalls.find((call) => call.path === "/api/admin/a2a/policy")).toMatchObject({
      method: "PATCH",
      body: { enabled: false },
      auth: "Bearer avr_test_token",
    });

    // advertised beside the other agent-facing routes
    expect((await request("GET", "/describe")).body.routes.a2aAdmin).toBe("POST /a2a/admin");

    // anything that is not the administration API stays inside the plugin
    const before = hubCalls.length;
    for (const path of [
      "/api/a2a/runtime/messages",
      "/api/me",
      "/api/admin/../../me",
      "/api/admin/%2e%2e/me",
      "/api/admin?x=1",
      "https://elsewhere.example/api/admin",
      "/api/adminx",
    ]) {
      const refused = await request("POST", "/a2a/admin", { method: "POST", path, body: {} });
      expect(refused.status, path).toBe(400);
    }
    expect((await request("POST", "/a2a/admin", { method: "TRACE", path: "/api/admin" })).status).toBe(400);
    expect(hubCalls.length).toBe(before);
  });

  it("proxies the agent directory and uploads workspace files on send", async () => {
    hubReply = (method, path) => {
      if (method === "GET" && path === "/api/a2a/runtime/directory") {
        return { status: 200, body: { contract: 1, self: { id: "fennel" }, agents: [{ id: "willow", canMessage: true }] } };
      }
      if (method === "POST" && path === "/api/a2a/runtime/uploads") {
        return {
          status: 201,
          body: {
            id: "upload_1",
            upload: { url: "/api/a2a/runtime/uploads/upload_1/content", method: "PUT", headers: { "content-type": "text/plain" } },
          },
        };
      }
      if (method === "PUT" && path === "/api/a2a/runtime/uploads/upload_1/content") {
        return { status: 200, body: { id: "upload_1", status: "pending" } };
      }
      if (method === "POST" && path === "/api/a2a/runtime/uploads/upload_1/complete") {
        return {
          status: 200,
          body: { id: "file_1", objectId: "file_1", name: "hello.txt", mime: "text/plain", size: 2 },
        };
      }
      if (method === "POST" && path === "/api/a2a/runtime/messages") {
        return { status: 202, body: { requestId: "req_file", state: "queued", threadId: "thr_file" } };
      }
      return { status: 404, body: { error: "no such path" } };
    };
    const directory = await request("GET", "/a2a/agents");
    expect(directory.status).toBe(200);
    expect(directory.body.agents[0]).toMatchObject({ id: "willow", canMessage: true });
    expect(hubCalls.some((call) => call.path === "/api/a2a/runtime/directory")).toBe(true);

    writeFileSync(join(root, "fennel", "hello.txt"), "hi");
    const sent = await request("POST", "/a2a/send", { to: "willow", text: "take this", files: [{ path: "hello.txt" }] });
    expect(sent.status).toBe(202);
    const uploaded = hubCalls.find((call) => call.path === "/api/a2a/runtime/uploads");
    expect(uploaded?.body).toMatchObject({ name: "hello.txt", mime: "text/plain", size: 2 });
    expect(hubCalls.some((call) => call.method === "PUT" && call.path === "/api/a2a/runtime/uploads/upload_1/content")).toBe(true);
    const messages = hubCalls.find((call) => call.path === "/api/a2a/runtime/messages");
    expect(messages?.body.files).toEqual([
      expect.objectContaining({ objectId: "file_1", name: "hello.txt", mime: "text/plain", size: 2 }),
    ]);
    // A missing file names both the path asked for and where it was looked for, not a bare 404.
    const missing = await request("POST", "/a2a/send", { to: "willow", text: "none", files: [{ path: "not-here.txt" }] });
    expect(missing.status).toBe(404);
    expect(missing.body.error).toContain("no such file: not-here.txt");
    expect(missing.body.error).toContain("inside the workspace");
  });

  it("shares an HTML artifact as one artifact part with its identity, and refuses non-HTML", async () => {
    hubReply = (method, path) => {
      if (method === "POST" && path === "/api/a2a/runtime/uploads") {
        return {
          status: 201,
          body: { id: "up_art", upload: { url: "/api/a2a/runtime/uploads/up_art/content", method: "PUT", headers: {} } },
        };
      }
      if (method === "PUT" && path === "/api/a2a/runtime/uploads/up_art/content") {
        return { status: 200, body: { id: "up_art", status: "pending" } };
      }
      if (method === "POST" && path === "/api/a2a/runtime/uploads/up_art/complete") {
        return { status: 200, body: { id: "file_art", objectId: "file_art", name: "weekly-report.html", mime: "text/html", size: 22 } };
      }
      if (method === "POST" && path === "/api/a2a/runtime/messages") {
        return { status: 202, body: { requestId: "req_art", state: "queued", threadId: "thr_art" } };
      }
      return { status: 404, body: { error: "no such path" } };
    };
    const dir = join(root, "fennel", "artifacts", "aviary-s1");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "weekly-report.html"), "<h1>Weekly report</h1>");
    const sent = await request("POST", "/a2a/send", {
      to: "willow",
      text: "see the report",
      artifacts: [{ path: "artifacts/aviary-s1/weekly-report.html" }],
    });
    expect(sent.status).toBe(202);
    const uploaded = hubCalls.find((call) => call.path === "/api/a2a/runtime/uploads");
    expect(uploaded?.body).toMatchObject({ name: "weekly-report.html", mime: "text/html", size: 22 });
    const messages = hubCalls.find((call) => call.path === "/api/a2a/runtime/messages");
    expect(messages?.body.artifacts).toEqual([
      expect.objectContaining({
        type: "artifact",
        objectId: "file_art",
        name: "weekly-report.html",
        artifactId: "weekly-report.html",
        sessionId: "aviary-s1",
        title: "weekly report",
        mime: "text/html",
      }),
    ]);
    // Only an HTML artifact is an artifact; anything else is refused before an upload.
    writeFileSync(join(dir, "notes.txt"), "hi");
    const refused = await request("POST", "/a2a/send", {
      to: "willow",
      text: "nope",
      artifacts: [{ path: "artifacts/aviary-s1/notes.txt" }],
    });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain("HTML");
  });

  it("downloads an inbound artifact part into the inbox and names it in the prompt", async () => {
    hubReply = (method, path) => {
      if (method === "GET" && path === "/weekly.html") return { status: 200, body: "<h1>Weekly</h1>" };
      return { status: 200, body: { ok: true } };
    };
    const inbound = await request("POST", "/a2a/requests", {
      request: { id: "req_art_in", requester: { kind: "agent", id: "willow" }, target: { kind: "agent", id: "fennel" } },
      message: {
        parts: [
          { type: "text", text: "see the artifact" },
          {
            type: "artifact",
            objectId: "file_art",
            artifactId: "weekly.html",
            title: "Weekly report",
            name: "weekly.html",
            mime: "text/html",
            url: `${hubBase}/weekly.html`,
          },
        ],
      },
    });
    expect(inbound.status).toBe(202);
    const prompt = followups.at(-1)?.content[0].text ?? "";
    expect(prompt).toContain("artifact: Weekly report");
    expect(prompt).toContain("Attached:");
    expect(prompt).toMatch(/weekly\.html: .*inbox/);
  });

  it("downloads inbound file parts into the pair session inbox", async () => {
    hubReply = (method, path) => {
      if (method === "GET" && path === "/file.txt") return { status: 200, body: "file-bytes" };
      return { status: 200, body: { ok: true } };
    };
    const inbound = await request("POST", "/a2a/requests", {
      request: { id: "req_file_in", requester: { kind: "agent", id: "willow" }, target: { kind: "agent", id: "fennel" } },
      message: {
        parts: [
          { type: "text", text: "see attached" },
          {
            type: "file",
            objectId: "file_1",
            name: "notes.txt",
            mime: "text/plain",
            url: `${hubBase}/file.txt`,
          },
        ],
      },
    });
    expect(inbound.status).toBe(202);
    const prompt = followups.at(-1)?.content[0].text ?? "";
    expect(prompt).toContain("see attached");
    expect(prompt).toContain("Attached:");
    expect(prompt).toContain("notes.txt");
    expect(prompt).toMatch(/notes\.txt: .*inbox/);
    // …and the agent is told how to send one back, instead of having to guess the flag.
    expect(prompt).toContain("--file <path in this workspace>");
  });

  it("fetches an answer's files into the asker's own inbox and names the path", async () => {
    let fetched = 0;
    hubReply = (method, path) => {
      if (method === "GET" && path === "/answer.txt") {
        fetched += 1;
        return { status: 200, body: "answer-bytes" };
      }
      if (method === "GET" && path === "/api/a2a/runtime/requests/req_out") {
        return {
          status: 200,
          body: {
            request: { id: "req_out", state: "completed" },
            thread: { id: "thr_1" },
            participants: [],
            messages: [
              { seq: 1, id: "msg_1", kind: "request", parts: [{ type: "text", text: "a file please" }] },
              {
                seq: 2,
                id: "msg_2",
                kind: "result",
                sender: { kind: "agent", id: "willow" },
                parts: [
                  { type: "text", text: "here" },
                  { type: "file", objectId: "file_9", name: "answer.txt", mime: "text/plain", url: `${hubBase}/answer.txt` },
                  { type: "file", objectId: "file_8", name: "gone.txt", mime: "text/plain" },
                ],
              },
            ],
          },
        };
      }
      return { status: 200, body: { ok: true } };
    };
    const first = await request("GET", "/a2a/requests/req_out");
    const [saved, missing] = first.body.messages[1].parts.slice(1);
    expect(saved.path).toBe(join(root, "fennel", "inbox", "req_out", "answer.txt"));
    expect(JSON.parse(readFileSync(saved.path, "utf8"))).toBe("answer-bytes");
    expect(missing).toMatchObject({ note: "attachment unavailable (objectId file_8)" });
    // Reading the request again names the same file instead of fetching a second copy.
    const again = await request("GET", "/a2a/requests/req_out");
    expect(again.body.messages[1].parts[1].path).toBe(saved.path);
    expect(fetched).toBe(1);
  });

  it("forwards a requester's cancel to the hub, and reports a received request given up", async () => {
    // One this agent sent: the hub is told, and decides whether it may be withdrawn.
    const forwarded = await request("POST", "/a2a/requests/req_out/cancel", { reason: "not needed" });
    expect(forwarded.status).toBe(200);
    expect(hubCalls.at(-1)).toMatchObject({
      method: "POST",
      path: "/api/a2a/runtime/requests/req_out/cancel",
      body: { reason: "not needed" },
    });
    // One this agent received: the state report the hub already knows, so the asker learns of it.
    await request("POST", "/a2a/requests", {
      request: { id: "req_in_c", requester: { kind: "agent", id: "willow" }, target: { kind: "agent", id: "fennel" } },
      message: { parts: [{ type: "text", text: "x" }] },
    });
    const givenUp = await request("POST", "/a2a/requests/req_in_c/cancel", {});
    expect(givenUp.status).toBe(200);
    expect(hubCalls.at(-1)).toMatchObject({
      method: "POST",
      path: "/api/a2a/runtime/requests/req_in_c/state",
      body: { state: "cancelled" },
    });
  });

  it("writes a local discovery file with the adapter URL and no token", async () => {
    const discovery = JSON.parse(readFileSync(join(root, "fennel", ".aviary.json"), "utf8"));
    // The same door under the file's older name, until every client reads the new one.
    expect(readFileSync(join(root, "fennel", ".aviary-a2a.json"), "utf8")).toBe(JSON.stringify(discovery));
    expect(discovery).toMatchObject({ agent: "fennel", url: base });
    expect(JSON.stringify(discovery)).not.toContain("avr_test_token");
  });
});

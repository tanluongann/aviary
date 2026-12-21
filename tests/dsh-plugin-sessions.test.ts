// @vitest-environment node
// One routine decides where a message to a peer goes (chooseSession in the plugin): a request from
// another agent lands in a pair session through POST /a2a/requests, and this agent's line to a person
// lands in a chat through POST /a2a/to-person. Both climb the same ladder, so each rung is taken with
// both. Every test gets a fresh plugin, so no session from an earlier test can be a candidate.

import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apply } from "../harness-plugin/lib/index.js";

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as import("node:net").AddressInfo;
      probe.close(() => resolve(port));
    });
  });

type Message = { content: Array<{ type: string; text?: string }> };
type Agent = { status: string; followup(message: Message): void; steer(message: Message): void };

let root = "";
let base = "";
let dispose = () => {};
let live: Map<string, Agent>;
let created: Array<{ sessionId: string; cwd?: string }>;
let createError: Error | undefined;
let followups: Message[];
let emit: (session: { sessionId: string; cwd?: string }, event: Record<string, unknown>) => void = () => {};

const agentOf = (status = "idle"): Agent => ({
  status,
  followup(message) {
    followups.push(message);
    this.status = "running";
  },
  steer() {},
});

const request = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const type = response.headers.get("content-type") ?? "";
  return { status: response.status, body: type.includes("json") ? await response.json() : await response.text() };
};

const startPlugin = async (reuseMs?: number) => {
  const previous = process.env.AVIARY_A2A_SESSION_REUSE_MS;
  if (reuseMs === undefined) delete process.env.AVIARY_A2A_SESSION_REUSE_MS;
  else process.env.AVIARY_A2A_SESSION_REUSE_MS = String(reuseMs);
  try {
    root = mkdtempSync(join(tmpdir(), "dsh-plugin-sessions-"));
    const profileDir = join(root, "profiles", "builder");
    mkdirSync(join(root, "builder"), { recursive: true });
    mkdirSync(profileDir, { recursive: true });
    const effects: Array<() => void> = [];
    const ctx = {
      logger: { info() {}, warn() {}, error() {} },
      profileContext: { name: "builder", dir: profileDir, home: root },
      get(name: string) {
        if (name === "agents") return { get: (id: string) => live.get(id) };
        if (name === "sessionController") {
          return {
            async create(shape: { sessionId: string; cwd?: string }) {
              created.push(shape);
              if (createError) throw createError;
              live.set(shape.sessionId, agentOf());
              return { sessionId: shape.sessionId };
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
        emit = (session, event) => listener({ cwd: join(root, "builder"), ...session }, event);
        return () => {};
      },
    };
    const port = await freePort();
    apply(ctx, { port, host: "127.0.0.1" });
    base = `http://127.0.0.1:${port}`;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      try {
        if ((await fetch(`${base}/describe`)).ok) break;
      } catch {
        /* not listening yet */
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    dispose = () => effects.forEach((release) => release());
  } finally {
    if (previous === undefined) delete process.env.AVIARY_A2A_SESSION_REUSE_MS;
    else process.env.AVIARY_A2A_SESSION_REUSE_MS = previous;
  }
};

beforeEach(async () => {
  live = new Map();
  created = [];
  createError = undefined;
  followups = [];
  await startPlugin();
});

afterEach(() => {
  dispose();
  dispose = () => {};
  if (root) rmSync(root, { recursive: true, force: true });
});

/** The same plugin again with another reuse window; the one running now is stopped and its files removed. */
const restart = async (reuseMs: number) => {
  dispose();
  rmSync(root, { recursive: true, force: true });
  await startPlugin(reuseMs);
};

/** A conversation the person (or a peer) already has: in the harness's list, called something, last active at `at`. */
const seed = (sessionId: string, title: string, at = Date.now() - 60_000) =>
  emit({ sessionId }, { type: "session/title", seq: 1, time: at, data: { title } });

/** A request from another agent, as the hub delivers it. */
const fromPeer = (id: string, sender: string, purpose?: string, text = "please look at this") =>
  request("POST", "/a2a/requests", {
    request: {
      id,
      requester: { kind: "agent", id: sender },
      target: { kind: "agent", id: "builder" },
      intent: "message",
      ...(purpose ? { metadata: { purpose } } : {}),
    },
    ...(purpose ? { thread: { id: `thr_${purpose}`, metadata: { purpose } } } : {}),
    message: { kind: "request", parts: [{ type: "text", text }] },
  });

/** This agent's line to a person, as the hub delivers it. */
const toPerson = (
  id: string,
  text: string,
  { purpose, sessionId, topics }: { purpose?: string; sessionId?: string; topics?: string[] } = {},
) =>
  request("POST", "/a2a/to-person", {
    request: {
      id,
      requester: { kind: "agent", id: "builder" },
      target: { kind: "human", id: "dana" },
      intent: "message",
      ...(purpose ? { metadata: { purpose } } : {}),
      ...(topics ? { topics } : {}),
    },
    ...(purpose ? { thread: { id: `thr_${purpose}`, metadata: { purpose } } } : {}),
    ...(sessionId ? { sessionId } : {}),
    message: { kind: "message", parts: [{ type: "text", text }] },
  });

const saidIn = async (sessionId: string) => {
  const { body } = await request("GET", `/sessions/${sessionId}`);
  return (body.items as Array<{ id: string; role?: string; text?: string }>).filter((item) => item.id.startsWith("say-"));
};

describe("one routine decides where a message goes", () => {
  it("a request from a peer with no purpose goes to the pair session used most recently, and makes one the first time", async () => {
    const first = await fromPeer("req_1", "planner");
    expect(first.status).toBe(202);
    expect(created.map((entry) => entry.sessionId)).toEqual(["a2a-planner-builder"]);
    expect(created[0].cwd).toBe(join(root, "builder"));

    const second = await fromPeer("req_2", "planner");
    expect(second.status).toBe(202);
    expect(created).toHaveLength(1);
    expect(followups).toHaveLength(2);

    // Another peer has its own pair session; the first peer's is not a candidate for it.
    await fromPeer("req_3", "critic");
    expect(created.map((entry) => entry.sessionId)).toEqual(["a2a-planner-builder", "a2a-critic-builder"]);
  });

  it("a declared purpose keeps its own pair session and never falls into another's", async () => {
    await fromPeer("req_1", "planner");
    await fromPeer("req_logo_1", "planner", "logo");
    await fromPeer("req_logo_2", "planner", "logo");
    await fromPeer("req_brand_1", "planner", "brand");
    expect(created.map((entry) => entry.sessionId)).toEqual([
      "a2a-planner-builder",
      "a2a-planner-builder-logo",
      "a2a-planner-builder-brand",
    ]);

    // The purpose sessions are the most recent ones, but a message that names no purpose stays in the
    // general pair session.
    const general = await fromPeer("req_2", "planner");
    expect(general.status).toBe(202);
    expect(followups.at(-1)?.content[0].text).toContain("from: agent:planner");
    const rows = (await request("GET", "/sessions")).body as Array<{ id: string; title?: string }>;
    expect(rows.find((row) => row.id === "a2a-planner-builder-logo")?.title).toBe("from planner · logo");
    expect(rows.find((row) => row.id === "a2a-planner-builder")?.title).toBe("from planner");
    expect(created).toHaveLength(3);
  });

  it("a pair session gone cold is left alone: the next message gets a new one", async () => {
    await restart(40);
    await fromPeer("req_1", "planner");
    await fromPeer("req_logo_1", "planner", "logo");
    live.delete("a2a-planner-builder");
    live.delete("a2a-planner-builder-logo");
    await new Promise((resolve) => setTimeout(resolve, 80));

    await fromPeer("req_2", "planner");
    await fromPeer("req_logo_2", "planner", "logo");
    expect(created.map((entry) => entry.sessionId)).toEqual([
      "a2a-planner-builder",
      "a2a-planner-builder-logo",
      "a2a-planner-builder-2",
      "a2a-planner-builder-logo-2",
    ]);
  });

  it("a chat the person started in Aviary is where the agent's next line goes", async () => {
    const made = await request("POST", "/sessions", {});
    expect(made.status).toBe(201);
    expect(made.body.id).toMatch(/^aviary-/);
    const line = await toPerson("req_m1", "The build finished while you were away.");
    expect(line.body).toMatchObject({ accepted: true, sessionId: made.body.id, via: "recent" });
    // The harness's own title wins over anything the sidecar would call it.
    expect((await request("GET", "/sessions")).body.find((row: { id: string }) => row.id === made.body.id)).toMatchObject({
      acceptsTurns: true,
      surface: "aviary",
    });
    expect(await saidIn(made.body.id)).toHaveLength(1);
  });

  it("the first line to a person opens a chat, named for the line; the same request is said once", async () => {
    const { status, body } = await toPerson("req_m1", "The logo files are ready for review.");
    expect(status).toBe(202);
    expect(body).toMatchObject({ accepted: true, requestId: "req_m1", via: "new" });
    const chat = body.sessionId as string;
    expect(chat).toMatch(/^aviary-/);
    expect(created.map((entry) => entry.sessionId)).toEqual([chat]);

    // It is the agent's line in a chat the person can answer in, and the chat is called what it was opened for.
    const rows = (await request("GET", "/sessions")).body as Array<Record<string, unknown>>;
    expect(rows.find((row) => row.id === chat)).toMatchObject({
      surface: "aviary",
      acceptsTurns: true,
      title: "The logo files are ready for review.",
    });
    expect(await saidIn(chat)).toEqual([expect.objectContaining({ role: "assistant", text: "The logo files are ready for review." })]);
    const pinned = await request("GET", `/sessions/${chat}`);
    expect((pinned.body.items as unknown[]).at(-1)).toMatchObject({ role: "assistant", text: "The logo files are ready for review." });

    // The hub delivers at least once: a repeated request id is not a second line.
    const again = await toPerson("req_m1", "The logo files are ready for review.");
    expect(again.body).toMatchObject({ accepted: true, duplicate: true, sessionId: chat });
    expect(await saidIn(chat)).toHaveLength(1);

    // Once the harness titles the chat, that is its name.
    seed(chat, "Logo handover");
    const titled = (await request("GET", "/sessions")).body as Array<{ id: string; title?: string }>;
    expect(titled.find((row) => row.id === chat)?.title).toBe("Logo handover");
  });

  it("the chat the hub names is used while it can be, and stepped over when it cannot", async () => {
    seed("aviary-chat-a", "Budget review");
    const named = await toPerson("req_m1", "The budget is approved.", { sessionId: "aviary-chat-a" });
    expect(named.body).toMatchObject({ accepted: true, sessionId: "aviary-chat-a", via: "named" });
    expect(await saidIn("aviary-chat-a")).toHaveLength(1);

    // A closed chat is not spoken into: the line steps down and opens a chat for its purpose.
    expect((await request("POST", "/sessions/aviary-chat-a/close", {})).status).toBe(200);
    const closed = await toPerson("req_m2", "Status: green.", { sessionId: "aviary-chat-a", purpose: "status" });
    expect(closed.body).toMatchObject({ accepted: true, via: "new" });
    expect(closed.body.sessionId).not.toBe("aviary-chat-a");

    // A session id that is not a chat of this agent's is stepped over too.
    const notAChat = await toPerson("req_m3", "hello there", { sessionId: "session-pin", purpose: "ping" });
    expect(notAChat.body).toMatchObject({ accepted: true, via: "new" });
  });

  it("a purpose is answered in the chat opened for it", async () => {
    const first = await toPerson("req_d1", "Digest 1: three pulls merged.", { purpose: "weekly-digest" });
    expect(first.body).toMatchObject({ via: "new" });
    const digest = first.body.sessionId as string;
    const second = await toPerson("req_d2", "Digest 2: five pulls merged.", { purpose: "weekly-digest" });
    expect(second.body).toMatchObject({ accepted: true, sessionId: digest, via: "purpose" });
    expect(await saidIn(digest)).toHaveLength(2);

    // A casual line never lands in the digest chat: it is the purpose's, so this one opens its own.
    const casual = await toPerson("req_d3", "Lunch at noon?");
    expect(casual.body).toMatchObject({ via: "new" });
    expect(casual.body.sessionId).not.toBe(digest);
  });

  it("a line that names no purpose goes to the chat whose words fit, when one fits clearly", async () => {
    seed("aviary-launch", "Launch plan for the autumn collection");
    seed("aviary-budget", "Budget review", Date.now() - 30_000);

    const launch = await toPerson("req_m1", "The autumn collection launch checklist is ready.");
    expect(launch.body).toMatchObject({ sessionId: "aviary-launch", via: "context" });
    // Two lines in a row can share one millisecond; wait so "most recent" is a real order.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const budget = await toPerson("req_m2", "Please review the budget numbers before Friday.");
    expect(budget.body).toMatchObject({ sessionId: "aviary-budget", via: "context" });
    await new Promise((resolve) => setTimeout(resolve, 5));

    // Nothing fits: the most recently used chat takes it.
    const recent = await toPerson("req_m3", "Hello, any news?");
    expect(recent.body).toMatchObject({ sessionId: "aviary-budget", via: "recent" });
  });

  it("two chats that fit equally well are not a clear answer: the most recent one is used", async () => {
    seed("aviary-design-1", "Avatar design v1", Date.now() - 50_000);
    seed("aviary-design-2", "Avatar design v2", Date.now() - 40_000);
    seed("aviary-notes", "Scratch notes", Date.now() - 30_000);

    const tied = await toPerson("req_m1", "The avatar design is approved.");
    // v1 and v2 share two words; "Scratch notes" is newer than both.
    expect(tied.body).toMatchObject({ sessionId: "aviary-notes", via: "recent" });
  });

  it("a closed chat is never spoken into, even when it is the one that fits", async () => {
    seed("aviary-launch", "Launch plan for the autumn collection");
    expect((await request("POST", "/sessions/aviary-launch/close", {})).status).toBe(200);
    const refused = await toPerson("req_m1", "The autumn collection launch checklist is ready.");
    expect(refused.body).toMatchObject({ via: "new" });
    expect(await saidIn("aviary-launch")).toEqual([]);
  });

  it("when not even a new session can be made, the refusal says what was tried", async () => {
    createError = new Error("disk full");

    const chat = await toPerson("req_m1", "Status: green.", { purpose: "status" });
    expect(chat.status).toBe(409);
    expect(chat.body.error).toBe(
      'no session could take this message: no open session for the purpose "status"; creating a new one failed: disk full',
    );

    seed("aviary-chat-a", "Budget review");
    expect((await request("POST", "/sessions/aviary-chat-a/close", {})).status).toBe(200);
    const stepped = await toPerson("req_m2", "Status: green.", { sessionId: "aviary-chat-a", purpose: "status" });
    expect(stepped.body.error).toBe(
      'no session could take this message: the named chat aviary-chat-a is closed; no open session for the purpose "status"; creating a new one failed: disk full',
    );

    const pair = await fromPeer("req_1", "planner");
    expect(pair.status).toBe(409);
    expect(pair.body.error).toBe(
      "no session could take this message: no open conversation yet; creating a new one failed: disk full",
    );
    expect(followups).toHaveLength(0);
  });

  it("sessions lists the chats beside the pair sessions, and a pair line keeps its old shape", async () => {
    await fromPeer("req_p1", "planner", "logo");
    const said = await toPerson("req_m1", "Digest 1: three pulls merged.", { purpose: "weekly-digest" });
    const chat = said.body.sessionId as string;
    // A chat the person started in the window, before the agent has said a line in it.
    const made = await request("POST", "/sessions", {});
    expect(made.status).toBe(201);

    const listed = await request("GET", "/a2a/sessions");
    expect(listed.status).toBe(200);
    const rows = listed.body.sessions as Array<Record<string, unknown>>;
    expect(rows.find((row) => row.id === "a2a-planner-builder-logo")).toMatchObject({
      kind: "pair",
      senderId: "planner",
      purpose: "logo",
      closed: false,
    });
    expect(rows.find((row) => row.id === chat)).toMatchObject({
      kind: "chat",
      personId: "dana",
      purpose: "weekly-digest",
      // Opened for a purpose, it is called the purpose until the harness titles it.
      title: "weekly-digest",
      closed: false,
    });
    expect(rows.find((row) => row.id === made.body.id)).toMatchObject({ kind: "chat", closed: false });
    // The session rows the page reads carry the hub thread each belongs to; a plain session has none.
    const sessionRows = (await request("GET", "/sessions")).body as Array<Record<string, unknown>>;
    expect(sessionRows.find((row) => row.id === chat)).toMatchObject({ surface: "aviary", threadId: "thr_weekly-digest" });
    expect(sessionRows.find((row) => row.id === "a2a-planner-builder-logo")).toMatchObject({
      surface: "a2a",
      threadId: "thr_logo",
    });
    expect(sessionRows.find((row) => row.id === made.body.id)?.threadId).toBeUndefined();
    // Pair sessions are never chats and chats are never pairs.
    expect(rows.filter((row) => row.kind === "chat").some((row) => String(row.id).startsWith("a2a-"))).toBe(false);
    expect(rows.filter((row) => row.kind === "pair").every((row) => String(row.id).startsWith("a2a-"))).toBe(true);
    // A chat the person closed is listed as closed; a line to that person does not speak into it.
    expect((await request("POST", `/sessions/${chat}/close`, {})).status).toBe(200);
    const after = await request("GET", "/a2a/sessions");
    expect((after.body.sessions as Array<Record<string, unknown>>).find((row) => row.id === chat)).toMatchObject({
      closed: true,
    });
    const next = await toPerson("req_m2", "Digest 2: five pulls merged.", { purpose: "weekly-digest" });
    expect(next.body).toMatchObject({ accepted: true, via: "new" });
    expect(next.body.sessionId).not.toBe(chat);
    // A named chat from the hub is the same id the list shows.
    const named = await toPerson("req_m3", "back in the new chat", { sessionId: next.body.sessionId as string });
    expect(named.body).toMatchObject({ sessionId: next.body.sessionId, via: "named" });
  });

  it("a line to a person is text within the say limit, and names the person", async () => {
    expect((await toPerson("req_m1", "   ")).status).toBe(400);
    expect((await toPerson("req_m2", "x".repeat(4001))).status).toBe(413);
    const noTarget = await request("POST", "/a2a/to-person", { request: { id: "req_m3", requester: { kind: "agent", id: "builder" } }, message: { parts: [] } });
    expect(noTarget.status).toBe(400);
    expect(created).toHaveLength(0);
  });

  it("asks the person's window for a push for a line said to a person, and not for a line said mid-turn", async () => {
    const stream = await fetch(`${base}/events`);
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    const said: Array<{ sessionId: string; notify?: boolean; text: string }> = [];
    let buffer = "";
    const collecting = (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          if (!frame.includes("event: aviary/say")) continue;
          const data = JSON.parse(frame.slice(frame.indexOf("data: ") + 6));
          said.push({ sessionId: data.sessionId, notify: data.notify, text: data.item.text });
        }
      }
    })();
    try {
      const toDana = await toPerson("req_m1", "The build is green.");
      await request("POST", `/sessions/${toDana.body.sessionId}/say`, { text: "still working" });
      await new Promise((resolve) => setTimeout(resolve, 100));
    } finally {
      await reader.cancel();
      await collecting;
    }
    expect(said).toEqual([
      { sessionId: expect.any(String), notify: true, text: "The build is green." },
      { sessionId: expect.any(String), notify: undefined, text: "still working" },
    ]);
  });

  it("a request from a peer never lands in a chat, and a line to a person never lands in a pair session", async () => {
    await fromPeer("req_1", "planner");
    seed("aviary-chat-a", "Budget review");
    const line = await toPerson("req_m1", "The budget is approved.");
    expect(line.body.sessionId).toBe("aviary-chat-a");
    await fromPeer("req_2", "planner");
    expect(followups.at(-1)?.content[0].text).not.toContain("The budget is approved");
    expect(await saidIn("a2a-planner-builder")).toEqual([]);
  });
});

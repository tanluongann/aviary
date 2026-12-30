// @vitest-environment node
// The Aviary communication hub: one durable model for agents and humans. These tests exercise the
// lifecycle, authorization, idempotency, delivery retries, who may answer or cancel, visibility and
// the sharing matrix projection without a live harness.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import { createA2A, NO_ANSWER_TEXT } from "../server/a2a.mjs";
import { createA2APolicy } from "../server/a2a-policy.mjs";
import { createEventLog } from "../server/event-log.mjs";

// The server's SQLite driver ships no types; the one use here is to lay down an older table by hand.
type OldStore = {
  exec(sql: string): void;
  close(): void;
  prepare(sql: string): { all(): Array<{ name: string }> };
};
const Database = createRequire(import.meta.url)("better-sqlite3") as new (path: string) => OldStore;

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    try {
      cleanup();
    } catch {
      /* already closed */
    }
  }
});

const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "aviary-a2a-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

function makePolicy(over: Record<string, unknown> = {}) {
  const dir = tempDir();
  const policy = createA2APolicy({ storePath: join(dir, "policy.json") });
  policy.write({
    version: 1,
    enabled: true,
    owner: "avery",
    sharingMatrix: {
      owner: "avery",
      never_share: ["health"],
      cells: [
        { from_agent: "dusk", to: { user: "avery", agent: "willow" } },
        { from_agent: "dusk", to: { user: "avery" } },
        { from_agent: "willow", to: { user: "avery", agent: "dusk" } },
        { from_agent: "hazel", to: { user: "avery", agent: "willow" } },
        { from_user: "avery", to: { user: "avery", agent: "willow" } },
        { from_user: "avery", to: { user: "blair" } },
      ],
    },
    interests: { willow: { wants: ["avatar"], wantsFrom: { dusk: ["avatar"] } } },
    ...over,
  });
  return policy;
}

function makeHub({
  deliver,
  policy = makePolicy(),
  autoDrain = false,
  retryBaseMs = 0,
  retryMaxMs = 0,
  now,
  eventLog,
  file,
  canReachPerson,
}: {
  deliver?: (agentId: string, payload: unknown) => Promise<unknown>;
  canReachPerson?: (agentId: string, personId: string) => boolean;
  file?: string;
  policy?: ReturnType<typeof createA2APolicy>;
  autoDrain?: boolean;
  retryBaseMs?: number;
  retryMaxMs?: number;
  now?: () => number;
  eventLog?: ReturnType<typeof createEventLog>;
} = {}) {
  const dir = tempDir();
  const a2a = createA2A({
    path: file ?? join(dir, "a2a.db"),
    ...(canReachPerson ? { canReachPerson } : {}),
    policy,
    deliver: deliver as never,
    autoDrain,
    retryBaseMs,
    retryMaxMs,
    maxPayloadBytes: 64 * 1024,
    requestTtlMs: 60_000,
    knownAgent: (id: string) => ["dusk", "willow", "hazel", "fennel"].includes(id),
    knownHuman: (id: string) => ["avery", "blair"].includes(id),
    ...(now ? { now } : {}),
    ...(eventLog ? { eventLog } : {}),
  });
  cleanups.push(() => a2a.close());
  return a2a;
}

/** The default cells plus willow's to avery, for the tests where willow is the one speaking to a person. */
const withWillowToAvery = () =>
  makePolicy({
    sharingMatrix: {
      owner: "avery",
      never_share: [],
      cells: [
        { from_agent: "dusk", to: { user: "avery", agent: "willow" } },
        { from_agent: "dusk", to: { user: "avery" } },
        { from_agent: "willow", to: { user: "avery" } },
        { from_user: "avery", to: { user: "avery", agent: "willow" } },
      ],
    },
  });

const dusk = { kind: "agent", id: "dusk" } as const;
const willow = { kind: "agent", id: "willow" } as const;
const hazel = { kind: "agent", id: "hazel" } as const;
const avery = { kind: "human", id: "avery" } as const;
const humans = {
  admin: { kind: "human", id: "avery", admin: true } as const,
  reader: { kind: "human", id: "blair", canReadAgent: (id: string) => id === "dusk" } as const,
};

describe("the communication hub", () => {
  it("carries a shared artifact as its own part type, with the sender's identity and a durable object id", () => {
    const hub = makeHub();
    const sent = hub.submit(
      {
        to: "willow",
        text: "see the report",
        clientId: "art-1",
        artifacts: [
          {
            objectId: "file_art",
            artifactId: "weekly.html",
            sessionId: "sess-1",
            title: "Weekly report",
            name: "weekly.html",
            mime: "text/html",
            size: 24,
            sha256: "a".repeat(64),
          },
        ],
      },
      { sender: dusk },
    ) as any;
    expect(sent.httpStatus).toBe(202);
    expect(sent.message.parts).toEqual([
      { type: "text", text: "see the report" },
      {
        type: "artifact",
        objectId: "file_art",
        artifactId: "weekly.html",
        sessionId: "sess-1",
        title: "Weekly report",
        name: "weekly.html",
        mime: "text/html",
        size: 24,
        sha256: "a".repeat(64),
      },
    ]);
    // Local paths and missing object ids are refused, exactly like a file part.
    expect(() =>
      hub.submit({ to: "willow", artifacts: [{ path: "/etc/passwd" }] }, { sender: dusk }),
    ).toThrow(/objectId/);
    // An answer can carry one too: result artifacts become parts on the result message.
    const answered = hub.pluginState({
      agentId: "willow",
      requestId: sent.request.id,
      state: "completed",
      result: { text: "here", artifacts: [{ objectId: "file_art2", title: "Second", mime: "text/html" }] },
    }) as any;
    expect(answered.message.parts).toEqual([
      { type: "text", text: "here" },
      { type: "artifact", objectId: "file_art2", title: "Second", mime: "text/html" },
    ]);
  });

  it("creates one direct thread per pair and delivers a request through its lifecycle", async () => {
    const delivered: Array<{ agent: string; payload: any }> = [];
    const hub = makeHub({
      deliver: async (agent, payload) => {
        delivered.push({ agent, payload });
        return { ok: true };
      },
    });
    const first = hub.submit({ to: "willow", text: "hello", clientId: "c-1" }, { sender: dusk }) as any;
    expect(first.httpStatus).toBe(202);
    expect(first.request).toMatchObject({
      requester: dusk,
      target: willow,
      state: "queued",
      stateSource: "hub",
      intent: "message",
    });
    expect(first.message).toMatchObject({ kind: "request", sender: dusk, parts: [{ type: "text", text: "hello" }] });
    expect(first.thread.participants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "agent", id: "dusk" }),
        expect.objectContaining({ kind: "agent", id: "willow" }),
      ]),
    );

    // A second send in either direction reuses the same direct thread.
    const second = hub.submit({ to: "dusk", text: "hi back", clientId: "c-2" }, { sender: willow }) as any;
    expect(second.thread.id).toBe(first.thread.id);
    expect(second.request.state).toBe("queued");

    const drained = await hub.drain();
    expect(drained).toMatchObject({ delivered: 2, failed: 0, retried: 0 });
    expect(delivered[0]?.agent).toBe("willow");
    expect(delivered[0]?.payload.request.id).toBe(first.request.id);
    expect(delivered[0]?.payload.message.parts[0].text).toBe("hello");
    expect(hub.getRequest({ id: first.request.id, viewer: dusk }).request.state).toBe("delivered");

    hub.pluginState({ agentId: "willow", requestId: first.request.id, state: "started" });
    expect(hub.getRequest({ id: first.request.id, viewer: dusk }).request).toMatchObject({
      state: "started",
      stateSource: "plugin",
    });
    hub.pluginState({
      agentId: "willow",
      requestId: first.request.id,
      state: "progress",
      progress: { label: "rendering", percent: 40 },
    });
    expect(hub.getRequest({ id: first.request.id, viewer: dusk }).request.progress).toMatchObject({
      label: "rendering",
      percent: 40,
    });
    const completed = hub.pluginState({
      agentId: "willow",
      requestId: first.request.id,
      state: "completed",
      provenance: "explicit",
      result: { text: "done", files: [{ objectId: "obj_1", name: "avatar.webp", mime: "image/webp" }] },
    }) as any;
    expect(completed.request).toMatchObject({
      state: "completed",
      provenance: "explicit",
      stateSource: "plugin",
    });
    expect(completed.message).toMatchObject({
      kind: "result",
      sender: willow,
      parts: [
        { type: "text", text: "done" },
        { type: "file", objectId: "obj_1", name: "avatar.webp", mime: "image/webp" },
      ],
    });
    expect(completed.request.resultMessageId).toBe(completed.message.id);
    const detail = hub.getThread({ id: first.thread.id, viewer: dusk });
    expect(detail.messages.filter((m: any) => m.kind === "request")).toHaveLength(2);
    expect(detail.messages.filter((m: any) => m.kind === "result")).toHaveLength(1);
    expect(detail.requests).toHaveLength(2);
  });

  it("never completes silently: a turn with no reply to the request says so", () => {
    const hub = makeHub({ deliver: async () => ({ ok: true }) });
    // A turn that ends without a reply to the request is a completion with no answer text — said,
    // not left for the requester to guess from an empty result.
    const one = hub.submit({ to: "willow", text: "silent" }, { sender: dusk }) as any;
    const silent = hub.pluginState({
      agentId: "willow",
      requestId: one.request.id,
      state: "completed",
      provenance: "turn_end",
      result: { text: "" },
    }) as any;
    expect(silent.request).toMatchObject({ state: "completed", stateSource: "plugin" });
    expect(silent.message).toMatchObject({ kind: "result", sender: willow, parts: [{ type: "text", text: NO_ANSWER_TEXT }] });
    expect(silent.request.resultMessageId).toBe(silent.message.id);
    expect(
      (hub.pluginState({ agentId: "willow", requestId: one.request.id, state: "completed", result: { text: "" } }) as any).duplicate,
    ).toBe(true);
    expect(hub.getThread({ id: one.thread.id, viewer: dusk }).messages.filter((m: any) => m.kind === "result")).toHaveLength(1);
  });

  it("a message to a person is queued for the sender's own plugin, said in a chat, and complete once the chat has it", async () => {
    const taken: Array<{ agent: string; payload: any }> = [];
    const hub = makeHub({
      deliver: async (agent, payload) => {
        taken.push({ agent, payload });
        return { ok: true, body: { accepted: true, sessionId: "aviary_chat_1", via: "recent" } };
      },
    });
    const line = hub.submit({ to: { kind: "human", id: "avery" }, text: "the build is green" }, { sender: dusk }) as any;
    expect(line).toMatchObject({
      httpStatus: 202,
      request: { state: "queued", stateSource: "hub", target: { kind: "human", id: "avery" } },
    });
    expect(line.request.sessionId).toBeUndefined();
    expect(hub.stats().deliveries).toMatchObject({ pending: 1 });

    await hub.drain();
    // A person has no plugin: the sender's own plugin says the line in its chat with them.
    expect(taken).toHaveLength(1);
    expect(taken[0].agent).toBe("dusk");
    expect(taken[0].payload.request.target).toEqual({ kind: "human", id: "avery" });
    expect(taken[0].payload.message.parts[0].text).toBe("the build is green");
    expect(taken[0].payload.sessionId).toBeUndefined();
    const detail = hub.getRequest({ id: line.request.id, viewer: dusk });
    expect(detail.request).toMatchObject({ state: "completed", stateSource: "plugin", provenance: "plugin", sessionId: "aviary_chat_1" });
    // The line itself is the whole exchange: there is no result message and nothing left open.
    expect(detail.messages.map((m: any) => m.kind)).toEqual(["request"]);
    expect(hub.stats().deliveries).toMatchObject({ delivered: 1 });
    expect(() => hub.pluginState({ agentId: "dusk", requestId: line.request.id, state: "started" })).toThrow(/not the request target/);

    // The next line in that thread goes to the same chat; a new purpose is a new thread with no chat yet.
    const next = hub.submit({ to: { kind: "human", id: "avery" }, text: "still green" }, { sender: dusk }) as any;
    expect(next.thread.id).toBe(line.thread.id);
    const other = hub.submit({ to: { kind: "human", id: "avery" }, text: "lunch?", purpose: "lunch" }, { sender: dusk }) as any;
    expect(other.thread.id).not.toBe(line.thread.id);
    await hub.drain();
    expect(taken.map((entry) => entry.agent)).toEqual(["dusk", "dusk", "dusk"]);
    expect(taken[1].payload.sessionId).toBe("aviary_chat_1");
    expect(taken[2].payload.sessionId).toBeUndefined();
    // A line the chat already has is not waiting for anything, so nobody can withdraw it.
    expect(() => hub.cancel({ id: next.request.id, by: dusk })).toThrow(/already completed/);
  });

  it("lets an agent speak to a person only when that person can read the agent", async () => {
    const hub = makeHub({
      deliver: async () => ({ ok: true }),
      policy: withWillowToAvery(),
      canReachPerson: (agent, person) => agent !== "dusk" || person !== "avery",
    });
    const refused = hub.submit({ to: { kind: "human", id: "avery" }, text: "hello" }, { sender: dusk }) as any;
    expect(refused.httpStatus).toBe(403);
    expect(refused.request).toMatchObject({ state: "rejected", reason: "no_read_grant" });
    // The refusal says what to fix.
    expect(refused.request.error).toBe(
      "avery cannot read dusk, so there is no chat to say this in; grant them access to the agent under Users",
    );
    const allowed = hub.submit({ to: { kind: "human", id: "avery" }, text: "hello" }, { sender: willow }) as any;
    expect(allowed.request.state).toBe("queued");
    await hub.drain();
    expect(hub.getRequest({ id: allowed.request.id, viewer: willow }).request.state).toBe("completed");
    // The access cell is still the first gate, and it is not the same refusal.
    const noCell = hub.submit({ to: { kind: "human", id: "avery" }, text: "hello" }, { sender: hazel }) as any;
    expect(noCell.request).toMatchObject({ state: "rejected", reason: "policy:no_matrix_cell" });
    expect(noCell.request.error).toBeUndefined();
    expect(hub.stats().requests).toMatchObject({ rejected: 2, completed: 1 });
  });

  it("carries text to a person: a chat cannot show a file or data", () => {
    const hub = makeHub({ deliver: async () => ({ ok: true }) });
    const to = { kind: "human", id: "avery" };
    expect(() => hub.submit({ to, text: "see attached", files: [{ objectId: "obj_1", name: "report.pdf" }] }, { sender: dusk })).toThrow(
      /text only/,
    );
    expect(() => hub.submit({ to, data: { answer: 42 } }, { sender: dusk })).toThrow(/text only/);
    expect(hub.stats().requests).toEqual({});
  });

  it("fails a line to a person with the plugin's own reason, and keeps one waiting while the plugin is away", async () => {
    let mode: "refuse" | "away" | "ok" = "refuse";
    const hub = makeHub({
      deliver: async () => {
        if (mode === "refuse") return { ok: false, retry: false, status: 409, error: "no session could take this message: disk full" };
        if (mode === "away") return { ok: false, retry: true, error: "runtime is not connected" };
        return { ok: true, body: { accepted: true, sessionId: "aviary_chat_2" } };
      },
    });
    const to = { kind: "human", id: "avery" };
    const refused = hub.submit({ to, text: "cannot be said" }, { sender: dusk }) as any;
    await hub.drain();
    expect(hub.getRequest({ id: refused.request.id, viewer: dusk }).request).toMatchObject({
      state: "failed",
      error: "no session could take this message: disk full",
    });

    // The person can still refuse a line that has not reached the agent's plugin.
    mode = "away";
    const waiting = hub.submit({ to, text: "waiting" }, { sender: dusk }) as any;
    await hub.drain();
    expect(hub.getRequest({ id: waiting.request.id, viewer: dusk }).request.state).toBe("queued");
    expect(hub.cancel({ id: waiting.request.id, by: avery }) as any).toMatchObject({
      request: { state: "cancelled", stateSource: "human" },
    });

    mode = "ok";
    const said = hub.submit({ to, text: "said at last" }, { sender: dusk }) as any;
    await hub.drain();
    expect(hub.getRequest({ id: said.request.id, viewer: dusk }).request).toMatchObject({
      state: "completed",
      sessionId: "aviary_chat_2",
    });
  });

  it("a person posting into a thread sends a request to the thread's agent; it answers nothing there", () => {
    const hub = makeHub({ deliver: async () => ({ ok: true }), policy: withWillowToAvery() });
    const line = hub.submit({ to: { kind: "human", id: "avery" }, text: "a question" }, { sender: willow }) as any;
    const posted = hub.humanMessage({ threadId: line.thread.id, by: avery, body: { text: "the blue one" } }) as any;
    expect(posted.httpStatus).toBe(202);
    expect(posted).toMatchObject({ thread: { id: line.thread.id }, request: { requester: avery, target: willow, state: "queued" } });
    // The agent's line is not answered by it: it waits for the agent's own plugin, as before.
    expect(hub.getRequest({ id: line.request.id, viewer: willow }).request.state).toBe("queued");
    expect(hub.getRequest({ id: line.request.id, viewer: willow }).messages.map((m: any) => m.kind)).toEqual(["request"]);
    expect(() => hub.humanMessage({ threadId: line.thread.id, by: { kind: "human", id: "blair" }, body: { text: "hi" } })).toThrow(
      /not a participant/,
    );
  });

  it("a line to a person can name its chat; a failed line does not bind the thread", async () => {
    let mode: "ok" | "refuse" = "ok";
    const taken: Array<{ agent: string; payload: any }> = [];
    const hub = makeHub({
      deliver: async (agent: string, payload: any) => {
        taken.push({ agent, payload });
        if (mode === "refuse") return { ok: false, retry: false, status: 409, error: "no session could take this message" };
        // The plugin may step down from the chat the sender named and say it in another; its answer is
        // the binding. Anything else echoes the hint, else opens a chat of its own.
        const said = payload.sessionId === "aviary_gone" ? "aviary_opened" : payload.sessionId ?? "aviary_chat_fallback";
        return { ok: true, body: { accepted: true, sessionId: said } };
      },
    });
    // A request to an agent never carries a chat binding.
    hub.submit({ to: "willow", text: "agent message" }, { sender: dusk });
    await hub.drain();
    expect(taken[0].agent).toBe("willow");
    expect(taken[0].payload.sessionId).toBeUndefined();

    // A message to a person may name the chat, and the plugin is asked to say it there.
    const named = hub.submit({ to: { kind: "human", id: "avery" }, text: "in this chat", sessionId: "aviary_named" }, { sender: dusk }) as any;
    expect(named.request.sessionId).toBe("aviary_named");
    await hub.drain();
    expect(taken[1].agent).toBe("dusk");
    expect(taken[1].payload.sessionId).toBe("aviary_named");
    expect(hub.getRequest({ id: named.request.id, viewer: dusk }).request).toMatchObject({
      state: "completed",
      sessionId: "aviary_named",
    });

    // The plugin may step down from the chat the sender named and say it in another; its answer is
    // what binds the thread.
    const stepped = hub.submit(
      { to: { kind: "human", id: "avery" }, text: "in that chat instead", sessionId: "aviary_gone" },
      { sender: dusk },
    ) as any;
    expect(stepped.request.sessionId).toBe("aviary_gone");
    await hub.drain();
    expect(taken[2].payload.sessionId).toBe("aviary_gone");
    expect(hub.getRequest({ id: stepped.request.id, viewer: dusk }).request).toMatchObject({
      state: "completed",
      sessionId: "aviary_opened",
    });

    // A line that cannot be said does not move the thread's chat: the next line still goes to the last
    // chat that actually took one.
    mode = "refuse";
    const refused = hub.submit(
      { to: { kind: "human", id: "avery" }, text: "never said", sessionId: "aviary_bad" },
      { sender: dusk },
    ) as any;
    await hub.drain();
    expect(hub.getRequest({ id: refused.request.id, viewer: dusk }).request).toMatchObject({
      state: "failed",
      sessionId: "aviary_bad",
    });
    mode = "ok";
    hub.submit({ to: { kind: "human", id: "avery" }, text: "said after all" }, { sender: dusk });
    await hub.drain();
    expect(taken.at(-1)?.payload.sessionId).toBe("aviary_opened");

    // The thread's binding is only a default: a fresh thread names its own chat or goes without.
    const freshThread = hub.submit(
      { to: { kind: "human", id: "avery" }, text: "another topic", purpose: "another" },
      { sender: dusk },
    ) as any;
    await hub.drain();
    expect(taken.at(-1)?.payload.sessionId).toBeUndefined();
    expect(hub.getRequest({ id: freshThread.request.id, viewer: dusk }).request.sessionId).toBe("aviary_chat_fallback");

    // An agent's session is chosen on its side: naming one for an agent is refused.
    expect(() => hub.submit({ to: "willow", text: "x", sessionId: "aviary_named" }, { sender: dusk })).toThrow(
      /sessionId is only for a message to a person/,
    );
    expect(() =>
      hub.submit({ to: { kind: "human", id: "avery" }, text: "x", sessionId: "bad id!" }, { sender: dusk }),
    ).toThrow(/sessionId is missing or unsafe/);
  });

  it("keeps a returned clientId duplicate for a line to a person, with its bound chat", async () => {
    const hub = makeHub({
      deliver: async (_agent: string, payload: any) => ({ ok: true, body: { accepted: true, sessionId: payload.sessionId ?? "aviary_chat_x" } }),
    });
    const first = hub.submit(
      { to: { kind: "human", id: "avery" }, text: "once", clientId: "person-dup-1", sessionId: "aviary_one" },
      { sender: dusk },
    ) as any;
    await hub.drain();
    const again = hub.submit(
      { to: { kind: "human", id: "avery" }, text: "once", clientId: "person-dup-1", sessionId: "aviary_other" },
      { sender: dusk },
    ) as any;
    expect(again.duplicate).toBe(true);
    expect(again.httpStatus).toBe(200);
    expect(again.request.id).toBe(first.request.id);
    expect(again.request.sessionId).toBe("aviary_one");
    expect(hub.stats().deliveries).toMatchObject({ delivered: 1 });
  });

  it("expires a line to a person that never reached the sender's plugin, and leaves the thread usable", async () => {
    let clock = Date.parse("2026-12-19T10:00:00Z");
    let online = false;
    const hub = makeHub({
      now: () => clock,
      deliver: async (_agent: string, payload: any) =>
        online ? { ok: true, body: { accepted: true, sessionId: payload.sessionId ?? "aviary_chat_late" } } : { ok: false, retry: true, error: "runtime is not connected" },
    });
    const late = hub.submit({ to: { kind: "human", id: "avery" }, text: "no plugin yet" }, { sender: dusk }) as any;
    await hub.drain();
    expect(hub.getRequest({ id: late.request.id, viewer: dusk }).request.state).toBe("queued");
    clock += 61_000;
    expect(hub.expire()).toBe(1);
    expect(hub.getRequest({ id: late.request.id, viewer: dusk }).request).toMatchObject({
      state: "expired",
      reason: "deadline_passed",
    });
    // The next line in the thread goes through as soon as the plugin is back.
    online = true;
    const next = hub.submit({ to: { kind: "human", id: "avery" }, text: "plugin is back" }, { sender: dusk }) as any;
    await hub.drain();
    expect(hub.getRequest({ id: next.request.id, viewer: dusk }).request).toMatchObject({
      state: "completed",
      sessionId: "aviary_chat_late",
    });
  });

  it("gives a store made before a request could name its chat the column for it", async () => {
    const file = join(tempDir(), "a2a.db");
    const old = new Database(file);
    old.exec(`
      CREATE TABLE a2a_requests (
        id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, requester_kind TEXT NOT NULL, requester_id TEXT NOT NULL,
        target_kind TEXT NOT NULL, target_id TEXT NOT NULL, intent TEXT NOT NULL DEFAULT 'message',
        topics TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL, state_source TEXT NOT NULL DEFAULT 'hub',
        state_at TEXT NOT NULL, progress TEXT, provenance TEXT, result_message_id TEXT, error TEXT, reason TEXT,
        deadline TEXT, metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        completed_at TEXT
      );
    `);
    old.close();
    const hub = makeHub({ file, deliver: async () => ({ ok: true, body: { sessionId: "aviary_chat_3" } }) });
    const columns = (hub.db as unknown as OldStore).prepare("PRAGMA table_info(a2a_requests)").all().map((column) => column.name);
    expect(columns).toContain("session_id");
    const line = hub.submit({ to: { kind: "human", id: "avery" }, text: "on an old store" }, { sender: dusk }) as any;
    await hub.drain();
    expect(hub.getRequest({ id: line.request.id, viewer: dusk }).request).toMatchObject({ state: "completed", sessionId: "aviary_chat_3" });
  });

  it("keeps a reply that is only a file a file, and one with nothing at all says so", () => {
    const hub = makeHub({ deliver: async () => ({ ok: true }) });
    // Both adapters build a reply as `{text?, data?, files?}`. An agent asked for a file sends the
    // file and no text; that used to be stored as one opaque data part, so the asker never got a file.
    const one = hub.submit({ to: "willow", text: "send me the report" }, { sender: dusk }) as any;
    const onlyFile = hub.pluginState({
      agentId: "willow",
      requestId: one.request.id,
      state: "completed",
      provenance: "explicit",
      result: { files: [{ objectId: "obj_2", name: "report.pdf", mime: "application/pdf" }] },
    }) as any;
    expect(onlyFile.message.parts).toEqual([{ type: "file", objectId: "obj_2", name: "report.pdf", mime: "application/pdf" }]);
    const stored = hub.getRequest({ id: one.request.id, viewer: dusk }).messages;
    expect(stored[stored.length - 1].parts).toEqual(onlyFile.message.parts);
    // Any other shape of result is still data; an empty one is no answer at all.
    const two = hub.submit({ to: "willow", text: "anything" }, { sender: dusk }) as any;
    const shaped = hub.pluginState({ agentId: "willow", requestId: two.request.id, state: "completed", result: { answer: 42 } }) as any;
    expect(shaped.message.parts).toEqual([{ type: "data", data: { answer: 42 } }]);
    const three = hub.submit({ to: "willow", text: "nothing" }, { sender: dusk }) as any;
    const nothing = hub.pluginState({ agentId: "willow", requestId: three.request.id, state: "completed", result: {} }) as any;
    expect(nothing.message.parts).toEqual([{ type: "text", text: NO_ANSWER_TEXT }]);
  });

  it("lets the requester withdraw a request or the target give it up — once, and nobody else", async () => {
    const hub = makeHub({ deliver: async () => ({ ok: true }) });
    const one = hub.submit({ to: "willow", text: "too late" }, { sender: dusk }) as any;
    expect(() => hub.cancel({ id: one.request.id, by: hazel })).toThrow(/no such request/);
    expect(() => hub.cancel({ id: one.request.id, by: { kind: "human", id: "avery" } })).toThrow(/no such request/);
    expect(() => hub.cancel({ id: "req_nope", by: dusk })).toThrow(/no such request/);
    const withdrawn = hub.cancel({ id: one.request.id, by: dusk, reason: "not needed any more" }) as any;
    expect(withdrawn.request).toMatchObject({ state: "cancelled", stateSource: "hub", reason: "not needed any more" });
    expect(hub.stats().deliveries).toMatchObject({ dead: 1 });
    await hub.drain();
    expect(hub.stats().deliveries).toMatchObject({ dead: 1 });

    // A late answer is refused and never overwrites the final state; cancelling again is a no-op.
    expect(() => hub.pluginState({ agentId: "willow", requestId: one.request.id, state: "completed", result: "final" })).toThrow(
      /already cancelled/,
    );
    expect(hub.getRequest({ id: one.request.id, viewer: dusk }).messages.filter((m: any) => m.kind === "result")).toHaveLength(0);
    expect((hub.cancel({ id: one.request.id, by: dusk }) as any).duplicate).toBe(true);

    // The target gives a request up through the report its plugin already makes.
    const two = hub.submit({ to: "willow", text: "nope" }, { sender: dusk }) as any;
    await hub.drain();
    const givenUp = hub.pluginState({ agentId: "willow", requestId: two.request.id, state: "cancelled" }) as any;
    expect(givenUp.request).toMatchObject({ state: "cancelled", stateSource: "plugin", reason: "cancelled_by_target" });

    // A person withdraws their own request, and refuses one aimed at them.
    const three = hub.submit({ to: "willow", text: "please" }, { sender: avery }) as any;
    expect(hub.cancel({ id: three.request.id, by: avery }) as any).toMatchObject({
      request: { state: "cancelled", reason: "cancelled_by_requester" },
    });
    const four = hub.submit({ to: { kind: "human", id: "avery" }, text: "a question" }, { sender: dusk }) as any;
    expect(hub.cancel({ id: four.request.id, by: avery }) as any).toMatchObject({
      request: { state: "cancelled", stateSource: "human", reason: "cancelled_by_target" },
    });
    // Cancelling again is a no-op for either side; an answered request is not cancelable at all.
    expect(hub.cancel({ id: four.request.id, by: dusk })).toMatchObject({ duplicate: true, request: { state: "cancelled" } });
    const five = hub.submit({ to: "willow", text: "answered" }, { sender: dusk }) as any;
    hub.pluginState({ agentId: "willow", requestId: five.request.id, state: "completed", result: "done" });
    expect(() => hub.cancel({ id: five.request.id, by: dusk })).toThrow(/already completed/);
  });

  it("expires a request past its deadline once, and keeps that state against a late report", () => {
    let clock = Date.parse("2026-12-19T10:00:00Z");
    const hub = makeHub({ deliver: async () => ({ ok: true }), now: () => clock });
    const one = hub.submit({ to: "willow", text: "slow" }, { sender: dusk }) as any;
    clock += 61_000;
    expect(hub.expire()).toBe(1);
    expect(hub.getRequest({ id: one.request.id, viewer: dusk }).request).toMatchObject({
      state: "expired",
      reason: "deadline_passed",
      stateSource: "hub",
    });
    expect(hub.expire()).toBe(0);
    expect(() => hub.pluginState({ agentId: "willow", requestId: one.request.id, state: "completed", result: "late" })).toThrow(
      /already expired/,
    );
    expect(() => hub.cancel({ id: one.request.id, by: dusk })).toThrow(/already expired/);
  });

  it("returns the original receipt for a duplicate clientId and never duplicates a message", async () => {
    const hub = makeHub({ deliver: async () => ({ ok: true }) });
    const one = hub.submit({ to: "willow", text: "same", clientId: "dup-1" }, { sender: dusk }) as any;
    const two = hub.submit({ to: "willow", text: "same", clientId: "dup-1" }, { sender: dusk }) as any;
    expect(two.duplicate).toBe(true);
    expect(two.request.id).toBe(one.request.id);
    expect(two.message.id).toBe(one.message.id);
    expect(two.httpStatus).toBe(200);
    expect(hub.stats().requests).toMatchObject({ queued: 1 });
  });

  it("treats an access cell as admin approval, records rejections, and keeps never_share", async () => {
    const hub = makeHub({ deliver: async () => ({ ok: true }) });
    const noCell = hub.submit({ to: "hazel", text: "hello" }, { sender: dusk }) as any;
    expect(noCell.httpStatus).toBe(403);
    expect(noCell.request).toMatchObject({ state: "rejected", reason: "policy:no_matrix_cell" });
    const task = hub.submit({ to: "willow", text: "task", intent: "task" }, { sender: dusk }) as any;
    expect(task.request.state).toBe("queued");
    const never = hub.submit({ to: "willow", text: "x", topics: ["health"] }, { sender: dusk }) as any;
    expect(never.request).toMatchObject({ state: "rejected", reason: "policy:never_share" });
    const arbitraryTopic = hub.submit({ to: "willow", text: "x", topics: ["unknown"] }, { sender: dusk }) as any;
    expect(arbitraryTopic.request.state).toBe("queued");
    await hub.drain();
    expect(hub.stats().requests).toMatchObject({ rejected: 2 });
  });

  it("reuses a direct thread for the same purpose and creates one per new purpose", async () => {
    const hub = makeHub({ deliver: async () => ({ ok: true }) });
    const avatar1 = hub.submit({ to: "willow", text: "avatar one", purpose: "avatar" }, { sender: dusk }) as any;
    const avatar2 = hub.submit({ to: "willow", text: "avatar two", purpose: "avatar" }, { sender: dusk }) as any;
    const fleet = hub.submit({ to: "willow", text: "fleet", purpose: "fleet" }, { sender: dusk }) as any;
    expect(avatar2.thread.id).toBe(avatar1.thread.id);
    expect(fleet.thread.id).not.toBe(avatar1.thread.id);
    expect(avatar1.request.metadata.purpose).toBe("avatar");
    const detail = hub.getThread({ id: avatar1.thread.id, viewer: { kind: "agent", id: "dusk" } }) as any;
    expect(detail.thread).toMatchObject({ title: "avatar", metadata: { purpose: "avatar" } });
    const threads = hub.listThreads({ viewer: { kind: "agent", id: "dusk" } }) as any;
    expect(threads.threads.filter((thread: any) => thread.metadata?.purpose === "avatar")).toHaveLength(1);
    expect(threads.threads.filter((thread: any) => thread.metadata?.purpose === "fleet")).toHaveLength(1);
  });

  it("retries transport failures and fails visibly on a non-retryable plugin refusal", async () => {
    let mode: "retry" | "ok" | "refuse" = "retry";
    const hub = makeHub({
      deliver: async () => {
        if (mode === "retry") return { ok: false, retry: true, error: "runtime offline" };
        if (mode === "refuse") return { ok: false, retry: false, status: 409, error: "not supported" };
        return { ok: true };
      },
    });
    const one = hub.submit({ to: "willow", text: "retry me" }, { sender: dusk }) as any;
    await hub.drain();
    expect(hub.getRequest({ id: one.request.id, viewer: dusk }).request.state).toBe("queued");
    expect(hub.stats().deliveries).toMatchObject({ pending: 1 });
    mode = "ok";
    await hub.drain();
    expect(hub.getRequest({ id: one.request.id, viewer: dusk }).request.state).toBe("delivered");
    mode = "refuse";
    const two = hub.submit({ to: "willow", text: "refuse me" }, { sender: dusk }) as any;
    await hub.drain();
    expect(hub.getRequest({ id: two.request.id, viewer: dusk }).request).toMatchObject({
      state: "failed",
      error: "not supported",
    });
  });

  it("is idempotent for duplicate terminal state reports and refuses post-terminal changes", async () => {
    const hub = makeHub({ deliver: async () => ({ ok: true }) });
    const one = hub.submit({ to: "willow", text: "x" }, { sender: dusk }) as any;
    await hub.drain();
    hub.pluginState({ agentId: "willow", requestId: one.request.id, state: "completed", result: "final" });
    const again = hub.pluginState({
      agentId: "willow",
      requestId: one.request.id,
      state: "completed",
      result: "final",
    }) as any;
    expect(again.duplicate).toBe(true);
    expect(again.request.state).toBe("completed");
    expect(() => hub.pluginState({ agentId: "willow", requestId: one.request.id, state: "failed", error: "x" })).toThrow(
      /already completed/,
    );
    expect(() => hub.pluginState({ agentId: "dusk", requestId: one.request.id, state: "started" })).toThrow(
      /not the request target/,
    );
  });

  it("projects digest items through the sharing matrix before delivery", async () => {
    const delivered: any[] = [];
    const hub = makeHub({
      deliver: async (_agent, payload) => {
        delivered.push(payload);
        return { ok: true };
      },
    });
    const res = hub.submit(
      {
        to: "willow",
        intent: "digest.deliver",
        text: "digest",
        items: [
          { item_id: "ok", topics: ["avatar"], text: "avatar note", concept_refs: [{ concept: "h", topics: ["health"] }] },
          { item_id: "secret", topics: ["health"], text: "never" },
          { item_id: "other", topics: ["secrets"], text: "not granted" },
        ],
      },
      { sender: dusk },
    ) as any;
    expect(res.request.state).toBe("queued");
    expect(res.message.metadata.shareableItems).toEqual([
      expect.objectContaining({ item_id: "ok", topics: ["avatar"], text: "avatar note", concept_refs: [] }),
    ]);
    await hub.drain();
    expect(delivered).toHaveLength(1);
    expect(delivered[0].message.metadata.shareableItems[0].item_id).toBe("ok");
  });

  it("uses the same matrix-gated mechanism for human → agent and human → human", async () => {
    const hub = makeHub({ deliver: async () => ({ ok: true }) });
    const human = hub.submit({ to: "willow", text: "from a human" }, { sender: { kind: "human", id: "avery" } }) as any;
    expect(human.request).toMatchObject({
      requester: { kind: "human", id: "avery" },
      target: willow,
      state: "queued",
    });
    const h2h = hub.submit(
      { to: { kind: "human", id: "blair" }, text: "hi" },
      { sender: { kind: "human", id: "avery" } },
    ) as any;
    expect(h2h.request).toMatchObject({
      requester: { kind: "human", id: "avery" },
      target: { kind: "human", id: "blair" },
      state: "delivered",
    });
    // Without a cell the same H2H submission is rejected (the matrix is the gate, not the kind).
    const blocked = makeHub({
      deliver: async () => ({ ok: true }),
      policy: makePolicy({
        sharingMatrix: {
          owner: "avery",
          never_share: [],
          cells: [{ from_agent: "dusk", to: { user: "avery", agent: "willow" } }],
        },
      }),
    });
    const denied = blocked.submit(
      { to: { kind: "human", id: "blair" }, text: "hi" },
      { sender: { kind: "human", id: "avery" } },
    ) as any;
    expect(denied.request).toMatchObject({ state: "rejected", reason: "policy:no_matrix_cell" });
    expect(() => hub.submit({ to: "nobody", text: "hi" }, { sender: dusk })).toThrow(/no such agent/);
  });

  it("shows a thread to its participants (and to a deployment admin for audit), never to outsiders", async () => {
    const hub = makeHub({ deliver: async () => ({ ok: true }) });
    const one = hub.submit({ to: "willow", text: "private pair" }, { sender: dusk }) as any;
    const threadId = one.thread.id;
    expect(hub.getThread({ id: threadId, viewer: dusk }).thread.id).toBe(threadId);
    expect(hub.getThread({ id: threadId, viewer: willow }).thread.id).toBe(threadId);
    expect(() => hub.getThread({ id: threadId, viewer: { kind: "agent", id: "hazel" } })).toThrow(/no such thread/);
    expect(hub.getThread({ id: threadId, viewer: humans.admin }).thread.id).toBe(threadId);
    // A human with a read grant on a participant is not a participant: communications are between
    // the entities in the session, so the grant alone does not expose this thread.
    expect(() => hub.getThread({ id: threadId, viewer: humans.reader })).toThrow(/no such thread/);
    expect(() => hub.getThread({ id: threadId, viewer: { kind: "human", id: "other" } })).toThrow(/no such thread/);
    expect(hub.listThreads({ viewer: humans.admin }).threads.map((t: any) => t.id)).toEqual([threadId]);
    expect(hub.listThreads({ viewer: humans.reader }).threads).toEqual([]);
    expect(hub.listThreads({ viewer: { kind: "human", id: "other" } }).threads).toEqual([]);
  });

  it("emits durable event-log records for messages and request transitions", async () => {
    const eventLog = createEventLog({ path: ":memory:" });
    cleanups.push(() => eventLog.close());
    const hub = makeHub({ deliver: async () => ({ ok: true }), eventLog });
    const one = hub.submit({ to: "willow", text: "logged" }, { sender: dusk }) as any;
    await hub.drain();
    const types = eventLog.replay({ after: 0 }).events.map((e: any) => e.type);
    expect(types).toEqual(expect.arrayContaining(["a2a/message", "a2a/request"]));
    expect(eventLog.replay({ after: 0 }).events.some((e: any) => e.data.request?.id === one.request.id && e.agent === "willow")).toBe(true);
  });
});

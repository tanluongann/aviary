// The aerie connector speaks the plugin contract only. There is no SQL path and no SSH: the transport
// is the runtime channel's adapter (or the roster port during migration), and a plugin that is down is
// unreachable instead of being replaced by a schema the bridge does not own.

import { describe, expect, it, vi } from "vitest";
import { connector } from "../server/aerie.mjs";

const agent = { id: "example-agent", plugin: 9218 };

const response = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

const calls = () => {
  const fetches: { url: string; init?: RequestInit }[] = [];
  const fetchImpl = (async (input: URL | RequestInfo, init?: RequestInit) => {
    fetches.push({ url: String(input), init });
    const answer = fetchImpl.answers.shift();
    if (answer instanceof Error) throw answer;
    return answer;
  }) as typeof fetch & { answers: unknown[] };
  fetchImpl.answers = [];
  return { fetchImpl, fetches };
};

describe("the aerie connector speaks the plugin contract", () => {
  it("describes the harness through its plugin, and caches the probe", async () => {
    const io = calls();
    io.fetchImpl.answers.push(response(200, { contract: 1, agent: "example-agent", capabilities: ["sessions", "theme"] }));
    const c = connector(agent, { fetchImpl: io.fetchImpl });
    expect(await c.describe()).toMatchObject({ contract: 1, agent: "example-agent" });
    await c.describe();
    expect(io.fetches).toHaveLength(1);
    expect(io.fetches[0].url).toBe("http://127.0.0.1:9218/describe");
  });

  it("lists sessions from the plugin without a describe first", async () => {
    const io = calls();
    io.fetchImpl.answers.push(response(200, [{ id: "s1", title: "a session", progress: [] }]));
    const rows = await connector(agent, { fetchImpl: io.fetchImpl }).listSessions();
    expect(rows).toEqual([{ id: "s1", title: "a session", progress: [] }]);
    expect(io.fetches).toHaveLength(1);
    expect(io.fetches[0].url).toBe("http://127.0.0.1:9218/sessions");
  });

  it("keeps the last good describe when a later probe misses", async () => {
    const io = calls();
    io.fetchImpl.answers.push(response(200, { contract: 1, agent: "example-agent" }), new Error("slow link"));
    const c = connector(agent, { fetchImpl: io.fetchImpl });
    const now = vi.spyOn(Date, "now");
    now.mockReturnValue(1_000_000);
    expect(await c.describe()).toMatchObject({ agent: "example-agent" });
    now.mockReturnValue(1_000_000 + 6000);
    expect(await c.describe()).toMatchObject({ agent: "example-agent" });
    now.mockRestore();
  });

  it("throws when the plugin is down instead of claiming an empty list", async () => {
    const io = calls();
    io.fetchImpl.answers.push(new Error("plugin down"), new Error("plugin down"));
    const c = connector(agent, { fetchImpl: io.fetchImpl });
    await expect(c.listSessions()).rejects.toThrow("plugin down");
    expect(await c.reachable()).toBe(false);
  });

  it("reads a transcript from the plugin, and a miss is a miss", async () => {
    const io = calls();
    io.fetchImpl.answers.push(
      response(200, {}),
      response(200, {
        items: [{ id: "u-1", role: "user", text: "hi", at: "2026-12-07T00:00:00.000Z" }],
        title: "t",
        model: { provider: "deepseek", model: "deepseek-flash" },
        progress: [{ id: "render", label: "Rendering", percent: 35 }],
        artifacts: [{ id: "board", kind: "html", title: "Board", html: "<p>hi</p>" }],
        closed: true,
      }),
    );
    const read = await connector(agent, { fetchImpl: io.fetchImpl }).readSession("s1");
    expect(read).toMatchObject({
      title: "t",
      model: { provider: "deepseek", model: "deepseek-flash" },
      items: [expect.objectContaining({ role: "user", text: "hi" })],
      progress: [{ id: "render", label: "Rendering", percent: 35 }],
      artifacts: [{ id: "board", kind: "html", title: "Board", html: "<p>hi</p>" }],
      closed: true,
    });

    const miss = calls();
    miss.fetchImpl.answers.push(response(200, {}), response(404, { error: "no such session" }));
    expect(await connector(agent, { fetchImpl: miss.fetchImpl }).readSession("nope")).toBeUndefined();
  });

  it("asks for metadata-only artifacts on a transcript read", async () => {
    const io = calls();
    io.fetchImpl.answers.push(response(200, {}), response(200, { items: [], artifacts: [{ id: "a.html", kind: "html", title: "a" }] }));
    const read = await connector(agent, { fetchImpl: io.fetchImpl }).readSession("s1", { artifacts: false });
    expect(read?.artifacts).toEqual([{ id: "a.html", kind: "html", title: "a" }]);
    expect(io.fetches[1].url).toBe("http://127.0.0.1:9218/sessions/s1?artifacts=0");
  });

  it("pages a transcript by the plugin's cursor and passes before", async () => {
    const io = calls();
    io.fetchImpl.answers.push(
      response(200, {}),
      response(200, { items: [{ id: "i1" }], hasMore: true, cursor: "c1" }),
    );
    const read = await connector(agent, { fetchImpl: io.fetchImpl }).readSession("s1", {
      artifacts: false,
      before: "c0",
    });
    expect(read).toMatchObject({ items: [{ id: "i1" }], hasMore: true, cursor: "c1" });
    expect(io.fetches[1].url).toBe("http://127.0.0.1:9218/sessions/s1?artifacts=0&before=c0");
  });

  it("forwards the plugin's lastError for a failed turn", async () => {
    const io = calls();
    io.fetchImpl.answers.push(
      response(200, {}),
      response(200, {
        items: [],
        lastError: { message: "provider refused", code: "failed", at: "2026-12-09T00:00:00.000Z" },
      }),
    );
    const read = await connector(agent, { fetchImpl: io.fetchImpl }).readSession("s1");
    expect(read?.lastError).toEqual({ message: "provider refused", code: "failed", at: "2026-12-09T00:00:00.000Z" });
  });

  it("relays a message and a decision with their status", async () => {
    const io = calls();
    io.fetchImpl.answers.push(response(200, { accepted: true, mode: "turn" }), response(409, { ok: false }));
    const c = connector(agent, { fetchImpl: io.fetchImpl });
    expect(await c.sendMessage("s1", "hello", "turn")).toMatchObject({ status: 200, ok: true, body: { accepted: true } });
    expect(JSON.parse(String(io.fetches[0].init?.body))).toEqual({ text: "hello", mode: "turn" });
    expect(await c.decideApproval("r1", "approve")).toMatchObject({ status: 409, ok: false });
    expect(io.fetches[1].url).toBe("http://127.0.0.1:9218/approvals/r1");
  });

  it("forwards a message's files and the requested steer mode to the plugin", async () => {
    const io = calls();
    io.fetchImpl.answers.push(response(200, { accepted: true, mode: "steer" }));
    const c = connector(agent, { fetchImpl: io.fetchImpl });
    const files = [{ id: "f1", name: "note.txt", mime: "text/plain", size: 5, url: "https://files.example/f1" }];
    expect(await c.sendMessage("s1", "see attached", "steer", { files })).toMatchObject({
      status: 200,
      ok: true,
      body: { accepted: true, mode: "steer" },
    });
    expect(JSON.parse(String(io.fetches[0].init?.body))).toEqual({
      text: "see attached",
      mode: "steer",
      files,
    });
  });

  it("relays a stop to the plugin's interrupt route", async () => {
    const io = calls();
    io.fetchImpl.answers.push(response(202, { ok: true, taskId: "t1" }));
    const result = await connector(agent, { fetchImpl: io.fetchImpl }).interruptSession("s1");
    expect(result).toMatchObject({ status: 202, ok: true, body: { taskId: "t1" } });
    expect(io.fetches[0].url).toBe("http://127.0.0.1:9218/sessions/s1/interrupt");
    expect(io.fetches[0].init?.method).toBe("POST");
  });

  it("closes and reopens a chat through the plugin", async () => {
    const io = calls();
    io.fetchImpl.answers.push(response(200, { ok: true, closed: true }), response(200, { ok: true, closed: false }));
    const c = connector(agent, { fetchImpl: io.fetchImpl });
    expect(await c.setClosed("s1", true)).toMatchObject({ status: 200, ok: true, body: { closed: true } });
    expect(io.fetches[0].url).toBe("http://127.0.0.1:9218/sessions/s1/close");
    expect(await c.setClosed("s1", false)).toMatchObject({ status: 200, ok: true });
    expect(io.fetches[1].url).toBe("http://127.0.0.1:9218/sessions/s1/unclose");
  });
});

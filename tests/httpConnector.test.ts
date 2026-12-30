// The live connector, against a stubbed `fetch`: it only knows the bridge's routes, so these are the
// routes — what goes on the wire, and what comes back whatever the harness answered.

import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpConnector } from "../src/lib/httpConnector";

const response = (status: number, body: unknown) => {
  const text = JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, statusText: `Status ${status}`, json: async () => JSON.parse(text), text: async () => text } as unknown as Response;
};

/** each call answers with the next status/body in the list; the last one repeats */
const stubFetch = (...answers: [number, unknown][]) => {
  let calls = 0;
  const mock = vi.fn(async () => {
    const [status, body] = answers[Math.min(calls, answers.length - 1)];
    calls += 1;
    return response(status, body);
  });
  vi.stubGlobal("fetch", mock);
  return mock;
};

const sent = (call: unknown[]) => {
  const [url, init] = call as [string, RequestInit];
  return { url, method: init.method, body: init.body ? (JSON.parse(String(init.body)) as unknown) : undefined };
};

afterEach(() => vi.unstubAllGlobals());

describe("the assumed user and their preferences", () => {
  it("reads /api/me as the user, the control-plane link and the stored preferences", async () => {
    const me = {
      user: { id: "avery", name: "Avery Quinn", role: "admin", avatar: "https://id.example/avery.png" },
      controlPlaneUrl: "https://control.example/",
      preferences: { scheme: "dark" as const, hiddenAgents: ["hazel"] },
    };
    const fetchMock = stubFetch([200, me]);
    await expect(new HttpConnector().getMe?.()).resolves.toEqual(me);
    const [url] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/me");
  });

  it("PATCHes the person's own display name and reads back the updated user", async () => {
    const user = { id: "avery", name: "Avery Quinn", role: "admin", avatar: "https://id.example/avery.png" };
    const fetchMock = stubFetch([200, { user }]);
    await expect(new HttpConnector().updateMe?.({ name: "Avery Quinn" })).resolves.toEqual(user);
    expect(sent(fetchMock.mock.calls[0] as unknown[])).toEqual({
      url: "/api/me",
      method: "PATCH",
      body: { name: "Avery Quinn" },
    });
  });

  it("surfaces the bridge's display-name refusal reason", async () => {
    stubFetch([400, { error: "a display name is required" }]);
    await expect(new HttpConnector().updateMe?.({ name: " " })).rejects.toMatchObject({
      message: "a display name is required",
      status: 400,
    });
  });

  it("PUTs the full preference snapshot to the user's route", async () => {
    const fetchMock = stubFetch([200, { preferences: { scheme: "light" } }]);
    expect(await new HttpConnector().savePreferences?.({ scheme: "light", hiddenAgents: ["hazel"] })).toBe(true);
    expect(sent(fetchMock.mock.calls[0])).toEqual({
      url: "/api/me/preferences",
      method: "PUT",
      body: { scheme: "light", hiddenAgents: ["hazel"] },
    });
  });
});

describe("how far the person has read", () => {
  const marks = { "hazel/dsh-hazel|aviary-1": { id: "a-9", at: "2026-12-12T10:00:00.000Z", u: "2026-12-12T10:00:00.000Z" } };

  it("reads the marks the bridge holds", async () => {
    const fetchMock = stubFetch([200, { reads: marks }]);
    await expect(new HttpConnector().getReads?.()).resolves.toEqual(marks);
    expect(sent(fetchMock.mock.calls[0]).url).toBe("/api/me/reads");
  });

  it("PUTs the window's marks and takes back what the bridge merged", async () => {
    const merged = { ...marks, "hazel/dsh-hazel|aviary-2": { u: "2026-12-12T11:00:00.000Z" } };
    const fetchMock = stubFetch([200, { reads: merged }]);
    await expect(new HttpConnector().saveReads?.(marks)).resolves.toEqual(merged);
    expect(sent(fetchMock.mock.calls[0])).toEqual({ url: "/api/me/reads", method: "PUT", body: { reads: marks } });
  });

  it("has no marks on a bridge without the route, and reports any other refusal", async () => {
    stubFetch([404, { error: "no such endpoint" }]);
    await expect(new HttpConnector().getReads?.()).resolves.toEqual({});
    stubFetch([404, { error: "no such endpoint" }]);
    await expect(new HttpConnector().saveReads?.(marks)).rejects.toMatchObject({ status: 404 });
  });

  it("drops a mark that is not one rather than handing it to the rail", async () => {
    stubFetch([200, { reads: { ok: { u: "2026-12-12T11:00:00.000Z" }, bad: { u: "soon" }, worse: "x" } }]);
    await expect(new HttpConnector().getReads?.()).resolves.toEqual({ ok: { u: "2026-12-12T11:00:00.000Z" } });
  });
});

describe("acknowledged failed turns", () => {
  const acks = { "maple/dsh-agent-host:9206|s1": ['["2026-12-16T08:00:00.000Z","QUOTA",4,"Insufficient Balance"]'] };

  it("reads the acknowledgements the bridge holds", async () => {
    const fetchMock = stubFetch([200, { acks }]);
    await expect(new HttpConnector().getAcks?.()).resolves.toEqual(acks);
    expect(sent(fetchMock.mock.calls[0]).url).toBe("/api/me/acks");
  });

  it("PUTs acknowledgements and takes back what the bridge merged", async () => {
    const merged = { "maple/dsh-agent-host:9206|s1": [...acks["maple/dsh-agent-host:9206|s1"], "newer"] };
    const fetchMock = stubFetch([200, { acks: merged }]);
    await expect(new HttpConnector().saveAcks?.(acks)).resolves.toEqual(merged);
    expect(sent(fetchMock.mock.calls[0])).toEqual({ url: "/api/me/acks", method: "PUT", body: { acks } });
  });

  it("has no acknowledgements on a bridge without the route, and reports any other refusal", async () => {
    stubFetch([404, { error: "no such endpoint" }]);
    await expect(new HttpConnector().getAcks?.()).resolves.toEqual({});
    stubFetch([404, { error: "no such endpoint" }]);
    await expect(new HttpConnector().saveAcks?.(acks)).rejects.toMatchObject({ status: 404 });
  });

  it("drops an acknowledgement that is not a signature list", async () => {
    stubFetch([200, { acks: { ok: ["sig"], bad: ["x", 42], worse: "x", empty: [] } }]);
    await expect(new HttpConnector().getAcks?.()).resolves.toEqual({ ok: ["sig"], bad: ["x"] });
  });
});

describe("closing a chat", () => {
  it("posts close/unclose to the bridge with the owning agent", async () => {
    const fetchMock = stubFetch([200, { ok: true, closed: true }], [200, { ok: true, closed: false }]);
    const connector = new HttpConnector();
    expect(await connector.setSessionClosed?.("fennel", "dsh-fennel", "aviary-7f1c", true)).toBe(true);
    expect(await connector.setSessionClosed?.("fennel", "dsh-fennel", "aviary-7f1c", false)).toBe(true);
    expect(sent(fetchMock.mock.calls[0])).toEqual({
      url: "/api/sessions/aviary-7f1c/close?agent=fennel",
      method: "POST",
      body: undefined,
    });
    expect(sent(fetchMock.mock.calls[1]).url).toBe("/api/sessions/aviary-7f1c/unclose?agent=fennel");
  });

  it("stays false when the harness refuses", async () => {
    stubFetch([409, { error: "finish or stop the turn before closing this session" }]);
    expect(await new HttpConnector().setSessionClosed?.("fennel", "dsh-fennel", "aviary-7f1c", true)).toBe(false);
  });
});

describe("renaming a session", () => {
  it("patches the bridge title override and returns the title the session now has", async () => {
    const fetchMock = stubFetch([200, { ok: true, title: "Release triage" }], [200, { ok: true, title: "Original" }]);
    const connector = new HttpConnector();
    expect(await connector.renameSession?.("fennel", "dsh-fennel", "aviary-7f1c", "Release triage")).toBe("Release triage");
    expect(sent(fetchMock.mock.calls[0])).toEqual({
      url: "/api/sessions/aviary-7f1c/title?agent=fennel",
      method: "PATCH",
      body: { title: "Release triage" },
    });
    expect(await connector.renameSession?.("fennel", "dsh-fennel", "aviary-7f1c", "")).toBe("Original");
    expect(sent(fetchMock.mock.calls[1]).body).toEqual({ title: "" });
  });

  it("carries the bridge's refusal", async () => {
    stubFetch([400, { error: "a session title can be at most 120 characters" }]);
    await expect(new HttpConnector().renameSession?.("fennel", "dsh-fennel", "s1", "x".repeat(121))).rejects.toThrow(
      /at most 120/,
    );
  });
});

describe("creating a session", () => {
  it("asks the agent's harness, and returns the session it made — filled in where it said nothing", async () => {
    const fetchMock = stubFetch([201, { id: "aviary-7f1c", primary: false, acceptsTurns: true, origin: "session", status: "idle", asOf: "2026-12-04T10:00:00.000Z" }]);
    const session = await new HttpConnector().createSession?.("fennel", "dsh-fennel");
    expect(sent(fetchMock.mock.calls[0])).toEqual({ url: "/api/agents/fennel/sessions", method: "POST", body: {} });
    expect(session).toMatchObject({
      id: "aviary-7f1c",
      // no title yet: left empty for the UI to say so, never invented from the id
      title: "",
      items: [],
      artifacts: [],
      approvals: [],
      createdAt: "2026-12-04T10:00:00.000Z",
    });
  });

  it("carries the harness's refusal instead of a session", async () => {
    stubFetch([501, { error: "this harness cannot create sessions (no plugin)" }]);
    await expect(new HttpConnector().createSession?.("coral", "aerie-main")).rejects.toThrow("this harness cannot create sessions (no plugin)");
  });

  it("never keeps an id echoed as a title", async () => {
    // measured live 2026-12-04: the harness answers `title: <the new session's id>` while it is new
    stubFetch([201, { id: "aviary-7f1c", title: "aviary-7f1c", primary: false, acceptsTurns: true, origin: "session", status: "idle", items: [], asOf: "2026-12-04T10:00:00.000Z" }]);
    const session = await new HttpConnector().createSession?.("fennel", "dsh-fennel");
    expect(session?.title).toBe("");
  });

  it("refuses an answer that is not a session", async () => {
    stubFetch([200, { error: "nothing came back" }]);
    await expect(new HttpConnector().createSession?.("fennel", "dsh-fennel")).rejects.toThrow(/nothing came back/);
  });
});

describe("sending", () => {
  it("marks a spoken turn with voice:true", async () => {
    const fetchMock = stubFetch([200, { accepted: true, mode: "turn" }]);
    const ok = await new HttpConnector().sendMessage(
      "fennel", "dsh-fennel", "s1", "spoken words", "turn", undefined, undefined, undefined, { voice: true },
    );
    expect(ok).toBe("turn");
    expect(sent(fetchMock.mock.calls[0]).body).toMatchObject({ text: "spoken words", mode: "turn", voice: true });
  });

  it("posts the words and the mode, and reports delivery as a fact", async () => {
    const fetchMock = stubFetch([200, { accepted: true, mode: "turn" }]);
    const connector = new HttpConnector();
    expect(await connector.sendMessage?.("fennel", "dsh-fennel", "s1", "hello", "turn")).toBe("turn");
    expect(sent(fetchMock.mock.calls[0])).toEqual({
      url: "/api/sessions/s1/messages?agent=fennel",
      method: "POST",
      body: { text: "hello", mode: "turn", clientTimeZone: expect.any(String) },
    });
  });

  it("sends a steer that arrived too late once more, as a turn", async () => {
    // the turn ended between the read and the send: the words are still meant
    const fetchMock = stubFetch([409, { error: "no turn is running to steer" }], [200, { accepted: true, mode: "turn" }]);
    // and the caller is told it became a turn: it did not land inside the running turn it aimed at
    expect(await new HttpConnector().sendMessage?.("fennel", "dsh-fennel", "s1", "and the NVMe?", "steer")).toBe("turn");
    expect(fetchMock.mock.calls.map((call) => (sent(call).body as { mode: string }).mode)).toEqual(["steer", "turn"]);
  });

  it("reports a steer that landed in the running turn as one", async () => {
    stubFetch([200, { accepted: true, mode: "steer" }]);
    expect(await new HttpConnector().sendMessage?.("fennel", "dsh-fennel", "s1", "and the NVMe?", "steer")).toBe("steer");
  });

  it("carries a voice note as base64 with its mime and duration", async () => {
    const fetchMock = stubFetch([200, { accepted: true, mode: "turn" }]);
    const blob = new Blob([new TextEncoder().encode("OggS")], { type: "audio/ogg" });
    const ok = await new HttpConnector().sendMessage("fennel", "dsh-fennel", "s1", "listen", "turn", {
      blob,
      mime: "audio/ogg",
      durationMs: 3200.6,
    });
    expect(ok).toBe("turn");
    expect(sent(fetchMock.mock.calls[0]).body).toEqual({
      text: "listen",
      mode: "turn",
      audio: { mime: "audio/ogg", data: "T2dnUw==", durationMs: 3201 },
      clientTimeZone: expect.any(String),
    });
  });

  it("carries files as base64 beside the words", async () => {
    const fetchMock = stubFetch([200, { accepted: true, mode: "turn" }]);
    const blob = new Blob([new TextEncoder().encode("notes")], { type: "text/plain" });
    const ok = await new HttpConnector().sendMessage("fennel", "dsh-fennel", "s1", "see attached", "turn", undefined, [
      { blob, name: "notes.txt", mime: "text/plain" },
    ]);
    expect(ok).toBe("turn");
    expect(sent(fetchMock.mock.calls[0]).body).toEqual({
      text: "see attached",
      mode: "turn",
      files: [{ name: "notes.txt", mime: "text/plain", data: "bm90ZXM=" }],
      clientTimeZone: expect.any(String),
    });
  });

  it("keeps the audio on a steer that has to be resent as a turn", async () => {
    const fetchMock = stubFetch([409, { error: "no turn is running to steer" }], [200, { accepted: true, mode: "turn" }]);
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" });
    expect(await new HttpConnector().sendMessage("fennel", "dsh-fennel", "s1", "", "steer", { blob, mime: "audio/webm" })).toBe("turn");
    const bodies = fetchMock.mock.calls.map((call) => sent(call).body as { audio?: { data: string } });
    expect(bodies.map((body) => body.audio?.data)).toEqual(["AQID", "AQID"]);
  });

  it("does not resend anything else — a refused turn or a missing send path is simply not delivered", async () => {
    const refused = stubFetch([409, { error: "session is not live in this instance" }]);
    expect(await new HttpConnector().sendMessage?.("fennel", "dsh-fennel", "s1", "hello", "turn")).toBe(false);
    expect(refused).toHaveBeenCalledTimes(1);

    vi.unstubAllGlobals();
    const noPath = vi.fn(async () => response(501, { error: "this harness has no send path (no plugin)" }));
    vi.stubGlobal("fetch", noPath);
    expect(await new HttpConnector().sendMessage?.("fennel", "dsh-fennel", "s1", "hello", "steer")).toBe(false);
    expect(noPath).toHaveBeenCalledTimes(1);
  });
});

describe("stopping", () => {
  it("asks the bridge to stop, and treats 'nothing is running' as the state it wanted", async () => {
    const fetchMock = stubFetch([202, { ok: true }]);
    const connector = new HttpConnector();
    expect(await connector.interruptSession?.("fennel", "dsh-fennel", "s1")).toBe(true);
    expect(sent(fetchMock.mock.calls[0])).toEqual({
      url: "/api/sessions/s1/interrupt?agent=fennel",
      method: "POST",
      body: undefined,
    });

    vi.unstubAllGlobals();
    stubFetch([409, { error: "no turn is running in this session" }]);
    expect(await new HttpConnector().interruptSession?.("coral", "aerie-main", "s1")).toBe(true);

    vi.unstubAllGlobals();
    stubFetch([409, { error: "session is not live in this instance" }]);
    expect(await new HttpConnector().interruptSession?.("fennel", "dsh-fennel", "s1")).toBe(false);
  });

  it("reports a real refusal", async () => {
    stubFetch([501, { error: "this harness has no stop path (no plugin)" }]);
    expect(await new HttpConnector().interruptSession?.("fennel", "dsh-fennel", "s1")).toBe(false);
  });
});

describe("attachments", () => {
  it("resolves a plugin-relative attachment through the bridge's agent-scoped route", async () => {
    stubFetch([
      200,
      {
        id: "s1",
        items: [
          {
            id: "u-1",
            role: "user",
            text: "",
            at: "2026-12-04T10:00:00.000Z",
            attachments: [{ id: "1-0", kind: "audio", url: "/attachments/s1/1-0", mime: "audio/ogg" }],
          },
        ],
      },
    ]);
    const session = await new HttpConnector().getSession("fennel", "dsh-fennel", "s1");
    expect(session.items[0].attachments?.[0].url).toBe("/api/attachments/fennel/s1/1-0");
  });

  it("leaves an absolute or inline URL alone", async () => {
    stubFetch([
      200,
      {
        id: "s1",
        items: [
          {
            id: "a-1",
            role: "assistant",
            text: "",
            at: "2026-12-04T10:00:00.000Z",
            attachments: [
              { id: "abs", kind: "image", url: "https://example.test/pic.png" },
              { id: "ui", kind: "ui", url: "", html: "<p>x</p>" },
            ],
          },
        ],
      },
    ]);
    const session = await new HttpConnector().getSession("fennel", "dsh-fennel", "s1");
    expect(session.items[0].attachments?.map((attachment) => attachment.url)).toEqual(["https://example.test/pic.png", ""]);
  });
});

describe("reading", () => {
  it("reads a transcript on demand and keeps the id it asked for", async () => {
    stubFetch([200, { id: "echoed-by-the-harness", title: "t", items: [], asOf: "2026-12-04T10:00:00.000Z" }]);
    const session = await new HttpConnector().getSession("fennel", "dsh-fennel", "s1");
    expect(session.id).toBe("s1");
  });

  it("makes metadata-only HTML openable and changes its source when the file is edited", async () => {
    const detail = (revision: string) => ({
      items: [],
      artifacts: [{ id: "a board.html", kind: "html", title: "Board", revision }],
    });
    stubFetch([200, detail("first")], [200, detail("second")]);
    const connector = new HttpConnector();
    const first = await connector.getSession("coral", "aerie-main", "s1");
    const edited = await connector.getSession("coral", "aerie-main", "s1");
    const route = "/api/sessions/s1/artifacts/a%20board.html?agent=coral";
    expect(first.artifacts?.[0].url).toBe(`${route}&rev=first`);
    expect(edited.artifacts?.[0].url).toBe(`${route}&rev=second`);
  });

  it("turns a failed read into an error that names the status and the bridge's reason", async () => {
    stubFetch([404, { error: "no such session in the store" }]);
    await expect(new HttpConnector().getSession("fennel", "dsh-fennel", "nope")).rejects.toThrow(/404 .*no such session in the store/);
  });

  it("asks for the page before the cursor and keeps the paging fields", async () => {
    const fetchMock = stubFetch([200, { id: "s1", items: [{ id: "u-1", role: "user", text: "hi", at: "2026-12-04T10:00:00.000Z" }], hasMore: true, cursor: "7" }]);
    const session = await new HttpConnector().getSession("fennel", "dsh-fennel", "s1", "7");
    expect(sent(fetchMock.mock.calls[0]).url).toBe("/api/sessions/s1?agent=fennel&before=7");
    expect(session).toMatchObject({ hasMore: true, cursor: "7" });
  });

  it("asks for the newest window when no cursor is given", async () => {
    const fetchMock = stubFetch([200, { id: "s1", items: [] }]);
    await new HttpConnector().getSession("fennel", "dsh-fennel", "s1");
    expect(sent(fetchMock.mock.calls[0]).url).toBe("/api/sessions/s1?agent=fennel");
  });

  it("asks the session list only for rows after the last known activity", async () => {
    const fetchMock = stubFetch([200, []]);
    await new HttpConnector().listSessions("fennel", "dsh-fennel", "2026-12-13T15:53:08.446Z");
    expect(sent(fetchMock.mock.calls[0]).url).toBe(
      "/api/agents/fennel/runtimes/dsh-fennel/sessions?since=2026-12-13T15%3A53%3A08.446Z",
    );
  });
});

describe("an agent's tags", () => {
  it("PUTs the list and returns what the bridge stored", async () => {
    const fetchMock = stubFetch([200, { tags: ["infra", "media"] }]);
    await expect(new HttpConnector().setAgentTags?.("fennel", ["infra", "media"])).resolves.toEqual(["infra", "media"]);
    expect(sent(fetchMock.mock.calls[0])).toEqual({
      url: "/api/agents/fennel/tags",
      method: "PUT",
      body: { tags: ["infra", "media"] },
    });
  });

  it("carries the harness's own refusal", async () => {
    stubFetch([403, { error: "this agent does not grant admin" }]);
    await expect(new HttpConnector().setAgentTags?.("fennel", ["infra"])).rejects.toThrow(
      "this agent does not grant admin",
    );
  });

  it("refuses an answer that is not the stored list", async () => {
    stubFetch([200, {}]);
    await expect(new HttpConnector().setAgentTags?.("fennel", ["infra"])).rejects.toThrow(
      "the bridge did not return the stored tags",
    );
  });
});

describe("self sessions (notes to self)", () => {
  const note = {
    id: "note_1",
    title: "Plans",
    primary: false,
    acceptsTurns: true,
    surface: "aviary",
    origin: "session",
    sender: { kind: "human", id: "avery", name: "Avery Quinn" },
    recipient: { kind: "human", id: "avery", name: "Avery Quinn" },
    items: [
      {
        id: "entry_1",
        role: "user",
        text: "ship it",
        at: "2026-12-18T09:00:00.000Z",
        sender: { kind: "human", id: "avery", name: "Avery Quinn" },
        attachments: [
          {
            id: "att_1",
            kind: "audio",
            url: "/api/notes/note_1/attachments/att_1",
            mime: "audio/webm",
            durationMs: 900,
          },
        ],
      },
    ],
    tags: ["home"],
    artifacts: [{ id: "att_2", kind: "html", title: "report.html", url: "/api/notes/note_1/artifacts/att_2" }],
    approvals: [],
    preview: "ship it",
    entryCount: 1,
    createdAt: "2026-12-18T08:59:00.000Z",
    updatedAt: "2026-12-18T09:00:00.000Z",
    asOf: "2026-12-18T09:00:00.000Z",
  };
  const row = { ...note, items: [], artifacts: [] };

  it("lists self sessions with the since cursor", async () => {
    const fetchMock = stubFetch([200, { sessions: [row] }]);
    await expect(new HttpConnector().listSelfSessions?.("2026-12-18T08:00:00.000Z")).resolves.toEqual([row]);
    expect(sent(fetchMock.mock.calls[0])).toEqual({
      url: "/api/self/sessions?since=2026-12-18T08%3A00%3A00.000Z",
      method: undefined,
      body: undefined,
    });
  });

  it("creates, reads, sends text/audio/files, fetches artifacts, updates tags/title and deletes", async () => {
    const fetchMock = stubFetch(
      [201, { ...row, title: "", updatedAt: row.createdAt }],
      [200, note],
      [200, note],
      [200, { artifacts: [{ id: "att_2", kind: "html", title: "report.html", url: "/api/notes/note_1/artifacts/att_2", html: "<h1>hi</h1>" }] }],
      [200, { ...note, tags: ["home", "work"] }],
      [200, { ok: true }],
    );
    const connector = new HttpConnector();
    const created = await connector.createSelfSession?.();
    expect(created).toMatchObject({ id: "note_1", items: [] });
    expect(sent(fetchMock.mock.calls[0])).toEqual({ url: "/api/self/sessions", method: "POST", body: {} });
    await expect(connector.getSelfSession?.("note_1")).resolves.toEqual(note);
    const [getUrl] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(getUrl).toBe("/api/self/sessions/note_1");
    const voice = new Blob([new TextEncoder().encode("OggS")], { type: "audio/webm" });
    const file = new Blob([new TextEncoder().encode("<h1>hi</h1>")], { type: "text/html" });
    await expect(
      connector.sendSelfMessage?.("note_1", "ship it", { blob: voice, mime: "audio/webm", durationMs: 900.4 }, [
        { blob: file, name: "report.html", mime: "text/html" },
      ]),
    ).resolves.toEqual(note);
    expect(sent(fetchMock.mock.calls[2])).toEqual({
      url: "/api/self/sessions/note_1/messages",
      method: "POST",
      body: {
        text: "ship it",
        audio: { mime: "audio/webm", data: "T2dnUw==", durationMs: 900 },
        files: [{ name: "report.html", mime: "text/html", data: "PGgxPmhpPC9oMT4=" }],
      },
    });
    await expect(connector.getSelfArtifacts?.("note_1")).resolves.toEqual([
      expect.objectContaining({ id: "att_2", html: "<h1>hi</h1>" }),
    ]);
    expect(sent(fetchMock.mock.calls[3])).toEqual({
      url: "/api/self/sessions/note_1/artifacts",
      method: undefined,
      body: undefined,
    });
    await expect(connector.updateNote?.("note_1", { tags: ["home", "work"] })).resolves.toMatchObject({
      tags: ["home", "work"],
    });
    expect(sent(fetchMock.mock.calls[4])).toEqual({
      url: "/api/notes/note_1",
      method: "PATCH",
      body: { tags: ["home", "work"] },
    });
    await expect(connector.deleteNote?.("note_1")).resolves.toBe(true);
    expect(sent(fetchMock.mock.calls[5])).toEqual({ url: "/api/notes/note_1", method: "DELETE", body: undefined });
  });

  it("keeps the bridge's refusal and treats a missing note as already deleted", async () => {
    stubFetch([404, { error: "no such endpoint" }]);
    await expect(new HttpConnector().listSelfSessions?.()).rejects.toMatchObject({ status: 404 });
    stubFetch([404, { error: "no such note" }]);
    await expect(new HttpConnector().deleteNote?.("note_1")).resolves.toBe(false);
    stubFetch([413, { error: "a note entry can be at most 16000 characters" }]);
    await expect(new HttpConnector().sendSelfMessage?.("note_1", "x")).rejects.toMatchObject({
      status: 413,
      message: "a note entry can be at most 16000 characters",
    });
    stubFetch([200, { id: "note_1" }]);
    await expect(new HttpConnector().createSelfSession?.()).rejects.toThrow("the bridge did not return a session");
  });

  it("closes and reopens a self session through the session route", async () => {
    const fetchMock = stubFetch([200, { ...note, closed: true }], [200, note], [404, { error: "no such session" }]);
    const connector = new HttpConnector();
    await expect(connector.setSelfSessionClosed?.("note_1", true)).resolves.toBe(true);
    expect(sent(fetchMock.mock.calls[0] as unknown[])).toEqual({
      url: "/api/self/sessions/note_1/close",
      method: "POST",
      body: undefined,
    });
    await expect(connector.setSelfSessionClosed?.("note_1", false)).resolves.toBe(true);
    expect(sent(fetchMock.mock.calls[1] as unknown[])).toEqual({
      url: "/api/self/sessions/note_1/unclose",
      method: "POST",
      body: undefined,
    });
    await expect(connector.setSelfSessionClosed?.("note_1", true)).resolves.toBe(false);
  });
});

describe("one agent's hub A2A threads", () => {
  const threadRow = {
    id: "thr_1",
    title: "avatar",
    createdAt: "2026-12-19T10:00:00.000Z",
    updatedAt: "2026-12-19T10:05:00.000Z",
    metadata: { purpose: "avatar" },
    participants: [
      { kind: "agent", id: "fennel" },
      { kind: "agent", id: "willow" },
    ],
    latestRequest: {
      id: "req_1",
      requester: { kind: "agent", id: "willow" },
      target: { kind: "agent", id: "fennel" },
      state: "completed",
    },
  };

  it("lists the agent's threads from the admin route and drops malformed rows", async () => {
    const fetchMock = stubFetch([200, { threads: [threadRow, { id: "bad" }] }]);
    const listed = await new HttpConnector().listAgentThreads?.("fennel");
    expect(listed).toEqual([
      {
        id: "thr_1",
        title: "avatar",
        createdAt: "2026-12-19T10:00:00.000Z",
        updatedAt: "2026-12-19T10:05:00.000Z",
        metadata: { purpose: "avatar" },
        participants: [
          { kind: "agent", id: "fennel" },
          { kind: "agent", id: "willow" },
        ],
        latestRequest: {
          id: "req_1",
          requester: { kind: "agent", id: "willow" },
          target: { kind: "agent", id: "fennel" },
          state: "completed",
        },
      },
    ]);
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe("/api/admin/a2a/agents/fennel/threads");
  });

  it("shows no hub threads to a non-admin or on a bridge without the route", async () => {
    stubFetch([403, { error: "admin only" }]);
    await expect(new HttpConnector().listAgentThreads?.("fennel")).resolves.toEqual([]);
    stubFetch([404, { error: "no such endpoint" }]);
    await expect(new HttpConnector().listAgentThreads?.("fennel")).resolves.toEqual([]);
    stubFetch([500, { error: "boom" }]);
    await expect(new HttpConnector().listAgentThreads?.("fennel")).rejects.toMatchObject({ status: 500 });
  });

  it("reads one thread's detail with its messages ordered and returns undefined when it is not this agent's", async () => {
    const fetchMock = stubFetch([
      200,
      {
        thread: { id: "thr_1", createdAt: "2026-12-19T10:00:00.000Z" },
        participants: threadRow.participants,
        messages: [
          { seq: 2, id: "m2", sender: { kind: "agent", id: "fennel" }, kind: "result", parts: [{ type: "text", text: "done" }], createdAt: "2026-12-19T10:02:00.000Z" },
          { seq: 1, id: "m1", sender: { kind: "agent", id: "willow" }, kind: "request", parts: [{ type: "text", text: "please" }], createdAt: "2026-12-19T10:01:00.000Z" },
        ],
        requests: [threadRow.latestRequest],
      },
    ]);
    const detail = await new HttpConnector().getAgentThread?.("fennel", "thr_1");
    expect(detail?.messages.map((message) => message.id)).toEqual(["m1", "m2"]);
    expect(detail?.thread.latestRequest?.state).toBe("completed");
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe("/api/admin/a2a/agents/fennel/threads/thr_1");

    stubFetch([404, { error: "no such thread" }]);
    await expect(new HttpConnector().getAgentThread?.("fennel", "thr_1")).resolves.toBeUndefined();
    stubFetch([403, { error: "admin only" }]);
    await expect(new HttpConnector().getAgentThread?.("fennel", "thr_1")).resolves.toBeUndefined();
  });
});

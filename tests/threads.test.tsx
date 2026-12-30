// The mapping from hub threads to the session-shaped rows and read-only transcripts the agent page
// and reading pane use: titles, peers, statuses, message parts and sender identities.

import { describe, expect, it } from "vitest";
import {
  cleanThreadDetail,
  cleanThreadSummary,
  isAgentThread,
  threadDetailToSession,
  threadPeer,
  threadTitle,
  threadToSession,
} from "../src/lib/threads";
import type { Agent, HubThreadDetail, HubThreadSummary } from "../src/types";
import { tabFromAttachment } from "../src/lib/content";

const roster = (id: string, name: string, hue: number): Agent => ({ id, name, runtimes: [], theme: { hue } });
const agents = [roster("hazel", "Hazel", 250), roster("dusk", "Dusk", 10)];

const thread = (over: Partial<HubThreadSummary> = {}): HubThreadSummary => ({
  id: "thr_1",
  createdAt: "2026-12-19T10:00:00.000Z",
  updatedAt: "2026-12-19T10:05:00.000Z",
  metadata: {},
  participants: [
    { kind: "agent", id: "hazel", name: "Hazel" },
    { kind: "agent", id: "dusk", name: "Dusk" },
  ],
  ...over,
});

const request = (id: string, state: string) => ({
  id,
  requester: { kind: "agent", id: "hazel" },
  target: { kind: "agent", id: "dusk" },
  state,
});

describe("hub thread helpers", () => {
  it("titles a thread by its own title, then its purpose, then who it is with", () => {
    expect(threadTitle(thread({ title: "Avatar handoff" }), "hazel", agents)).toBe("Avatar handoff");
    expect(threadTitle(thread({ metadata: { purpose: "avatar" } }), "hazel", agents)).toBe("avatar");
    expect(threadTitle(thread(), "hazel", agents)).toBe("with Dusk");
    // From Dusk's side the other participant is Hazel.
    expect(threadTitle(thread(), "dusk", agents)).toBe("with Hazel");
  });

  it("names the one other agent as the peer, and only for a two-agent thread", () => {
    expect(threadPeer(thread(), "hazel", agents)).toEqual({ id: "dusk", name: "Dusk" });
    expect(threadPeer(thread(), "dusk", agents)).toEqual({ id: "hazel", name: "Hazel" });
    const wider = thread({
      participants: [...thread().participants, { kind: "agent", id: "fennel", name: "Fennel" }],
    });
    expect(threadPeer(wider, "hazel", agents)).toBeUndefined();
  });

  it("only puts a thread on an agent's page when every participant is an agent and it takes part", () => {
    expect(isAgentThread(thread(), "hazel")).toBe(true);
    expect(isAgentThread(thread(), "fennel")).toBe(false);
    const withPerson = thread({
      participants: [
        { kind: "agent", id: "hazel", name: "Hazel" },
        { kind: "human", id: "avery", name: "Avery" },
      ],
    });
    expect(isAgentThread(withPerson, "hazel")).toBe(false);
  });

  it("turns a hub thread summary into a read-only a2a session row", () => {
    const session = threadToSession(
      thread({ metadata: { purpose: "avatar" }, latestRequest: request("r1", "completed") }),
      "hazel",
      agents,
      "2026-12-19T10:06:00.000Z",
    );
    expect(session).toMatchObject({
      id: "thr_1",
      title: "avatar",
      primary: false,
      acceptsTurns: false,
      surface: "a2a",
      peer: { id: "dusk", name: "Dusk" },
      origin: "session",
      hubState: "completed",
      items: [],
      artifacts: [],
      approvals: [],
      createdAt: "2026-12-19T10:00:00.000Z",
      updatedAt: "2026-12-19T10:05:00.000Z",
      asOf: "2026-12-19T10:06:00.000Z",
    });
    // A completed hub request is not a closed harness session: the row stays in the open list.
    expect(session.status).toBeUndefined();
    expect(session.items).toEqual([]);
  });

  it("builds a read-only transcript from hub messages: sender sides, parts, files and the latest state", () => {
    const detail: HubThreadDetail = {
      thread: thread({ metadata: { purpose: "avatar" } }),
      participants: thread().participants,
      // deliberately out of order: the transcript is ordered by the hub sequence
      messages: [
        {
          seq: 2,
          id: "msg_2",
          threadId: "thr_1",
          requestId: "r1",
          sender: { kind: "agent", id: "dusk" },
          kind: "result",
          parts: [
            { type: "text", text: "see the answer" },
            { type: "file", objectId: "obj_1", name: "answer.txt", mime: "text/plain", url: "https://cdn.example/answer.txt" },
            { type: "data", data: { answer: 42 } },
          ],
          createdAt: "2026-12-19T10:02:00.000Z",
        },
        {
          seq: 1,
          id: "msg_1",
          threadId: "thr_1",
          requestId: "r1",
          sender: { kind: "agent", id: "hazel" },
          kind: "request",
          parts: [{ type: "text", text: "please reply" }],
          createdAt: "2026-12-19T10:01:00.000Z",
        },
        {
          seq: 3,
          id: "msg_3",
          threadId: "thr_1",
          sender: { kind: "agent", id: "dusk" },
          kind: "result",
          parts: [
            { type: "file", objectId: "obj_2", name: "gone.txt", mime: "text/plain" },
            { type: "file", objectId: "obj_3", name: "pixel.png", mime: "image/png", url: "https://cdn.example/pixel.png" },
          ],
          createdAt: "2026-12-19T10:03:00.000Z",
        },
      ],
      requests: [request("r1", "completed"), request("r2", "failed")],
    };

    const session = threadDetailToSession(detail, "hazel", agents, "2026-12-19T10:06:00.000Z");
    expect(session).toMatchObject({
      id: "thr_1",
      title: "avatar",
      surface: "a2a",
      acceptsTurns: false,
      hubState: "failed",
      peer: { id: "dusk", name: "Dusk" },
    });
    expect(session.items.map((item) => item.id)).toEqual(["msg_1", "msg_2", "msg_3"]);

    // The selected agent's own request is an assistant line carrying its fleet identity.
    expect(session.items[0]).toMatchObject({
      id: "msg_1",
      role: "assistant",
      text: "please reply",
      at: "2026-12-19T10:01:00.000Z",
      sender: { kind: "agent", id: "hazel", name: "Hazel", avatar: { hue: 250 } },
    });
    // The other agent's line is a user-role line with that sender, so Items puts it on the peer side.
    expect(session.items[1]).toMatchObject({
      id: "msg_2",
      role: "user",
      sender: { kind: "agent", id: "dusk", name: "Dusk", avatar: { hue: 10 } },
      text: "see the answer\n\ndata: {\"answer\":42}",
      attachments: [
        {
          id: "obj_1",
          kind: "file",
          url: "https://cdn.example/answer.txt",
          mime: "text/plain",
          title: "answer.txt",
        },
      ],
    });
    // A file with no signed URL says so instead of pretending it can be opened; an image is an image.
    expect(session.items[2].text).toBe("file: gone.txt (unavailable)");
    expect(session.items[2].attachments).toEqual([
      { id: "obj_3", kind: "image", url: "https://cdn.example/pixel.png", mime: "image/png", title: "pixel.png" },
    ]);
  });

  it("renders a peer artifact part as an openable HTML attachment with its title", () => {
    const detail: HubThreadDetail = {
      thread: thread(),
      participants: thread().participants,
      messages: [
        {
          seq: 1,
          id: "msg_art",
          threadId: "thr_1",
          sender: { kind: "agent", id: "dusk" },
          kind: "result",
          parts: [
            {
              type: "artifact",
              objectId: "file_art",
              artifactId: "weekly-report.html",
              sessionId: "sess-1",
              title: "Weekly report",
              name: "weekly-report.html",
              mime: "text/html",
              url: "https://files.example/weekly-report.html",
            },
          ],
          createdAt: "2026-12-19T10:02:00.000Z",
        },
      ],
      requests: [request("r1", "completed")],
    };
    const session = threadDetailToSession(detail, "hazel", agents, "2026-12-19T10:06:00.000Z");
    const attachment = session.items[0].attachments?.[0];
    expect(attachment).toMatchObject({
      id: "file_art",
      kind: "file",
      url: "https://files.example/weekly-report.html",
      mime: "text/html",
      title: "Weekly report",
    });
    // The content panel opens it in the same sandboxed HTML reader as the peer's own artifacts.
    expect(tabFromAttachment(attachment!)).toMatchObject({
      kind: "html",
      title: "Weekly report",
      url: "https://files.example/weekly-report.html",
    });
  });

  it("cleans malformed summaries and details instead of trusting the wire", () => {
    expect(cleanThreadSummary(null)).toBeUndefined();
    expect(cleanThreadSummary({ id: "thr_x" })).toBeUndefined();
    const summary = cleanThreadSummary({
      id: "thr_1",
      createdAt: "2026-12-19T10:00:00.000Z",
      metadata: { purpose: "avatar" },
      participants: [{ kind: "agent", id: "hazel" }, { kind: "nonsense", id: "dusk" }, { id: "" }, null],
      latestRequest: { id: "r1", requester: { kind: "agent", id: "hazel" }, target: { kind: "agent", id: "dusk" }, state: "completed" },
    });
    expect(summary).toMatchObject({ id: "thr_1", updatedAt: "2026-12-19T10:00:00.000Z" });
    expect(summary?.participants).toEqual([
      { kind: "agent", id: "hazel" },
      { kind: "agent", id: "dusk" },
    ]);

    const detail = cleanThreadDetail({
      thread: { id: "thr_1", createdAt: "2026-12-19T10:00:00.000Z" },
      participants: [{ kind: "agent", id: "hazel" }, { kind: "agent", id: "dusk" }],
      messages: [
        { seq: 2, id: "m2", sender: { kind: "agent", id: "dusk" }, kind: "result", parts: [{ type: "text", text: "second" }, { type: "weird" }], createdAt: "2026-12-19T10:02:00.000Z" },
        { seq: 1, id: "m1", sender: { kind: "agent", id: "hazel" }, kind: "request", parts: [{ type: "text", text: "first" }], createdAt: "2026-12-19T10:01:00.000Z" },
        { id: "bad", kind: "request" },
      ],
      requests: [{ id: "r1", requester: { kind: "agent", id: "hazel" }, target: { kind: "agent", id: "dusk" }, state: "completed" }, { id: "bad" }],
    });
    expect(detail?.messages.map((message) => message.id)).toEqual(["m1", "m2"]);
    expect(detail?.messages[1].parts).toEqual([{ type: "text", text: "second" }]);
    expect(detail?.requests.map((entry) => entry.id)).toEqual(["r1"]);
    expect(detail?.thread.latestRequest?.state).toBe("completed");
  });
});

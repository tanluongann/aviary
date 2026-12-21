// The DSH projection, against synthetic events shaped like the real log (sampled from
// ~/.dsh/sessions/--home-aviary-.dsh-fennel--/…/session.v4.jsonl.zstd on 2026-12-04).
// The store reader moved into the harness plugin; these are the pure mapping functions alone.

import { describe, expect, it } from "vitest";
import { isHumanMessage, isSafeId, mergeLiveRows, messageText, projectItems, projectLastError, titleOf, toolSummary } from "../server/dsh.mjs";

const t = (n: number) => 1796339924000 + n * 1000;

const userEvent = (seq: number, text: string) => ({
  type: "user/message",
  seq,
  time: t(seq),
  data: { role: "user", content: [{ type: "text", text }] },
});

const assistantEvent = (seq: number, text: string) => ({
  type: "assistant/message",
  seq,
  time: t(seq),
  data: {
    turn: 1,
    step: 1,
    message: {
      role: "assistant",
      content: [
        { type: "reasoning", text: "thinking, not for the UI" },
        { type: "text", text },
      ],
    },
  },
});

const callEvent = (seq: number, callId: string, command: string) => ({
  type: "tool/call",
  seq,
  time: t(seq),
  data: { turn: 1, step: 1, callId, name: "bash", arguments: JSON.stringify({ command, description: "d" }) },
});

const resultEvent = (seq: number, text: string) => ({
  type: "tool/result",
  seq,
  time: t(seq),
  data: { message: { role: "tool", content: [{ type: "text", text }] } },
});

const turnStart = (seq: number) => ({ type: "turn/start", seq, time: t(seq), data: { turn: 1 } });

describe("message projection", () => {
  it("keeps the text parts and drops reasoning", () => {
    expect(messageText([{ type: "reasoning", text: "x" }, { type: "text", text: "hello" }, { type: "tool-call" }])).toBe("hello");
    expect(messageText(undefined)).toBe("");
  });

  it("turns a message log into items in order, with the clock from the event", () => {
    const { items } = projectItems([userEvent(1, "hi"), assistantEvent(2, "hello")]);
    expect(items.map((i) => [i.role, i.text])).toEqual([
      ["user", "hi"],
      ["assistant", "hello"],
    ]);
    expect(items[0].at).toBe(new Date(t(1)).toISOString());
  });

  it("keeps a tool call and its result as two rows, the call carrying what it ran", () => {
    const { items } = projectItems([
      userEvent(1, "run it"),
      callEvent(2, "c1", "disk-check /dev/sda1 --json"),
      resultEvent(3, "exit 0\nwarnings 0"),
    ]);
    const tools = items.filter((i) => i.role === "tool");
    expect(tools).toHaveLength(2);
    expect(tools[0].tool).toMatchObject({ name: "bash", state: "start", summary: "disk-check /dev/sda1 --json" });
    expect(tools[1].tool?.state).toBe("end");
    expect(tools[1].text).toContain("warnings 0");
  });

  it("does not put the host's injected context in the human's mouth", () => {
    // measured live 2026-12-05: instructions, runtime snapshot, skill catalog and time are logged as
    // user/message with a source.kind of their own — four of five "user" lines in a fresh session
    const context = (seq: number, kind: string) => ({
      type: "user/message",
      seq,
      time: t(seq),
      data: { role: "user", source: { kind }, content: [{ type: "text", text: "internal scaffolding" }] },
    });
    const { items } = projectItems([
      context(1, "agent-instructions"),
      context(2, "runtime-context"),
      context(3, "skill-catalog"),
      context(4, "time-context"),
      { ...userEvent(5, "hello"), data: { ...userEvent(5, "hello").data, source: { kind: "user" } } },
      assistantEvent(6, "hi"),
    ]);
    expect(items.map((i) => [i.role, i.text])).toEqual([
      ["user", "hello"],
      ["assistant", "hi"],
    ]);
  });

  it("drops a compaction checkpoint, which the host also logs as a user message", () => {
    // measured live 2026-12-08: 25 checkpoints in one session, rendered as the human's words
    expect(isHumanMessage({ source: { kind: "compact-checkpoint", compactionId: "c1" } })).toBe(false);
    expect(isHumanMessage({ source: { kind: "some-future-injection" } })).toBe(false);
  });

  it("keeps a user message that carries no source at all", () => {
    // older logs (and the model fixtures) do not carry `source`; dropping them would empty real transcripts
    expect(isHumanMessage({ role: "user", content: [] })).toBe(true);
    expect(isHumanMessage({ source: { kind: "user" } })).toBe(true);
    expect(isHumanMessage({ source: { kind: "runtime-context" } })).toBe(false);
    expect(projectItems([userEvent(1, "hi")]).items).toHaveLength(1);
  });
});

describe("window: a transcript is a conversation, not a wall of commands", () => {
  const longTurn = (turn: number) => {
    const seq = turn * 1000;
    return [
      turnStart(seq),
      userEvent(seq + 1, `question ${turn}`),
      assistantEvent(seq + 2, `answer ${turn}`),
      ...Array.from({ length: 40 }, (_, i) => callEvent(seq + 10 + i * 2, `c${turn}-${i}`, `ls ${i}`)),
      ...Array.from({ length: 40 }, (_, i) => resultEvent(seq + 11 + i * 2, `out ${i}`)),
    ];
  };

  it("keeps only the newest turns", () => {
    const events = [1, 2, 3, 4, 5, 6].flatMap(longTurn);
    const { items } = projectItems(events);
    expect(items.some((i) => i.text === "question 1")).toBe(false);
    expect(items.some((i) => i.text === "answer 6")).toBe(true);
  });

  it("budgets the tool rows to the newest few, and keeps the messages that survive the window", () => {
    const { items } = projectItems([1, 2, 3].flatMap(longTurn));
    expect(items.filter((i) => i.role === "tool").length).toBeLessThanOrEqual(24);
    expect(items.filter((i) => i.role === "assistant").length).toBeGreaterThan(0);
  });

  it("carries the last title the harness wrote", () => {
    const events = [
      { type: "session/title", seq: 1, time: t(1), data: { title: "first" } },
      { type: "session/title", seq: 2, time: t(2), data: { title: "second" } },
    ];
    expect(projectItems(events).title).toBe("second");
  });
});

describe("paging: the page before the oldest line on screen", () => {
  const events = [
    userEvent(1, "one"),
    assistantEvent(2, "re: one"),
    userEvent(3, "two"),
    assistantEvent(4, "re: two"),
    userEvent(5, "three"),
    assistantEvent(6, "re: three"),
  ];

  it("returns what is older than the cursor, with the cursor of its own oldest line", () => {
    const all = projectItems(events);
    expect(all.cursor).toBe("1");
    expect(all.hasMore).toBe(false);

    const page = projectItems(events, { before: 5 });
    expect(page.items.map((i) => i.text)).toEqual(["one", "re: one", "two", "re: two"]);
    expect(page.cursor).toBe("1");
    // nothing older than the page's own cursor: it is the first page
    expect(page.hasMore).toBe(false);
  });

  it("says there is more when the window itself left older turns out", () => {
    const turns = [1, 2, 3, 4].flatMap((n) => [
      turnStart(n * 10),
      userEvent(n * 10 + 1, `q${n}`),
      assistantEvent(n * 10 + 2, `a${n}`),
    ]);
    const newest = projectItems(turns);
    expect(newest.hasMore).toBe(true);
    const older = projectItems(turns, { before: Number(newest.cursor) });
    expect(older.items.map((i) => i.text)).toEqual(["q1", "a1"]);
    expect(older.hasMore).toBe(false);
  });

  it("does not offer a page when only turn markers are older", () => {
    const markers = [turnStart(1), userEvent(2, "hello"), assistantEvent(3, "hi")];
    const page = projectItems(markers, { before: 2 });
    expect(page.items).toEqual([]);
    expect(page.cursor).toBeUndefined();
    expect(page.hasMore).toBe(false);
  });
});

describe("the last turn's failure", () => {
  const start = (seq: number, turn: number) => ({ type: "turn/start", seq, time: t(seq), data: { turn } });
  const end = (seq: number, turn: number, reason: unknown) => ({ type: "turn/end", seq, time: t(seq), data: { turn, reason } });
  const failed = [
    start(1, 3),
    end(2, 3, { kind: "error", error: { message: "400: provider refused", code: "INVALID_REQUEST" } }),
  ];
  const error = { message: "400: provider refused", at: new Date(t(2)).toISOString(), code: "INVALID_REQUEST", turn: 3 };

  it("is the last turn's error, and clears on a newer start or a successful end", () => {
    expect(projectLastError(failed)).toEqual(error);
    expect(projectLastError([...failed, start(3, 4)])).toBeUndefined();
    expect(projectLastError([...failed, start(3, 4), end(4, 4, { kind: "done" })])).toBeUndefined();
  });

  it("is on the live page only, never on a paged history read", () => {
    expect(projectItems(failed).lastError).toEqual(error);
    expect(projectItems(failed, { before: 2 }).lastError).toBeUndefined();
  });
});

describe("tools and paths", () => {
  it("summarises a call by its command, then a description, then the name", () => {
    expect(toolSummary("bash", JSON.stringify({ command: "ls -la\nsecond line" }))).toBe("ls -la");
    expect(toolSummary("read", JSON.stringify({ path: "/etc/hosts" }))).toBe("/etc/hosts");
    expect(toolSummary("weird", "not json at all")).toBe("not json at all");
  });

  it("refuses anything that could walk a path", () => {
    expect(isSafeId("sess-0003")).toBe(true);
    expect(isSafeId("../../etc/passwd")).toBe(false);
    expect(isSafeId("a/b")).toBe(false);
    expect(isSafeId("")).toBe(false);
  });
});

describe("mergeLiveRows: the index, plus what the plugin has that it has not seen", () => {
  const asOf = new Date(t(0)).toISOString();
  const indexed = [{ id: "on-disk", title: "from the store", status: "idle", items: [], asOf }];

  it("adds a session made a moment ago, normalised like the rows beside it", () => {
    const live = {
      id: "aviary-7f1c",
      primary: false,
      acceptsTurns: true,
      origin: "session",
      status: "idle",
      items: [],
      artifacts: [],
      approvals: [],
      updatedAt: t(5),
      asOf,
    };
    const [row] = mergeLiveRows([], [live]);
    expect(row).toMatchObject({
      id: "aviary-7f1c",
      // the harness has not named it yet, and an id is not a title
      title: "(untitled session)",
      createdAt: new Date(t(5)).toISOString(),
      items: [],
      artifacts: [],
      approvals: [],
    });
  });

  it("lets the index win where both have the session, and never doubles a row", () => {
    const live = [{ id: "on-disk", title: "what the plugin calls it", items: [] }, { id: "fresh", items: [] }];
    const out = mergeLiveRows(indexed, live);
    expect(out.map((s) => s.id)).toEqual(["on-disk", "fresh"]);
    expect(out[0].title).toBe("from the store");
  });

  it("tightens a session's surface facts from the plugin, never loosens them", () => {
    const [row] = mergeLiveRows(
      [{ id: "fm", acceptsTurns: true, surface: "other", items: [], asOf }],
      [{ id: "fm", acceptsTurns: false, surface: "feishu", primary: true, items: [] }],
    );
    expect(row).toMatchObject({ acceptsTurns: false, surface: "feishu", primary: true });
  });

  it("keeps the bridge's dreaming mark over an older plugin that has not learned it", () => {
    // the pin marks the dream lane; a plugin built before the surface existed would pull it back to other
    const [row] = mergeLiveRows(
      [{ id: "session-dream", title: "dreaming", surface: "dreaming", acceptsTurns: false, items: [], asOf }],
      [{ id: "session-dream", acceptsTurns: false, surface: "other", items: [] }],
    );
    expect(row).toMatchObject({ title: "dreaming", surface: "dreaming", acceptsTurns: false });
  });

  it("ignores a row without a safe id, and a plugin that answered nonsense", () => {
    expect(mergeLiveRows(indexed, [{ title: "no id" }])).toBe(indexed);
    expect(mergeLiveRows(indexed, [{ id: "../etc", items: [] }])).toBe(indexed);
    expect(mergeLiveRows(indexed, null)).toBe(indexed);
    expect(mergeLiveRows(indexed, { error: "down" })).toBe(indexed);
  });

  it("keeps a title the plugin did choose, but not one that merely echoes the id", () => {
    expect(mergeLiveRows([], [{ id: "abc", title: "Fix the NAS", items: [] }])[0].title).toBe("Fix the NAS");
    expect(mergeLiveRows([], [{ id: "abc", title: "abc", items: [] }])[0].title).toBe("(untitled session)");
  });

  it("never lets an echoed id pass as a title", () => {
    expect(titleOf("Casual greeting", "s1")).toBe("Casual greeting");
    expect(titleOf("s1", "s1")).toBe("(untitled session)");
    expect(titleOf("   ", "s1")).toBe("(untitled session)");
    expect(titleOf(undefined, "s1")).toBe("(untitled session)");
  });

  it("takes the list's own freshness, so one list keeps the order the bridge chose", () => {
    // the UI sorts by `asOf`; a plugin row stamped with its own clock would sort apart from the rest
    const [, added] = mergeLiveRows(indexed, [{ id: "fresh", asOf: "2026-12-03T19:00:00.000Z", items: [] }], asOf);
    expect(added.asOf).toBe(asOf);
  });
});

import { describe, expect, it } from "vitest";
import {
  advanceMark,
  baselineMark,
  cleanMarks,
  lastLine,
  mergeMarks,
  movedSince,
  newMessages,
  NOTHING,
  pruneMarks,
  readKey,
  totalOf,
  unreadLabel,
  unreadOf,
  unreadTracked,
} from "../src/lib/unread";
import type { Session, SessionItem } from "../src/types";

const line = (id: string, role: SessionItem["role"], at: string): SessionItem => ({ id, role, text: id, at });

const T0 = "2026-12-12T10:00:00.000Z";
const at = (seconds: number) => new Date(Date.parse(T0) + seconds * 1000).toISOString();

const chat = (over: Partial<Session> = {}): Session => ({
  id: "s1",
  title: "a chat",
  primary: false,
  acceptsTurns: true,
  origin: "session",
  items: [],
  artifacts: [],
  approvals: [],
  createdAt: at(0),
  updatedAt: at(0),
  asOf: at(0),
  ...over,
});

describe("which chats are tracked", () => {
  it("tracks a chat the human can write in, and not a task or a read-only surface", () => {
    expect(unreadTracked(chat())).toBe(true);
    expect(unreadTracked(chat({ origin: "task", acceptsTurns: false }))).toBe(false);
    expect(unreadTracked(chat({ acceptsTurns: false, surface: "feishu" }))).toBe(false);
    expect(unreadTracked(chat({ acceptsTurns: false, surface: "other" }))).toBe(false);
  });

  it("keys a mark by the route's three parts", () => {
    expect(readKey("hazel", "dsh-hazel", "aviary-1")).toBe("hazel/dsh-hazel|aviary-1");
  });

  it("takes a chat first seen as read as it stands", () => {
    expect(baselineMark(chat({ updatedAt: "2026-12-12T10:00:00+00:00" }))).toEqual({ u: T0 });
    expect(baselineMark(chat({ updatedAt: undefined }))).toBeUndefined();
  });
});

describe("a chat nobody has looked at", () => {
  it("shows nothing", () => {
    expect(unreadOf(chat({ updatedAt: at(60) }), undefined, [line("a-1", "assistant", at(60))])).toEqual(NOTHING);
  });
});

describe("a chat seen only as a row", () => {
  const mark = baselineMark(chat({ updatedAt: at(0) }));

  it("is read while the row has not moved", () => {
    expect(unreadOf(chat({ updatedAt: at(0) }), mark, undefined)).toEqual(NOTHING);
  });

  it("is fresh with no count until the transcript answers, then counts the agent's lines", () => {
    const moved = chat({ updatedAt: at(30) });
    expect(unreadOf(moved, mark, undefined)).toEqual({ fresh: true, count: 0 });
    expect(unreadOf(moved, mark, [])).toEqual({ fresh: true, count: 0 });
    const items = [line("u-1", "user", at(-50)), line("a-1", "assistant", at(-40)), line("tc-2", "tool", at(20)), line("u-2", "user", at(25)), line("a-2", "assistant", at(30))];
    expect(unreadOf(moved, mark, items)).toEqual({ fresh: true, count: 1 });
  });

  it("is fresh with no count when the chat changed but the agent said nothing new (a failed turn)", () => {
    const moved = chat({ updatedAt: at(30) });
    expect(unreadOf(moved, mark, [line("a-1", "assistant", at(-40)), line("tr-2", "tool", at(30))])).toEqual({ fresh: true, count: 0 });
  });
});

describe("a chat the human has read", () => {
  const items = [line("u-1", "user", at(0)), line("a-1", "assistant", at(1)), line("tc-2", "tool", at(2)), line("a-2", "assistant", at(3))];
  const mark = { id: "a-2", at: at(3), u: at(3) };

  it("is read while nothing newer is in the transcript", () => {
    expect(unreadOf(chat({ updatedAt: at(3) }), mark, items)).toEqual(NOTHING);
  });

  it("counts agent lines after the one they saw, and not their own lines or tool rows", () => {
    const next = [...items, line("u-2", "user", at(10)), line("tc-3", "tool", at(11)), line("a-3", "assistant", at(12)), line("a-4", "assistant", at(13))];
    expect(newMessages(next, mark)).toBe(2);
  });

  it("counts by time once the line they saw has left the page", () => {
    const page = [line("a-9", "assistant", at(100)), line("a-10", "assistant", at(101)), line("tr-11", "tool", at(102))];
    expect(newMessages(page, mark)).toBe(2);
  });

  it("does not count a line sent from this page", () => {
    expect(lastLine([...items, line("local-1", "user", at(50))])?.id).toBe("a-2");
    expect(newMessages([...items, line("local-2", "assistant", at(50))], mark)).toBe(0);
  });

  it("finds the newest line and counts new messages even when the transcript arrived out of order", () => {
    const outOfOrder = [
      line("a-4", "assistant", at(13)),
      line("u-2", "user", at(10)),
      line("a-3", "assistant", at(12)),
      line("a-1", "assistant", at(1)),
      line("tc-3", "tool", at(11)),
    ];
    expect(lastLine(outOfOrder)?.id).toBe("a-4");
    expect(newMessages(outOfOrder, mark)).toBe(2);
  });
});

describe("a mark only moves forward", () => {
  it("keeps the newer line and the later row time", () => {
    const prev = { id: "a-2", at: at(3), u: at(3) };
    expect(advanceMark(prev, { id: "a-1", at: at(1), u: at(9) })).toEqual({ id: "a-2", at: at(3), u: at(9) });
    expect(advanceMark(prev, { id: "a-5", at: at(5), u: at(1) })).toEqual({ id: "a-5", at: at(5), u: at(3) });
  });

  it("keeps the line it had when the next mark has none (the transcript was still loading)", () => {
    expect(advanceMark({ id: "a-2", at: at(3), u: at(3) }, { u: at(7) })).toEqual({ id: "a-2", at: at(3), u: at(7) });
    expect(advanceMark(undefined, { u: at(7) })).toEqual({ u: at(7) });
  });

  it("compares stamps from two sources as times, not as text", () => {
    expect(advanceMark({ id: "a-1", at: "2026-12-12T10:00:01.000Z" }, { id: "a-1", at: "2026-12-12T10:00:00.500Z" }).at).toBe("2026-12-12T10:00:01.000Z");
    expect(movedSince(chat({ updatedAt: "2026-12-12T10:00:01.000Z" }), { u: "2026-12-12T10:00:00.999Z" })).toBe(true);
    expect(movedSince(chat({ updatedAt: "2026-12-12T10:00:00Z" }), { u: "2026-12-12T10:00:00.000Z" })).toBe(false);
  });

  it("takes the transcript read into account as well as the mark", () => {
    const session = chat({ updatedAt: at(40) });
    expect(movedSince(session, { id: "a-2", at: at(3), u: at(3) })).toBe(true);
    expect(movedSince(session, { id: "a-2", at: at(3), u: at(3) }, at(40))).toBe(false);
    expect(movedSince(chat({ updatedAt: undefined }), { u: at(3) })).toBe(false);
  });

  it("merges two windows so neither undoes the other", () => {
    const desktop = { k1: { id: "a-4", at: at(40), u: at(40) }, k2: { u: at(5) } };
    const phone = { k1: { id: "a-2", at: at(20), u: at(20) }, k3: { u: at(1) } };
    expect(mergeMarks(desktop, phone)).toEqual({ ...desktop, k3: { u: at(1) } });
    expect(mergeMarks(phone, desktop)).toEqual({ k1: desktop.k1, k2: { u: at(5) }, k3: { u: at(1) } });
  });
});

describe("totals and labels", () => {
  it("adds the messages and is fresh when any chat is", () => {
    expect(totalOf([NOTHING, { fresh: true, count: 2 }, { fresh: true, count: 0 }, { fresh: true, count: 3 }])).toEqual({ fresh: true, count: 5 });
    expect(totalOf([NOTHING, NOTHING])).toEqual(NOTHING);
  });

  it("caps the pill", () => {
    expect(unreadLabel(3)).toBe("3");
    expect(unreadLabel(99)).toBe("99");
    expect(unreadLabel(140)).toBe("99+");
  });
});

describe("what is kept", () => {
  it("forgets marks older than the age and keeps the newest within the cap", () => {
    const now = Date.parse(at(0)) + 60 * 24 * 60 * 60 * 1000;
    const marks = {
      old: { u: at(0) },
      recent: { id: "a-1", at: new Date(now - 1000).toISOString(), u: new Date(now - 1000).toISOString() },
      mid: { u: new Date(now - 10 * 24 * 60 * 60 * 1000).toISOString() },
    };
    expect(Object.keys(pruneMarks(marks, now)).sort()).toEqual(["mid", "recent"]);
    expect(Object.keys(pruneMarks(marks, now, undefined, 1))).toEqual(["recent"]);
  });

  it("drops anything that is not a mark", () => {
    const cleaned = cleanMarks({
      ok: { id: "a-1", at: "2026-12-12T10:00:00+00:00", u: T0, extra: "ignored" },
      onlyTime: { u: T0 },
      badTime: { u: "yesterdayish" },
      empty: {},
      nested: { id: { $: 1 } },
      "": { u: T0 },
    });
    expect(cleaned).toEqual({ ok: { id: "a-1", at: T0, u: T0 }, onlyTime: { u: T0 } });
    expect(cleanMarks("nope")).toEqual({});
    expect(cleanMarks([["u", T0]])).toEqual({});
  });
});

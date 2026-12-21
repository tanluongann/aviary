// The transcript cache is the browser's last window of a conversation, including the artifacts it
// carried so the content panel's tabs can rebuild. These pin the bounds (recent sessions, last lines)
// and the "malformed is no cache" rule.

import { describe, expect, it } from "vitest";
import { readTranscriptCache, transcriptCacheKey, writeTranscriptCache } from "../src/lib/transcriptCache";
import { fixtureSessions } from "./fixtures/canonical";
import type { Session, SessionItem } from "../src/types";

const USER = "avery";
const base = fixtureSessions["fennel/dsh-agent-host:9207"][0];

const item = (index: number): SessionItem => ({
  id: `line-${index}`,
  role: index % 2 === 0 ? "user" : "assistant",
  text: `line ${index}`,
  at: new Date(Date.UTC(2026, 11, 13, 10, 0, index)).toISOString(),
});

const session = (over: Partial<Session> = {}): Session => ({
  ...base,
  items: [item(0), item(1)],
  artifacts: [
    {
      id: "a-cache",
      kind: "html",
      title: "Cached report",
      html: "<p>the cached document</p>",
    },
  ],
  ...over,
});

describe("the transcript's local store", () => {
  it("round-trips the latest messages and the artifact document", () => {
    const value = session();
    writeTranscriptCache({ [value.id]: value }, USER);
    const cached = readTranscriptCache(USER)[value.id];
    expect(cached.items.map((entry) => entry.text)).toEqual(["line 0", "line 1"]);
    expect(cached.artifacts[0]).toMatchObject({
      id: "a-cache",
      title: "Cached report",
      html: "<p>the cached document</p>",
    });
    expect(cached.hasMore).toBe(false);
    expect(cached.cursor).toBeUndefined();
    expect(window.localStorage.getItem(transcriptCacheKey(USER))).toBeTruthy();
  });

  it("keeps only the newest lines of a long transcript", () => {
    const long = session({ items: Array.from({ length: 80 }, (_, index) => item(index)) });
    writeTranscriptCache({ [long.id]: long }, USER);
    const cached = readTranscriptCache(USER)[long.id];
    expect(cached.items).toHaveLength(50);
    expect(cached.items[0].text).toBe("line 30");
    expect(cached.items[cached.items.length - 1].text).toBe("line 79");
  });

  it("orders an out-of-order cached transcript before keeping the newest window", () => {
    // the shape a broken merge used to store: newer lines first, older lines after
    const newer = Array.from({ length: 25 }, (_, index) => item(55 + index));
    const older = Array.from({ length: 55 }, (_, index) => item(index));
    const corrupted = session({ items: [...newer, ...older] });
    writeTranscriptCache({ [corrupted.id]: corrupted }, USER);
    const cached = readTranscriptCache(USER)[corrupted.id];
    expect(cached.items).toHaveLength(50);
    expect(cached.items.map((entry) => entry.text)).toEqual(
      Array.from({ length: 50 }, (_, index) => `line ${index + 30}`),
    );
  });

  it("keeps the cached window per user and treats malformed data as empty", () => {
    writeTranscriptCache({ [session().id]: session() }, USER);
    expect(readTranscriptCache("someone-else")).toEqual({});

    window.localStorage.setItem(transcriptCacheKey(USER), "{ not json");
    expect(readTranscriptCache(USER)).toEqual({});

    window.localStorage.setItem(transcriptCacheKey(USER), JSON.stringify({ version: 2, sessions: {} }));
    expect(readTranscriptCache(USER)).toEqual({});
  });

  it("preserves scoped cache keys when a session id is shared across runtimes", () => {
    const first = session({ id: "shared", title: "first" });
    const second = session({ id: "shared", title: "second" });
    writeTranscriptCache({ "a/r1|shared": first, "b/r2|shared": second }, USER);
    expect(readTranscriptCache(USER)["a/r1|shared"].title).toBe("first");
    expect(readTranscriptCache(USER)["b/r2|shared"].title).toBe("second");
  });
});

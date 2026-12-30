// Session titles are Aviary's own label over the harness's: the bridge keeps an explicit human rename
// per agent/session, refuses a too-long title, and an empty title leaves a cleared tombstone that
// remembers when it was cleared.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let store: typeof import("../server/session-titles.mjs");
const dir = mkdtempSync(join(tmpdir(), "aviary-session-titles-"));
const file = join(dir, "session-titles.json");
const writeStore = (value: unknown) => writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
const at = (min: number) => Date.parse(`2026-12-30T09:${String(min).padStart(2, "0")}:00.000Z`);

beforeAll(async () => {
  process.env.AVIARY_SESSION_TITLES = file;
  vi.resetModules();
  store = await import("../server/session-titles.mjs");
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the session title store", () => {
  it("starts empty and stores an explicit title per agent and session", () => {
    expect(store.readSessionTitles("fennel")).toEqual({});
    expect(store.sessionTitleOf("fennel", "s1")).toBeUndefined();
    const entry = store.setSessionTitle("fennel", "s1", "Release triage", at(1));
    expect(entry).toEqual({ title: "Release triage", at: new Date(at(1)).toISOString() });
    expect(store.sessionTitleOf("fennel", "s1")).toBe("Release triage");
    expect(store.sessionTitleOf("willow", "s1")).toBeUndefined();
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      fennel: { s1: { title: "Release triage", at: new Date(at(1)).toISOString() } },
    });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("collapses whitespace to one line and refuses a title past the cap", () => {
    expect(store.setSessionTitle("fennel", "s2", "  a\n  b\tc  ", at(2)).title).toBe("a b c");
    expect(() => store.setSessionTitle("fennel", "s2", "x".repeat(store.SESSION_TITLE_MAX + 1), at(3))).toThrow(
      /at most 120/,
    );
    expect(store.sessionTitleOf("fennel", "s2")).toBe("a b c");
  });

  it("clears with an empty title: a tombstone keeps the rename's clock, no title in force", () => {
    store.setSessionTitle("fennel", "s3", "Named", at(4));
    const cleared = store.setSessionTitle("fennel", "s3", "   ", at(5));
    expect(cleared).toEqual({ title: "", at: new Date(at(5)).toISOString() });
    expect(store.sessionTitleOf("fennel", "s3")).toBeUndefined();
    expect(store.readSessionTitles("fennel").s3).toEqual({ title: "", at: new Date(at(5)).toISOString() });
  });

  it("ignores a malformed store and malformed rows", () => {
    writeFileSync(file, "{ not json");
    expect(store.readSessionTitles("fennel")).toEqual({});
    writeStore({
      fennel: {
        a: { title: "ok", at: "2026-12-30T09:00:00.000Z" },
        b: { title: 4, at: "nope" },
        c: { title: "bad at" },
        d: "string",
      },
      willow: null,
    });
    expect(store.readSessionTitles("fennel")).toEqual({ a: { title: "ok", at: "2026-12-30T09:00:00.000Z" } });
    expect(store.readSessionTitles("willow")).toEqual({});
  });
});

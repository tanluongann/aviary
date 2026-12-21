// The fleet cache is the rail's last observation: agents, list projections and the groups that were
// open. These pin the two rules the rest of the app relies on — a transcript is never stored, and a
// malformed or foreign value is simply no cache — plus the per-user scope.

import { describe, expect, it } from "vitest";
import { fleetCacheKey, readFleetCache, writeFleetCache } from "../src/lib/fleetCache";
import { agents, fixtureSessions } from "./fixtures/canonical";

const USER = "avery";
const KEY = "fennel/dsh-agent-host:9207";

describe("the fleet's local store", () => {
  it("round-trips the roster, the lists and the open groups", () => {
    writeFleetCache({ agents, sessions: fixtureSessions, expanded: ["fennel"] }, USER);
    const cached = readFleetCache(USER);
    expect(cached?.version).toBe(1);
    expect(cached?.agents.map((agent) => agent.id)).toEqual(agents.map((agent) => agent.id));
    expect(cached?.sessions[KEY].map((session) => session.id)).toEqual(
      fixtureSessions[KEY].map((session) => session.id),
    );
    expect(cached?.expanded).toEqual(["fennel"]);
    expect(cached?.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("never stores a transcript under the list's key", () => {
    writeFleetCache({ agents, sessions: fixtureSessions, expanded: [] }, USER);
    expect(readFleetCache(USER)?.sessions[KEY].every((session) => session.items.length === 0)).toBe(true);
  });

  it("drops lists for runtimes the roster does not contain", () => {
    writeFleetCache(
      {
        agents,
        sessions: { ...fixtureSessions, "nobody/nothing": fixtureSessions[KEY] },
        expanded: ["nobody", "fennel"],
      },
      USER,
    );
    const cached = readFleetCache(USER);
    expect(cached?.sessions["nobody/nothing"]).toBeUndefined();
    expect(cached?.expanded).toEqual(["fennel"]);
  });

  it("treats a malformed, foreign or empty value as no cache", () => {
    window.localStorage.setItem(fleetCacheKey(USER), "{ not json");
    expect(readFleetCache(USER)).toBeUndefined();

    window.localStorage.setItem(fleetCacheKey(USER), JSON.stringify({ version: 2, agents, sessions: {} }));
    expect(readFleetCache(USER)).toBeUndefined();

    window.localStorage.setItem(fleetCacheKey(USER), JSON.stringify({ version: 1, agents: [] }));
    expect(readFleetCache(USER)).toBeUndefined();

    expect(readFleetCache("someone-else")).toBeUndefined();
  });
});

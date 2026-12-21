// The roster is configuration. These tests are about the two promises that make that true: a wrong
// roster is refused loudly, and a changed one is read without a restart.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fleet, fleetAll, loadFleet, parseFleet, setHiddenAgents } from "../server/fleet.mjs";

const dsh = (over: Record<string, unknown> = {}) => ({ id: "fennel", name: "Fennel", hue: 165, rpc: 9207, plugin: 9211, ...over });
const other = (over: Record<string, unknown> = {}) => ({
  id: "coral",
  name: "Coral",
  hue: 288,
  kind: "aerie",
  runtimeId: "aerie-main",
  host: "aerie-host (.64)",
  instance: "coral",
  endpoint: "ssh coral",
  sshHost: "coral",
  plugin: 9218,
  ...over,
});

const withFile = (body: unknown, run: (path: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), "aviary-fleet-"));
  try {
    const file = join(dir, "fleet.json");
    writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body));
    run(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

afterEach(() => {
  setHiddenAgents(() => []);
  vi.restoreAllMocks();
});

describe("the fleet roster is configuration, not code", () => {
  it("takes dsh and other entries; the old reach-in addresses are optional, not required", () => {
    expect(parseFleet({ dsh: [dsh()], other: [other()] })).toEqual({ dsh: [dsh()], other: [other()] });
    // an empty roster is a valid fleet: every agent retired is not a broken file
    expect(parseFleet({})).toEqual({ dsh: [], other: [] });
    // a runtime that dials out has no loopback RPC, plugin port or SSH host to declare
    const dialout = {
      dsh: [dsh({ rpc: undefined, plugin: undefined })],
      other: [other({ endpoint: undefined, sshHost: undefined, plugin: undefined })],
    };
    expect(parseFleet(dialout)).toEqual(dialout);
  });

  it("refuses a roster that cannot be served, naming why", () => {
    const bad = (roster: unknown, why: RegExp) => expect(() => parseFleet(roster, "roster.json")).toThrow(why);

    bad("{ not json", /roster\.json: not JSON/);
    bad([], /must be an object/);
    bad({ dsh: [dsh()], other: [other({ id: "fennel" })] }, /duplicate agent id "fennel"/);
    bad({ dsh: [dsh({ id: "../../etc" })] }, /missing or unsafe id/);
    bad({ dsh: [dsh({ name: " " })] }, /needs a name/);
    bad({ dsh: [dsh({ hue: 400 })] }, /hue outside 0-359/);
    bad({ dsh: [dsh({ rpc: "9207" })] }, /invalid "rpc" port/);
    bad({ dsh: [dsh({ plugin: "9211" })] }, /invalid "plugin" port/);
    // a harness this bridge has no connector for is a configuration error, not a silent skip
    bad({ other: [other({ kind: "openclaw" })] }, /kind "openclaw".*no connector/);
    bad({ other: [other({ endpoint: "" })] }, /invalid "endpoint"/);
    bad({ other: [other({ sshHost: 7 })] }, /invalid "sshHost"/);
    bad({ other: [other({ plugin: 0 })] }, /invalid "plugin" port/);
  });

  it("reads the file the bridge reads", () => {
    withFile({ dsh: [dsh()], other: [] }, (file) => {
      expect(loadFleet(file).dsh.map((a) => a.id)).toEqual(["fennel"]);
    });
    const missing = join(tmpdir(), `aviary-fleet-missing-${Date.now()}.json`);
    expect(() => loadFleet(missing)).toThrow(/ENOENT/);
  });

  it("re-reads a changed roster on the next call — no rebuild, no restart", () => {
    withFile({ dsh: [dsh()], other: [] }, (file) => {
      expect(fleet(file).dsh.map((a) => a.id)).toEqual(["fennel"]);
      // add an agent (the file grows, so the cached key changes)
      writeFileSync(file, JSON.stringify({ dsh: [dsh(), dsh({ id: "willow", name: "Willow", rpc: 9205, plugin: 9212, hue: 42 })], other: [] }));
      expect(fleet(file).dsh.map((a) => a.id)).toEqual(["fennel", "willow"]);
      // retire the first one — the case that used to need a code change
      writeFileSync(file, JSON.stringify({ dsh: [dsh({ id: "willow", name: "Willow", rpc: 9205, plugin: 9212, hue: 42 })], other: [] }));
      expect(fleet(file).dsh.map((a) => a.id)).toEqual(["willow"]);
    });
  });

  it("keeps the last good roster when a later edit breaks the file", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    withFile({ dsh: [dsh()], other: [] }, (file) => {
      expect(fleet(file).dsh).toHaveLength(1);
      writeFileSync(file, "{ half an edit");
      expect(fleet(file).dsh.map((a) => a.id)).toEqual(["fennel"]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("keeping the last good fleet roster"));
    });
  });

  it("hides disabled agents from the live roster while fleetAll still sees them", () => {
    withFile({ dsh: [dsh(), dsh({ id: "willow", name: "Willow", rpc: 9205, plugin: 9212 })], other: [other()] }, (file) => {
      expect(fleet(file).dsh.map((a) => a.id)).toEqual(["fennel", "willow"]);
      expect(fleet(file).other.map((a) => a.id)).toEqual(["coral"]);
      expect(fleetAll(file).dsh.map((a) => a.id)).toEqual(["fennel", "willow"]);

      setHiddenAgents(() => ["willow", "coral"]);
      expect(fleet(file).dsh.map((a) => a.id)).toEqual(["fennel"]);
      expect(fleet(file).other).toEqual([]);
      // administration still sees the full roster so a disabled agent can be re-enabled
      expect(fleetAll(file).dsh.map((a) => a.id)).toEqual(["fennel", "willow"]);
      expect(fleetAll(file).other.map((a) => a.id)).toEqual(["coral"]);

      setHiddenAgents(() => new Set(["fennel"]));
      expect(fleet(file).dsh.map((a) => a.id)).toEqual(["willow"]);
      setHiddenAgents(() => []);
      expect(fleet(file).dsh.map((a) => a.id)).toEqual(["fennel", "willow"]);
      expect(fleet(file).other.map((a) => a.id)).toEqual(["coral"]);
    });
  });
});

// Agent rename: registry agents carry their own name; deployment roster agents get a console
// override without editing the deployment's roster file. The audit line names the actor.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createControlPlane } from "../server/control-plane.mjs";
import { fleet, setAgentNameOverrides } from "../server/fleet.mjs";

afterEach(() => {
  setAgentNameOverrides(() => ({}));
});

function freshPlane() {
  const dir = mkdtempSync(join(tmpdir(), "aviary-rename-"));
  return createControlPlane({
    storePath: join(dir, "control-plane.json"),
    auditPath: join(dir, "audit.jsonl"),
    now: () => Date.parse("2027-01-01T10:00:00Z"),
  });
}

describe("agent rename", () => {
  it("renames a registry agent and updates its principal and audit record", () => {
    const plane = freshPlane();
    plane.createAgent({ id: "willow", name: "Willow", createdBy: "avery" });
    const actor = "operator:op_lab@https://aviary.example.com#fennel";
    const result = plane.setAgentName({ agentId: "willow", name: "Willow Prime", actor });
    expect(result.changed).toBe(true);
    expect(result.agent.name).toBe("Willow Prime");
    expect(plane.adminAgents().agents.find((agent) => agent.id === "willow")?.name).toBe("Willow Prime");
    expect(plane.findById("willow")?.displayName).toBe("Willow Prime");
    expect(plane.setAgentName({ agentId: "willow", name: "Willow Prime", actor }).changed).toBe(false);

    const audit = readFileSync(join(plane.auditPath), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(audit.find((entry) => entry.action === "agent.rename")).toMatchObject({
      action: "agent.rename",
      target: "willow",
      actorType: "operator",
      actorId: "op_lab",
      homeBridge: "https://aviary.example.com",
      homeAgent: "fennel",
      meta: { from: "Willow", to: "Willow Prime" },
    });
  });

  it("overrides a deployment roster name without modifying the roster file", () => {
    const plane = freshPlane();
    const dir = mkdtempSync(join(tmpdir(), "aviary-rename-fleet-"));
    const path = join(dir, "fleet.json");
    const raw = JSON.stringify({ dsh: [{ id: "willow", name: "Willow", host: "localhost", plugin: 1 }], other: [] });
    writeFileSync(path, raw);
    setAgentNameOverrides(() => plane.agentNameOverrides());
    expect(fleet(path).dsh[0].name).toBe("Willow");

    const result = plane.setAgentName({ agentId: "willow", name: "Willow Prime", actor: "avery", allowExternal: true });
    expect(result.changed).toBe(true);
    expect(plane.agentNameOverrides()).toEqual({ willow: "Willow Prime" });
    expect(fleet(path).dsh[0].name).toBe("Willow Prime");
    expect(readFileSync(path, "utf8")).toBe(raw);
    // a disabled override keeps the new name; a rename to the same name is a no-op
    plane.setAgentStatus({ agentId: "willow", status: "disabled", actor: "avery", allowExternal: true, name: "Willow Prime" });
    expect(fleet(path).dsh[0].name).toBe("Willow Prime");
    expect(plane.setAgentName({ agentId: "willow", name: "Willow Prime", actor: "avery", allowExternal: true }).changed).toBe(false);
    expect(() => plane.setAgentName({ agentId: "ghost", name: "Ghost" })).toThrow(/no such agent/);
  });
});

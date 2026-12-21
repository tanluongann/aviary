// Agent lifecycle: disable suspends without deleting, and remove deletes a registry identity with its
// principal, grants, runtimes and enrollment links.
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createControlPlane } from "../server/control-plane.mjs";

function freshPlane(start = Date.parse("2026-12-10T00:00:00Z")) {
  const dir = mkdtempSync(join(tmpdir(), "aviary-lifecycle-"));
  let clock = start;
  const plane = createControlPlane({
    storePath: join(dir, "control-plane.json"),
    auditPath: join(dir, "audit.jsonl"),
    now: () => clock,
  });
  return { plane, advance: (ms: number) => (clock += ms) };
}

const runtime = {
  id: "dsh-scout",
  host: "127.0.0.1",
  instance: "scout",
  port: 8899,
  rpc: 8898,
  capabilities: ["sessions"],
};

describe("agent lifecycle", () => {
  it("disables and re-enables a registry agent, suspending its principal and active runtime", () => {
    const { plane } = freshPlane();
    plane.createAgent({ id: "scout", name: "Scout" });
    plane.addPrincipal({ id: "avery", displayName: "Avery", role: "admin" });
    plane.addGrant({ agentId: "scout", principalId: "avery", caps: ["read", "admin"] });
    const { token } = plane.createEnrollment({ agentId: "scout", createdBy: "avery" });
    plane.consumeEnrollment({ token, runtime, activate: true });
    expect(plane.activeRegistry()).toHaveLength(1);

    const disabled = plane.setAgentStatus({ agentId: "scout", status: "disabled", actor: "avery" });
    expect(disabled.changed).toBe(true);
    expect(plane.agentStatus("scout")).toBe("disabled");
    expect(plane.disabledAgentIds()).toContain("scout");
    expect(plane.findById("scout")?.status).toBe("disabled");
    expect(plane.adminAgents().agents[0].status).toBe("disabled");
    expect(plane.activeRegistry()).toHaveLength(0);

    const enabled = plane.setAgentStatus({ agentId: "scout", status: "active", actor: "avery" });
    expect(enabled.changed).toBe(true);
    expect(plane.agentStatus("scout")).toBe("active");
    expect(plane.findById("scout")?.status).toBe("active");
    expect(plane.activeRegistry()).toHaveLength(1);
  });

  it("keeps status overrides for deployment roster and token agents without a registry record", () => {
    const { plane } = freshPlane();
    expect(plane.agentStatus("willow")).toBe("active");
    expect(plane.agentServiceAccount("willow")).toBeUndefined();
    const off = plane.setAgentStatus({ agentId: "willow", status: "disabled", actor: "avery", allowExternal: true, name: "Willow" });
    expect(off).toMatchObject({ agent: { id: "willow", name: "Willow", status: "disabled" }, changed: true });
    expect(plane.agentStatus("willow")).toBe("disabled");
    expect(plane.disabledAgentIds()).toContain("willow");
    expect(plane.adminAgents().agents).toEqual([]);
    const on = plane.setAgentStatus({ agentId: "willow", status: "active", actor: "avery", allowExternal: true, name: "Willow" });
    expect(on.changed).toBe(true);
    expect(plane.agentStatus("willow")).toBe("active");
    expect(plane.disabledAgentIds()).not.toContain("willow");
  });

  it("removes a registry agent with its principal, grants, runtimes and enrollment links", () => {
    const { plane } = freshPlane();
    plane.createAgent({ id: "scout", name: "Scout" });
    plane.addPrincipal({ id: "avery", displayName: "Avery", role: "admin" });
    plane.addGrant({ agentId: "scout", principalId: "avery", caps: ["read"] });
    const { token } = plane.createEnrollment({ agentId: "scout" });
    plane.consumeEnrollment({ token, runtime });
    expect(plane.findBySubject).toBeDefined();
    expect(plane.adminAgents().agents).toHaveLength(1);

    const removed = plane.removeAgent({ agentId: "scout", actor: "avery" });
    expect(removed).toMatchObject({ removed: true, id: "scout" });
    expect(plane.adminAgents().agents).toEqual([]);
    expect(plane.findById("scout")).toBeUndefined();
    const state = plane.snapshot();
    expect(state.grants.filter((grant: any) => grant.agentId === "scout")).toEqual([]);
    expect(state.runtimes.filter((row: any) => row.agentId === "scout")).toEqual([]);
    expect(state.enrollments.filter((row: any) => row.agentId === "scout")).toEqual([]);
    expect(() => plane.removeAgent({ agentId: "scout" })).toThrow(/no such registry agent/);
  });
});

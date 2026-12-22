// Agent lifecycle: disable suspends without deleting, and remove deletes a registry identity with its
// principal, grants, runtimes and enrollment links.
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createControlPlane } from "../server/control-plane.mjs";
import { adminGuide } from "../server/admin-guide.mjs";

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
    plane.setAgentAdmin({ agentId: "scout", admin: true, actor: "avery" });
    expect(plane.agentAdmin("scout")).toBe(true);
    const { token } = plane.createEnrollment({ agentId: "scout", createdBy: "avery" });
    plane.consumeEnrollment({ token, runtime, activate: true });
    expect(plane.activeRegistry()).toHaveLength(1);

    const disabled = plane.setAgentStatus({ agentId: "scout", status: "disabled", actor: "avery" });
    expect(disabled.changed).toBe(true);
    expect(plane.agentStatus("scout")).toBe("disabled");
    expect(plane.disabledAgentIds()).toContain("scout");
    expect(plane.findById("scout")?.status).toBe("disabled");
    expect(plane.agentAdmin("scout")).toBe(false);
    expect(plane.adminAgents().agents[0]).toMatchObject({ status: "disabled", admin: false });
    expect(plane.activeRegistry()).toHaveLength(0);

    // Setting the same status again is a no-op, not a second audit/change.
    expect(plane.setAgentStatus({ agentId: "scout", status: "disabled", actor: "avery" }).changed).toBe(false);

    const enabled = plane.setAgentStatus({ agentId: "scout", status: "active", actor: "avery" });
    expect(enabled.changed).toBe(true);
    expect(plane.agentStatus("scout")).toBe("active");
    expect(plane.findById("scout")?.status).toBe("active");
    expect(plane.agentAdmin("scout")).toBe(true);
    expect(plane.activeRegistry()).toHaveLength(1);
    expect(plane.setAgentStatus({ agentId: "scout", status: "active", actor: "avery" }).changed).toBe(false);
  });

  it("gates enrollment by status without consuming an existing link while disabled", () => {
    const { plane } = freshPlane();
    plane.createAgent({ id: "scout", name: "Scout" });
    plane.addPrincipal({ id: "avery", displayName: "Avery", role: "admin" });
    const { token } = plane.createEnrollment({ agentId: "scout", createdBy: "avery" });
    plane.setAgentStatus({ agentId: "scout", status: "disabled", actor: "avery" });

    // Disabled: existing link inspects unavailable and no new link can be minted.
    expect(plane.inspectEnrollment({ token })).toMatchObject({ valid: false, status: "unavailable" });
    expect(() => plane.createEnrollment({ agentId: "scout" })).toThrow(/no such active agent/);
    expect(() => plane.consumeEnrollment({ token, runtime })).toThrow(/not accepting runtimes/);

    // Re-enabled: the unused link is usable again (it was never consumed).
    plane.setAgentStatus({ agentId: "scout", status: "active", actor: "avery" });
    expect(plane.inspectEnrollment({ token })).toMatchObject({ valid: true, status: "ready" });
    expect(plane.consumeEnrollment({ token, runtime }).runtime.status).toBe("pending");
  });

  it("keeps status overrides for deployment roster and token agents without a registry record", () => {
    const { plane } = freshPlane();
    expect(plane.agentStatus("willow")).toBe("active");
    expect(plane.agentAdmin("willow")).toBeUndefined();
    const off = plane.setAgentStatus({ agentId: "willow", status: "disabled", actor: "avery", allowExternal: true, name: "Willow" });
    expect(off).toMatchObject({ agent: { id: "willow", name: "Willow", status: "disabled" }, changed: true });
    expect(plane.agentStatus("willow")).toBe("disabled");
    expect(plane.disabledAgentIds()).toContain("willow");
    expect(plane.adminAgents().agents).toEqual([]);
    expect(plane.setAgentStatus({ agentId: "willow", status: "disabled", actor: "avery", allowExternal: true }).changed).toBe(false);
    const on = plane.setAgentStatus({ agentId: "willow", status: "active", actor: "avery", allowExternal: true, name: "Willow" });
    expect(on.changed).toBe(true);
    expect(plane.agentStatus("willow")).toBe("active");
    expect(plane.disabledAgentIds()).not.toContain("willow");
    expect(() => plane.setAgentStatus({ agentId: "nobody", status: "disabled" })).toThrow(/no such agent/);
  });

  it("deduplicates disabled ids across registry and external overrides", () => {
    const { plane } = freshPlane();
    plane.createAgent({ id: "scout", name: "Scout" });
    plane.setAgentStatus({ agentId: "scout", status: "disabled", actor: "avery" });
    plane.setAgentStatus({ agentId: "willow", status: "disabled", actor: "avery", allowExternal: true });
    plane.setAgentStatus({ agentId: "ops", status: "disabled", actor: "avery", allowExternal: true });
    const ids = plane.disabledAgentIds();
    expect(ids.sort()).toEqual(["ops", "scout", "willow"]);
  });

  it("removes a registry agent with its principal, grants, runtimes and enrollment links", () => {
    const { plane } = freshPlane();
    plane.createAgent({ id: "scout", name: "Scout" });
    plane.createAgent({ id: "echo", name: "Echo" });
    plane.addPrincipal({ id: "avery", displayName: "Avery", role: "admin" });
    plane.addGrant({ agentId: "scout", principalId: "avery", caps: ["read"] });
    plane.addGrant({ agentId: "echo", principalId: "avery", caps: ["read"] });
    plane.setAgentAdmin({ agentId: "scout", admin: true, actor: "avery" });
    const { token } = plane.createEnrollment({ agentId: "scout" });
    plane.consumeEnrollment({ token, runtime });
    expect(plane.adminAgents().agents).toHaveLength(2);

    const removed = plane.removeAgent({ agentId: "scout", actor: "avery" });
    expect(removed).toMatchObject({ removed: true, id: "scout" });
    expect(plane.adminAgents().agents.map((agent) => agent.id)).toEqual(["echo"]);
    expect(plane.findById("scout")).toBeUndefined();
    expect(plane.agentAdmin("scout")).toBeUndefined();
    const state = plane.snapshot();
    expect(state.grants.filter((grant: any) => grant.agentId === "scout")).toEqual([]);
    expect(state.grants.filter((grant: any) => grant.agentId === "echo")).toHaveLength(1);
    expect(state.runtimes.filter((row: any) => row.agentId === "scout")).toEqual([]);
    expect(state.enrollments.filter((row: any) => row.agentId === "scout")).toEqual([]);
    expect(() => plane.removeAgent({ agentId: "scout" })).toThrow(/no such registry agent/);
    // Deployment/external ids are never removable through the registry path.
    expect(() => plane.removeAgent({ agentId: "willow" })).toThrow(/no such registry agent/);
  });

  it("removes a deployment admin token account with a tombstone and cleans its identity", () => {
    const { plane } = freshPlane();
    plane.addPrincipal({ id: "avery", displayName: "Avery", role: "admin" });
    plane.setAgentAdmin({ agentId: "ops", admin: true, allowExternal: true, name: "Ops" });
    plane.addGrant({ agentId: "ops", principalId: "avery", caps: ["read"] });
    expect(plane.agentAdmin("ops")).toBe(true);
    expect(plane.agentRemoved("ops")).toBe(false);
    const removed = plane.removeDeploymentAccount({ agentId: "ops", actor: "avery", name: "Ops" });
    expect(removed).toMatchObject({ removed: true, id: "ops" });
    expect(plane.agentRemoved("ops")).toBe(true);
    expect(plane.findById("ops")).toBeUndefined();
    expect(plane.agentAdmin("ops")).toBeUndefined();
    expect(plane.agentStatus("ops")).toBe("disabled");
    expect(plane.disabledAgentIds()).toContain("ops");
    expect(plane.snapshot().grants.filter((grant: any) => grant.agentId === "ops")).toEqual([]);
    expect(() => plane.removeDeploymentAccount({ agentId: "ops", actor: "avery" })).toThrow(/no such deployment account/);
    // a registry agent is removed through removeAgent, not the deployment-account path
    plane.createAgent({ id: "scout", name: "Scout" });
    expect(() => plane.removeDeploymentAccount({ agentId: "scout" })).toThrow(/registry agent/);
    // the last active admin cannot be removed, even through the deployment token path
    const solo = freshPlane().plane;
    solo.setAgentAdmin({ agentId: "ops", admin: true, allowExternal: true, name: "Ops" });
    expect(() => solo.removeDeploymentAccount({ agentId: "ops", actor: "ops" })).toThrow(/last active admin/);
    expect(solo.agentRemoved("ops")).toBe(false);
  });

  it("removes a person with their grants and sessions while protecting the last active admin", () => {
    const { plane } = freshPlane();
    plane.addPrincipal({ id: "avery", displayName: "Avery", role: "admin" });
    plane.addPrincipal({ id: "blair", displayName: "Blair", role: "member" });
    plane.createAgent({ id: "scout", name: "Scout" });
    plane.addGrant({ agentId: "scout", principalId: "blair", caps: ["read", "send"] });
    const session = plane.createSession("blair");
    expect(plane.principalBySession(session.secret)?.id).toBe("blair");

    expect(() => plane.removePerson({ principalId: "avery", actor: "avery" })).toThrow(/last active admin/);
    const removed = plane.removePerson({ principalId: "blair", actor: "avery" });
    expect(removed).toMatchObject({ removed: true, id: "blair" });
    expect(plane.findById("blair")).toBeUndefined();
    expect(plane.principalBySession(session.secret)).toBeUndefined();
    expect(plane.snapshot().grants.filter((grant: any) => grant.principalId === "blair")).toEqual([]);
    expect(() => plane.removePerson({ principalId: "nobody" })).toThrow(/no such person/);

    // With a second active admin, removing the first is allowed.
    plane.addPrincipal({ id: "carol", displayName: "Carol", role: "admin" });
    expect(plane.removePerson({ principalId: "avery", actor: "carol" })).toMatchObject({
      removed: true,
      id: "avery",
    });
    expect(plane.findById("avery")).toBeUndefined();
  });

  it("grants an agent admin the same powers as a human admin in the guide", () => {
    const agent = adminGuide({
      principal: { id: "ops", kind: "agent", role: "admin", admin: true, trustSource: "deployment" },
      publicUrl: "https://aviary.example/",
    });
    expect(agent.principal).toEqual({
      kind: "agent",
      id: "ops",
      role: "admin",
      admin: true,
      trust: "deployment",
    });
    expect(agent.endpoints.admin).toBe(
      "PATCH https://aviary.example/api/admin/agents/:id {admin: true|false}",
    );
    expect(agent.endpoints.agentStatus).toBe(
      "PATCH https://aviary.example/api/admin/agents/:id {status: active|disabled}",
    );
    expect(agent.endpoints.agentRemove).toBe(
      "DELETE https://aviary.example/api/admin/agents/:id (registry agents and deployment token accounts)",
    );
    expect(agent.may).toEqual(
      expect.arrayContaining([
        "create, change or remove people and their roles or status",
        "mint a sign-in link for a person",
        "grant or revoke an agent's admin role, including its own",
        "disable, re-enable or remove an agent",
      ]),
    );
    expect(agent.mayNot).toEqual([]);
    const human = adminGuide({ principal: { id: "avery", kind: "user", role: "admin" } });
    expect(human.mayNot).toEqual([]);
  });

  it("keeps one active admin, human or agent, when revoking or disabling", () => {
    const { plane } = freshPlane();
    plane.addPrincipal({ id: "avery", displayName: "Avery", role: "admin" });
    plane.createAgent({ id: "scout", name: "Scout" });
    plane.setAgentAdmin({ agentId: "scout", admin: true, actor: "avery" });
    expect(plane.agentAdmin("scout")).toBe(true);

    // With two admins, one may step down or be disabled.
    expect(plane.setAgentAdmin({ agentId: "scout", admin: false, actor: "scout" }).changed).toBe(true);
    expect(plane.agentAdmin("scout")).toBe(false);
    expect(plane.setAgentAdmin({ agentId: "scout", admin: true, actor: "avery" }).changed).toBe(true);

    // The only remaining admin cannot be revoked or disabled.
    expect(plane.removePerson({ principalId: "avery", actor: "avery" })).toMatchObject({ removed: true });
    expect(() => plane.setAgentAdmin({ agentId: "scout", admin: false, actor: "scout" })).toThrow(/last active admin/);
    expect(() => plane.setAgentStatus({ agentId: "scout", status: "disabled", actor: "scout" })).toThrow(
      /last active admin/,
    );
    expect(() => plane.removeAgent({ agentId: "scout", actor: "scout" })).toThrow(/last active admin/);
    expect(plane.agentAdmin("scout")).toBe(true);
  });
});

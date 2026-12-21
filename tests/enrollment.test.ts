import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createControlPlane } from "../server/control-plane.mjs";
import { fleet, setFleetOverlay } from "../server/fleet.mjs";

function freshPlane(start = Date.parse("2026-12-10T00:00:00Z")) {
  const dir = mkdtempSync(join(tmpdir(), "aviary-enroll-"));
  let clock = start;
  const plane = createControlPlane({
    storePath: join(dir, "control-plane.json"),
    auditPath: join(dir, "audit.jsonl"),
    now: () => clock,
  });
  return {
    plane,
    dir,
    advance: (milliseconds: number) => {
      clock += milliseconds;
    },
  };
}

const runtime = {
  id: "dsh-scout",
  host: "127.0.0.1",
  instance: "scout",
  port: 8899,
  rpc: 8898,
  capabilities: ["sessions", "transcript"],
};

describe("agent enrollment", () => {
  it("creates an agent and a one-time link, lands pending, then accepts and disables", () => {
    const { plane } = freshPlane();
    const agent = plane.createAgent({ id: "scout", name: "Scout", createdBy: "avery" });
    expect(agent.id).toBe("scout");
    expect(plane.findById("scout")?.kind).toBe("agent");

    const { token, enrollment } = plane.createEnrollment({ agentId: "scout", createdBy: "avery" });
    expect(token.length).toBeGreaterThan(20);
    expect(enrollment.expiresAt).toBeGreaterThan(Date.parse("2026-12-10T00:00:00Z"));

    const result = plane.consumeEnrollment({ token, runtime });
    expect(result.agent.id).toBe("scout");
    expect(result.runtime.status).toBe("pending");
    expect(result.secret.length).toBeGreaterThan(20);
    expect(plane.adminAgents().agents[0].runtimes[0].status).toBe("pending");
    expect(plane.activeRegistry()).toHaveLength(0);

    expect(plane.acceptRuntime("dsh-scout", "avery").status).toBe("active");
    expect(plane.activeRegistry()).toHaveLength(1);
    expect(plane.activeRegistry()[0].agent.id).toBe("scout");

    expect(plane.disableRuntime("dsh-scout", "avery").status).toBe("disabled");
    expect(plane.activeRegistry()).toHaveLength(0);
  });

  it("refuses a used link, an expired link, and a runtime for another profile", () => {
    const used = freshPlane();
    used.plane.createAgent({ id: "scout", name: "Scout" });
    const first = used.plane.createEnrollment({ agentId: "scout" });
    used.plane.consumeEnrollment({ token: first.token, runtime });
    expect(() => used.plane.consumeEnrollment({ token: first.token, runtime })).toThrow(/already used|already has a runtime/);

    const expired = freshPlane();
    expired.plane.createAgent({ id: "scout", name: "Scout" });
    const second = expired.plane.createEnrollment({ agentId: "scout" });
    expired.advance(2 * 60 * 60 * 1000);
    expect(() => expired.plane.consumeEnrollment({ token: second.token, runtime })).toThrow(/expired/);

    const wrong = freshPlane();
    wrong.plane.createAgent({ id: "scout", name: "Scout" });
    const third = wrong.plane.createEnrollment({ agentId: "scout" });
    expect(() =>
      wrong.plane.consumeEnrollment({ token: third.token, runtime: { ...runtime, id: "dsh-other" } }),
    ).toThrow(/belongs to scout/);
    // the refused attempt did not consume the link
    expect(wrong.plane.consumeEnrollment({ token: third.token, runtime }).runtime.status).toBe("pending");
  });

  it("inspects a link and activates a channel-only onboarding runtime without ports", () => {
    const { plane } = freshPlane();
    plane.createAgent({ id: "scout", name: "Scout" });
    const { token } = plane.createEnrollment({ agentId: "scout" });
    expect(plane.inspectEnrollment({ token })).toMatchObject({
      valid: true,
      status: "ready",
      agent: { id: "scout", name: "Scout" },
    });
    const result = plane.consumeEnrollment({ token, runtime: { host: "agent-host" }, activate: true });
    expect(result.runtime.status).toBe("active");
    expect(result.runtime.host).toBe("agent-host");
    expect(result.runtime.port).toBe(0);
    expect(result.runtime.rpc).toBe(0);
    expect(plane.activeRegistry()).toHaveLength(1);
    expect(plane.inspectEnrollment({ token })).toMatchObject({ valid: false, status: "used" });
  });

  it("revokes an older unused link for the same agent", () => {
    const { plane } = freshPlane();
    plane.createAgent({ id: "scout", name: "Scout" });
    const first = plane.createEnrollment({ agentId: "scout" });
    const second = plane.createEnrollment({ agentId: "scout" });
    expect(() => plane.consumeEnrollment({ token: first.token, runtime })).toThrow(/revoked/);
    expect(plane.consumeEnrollment({ token: second.token, runtime }).runtime.status).toBe("pending");
  });

  it("reports the latest onboarding link state without exposing its token", () => {
    const { plane } = freshPlane();
    plane.createAgent({ id: "scout", name: "Scout" });
    expect(plane.adminAgents().agents[0].enrollment).toBeUndefined();

    const first = plane.createEnrollment({ agentId: "scout" });
    expect(plane.adminAgents().agents[0].enrollment).toMatchObject({
      status: "ready",
      expiresAt: first.enrollment.expiresAt,
    });
    expect(JSON.stringify(plane.adminAgents())).not.toContain(first.token);

    plane.consumeEnrollment({ token: first.token, runtime, activate: true });
    expect(plane.adminAgents().agents[0].enrollment).toMatchObject({ status: "used" });

    const expired = freshPlane();
    expired.plane.createAgent({ id: "scout", name: "Scout" });
    const second = expired.plane.createEnrollment({ agentId: "scout" });
    expired.advance(2 * 60 * 60 * 1000);
    expect(expired.plane.adminAgents().agents[0].enrollment).toMatchObject({
      status: "expired",
      expiresAt: second.enrollment.expiresAt,
    });
  });

  it("records when a person was sent a sign-in link, never the link", () => {
    const { plane } = freshPlane();
    plane.addPrincipal({ id: "robin", displayName: "Robin", email: "robin@example.com" });
    plane.markInvited("robin", "2026-12-20T01:02:03.000Z");
    expect(plane.findById("robin")?.invitedAt).toBe("2026-12-20T01:02:03.000Z");
    expect(plane.markInvited("nobody")).toBeUndefined();
  });

  it("merges an active registry runtime into the fleet overlay", () => {
    const dir = mkdtempSync(join(tmpdir(), "aviary-fleet-"));
    const path = join(dir, "fleet.json");
    writeFileSync(
      path,
      JSON.stringify({
        dsh: [{ id: "base", name: "Base", hue: 10, rpc: 9201, plugin: 9211 }],
        other: [],
      }),
    );
    setFleetOverlay(() => [
      { id: "scout", name: "Scout", hue: 120, host: "127.0.0.1", plugin: 8899, rpc: 8898 },
    ]);
    expect(fleet(path).dsh.map((agent) => agent.id)).toEqual(["base", "scout"]);
    setFleetOverlay(() => []);
    expect(fleet(path).dsh.map((agent) => agent.id)).toEqual(["base"]);
  });
});

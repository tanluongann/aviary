// Readiness is a product fact, not a process fact: a bridge that serves a page but cannot deliver a
// message is not healthy. These tests pin the 200/503 decision and the per-harness detail.

import { describe, expect, it } from "vitest";
import { healthSummary, type HealthAgent } from "../server/health.mjs";

const agent = (over: Partial<HealthAgent> = {}): HealthAgent => ({
  id: "willow",
  name: "Willow",
  kind: "dsh",
  read: "plugin",
  write: true,
  implementation: "plugin",
  plugin: { ok: true, uptimeMs: 1234 },
  ...over,
});

describe("healthSummary", () => {
  it("is ready when every harness has a plugin and can be read", () => {
    const { status, body } = healthSummary([agent(), agent({ id: "hazel", name: "Hazel" })], { uptimeMs: 99 });
    expect(status).toBe(200);
    expect(body).toMatchObject({ ok: true, uptimeMs: 99, agents: [{ id: "willow" }, { id: "hazel" }] });
    expect(body.asOf).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("is not ready when a write path is gone, even if the store is still readable", () => {
    const { status, body } = healthSummary([agent(), agent({ id: "coral", kind: "aerie", read: "file", write: false, implementation: "file", plugin: { ok: false } })]);
    expect(status).toBe(503);
    expect(body.ok).toBe(false);
    // the body names the difference: readable through a fallback, not writable
    expect(body.agents[1]).toMatchObject({ read: "file", write: false, implementation: "file" });
  });

  it("is not ready when a harness can be written to but not read at all", () => {
    const { status } = healthSummary([agent({ read: "down" })]);
    expect(status).toBe(503);
  });

  it("accepts a fallback read when the plugin still answers: degraded, not down", () => {
    const { status, body } = healthSummary([agent({ read: "file", implementation: "file" })]);
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.agents[0].read).toBe("file");
  });

  it("is not ready with no harnesses at all: a front door with nothing behind it", () => {
    const { status, body } = healthSummary([]);
    expect(status).toBe(503);
    expect(body.ok).toBe(false);
    expect(body.agents).toEqual([]);
  });
});

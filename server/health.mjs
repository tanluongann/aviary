// Readiness, in one place and pure. The bridge is a front door: when a harness's write path is gone,
// a probe must see red even though the process that serves the page is fine. The alternative — the SPA
// fallback answering 200 for `/health` — is a probe that reports green whatever the fleet is doing
// (measured live 2026-12-08, F-2026-12-08-009).

/**
 * @typedef {"plugin" | "file" | "down"} ReadPath
 * @typedef {{ id: string, name: string, kind: string, read: ReadPath, write: boolean, implementation?: "plugin" | "file", plugin: { ok: boolean, uptimeMs?: number } }} HealthAgent
 */

/**
 * A harness is ready when its plugin answers (the write path) and it can be read at all. A runtime read
 * through a fallback is degraded, not down: the window still works, and the body says which path it used.
 *
 * @param {HealthAgent[]} agents
 * @param {{ now?: string, uptimeMs?: number }} [options]
 */
export function healthSummary(agents, { now = new Date().toISOString(), uptimeMs } = {}) {
  const ok = agents.length > 0 && agents.every((agent) => agent.write && agent.read !== "down");
  return {
    status: ok ? 200 : 503,
    body: {
      ok,
      asOf: now,
      ...(uptimeMs !== undefined ? { uptimeMs } : {}),
      agents,
    },
  };
}

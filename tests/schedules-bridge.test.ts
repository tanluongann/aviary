// @vitest-environment node
// The bridge reads an agent's scheduled work from its plugin (`GET /schedules`), normalises it onto
// the runtime in /api/agents, and leaves the field absent for a plugin that predates the route.

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as import("node:net").AddressInfo;
      probe.close(() => resolve(port));
    });
  });

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const pluginServer = async (agentId: string, withSchedules: boolean) => {
  const server = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.url === "/describe") {
      send(200, {
        contract: 1,
        agent: agentId,
        runtime: { id: `dsh-${agentId}`, kind: "dsh", instance: agentId, host: "localhost" },
        capabilities: ["sessions", ...(withSchedules ? ["schedules"] : [])],
        routes: {},
      });
      return;
    }
    if (req.url === "/sessions") return send(200, []);
    if (req.url === "/tags") return send(200, { tags: [] });
    if (req.url === "/schedules" && withSchedules) {
      send(200, {
        schedules: [
          {
            id: "sched-1",
            title: "Daily brief",
            kind: "daily",
            cadence: "daily 17:00 · Asia/Shanghai",
            nextAt: "2026-12-28T09:00:00.000+00:00",
            lastAt: "2026-12-27T09:00:00.012Z",
            enabled: true,
            sessionId: "aviary-s1",
          },
          { id: "sched-2", title: "  ", nextAt: "2026-12-28T09:00:00Z" },
        ],
      });
      return;
    }
    send(404, { error: "no such endpoint" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as import("node:net").AddressInfo).port;
  return { server, port };
};

const root = mkdtempSync(join(tmpdir(), "aviary-schedules-bridge-"));
let child: ReturnType<typeof spawn> | undefined;
const servers: Array<ReturnType<typeof createServer>> = [];

afterAll(() => {
  child?.kill("SIGTERM");
  for (const server of servers) server.close();
  rmSync(root, { recursive: true, force: true });
});

describe("schedules through the bridge", () => {
  it("attaches normalised schedules per runtime and omits them for an old plugin", async () => {
    const fennel = await pluginServer("fennel", true);
    const willow = await pluginServer("willow", false);
    servers.push(fennel.server, willow.server);
    const port = await freePort();
    const fleetPath = join(root, "fleet.json");
    writeFileSync(
      fleetPath,
      JSON.stringify({
        dsh: [
          { id: "fennel", name: "Fennel", hue: 165, host: "localhost", plugin: fennel.port },
          { id: "willow", name: "Willow", hue: 42, host: "localhost", plugin: willow.port },
        ],
        other: [],
      }),
    );
    child = spawn(process.execPath, [join(process.cwd(), "server/app.mjs"), String(port)], {
      cwd: root,
      env: {
        ...process.env,
        NODE_ENV: "test",
        AVIARY_FLEET: fleetPath,
        AVIARY_AUTH: "off",
        AVIARY_BOOTSTRAP_ADMIN_ID: "avery",
        AVIARY_BOOTSTRAP_ADMIN_NAME: "Avery",
        AVIARY_ROSTER: join(root, "roster.json"),
        AVIARY_HOST: "127.0.0.1",
        AVIARY_PUBLIC_URL: `http://127.0.0.1:${port}`,
        AVIARY_CONTROL_PLANE: join(root, "control-plane.json"),
        AVIARY_AUDIT: join(root, "audit.jsonl"),
        AVIARY_EVENTS_DB: join(root, "events.db"),
        AVIARY_A2A_DB: join(root, "a2a.db"),
        AVIARY_A2A_POLICY: join(root, "a2a-policy.json"),
        AVIARY_RUNTIME_TOKENS: join(root, "tokens.json"),
        AVIARY_OBJECTS_DB: join(root, "objects.db"),
        AVIARY_OBJECTS_DIR: join(root, "objects"),
        AVIARY_PREFS: join(root, "preferences.json"),
        AVIARY_NOTES: join(root, "notes.json"),
        AVIARY_AVATARS: join(root, "avatars"),
        AVIARY_PUSH_FILE: join(root, "push.json"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let logs = "";
    child.stdout?.on("data", (chunk) => (logs += chunk));
    child.stderr?.on("data", (chunk) => (logs += chunk));
    const base = `http://127.0.0.1:${port}`;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        if ((await fetch(`${base}/healthz`)).ok) break;
      } catch {
        /* bridge is still booting */
      }
      await wait(50);
    }
    const response = await fetch(`${base}/api/agents`);
    expect(response.status, logs).toBe(200);
    const agents = (await response.json()) as Array<{
      id: string;
      runtimes: Array<{ schedules?: Array<Record<string, unknown>> }>;
    }>;
    const fennelAgent = agents.find((agent) => agent.id === "fennel");
    expect(fennelAgent?.runtimes[0].schedules).toEqual([
      {
        id: "sched-1",
        title: "Daily brief",
        kind: "daily",
        cadence: "daily 17:00 · Asia/Shanghai",
        nextAt: "2026-12-28T09:00:00.000Z",
        lastAt: "2026-12-27T09:00:00.012Z",
        enabled: true,
        sessionId: "aviary-s1",
      },
    ]);
    const willowAgent = agents.find((agent) => agent.id === "willow");
    expect(willowAgent?.runtimes[0].schedules).toBeUndefined();
  });
});

// @vitest-environment node
// The bridge's view of an agent's own appearance: a transient miss on the plugin's /theme route
// keeps the last good answer, so the window does not repaint the agent in the roster hue for a poll.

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

const root = mkdtempSync(join(tmpdir(), "aviary-theme-bridge-"));
let child: ReturnType<typeof spawn> | undefined;
const servers: Array<ReturnType<typeof createServer>> = [];

afterAll(() => {
  child?.kill("SIGTERM");
  for (const server of servers) server.close();
  rmSync(root, { recursive: true, force: true });
});

describe("agent theme through the bridge", () => {
  it("keeps the last good theme when /theme misses, instead of falling back to the roster hue", async () => {
    let themeRequests = 0;
    let healthy = true;
    const plugin = createServer((req, res) => {
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.url === "/describe") {
        send(200, {
          contract: 1,
          agent: "fennel",
          runtime: { id: "dsh-fennel", kind: "dsh", instance: "fennel", host: "localhost" },
          capabilities: ["sessions", "theme"],
          routes: {},
        });
        return;
      }
      if (req.url === "/sessions") return send(200, []);
      if (req.url === "/theme") {
        themeRequests += 1;
        if (!healthy) return send(503, { error: "busy" });
        return send(200, { hue: 300, avatar: { initials: "CL" } });
      }
      send(404, { error: "no such endpoint" });
    });
    await new Promise<void>((resolve) => plugin.listen(0, "127.0.0.1", () => resolve()));
    servers.push(plugin);
    const pluginPort = (plugin.address() as import("node:net").AddressInfo).port;
    const port = await freePort();
    const fleetPath = join(root, "fleet.json");
    writeFileSync(
      fleetPath,
      JSON.stringify({
        dsh: [{ id: "fennel", name: "Fennel", hue: 165, host: "localhost", plugin: pluginPort }],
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
    const readTheme = async () => {
      const response = await fetch(`${base}/api/agents`);
      expect(response.status, logs).toBe(200);
      const agents = (await response.json()) as Array<{ id: string; theme?: Record<string, unknown> }>;
      return agents.find((agent) => agent.id === "fennel")?.theme;
    };
    expect(await readTheme()).toEqual({ hue: 300, avatar: { initials: "CL" } });
    healthy = false;
    // wait out both the agents payload cache (2.5 s) and the plugin theme cache (3 s) so the read asks again
    await wait(3200);
    const afterMiss = await readTheme();
    expect(themeRequests).toBeGreaterThanOrEqual(2);
    expect(afterMiss).toEqual({ hue: 300, avatar: { initials: "CL" } });
  });
});

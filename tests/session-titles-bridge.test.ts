// @vitest-environment node
// Session renaming through the real bridge: a human's title is stored beside Aviary's other state,
// outranks the harness's own title in the list and the detail, moves an incremental poll row, and an
// empty title restores the harness's title. A harness rename is not available, so the bridge owns it.

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

const original = {
  id: "s1",
  title: "Original title",
  primary: false,
  acceptsTurns: true,
  origin: "session",
  status: "idle",
  surface: "aviary",
  items: [],
  artifacts: [],
  approvals: [],
  createdAt: "2026-12-29T10:00:00.000Z",
  updatedAt: "2026-12-29T10:00:00.000Z",
  asOf: "2026-12-29T10:00:00.000Z",
};

const pluginServer = async () => {
  const server = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (path === "/describe") {
      send(200, {
        contract: 1,
        agent: "fennel",
        runtime: { id: "dsh-fennel", kind: "dsh", instance: "fennel", host: "localhost" },
        capabilities: ["sessions"],
        routes: {},
      });
      return;
    }
    if (path === "/sessions" && req.method === "GET") return send(200, [original]);
    if (path === "/sessions/s1") return send(200, original);
    if (path === "/closed") return send(200, { ids: [] });
    send(404, { error: "no such endpoint" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as import("node:net").AddressInfo).port;
  return { server, port };
};

const root = mkdtempSync(join(tmpdir(), "aviary-session-titles-bridge-"));
let child: ReturnType<typeof spawn> | undefined;
let plugin: ReturnType<typeof createServer> | undefined;

afterAll(() => {
  child?.kill("SIGTERM");
  plugin?.close();
  rmSync(root, { recursive: true, force: true });
});

describe("renaming a session through the bridge", () => {
  it("outranks the harness title in list and detail, survives a poll, and clears back to the harness title", async () => {
    const fake = await pluginServer();
    plugin = fake.server;
    const port = await freePort();
    const fleetPath = join(root, "fleet.json");
    const storePath = join(root, "session-titles.json");
    writeFileSync(
      fleetPath,
      JSON.stringify({
        dsh: [{ id: "fennel", name: "Fennel", hue: 165, host: "localhost", plugin: fake.port }],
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
        AVIARY_SESSION_TITLES: storePath,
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
    const listUrl = `${base}/api/agents/fennel/runtimes/dsh-fennel/sessions`;
    const titleUrl = `${base}/api/sessions/s1/title?agent=fennel`;
    const patch = (body: unknown) =>
      fetch(titleUrl, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const list = async (since?: string) => {
      const response = await fetch(`${listUrl}${since ? `?since=${encodeURIComponent(since)}` : ""}`);
      expect(response.status, logs).toBe(200);
      return (await response.json()) as Array<{ id: string; title?: string }>;
    };

    expect((await list())[0].title).toBe("Original title");
    // the row has not moved since its own clock
    expect(await list(original.updatedAt)).toEqual([]);

    const renamed = await patch({ title: "  Release\n triage  " });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toEqual({ ok: true, title: "Release triage" });
    expect((await list())[0].title).toBe("Release triage");
    const detail = (await (await fetch(`${base}/api/sessions/s1?agent=fennel`)).json()) as { title?: string };
    expect(detail.title).toBe("Release triage");
    // a rename is display state, not harness activity: the row keeps its harness clock
    expect(await list(original.updatedAt)).toEqual([]);

    const cleared = await patch({ title: "" });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toEqual({ ok: true, title: "Original title" });
    expect((await list())[0].title).toBe("Original title");
    // a cleared override is a tombstone in the store; the harness title returns in the read
    expect(JSON.parse(readFileSync(storePath, "utf8")).fennel.s1.title).toBe("");

    expect((await patch({ title: "x".repeat(121) })).status).toBe(400);
    expect((await patch({})).status).toBe(400);
    const missing = await fetch(`${base}/api/sessions/s404/title?agent=fennel`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "x" }),
    });
    expect(missing.status).toBe(404);
    expect((await fetch(titleUrl, { method: "POST" })).status).toBe(405);
  });
});

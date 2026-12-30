// The bridge's view of an agent's own voice: the plugin answer is validated, junk is dropped, and
// /api/agents carries the configured voice so the window can speak in the agent's voice.

import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { normaliseVoice } from "../server/voice.mjs";

describe("normaliseVoice", () => {
  it("keeps a safe voice id and optional model from the wrapped or flat shape", () => {
    expect(normaliseVoice({ voice: { voiceId: "hope", modelId: "eleven_v4" } })).toEqual({
      voiceId: "hope",
      modelId: "eleven_v4",
    });
    expect(normaliseVoice({ voiceId: "hope" })).toEqual({ voiceId: "hope" });
    expect(normaliseVoice({ voice: { voice: "hope", model: "eleven_v4" } })).toEqual({
      voiceId: "hope",
      modelId: "eleven_v4",
    });
  });

  it("drops junk rather than reporting a voice that cannot be used", () => {
    expect(normaliseVoice({ voice: {} })).toBeUndefined();
    expect(normaliseVoice({ voiceId: "bad voice!" })).toBeUndefined();
    expect(normaliseVoice({ voiceId: "hope", modelId: "bad model!" })).toEqual({ voiceId: "hope" });
    expect(normaliseVoice(null)).toBeUndefined();
    expect(normaliseVoice("hope")).toBeUndefined();
  });
});

describe("agent voice through the bridge", () => {
  it("reads /voice from the plugin and attaches it to /api/agents", async () => {
    const root = mkdtempSync(join(tmpdir(), "aviary-voice-bridge-"));
    let child: ReturnType<typeof import("node:child_process").spawn> | undefined;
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
          capabilities: ["sessions", "theme", "tags"],
          routes: {},
        });
        return;
      }
      if (req.url === "/sessions") return send(200, []);
      if (req.url === "/tags") return send(200, { tags: [] });
      if (req.url === "/theme") return send(200, {});
      if (req.url === "/voice") return send(200, { voice: { voiceId: "hope", modelId: "eleven_v4" } });
      send(404, { error: "no such endpoint" });
    });
    await new Promise<void>((resolve) => plugin.listen(0, "127.0.0.1", () => resolve()));
    const pluginPort = (plugin.address() as import("node:net").AddressInfo).port;
    const fleetPath = join(root, "fleet.json");
    writeFileSync(
      fleetPath,
      JSON.stringify({ dsh: [{ id: "fennel", name: "Fennel", host: "localhost", plugin: pluginPort }], other: [] }),
    );
    try {
      const { spawn } = await import("node:child_process");
      const probe = createServer();
      const port = await new Promise<number>((resolve) => {
        probe.listen(0, "127.0.0.1", () => {
          const p = (probe.address() as import("node:net").AddressInfo).port;
          probe.close(() => resolve(p));
        });
      });
      const base = `http://127.0.0.1:${port}`;
      child = spawn(process.execPath, [join(process.cwd(), "server/app.mjs"), String(port)], {
        cwd: root,
        env: {
          ...process.env,
          NODE_ENV: "test",
          AVIARY_FLEET: fleetPath,
          AVIARY_AUTH: "off",
          AVIARY_BOOTSTRAP_ADMIN_ID: "avery",
          AVIARY_BOOTSTRAP_ADMIN_NAME: "Avery",
          AVIARY_HOST: "127.0.0.1",
          AVIARY_PUBLIC_URL: base,
          AVIARY_ROSTER: join(root, "roster.json"),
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
      for (let i = 0; i < 80; i += 1) {
        try {
          if ((await fetch(`${base}/healthz`)).ok) break;
        } catch {
          /* not listening yet */
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      let agents: Array<{ id: string; voice?: unknown }> = [];
      for (let i = 0; i < 40; i += 1) {
        const payload = await (await fetch(`${base}/api/agents`)).json();
        agents = Array.isArray(payload) ? payload : payload.agents ?? [];
        if (agents[0]?.voice) break;
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      expect(agents.find((agent) => agent.id === "fennel")?.voice).toEqual({ voiceId: "hope", modelId: "eleven_v4" });
    } finally {
      child?.kill("SIGTERM");
      plugin.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

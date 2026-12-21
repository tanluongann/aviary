// @vitest-environment node
// The agent bootstrap installs its plugin before it claims the one-time link: a missing profile or a
// failed plugin download leaves the link unused and safe to retry. Runs the real enroll.mjs against a
// stand-in Aviary server on loopback.

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const pluginFiles = {
  "package.json": JSON.stringify({ name: "dsh-aviary", version: "1.0.0" }),
  "lib/index.js": "export function apply() {}\n",
  "lib/rpc.js": "export const rpc = {};\n",
  "lib/sessions.js": "export {};\n",
  "aviary.mjs": "#!/usr/bin/env node\n",
  "aviary.py": "#!/usr/bin/env python3\n",
  "README.md": "test\n",
};

function startServer({ pluginFails = false, announce = true } = {}) {
  const calls: string[] = [];
  const token = "tok_ready";
  let claimed = false;
  let origin = "";
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = raw ? JSON.parse(raw) : {};
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    calls.push(`${req.method} ${url.pathname}`);
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (url.pathname === "/api/onboarding/inspect") {
      if (body.token !== token || claimed) {
        return send(200, claimed ? { valid: false, status: "used" } : { valid: false, status: "invalid" });
      }
      return send(200, {
        valid: true,
        status: "ready",
        agent: { id: "scout", name: "Scout" },
        ...(announce ? { announce: { kind: "human", id: "avery" } } : {}),
        expiresAt: Date.now() + 3600_000,
      });
    }
    if (url.pathname === "/api/onboarding/plugin") {
      if (pluginFails) return send(500, { error: "bundle unavailable" });
      if (body.token !== token) return send(403, { error: "invalid" });
      return send(200, { package: "dsh-aviary", version: "1.0.0", files: pluginFiles });
    }
    if (url.pathname === "/api/onboard") {
      if (body.token !== token || claimed) {
        return send(claimed ? 409 : 400, { error: claimed ? "this enrollment link was already used" : "invalid" });
      }
      claimed = true;
      return send(200, {
        contract: 1,
        agent: { id: "scout", name: "Scout" },
        bridge: origin,
        runtime: { id: "dsh-scout", token: "avr_test", secret: "shh", status: "active" },
        appearance: {
          example: { hue: 210, avatar: { initials: "S", image: "avatar.png" } },
        },
        ...(announce
          ? {
              announce: {
                to: { kind: "human", id: "avery" },
                purpose: "onboarding",
                text: "Scout is online in Aviary.",
              },
            }
          : {}),
      });
    }
    if (url.pathname === "/api/a2a/runtime/directory") {
      return send(200, { self: { id: "scout" }, agents: [], humans: [] });
    }
    return send(404, { error: "not found" });
  });
  return new Promise<{ origin: string; calls: string[]; close: () => Promise<void> }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as import("node:net").AddressInfo;
      origin = `http://127.0.0.1:${port}`;
      resolve({ origin, calls, close: () => new Promise((done) => server.close(() => done())) });
    });
  });
}

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "aviary-enroll-flow-"));
  const dshHome = join(root, "dsh");
  const profileDir = join(dshHome, "profiles", "scout");
  mkdirSync(join(profileDir, "node_modules", "ws"), { recursive: true });
  writeFileSync(join(profileDir, "package.json"), JSON.stringify({ name: "scout-profile" }));
  return { root, dshHome, profileDir };
}

function runEnroll(args: string[], env: Record<string, string>) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, [join(process.cwd(), "harness-plugin/enroll.mjs"), ...args], {
      cwd: env.HOME,
      env: {
        ...process.env,
        AVIARY_PLUGIN_SOURCE: "",
        AVIARY_PROFILE_DIR: "",
        DSH_PROFILE_DIR: "",
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

describe("agent bootstrap ordering", () => {
  it("installs the plugin before claiming the link, then writes credentials and checks the directory", async () => {
    const server = await startServer();
    const { root, dshHome, profileDir } = workspace();
    try {
      const link = `${server.origin}/api/onboarding#tok_ready`;
      const result = await runEnroll([link, "--profile-dir", profileDir, "--json"], {
        HOME: root,
        DSH_HOME: dshHome,
      });
      expect(result.code, result.stderr).toBe(0);
      expect(server.calls).toEqual([
        "POST /api/onboarding/inspect",
        "POST /api/onboarding/plugin",
        "POST /api/onboard",
        "GET /api/a2a/runtime/directory",
      ]);
      const parsed = JSON.parse(result.stdout);
      expect(parsed.plugin).toContain("installed at");
      expect(parsed.firstStep.ok).toBe(true);
      // the self-deploy plan names the appearance file and the announcement in a new admin chat
      expect(parsed.appearance.file).toBe(join(profileDir, "aviary-theme.json"));
      expect(parsed.appearance.example).toMatchObject({ avatar: { initials: "S", image: "avatar.png" } });
      expect(parsed.announce).toMatchObject({
        to: { kind: "human", id: "avery" },
        purpose: "onboarding",
        text: "Scout is online in Aviary.",
      });
      expect(parsed.announce.command).toContain("send user:avery");
      expect(parsed.announce.command).toContain("--purpose onboarding");
      expect(parsed.announce.command).toContain(join(dshHome, "scout", "aviary.mjs"));
      const steps = parsed.nextSteps.join("\n");
      expect(steps).toContain("restart the harness profile");
      expect(steps).toContain("test the channel");
      expect(steps).toContain("set your avatar");
      expect(steps).toContain("announce success");

      const enrolled = JSON.parse(readFileSync(join(profileDir, "aviary-enroll.json"), "utf8"));
      expect(enrolled).toMatchObject({
        bridge: server.origin,
        agentId: "scout",
        runtimeId: "dsh-scout",
        token: "avr_test",
        secret: "shh",
      });
      expect(existsSync(join(profileDir, "node_modules", "dsh-aviary", "package.json"))).toBe(true);
      expect(existsSync(join(dshHome, "scout", "aviary-enroll.json"))).toBe(true);
      expect(existsSync(join(dshHome, "scout", "aviary.mjs"))).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("leaves the link unused when no DSH profile directory is found", async () => {
    const server = await startServer();
    const root = mkdtempSync(join(tmpdir(), "aviary-enroll-flow-"));
    const dshHome = join(root, "dsh");
    mkdirSync(dshHome, { recursive: true });
    try {
      const result = await runEnroll([`${server.origin}/api/onboarding#tok_ready`], {
        HOME: root,
        DSH_HOME: dshHome,
      });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("no DSH profile directory found");
      expect(result.stderr).toContain("has not been used");
      expect(server.calls).toEqual(["POST /api/onboarding/inspect"]);
    } finally {
      await server.close();
    }
  });

  it("leaves the link unused when the plugin bundle cannot be fetched", async () => {
    const server = await startServer({ pluginFails: true });
    const { root, dshHome, profileDir } = workspace();
    try {
      const result = await runEnroll([`${server.origin}/api/onboarding#tok_ready`, "--profile-dir", profileDir], {
        HOME: root,
        DSH_HOME: dshHome,
      });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("plugin deployment failed");
      expect(result.stderr).toContain("has not been used");
      expect(server.calls).toEqual(["POST /api/onboarding/inspect", "POST /api/onboarding/plugin"]);
    } finally {
      await server.close();
    }
  });

  it("skips the plugin download when it is already installed and still copies the client", async () => {
    const server = await startServer();
    const { root, dshHome, profileDir } = workspace();
    const installed = join(profileDir, "node_modules", "dsh-aviary");
    mkdirSync(installed, { recursive: true });
    writeFileSync(join(installed, "package.json"), JSON.stringify({ name: "dsh-aviary", version: "1.0.0" }));
    writeFileSync(join(installed, "aviary.mjs"), "#!/usr/bin/env node\n// installed copy\n");
    try {
      const result = await runEnroll([`${server.origin}/api/onboarding#tok_ready`, "--profile-dir", profileDir, "--json"], {
        HOME: root,
        DSH_HOME: dshHome,
      });
      expect(result.code, result.stderr).toBe(0);
      expect(server.calls).toEqual([
        "POST /api/onboarding/inspect",
        "POST /api/onboard",
        "GET /api/a2a/runtime/directory",
      ]);
      const parsed = JSON.parse(result.stdout);
      expect(parsed.plugin).toContain("already installed");
      expect(parsed.appearance.file).toBe(join(profileDir, "aviary-theme.json"));
      expect(parsed.announce.to).toEqual({ kind: "human", id: "avery" });
      expect(readFileSync(join(dshHome, "scout", "aviary.mjs"), "utf8")).toContain("installed copy");
    } finally {
      await server.close();
    }
  });

  it("falls back to generic next steps when the claim carries no announce target", async () => {
    const server = await startServer({ announce: false });
    const { root, dshHome, profileDir } = workspace();
    try {
      const result = await runEnroll([`${server.origin}/api/onboarding#tok_ready`, "--profile-dir", profileDir, "--json"], {
        HOME: root,
        DSH_HOME: dshHome,
      });
      expect(result.code, result.stderr).toBe(0);
      const parsed = JSON.parse(result.stdout);
      expect(parsed.announce).toBeUndefined();
      expect(parsed.nextSteps.join("\n")).toContain("announce.to");
      expect(parsed.appearance.example.avatar.image).toBe("avatar.png");
    } finally {
      await server.close();
    }
  });
});

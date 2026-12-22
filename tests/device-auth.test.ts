// @vitest-environment node
// Native device sign-in through the real bridge: a browser-approved code mints a revocable bearer,
// only its hash is persisted, the approval page cannot see app secrets, and a device bearer reaches
// the same human API (including SSE) without gaining browser-only administration powers.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createDeviceAuth, hashDeviceToken } from "../server/device-auth.mjs";

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as import("node:net").AddressInfo;
      probe.close(() => resolve(port));
    });
  });

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function runNode(args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

const cookiesOf = (response: Response) =>
  (response.headers.getSetCookie?.() ?? [response.headers.get("set-cookie") ?? ""])
    .map((cookie) => cookie.split(";")[0])
    .filter(Boolean)
    .join("; ");

function bridgeEnv(root: string, port: number): NodeJS.ProcessEnv {
  const fleetPath = join(root, "fleet.json");
  writeFileSync(fleetPath, JSON.stringify({ dsh: [], other: [] }));
  return {
    ...process.env,
    NODE_ENV: "test",
    AVIARY_FLEET: fleetPath,
    AVIARY_AUTH: "better",
    BETTER_AUTH_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
    AVIARY_AUTH_DB: join(root, "auth.db"),
    AVIARY_HOST: "127.0.0.1",
    AVIARY_PUBLIC_URL: `http://127.0.0.1:${port}`,
    AVIARY_BOOTSTRAP_ADMIN_ID: "avery",
    AVIARY_BOOTSTRAP_ADMIN_NAME: "Avery Quinn",
    AVIARY_BOOTSTRAP_ADMIN_EMAIL: "admin@example.com",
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
    AVIARY_NOTE_BLOBS: join(root, "notes-blobs"),
    AVIARY_AVATARS: join(root, "avatars"),
    AVIARY_PUSH_FILE: join(root, "push.json"),
    AVIARY_DEVICES: join(root, "devices.json"),
    AVIARY_EMAIL_BACKEND: "",
    AVIARY_EMAIL_FROM: "",
    AVIARY_EMAIL_ENDPOINT: "",
    AVIARY_SIGNIN_TTL_MINUTES: "",
    AVIARY_AGENT_ONBOARDING_TTL_MINUTES: "",
  };
}

async function startBridge(root: string, port: number) {
  const env = bridgeEnv(root, port);
  const child = spawn(process.execPath, [join(process.cwd(), "server/app.mjs"), String(port)], {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout.on("data", (chunk) => (logs += chunk));
  child.stderr.on("data", (chunk) => (logs += chunk));
  const base = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      if ((await fetch(`${base}/healthz`)).ok) break;
    } catch {
      /* bridge is still booting */
    }
    await wait(50);
  }
  return { env, child, base, logs: () => logs };
}

async function stopBridge(child: ReturnType<typeof spawn>) {
  child.kill("SIGTERM");
  await new Promise<void>((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.on("close", () => resolve());
    setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 2000);
  });
}

async function signIn(env: NodeJS.ProcessEnv, email: string): Promise<string> {
  const cli = await runNode([join(process.cwd(), "server/auth-cli.mjs"), email], env);
  expect(cli.code, cli.stderr).toBe(0);
  const link = cli.stdout.trim();
  expect(link).toContain("/api/auth/magic-link/verify");
  const response = await fetch(link, { redirect: "manual" });
  const cookie = cookiesOf(response);
  expect(cookie).not.toBe("");
  return cookie;
}

const call = async (
  base: string,
  method: string,
  path: string,
  auth?: { cookie?: string; bearer?: string; origin?: string },
  body?: unknown,
) => {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(auth?.cookie ? { cookie: auth.cookie } : {}),
      ...(auth?.bearer ? { authorization: `Bearer ${auth.bearer}` } : {}),
      ...(auth?.origin ? { origin: auth.origin } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const type = response.headers.get("content-type") ?? "";
  return {
    status: response.status,
    headers: response.headers,
    body: (type.includes("json") ? await response.json() : await response.text()) as any,
  };
};

describe("device auth store", () => {
  it("expires pending requests, enforces the device limit, and never stores plaintext tokens", () => {
    let clock = Date.parse("2026-12-22T10:00:00.000Z");
    const root = mkdtempSync(join(tmpdir(), "aviary-device-store-"));
    const path = join(root, "devices.json");
    const auth = createDeviceAuth({
      path,
      publicUrl: "https://aviary.example.com/",
      maxDevices: 2,
      now: () => clock,
    });
    const expired = auth.begin({ name: "Old Phone", platform: "android" });
    expect(expired.verificationUrl).toBe(`https://aviary.example.com/?device=${expired.userCode}`);
    clock += 11 * 60 * 1000;
    expect(auth.lookup(expired.userCode)).toMatchObject({ found: true, request: { status: "expired" } });
    expect(auth.approve(expired.userCode, { id: "avery", kind: "user", status: "active" })).toMatchObject({
      ok: false,
      code: "expired",
    });
    expect(auth.poll(expired.deviceCode)).toEqual({ status: "expired" });

    const tokens: string[] = [];
    for (const index of [1, 2]) {
      const issued = auth.begin({ name: `  Phone\u0007 ${index}  `, platform: "ANDROID" });
      expect(issued.userCode).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      expect(auth.lookup(issued.userCode.toLowerCase().replace("-", ""))).toMatchObject({
        found: true,
        request: { name: `Phone ${index}`, platform: "android", status: "pending" },
      });
      expect(auth.approve(issued.userCode, { id: "avery", kind: "user", status: "active" }).ok).toBe(true);
      const approved = auth.poll(issued.deviceCode);
      expect(approved.status).toBe("approved");
      if (approved.status !== "approved") throw new Error("expected approved");
      expect(approved.token).toMatch(/^avd_/);
      tokens.push(approved.token);
    }
    expect(auth.authenticate(tokens[0])?.ownerId).toBe("avery");

    const third = auth.begin({ name: "Phone 3", platform: "ios" });
    expect(auth.approve(third.userCode, { id: "avery", kind: "user", status: "active" })).toMatchObject({
      ok: false,
      code: "limit",
    });

    const store = readFileSync(path, "utf8");
    expect(store).not.toContain(tokens[0]);
    expect(store).not.toContain(tokens[1]);
    expect(store).toContain(hashDeviceToken(tokens[0]));
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(auth.list("avery")).toHaveLength(2);
    expect(auth.revoke("avery", auth.authenticate(tokens[0])!.id)).toBe(true);
    expect(auth.authenticate(tokens[0])).toBeUndefined();
    expect(auth.authenticate(tokens[1])?.ownerId).toBe("avery");
    // The third request can now be approved after a slot freed.
    expect(auth.approve(third.userCode, { id: "avery", kind: "user", status: "active" }).ok).toBe(true);
  });

  it("rejects non-human approvals and ignores malformed names/platforms", () => {
    const root = mkdtempSync(join(tmpdir(), "aviary-device-store-"));
    const auth = createDeviceAuth({ path: join(root, "devices.json") });
    const issued = auth.begin({ name: "\u0000\u0000", platform: "<script>" });
    expect(auth.lookup(issued.userCode)).toMatchObject({
      found: true,
      request: { name: "Device", platform: "other" },
    });
    expect(auth.approve(issued.userCode, { id: "scout", kind: "agent", status: "active" })).toMatchObject({
      ok: false,
      code: "invalid_principal",
    });
  });
});

describe("device auth through the bridge", () => {
  it("approves, issues, authorizes SSE, and revokes a native device bearer", async () => {
    const root = mkdtempSync(join(tmpdir(), "aviary-device-bridge-"));
    const port = await freePort();
    const bridge = await startBridge(root, port);
    try {
      const admin = await signIn(bridge.env, "admin@example.com");
      const origin = { origin: bridge.base };

      // App asks for a code. The approval page can read it by the short code, never the app secret.
      const issued = await call(bridge.base, "POST", "/api/devices/code", origin, {
        name: "Pixel 9",
        platform: "android",
      });
      expect(issued.status, bridge.logs()).toBe(201);
      expect(issued.body).toMatchObject({
        userCode: expect.stringMatching(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/),
        verificationUrl: `${bridge.base}/?device=${issued.body.userCode}`,
        interval: 2,
      });
      expect(issued.body.deviceCode).toMatch(/^[A-Za-z0-9_-]{40,}$/);
      expect(JSON.stringify(issued.body)).not.toContain("token");

      const request = await call(
        bridge.base,
        "GET",
        `/api/devices/request?code=${encodeURIComponent(issued.body.userCode.toLowerCase().replace("-", ""))}`,
      );
      expect(request.status).toBe(200);
      expect(request.body).toMatchObject({ code: issued.body.userCode, name: "Pixel 9", platform: "android", status: "pending" });
      expect(JSON.stringify(request.body)).not.toContain(issued.body.deviceCode);

      expect(
        await call(bridge.base, "POST", "/api/devices/token", origin, { deviceCode: issued.body.deviceCode }),
      ).toMatchObject({ status: 200, body: { status: "pending" } });

      // Approval needs a signed-in browser session and passes the sameOrigin rule.
      expect(
        (await call(bridge.base, "POST", "/api/devices/approve", origin, { userCode: issued.body.userCode })).status,
      ).toBe(401);
      expect(
        (await call(bridge.base, "POST", "/api/devices/approve", { cookie: admin, origin: "https://evil.example" }, {
          userCode: issued.body.userCode,
        })).status,
      ).toBe(403);
      const approved = await call(bridge.base, "POST", "/api/devices/approve", { cookie: admin, ...origin }, {
        userCode: issued.body.userCode,
      });
      expect(approved.status, JSON.stringify(approved.body)).toBe(200);
      expect(approved.body.request.status).toBe("approved");
      expect(
        (await call(bridge.base, "POST", "/api/devices/approve", { cookie: admin, ...origin }, {
          userCode: issued.body.userCode,
        })).status,
      ).toBe(409);

      // The polling app receives the only copy of the plaintext token.
      const tokenResponse = await call(bridge.base, "POST", "/api/devices/token", origin, {
        deviceCode: issued.body.deviceCode,
      });
      expect(tokenResponse.status, JSON.stringify(tokenResponse.body)).toBe(200);
      expect(tokenResponse.body.status).toBe("approved");
      expect(tokenResponse.body.token).toMatch(/^avd_/);
      expect(tokenResponse.body.device).toMatchObject({ name: "Pixel 9", platform: "android" });
      const token = tokenResponse.body.token as string;
      const deviceId = tokenResponse.body.deviceId as string;
      expect(
        (await call(bridge.base, "POST", "/api/devices/token", origin, { deviceCode: issued.body.deviceCode })).status,
      ).toBe(409);

      // The persisted store has a hash, never the token or the app code; the audit log is token-free.
      const devicesFile = join(root, "devices.json");
      const stored = readFileSync(devicesFile, "utf8");
      expect(stored).not.toContain(token);
      expect(stored).not.toContain(issued.body.deviceCode);
      expect(stored).toContain(createHash("sha256").update(token).digest("hex"));
      expect(stored).toContain(deviceId);
      expect(statSync(devicesFile).mode & 0o777).toBe(0o600);
      const audit = readFileSync(join(root, "audit.jsonl"), "utf8");
      expect(audit).toContain('"action":"device.approved"');
      expect(audit).not.toContain(token);
      expect(audit).not.toContain(issued.body.deviceCode);

      // The device bearer is a human principal: /api/me, grants and SSE work; admin is browser-only.
      const me = await call(bridge.base, "GET", "/api/me", { bearer: token });
      expect(me.status).toBe(200);
      expect(me.body.user).toMatchObject({ id: "avery", role: "admin" });
      expect((await call(bridge.base, "GET", "/api/agents", { bearer: token })).status).toBe(200);
      expect((await call(bridge.base, "GET", "/api/admin/agents", { bearer: token })).status).toBe(403);
      const devices = await call(bridge.base, "GET", "/api/me/devices", { bearer: token });
      expect(devices.body.devices).toEqual([
        expect.objectContaining({ id: deviceId, name: "Pixel 9", platform: "android", current: true }),
      ]);

      // A device bearer cannot approve a second device even while signed in as an admin person.
      const second = await call(bridge.base, "POST", "/api/devices/code", origin, {
        name: "iPhone",
        platform: "ios",
      });
      expect(
        (await call(bridge.base, "POST", "/api/devices/approve", { bearer: token, ...origin }, {
          userCode: second.body.userCode,
        })).status,
      ).toBe(403);
      const denied = await call(bridge.base, "POST", "/api/devices/deny", { cookie: admin, ...origin }, {
        userCode: second.body.userCode,
      });
      expect(denied.status).toBe(200);
      expect(denied.body.request.status).toBe("denied");
      expect(
        await call(bridge.base, "POST", "/api/devices/token", origin, { deviceCode: second.body.deviceCode }),
      ).toMatchObject({ status: 200, body: { status: "denied" } });
      expect(
        (await call(bridge.base, "POST", "/api/devices/approve", { cookie: admin, ...origin }, {
          userCode: second.body.userCode,
        })).status,
      ).toBe(409);

      // SSE accepts the device bearer and closes immediately when that device is revoked.
      const stream = await fetch(`${bridge.base}/api/events`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(stream.status).toBe(200);
      expect(stream.headers.get("content-type")).toContain("text/event-stream");
      const reader = stream.body!.getReader();
      const firstChunk = await reader.read();
      expect(firstChunk.done).toBe(false);
      const revoked = await call(bridge.base, "DELETE", `/api/me/devices/${deviceId}`, { cookie: admin, ...origin });
      expect(revoked.status).toBe(200);
      // Read the remainder: the stream ends immediately rather than waiting for the 30s guard.
      let ended = false;
      const deadline = Date.now() + 2500;
      while (Date.now() < deadline) {
        const next = await Promise.race([
          reader.read(),
          new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 150)),
        ]);
        if (next === "timeout") continue;
        if (next.done) {
          ended = true;
          break;
        }
      }
      expect(ended).toBe(true);
      expect((await call(bridge.base, "GET", "/api/me", { bearer: token })).status).toBe(401);
      expect((await call(bridge.base, "GET", "/api/events", { bearer: token })).status).toBe(401);

      // Signing out a native app revokes its own device through the current-device route.
      const third = await call(bridge.base, "POST", "/api/devices/code", origin, {
        name: "iPad",
        platform: "ios",
      });
      expect(
        (await call(bridge.base, "POST", "/api/devices/approve", { cookie: admin, ...origin }, { userCode: third.body.userCode }))
          .status,
      ).toBe(200);
      const thirdToken = (
        await call(bridge.base, "POST", "/api/devices/token", origin, { deviceCode: third.body.deviceCode })
      ).body.token as string;
      expect((await call(bridge.base, "POST", "/api/me/devices/current/revoke", { cookie: admin, ...origin })).status).toBe(400);
      expect((await call(bridge.base, "POST", "/api/me/devices/current/revoke", { bearer: thirdToken, ...origin })).status).toBe(200);
      expect((await call(bridge.base, "GET", "/api/me", { bearer: thirdToken })).status).toBe(401);

      // A disabled person's device stops working on the very next request.
      expect(
        (await call(bridge.base, "POST", "/api/admin/people", { cookie: admin, ...origin }, {
          id: "luna",
          name: "Luna",
          email: "luna@example.com",
          role: "member",
        })).status,
      ).toBe(201);
      const luna = await signIn(bridge.env, "luna@example.com");
      const lunaCode = await call(bridge.base, "POST", "/api/devices/code", origin, {
        name: "Luna's phone",
        platform: "android",
      });
      expect(
        (await call(bridge.base, "POST", "/api/devices/approve", { cookie: luna, ...origin }, { userCode: lunaCode.body.userCode }))
          .status,
      ).toBe(200);
      const lunaToken = (
        await call(bridge.base, "POST", "/api/devices/token", origin, { deviceCode: lunaCode.body.deviceCode })
      ).body.token as string;
      expect((await call(bridge.base, "GET", "/api/me", { bearer: lunaToken })).status).toBe(200);
      expect(
        (await call(bridge.base, "PATCH", "/api/admin/people/luna", { cookie: admin, ...origin }, { status: "disabled" }))
          .status,
      ).toBe(200);
      expect((await call(bridge.base, "GET", "/api/me", { bearer: lunaToken })).status).toBe(401);

      const auditAfter = readFileSync(join(root, "audit.jsonl"), "utf8");
      expect(auditAfter).toContain('"action":"device.denied"');
      expect(auditAfter).toContain('"action":"device.revoked"');
      expect(auditAfter).not.toContain(token);
      expect(auditAfter).not.toContain(lunaToken);
      expect(bridge.logs()).not.toContain(token);
    } finally {
      await stopBridge(bridge.child);
    }
  });
});

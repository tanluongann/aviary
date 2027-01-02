// @vitest-environment node
// Human onboarding through the real bridge: an admin creates a person with target agents and a
// one-time sign-in link; SES delivers the link when configured (or it comes back for copying with the
// reason), the person is marked invited, and opening the link binds the person and grants the agent.

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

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

function bridgeEnv(root: string, port: number, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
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
    AVIARY_EMAIL_BACKEND: "",
    AVIARY_EMAIL_FROM: "",
    AVIARY_EMAIL_ENDPOINT: "",
    AVIARY_SIGNIN_TTL_MINUTES: "",
    AVIARY_AGENT_ONBOARDING_TTL_MINUTES: "",
    ...extra,
  };
}

async function startBridge(root: string, port: number, extra: Record<string, string> = {}) {
  const env = bridgeEnv(root, port, extra);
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

async function signInAdmin(env: NodeJS.ProcessEnv) {
  const cli = await runNode([join(process.cwd(), "server/auth-cli.mjs"), "admin@example.com"], env);
  expect(cli.code, cli.stderr).toBe(0);
  const adminLink = cli.stdout.trim();
  expect(adminLink).toContain("/api/auth/magic-link/verify");
  const adminSignIn = await fetch(adminLink, { redirect: "manual" });
  const adminCookie = cookiesOf(adminSignIn);
  expect(adminCookie).not.toBe("");
  return adminCookie;
}

const apiCall = async (base: string, method: string, path: string, cookie?: string, body?: unknown) => {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(cookie ? { cookie } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const type = response.headers.get("content-type") ?? "";
  return {
    status: response.status,
    body: (type.includes("json") ? await response.json() : await response.text()) as any,
  };
};

describe("human onboarding through the bridge", () => {
  it("creates a person with target agents, returns the sign-in link with the reason, and the link signs them in", async () => {
    const root = mkdtempSync(join(tmpdir(), "aviary-onboard-bridge-"));
    const port = await freePort();
    const bridge = await startBridge(root, port);
    try {
      const adminCookie = await signInAdmin(bridge.env);
      const me = await apiCall(bridge.base, "GET", "/api/me", adminCookie);
      expect(me.status, bridge.logs()).toBe(200);
      expect(me.body.user).toMatchObject({ id: "avery", role: "admin" });

      const agent = await apiCall(bridge.base, "POST", "/api/admin/agents", adminCookie, { id: "scout", name: "Scout" });
      expect(agent.status, JSON.stringify(agent.body)).toBe(201);

      const created = await apiCall(bridge.base, "POST", "/api/admin/people", adminCookie, {
        id: "luna",
        name: "Luna",
        email: "luna@example.com",
        role: "member",
        agents: [{ agentId: "scout" }],
        sendSignInLink: true,
      });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      expect(created.body.person).toMatchObject({
        id: "luna",
        name: "Luna",
        email: "luna@example.com",
        role: "member",
        bound: false,
        grants: [{ agentId: "scout", caps: ["read", "send"] }],
      });
      expect(typeof created.body.person.invitedAt).toBe("string");
      expect(created.body.signInLink).toMatchObject({
        expiresIn: "30m",
        kind: "sign-in",
        emailed: false,
        to: "luna@example.com",
      });
      expect(String(created.body.signInLink.emailError)).toMatch(/email is not configured/);

      // Opening Luna's link creates her session and binds her principal by the verified email.
      const lunaSignIn = await fetch(created.body.signInLink.link, { redirect: "manual" });
      const lunaCookie = cookiesOf(lunaSignIn);
      expect(lunaCookie).not.toBe("");
      const lunaMe = await apiCall(bridge.base, "GET", "/api/me", lunaCookie);
      expect(lunaMe.status, bridge.logs()).toBe(200);
      expect(lunaMe.body.user).toMatchObject({ id: "luna", name: "Luna", role: "member", email: "luna@example.com" });

      const people = await apiCall(bridge.base, "GET", "/api/admin/people", adminCookie);
      expect(people.body.people.find((person: any) => person.id === "luna")).toMatchObject({
        bound: true,
        grants: [{ agentId: "scout", caps: ["read", "send"] }],
      });

      // Re-sending the sign-in link from the person's page also returns the link and reason.
      const resent = await apiCall(bridge.base, "POST", "/api/admin/people/luna/passkey-link", adminCookie);
      expect(resent.status, JSON.stringify(resent.body)).toBe(201);
      expect(resent.body).toMatchObject({ expiresIn: "30m", kind: "sign-in", emailed: false });
      expect(typeof resent.body.link).toBe("string");

      // Removing a person deletes their access; the last active admin cannot be removed.
      expect((await apiCall(bridge.base, "DELETE", "/api/admin/people/avery", adminCookie)).status).toBe(400);
      expect((await apiCall(bridge.base, "DELETE", "/api/admin/people/nobody", adminCookie)).status).toBe(404);
      const removedLuna = await apiCall(bridge.base, "DELETE", "/api/admin/people/luna", adminCookie);
      expect(removedLuna.status, JSON.stringify(removedLuna.body)).toBe(200);
      expect(removedLuna.body).toMatchObject({ removed: true, id: "luna" });
      const afterRemove = await apiCall(bridge.base, "GET", "/api/admin/people", adminCookie);
      expect(afterRemove.body.people.some((person: any) => person.id === "luna")).toBe(false);
      expect((await apiCall(bridge.base, "GET", "/api/me", lunaCookie)).status).toBe(403);
    } finally {
      await stopBridge(bridge.child);
    }
  }, 25_000);

  it("agent onboarding: plugin bundle before claim, then a runtime token; the link is single-use", async () => {
    const root = mkdtempSync(join(tmpdir(), "aviary-agent-onboard-"));
    const port = await freePort();
    const bridge = await startBridge(root, port);
    try {
      const adminCookie = await signInAdmin(bridge.env);
      const agent = await apiCall(bridge.base, "POST", "/api/admin/agents", adminCookie, { id: "scout", name: "Scout" });
      expect(agent.status, JSON.stringify(agent.body)).toBe(201);
      const minted = await apiCall(bridge.base, "POST", "/api/admin/agents/scout/enrollments", adminCookie);
      expect(minted.status, JSON.stringify(minted.body)).toBe(201);
      const token = String(minted.body.link).split("#")[1];
      expect(token.length).toBeGreaterThan(20);

      const roster = await apiCall(bridge.base, "GET", "/api/admin/agents", adminCookie);
      expect(roster.body.agents.find((row: any) => row.id === "scout").enrollment).toMatchObject({ status: "ready" });

      const inspected = await apiCall(bridge.base, "POST", "/api/onboarding/inspect", undefined, { token });
      expect(inspected.body).toMatchObject({ valid: true, status: "ready", agent: { id: "scout", name: "Scout" } });
      expect(inspected.body.announce).toMatchObject({ to: { kind: "human", id: "avery" } });
      expect(inspected.body.announce.command).toContain("user:avery");
      expect(inspected.body.appearance.file).toContain("scout");
      expect(inspected.body.appearance.example.avatar.image).toBe("avatar.png");

      // Fetching the plugin does not consume the link: a retry after a failed install gets it again.
      const bundle = await apiCall(bridge.base, "POST", "/api/onboarding/plugin", undefined, { token });
      expect(bundle.status, JSON.stringify(bundle.body)).toBe(200);
      expect(bundle.body.package).toBe("dsh-aviary");
      expect(bundle.body.files["lib/index.js"]).toBeTruthy();
      const bundleAgain = await apiCall(bridge.base, "POST", "/api/onboarding/plugin", undefined, { token });
      expect(bundleAgain.status).toBe(200);

      const claimed = await apiCall(bridge.base, "POST", "/api/onboard", undefined, { token, host: "agent-host" });
      expect(claimed.status, JSON.stringify(claimed.body)).toBe(200);
      expect(claimed.body.runtime).toMatchObject({ id: "dsh-scout", status: "active" });
      expect(String(claimed.body.runtime.token)).toMatch(/^avr_/);
      expect(String(claimed.body.runtime.secret).length).toBeGreaterThan(20);
      expect(claimed.body.announce).toMatchObject({
        to: { kind: "human", id: "avery" },
        purpose: "onboarding",
        text: "Scout is online in Aviary.",
      });
      expect(claimed.body.announce.command).toContain("send user:avery");
      expect(claimed.body.announce.command).toContain("--purpose onboarding");
      expect(claimed.body.appearance.file).toContain("~/.dsh/profiles/scout/aviary-theme.json");
      expect(claimed.body.firstSteps.join("\n")).toContain("set your avatar");
      expect(claimed.body.firstSteps.join("\n")).toContain("announce success");
      // onboarding grants the new agent→admin cell so the announcement opens a new chat
      const policy = await apiCall(bridge.base, "GET", "/api/admin/a2a/policy", adminCookie);
      expect(policy.body.policy.sharingMatrix.cells).toContainEqual({
        from_agent: "scout",
        to: { user: "avery" },
        basis: "agent onboarding announcement",
      });
      await apiCall(bridge.base, "PATCH", "/api/admin/a2a/policy", adminCookie, { enabled: true });
      const announced = await fetch(`${bridge.base}/api/a2a/runtime/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${claimed.body.runtime.token}` },
        body: JSON.stringify({
          to: { kind: "human", id: "avery" },
          text: "Scout is online in Aviary.",
          purpose: "onboarding",
          clientId: "scout-onboarding",
        }),
      });
      expect(announced.status, JSON.stringify(await announced.clone().json())).toBe(202);
      expect((await announced.json() as any).state).toBe("queued");

      const used = await apiCall(bridge.base, "POST", "/api/onboarding/inspect", undefined, { token });
      expect(used.body).toMatchObject({ valid: false, status: "used" });
      const refusedBundle = await apiCall(bridge.base, "POST", "/api/onboarding/plugin", undefined, { token });
      expect(refusedBundle.status).toBe(403);
      const refusedClaim = await apiCall(bridge.base, "POST", "/api/onboard", undefined, { token });
      expect(refusedClaim.status).toBe(409);

      const after = await apiCall(bridge.base, "GET", "/api/admin/agents", adminCookie);
      const scout = after.body.agents.find((row: any) => row.id === "scout");
      expect(scout.enrollment).toMatchObject({ status: "used" });
      expect(scout.runtimes).toEqual([expect.objectContaining({ id: "dsh-scout", status: "active" })]);

      const directory = await fetch(`${bridge.base}/api/a2a/runtime/directory`, {
        headers: { authorization: `Bearer ${claimed.body.runtime.token}` },
      });
      expect(directory.status).toBe(200);
      expect((await directory.json() as any).self.id).toBe("scout");
    } finally {
      await stopBridge(bridge.child);
    }
  }, 25_000);

  it("emails the sign-in link through SES when configured", async () => {
    const sesRequests: Array<{ path: string; body: any }> = [];
    const ses = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const raw = Buffer.concat(chunks).toString("utf8");
      sesRequests.push({ path: req.url ?? "", body: raw ? JSON.parse(raw) : {} });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ MessageId: "fake-ses-1" }));
    });
    await new Promise<void>((resolve) => ses.listen(0, "127.0.0.1", () => resolve()));
    const sesPort = (ses.address() as import("node:net").AddressInfo).port;
    const root = mkdtempSync(join(tmpdir(), "aviary-onboard-ses-"));
    const port = await freePort();
    const bridge = await startBridge(root, port, {
      AVIARY_EMAIL_BACKEND: "ses",
      AVIARY_EMAIL_FROM: "Aviary <no-reply@aviary.example.com>",
      AVIARY_EMAIL_REGION: "ap-northeast-1",
      AVIARY_EMAIL_ENDPOINT: `http://127.0.0.1:${sesPort}`,
      AWS_ACCESS_KEY_ID: "test",
      AWS_SECRET_ACCESS_KEY: "test",
      AWS_EC2_METADATA_DISABLED: "true",
    });
    try {
      const adminCookie = await signInAdmin(bridge.env);
      const agent = await apiCall(bridge.base, "POST", "/api/admin/agents", adminCookie, { id: "scout", name: "Scout" });
      expect(agent.status, JSON.stringify(agent.body)).toBe(201);
      const created = await apiCall(bridge.base, "POST", "/api/admin/people", adminCookie, {
        id: "luna",
        name: "Luna",
        email: "luna@example.com",
        role: "member",
        agents: [{ agentId: "scout" }],
        sendSignInLink: true,
      });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      expect(created.body.signInLink).toMatchObject({
        expiresIn: "30m",
        kind: "sign-in",
        emailed: true,
        to: "luna@example.com",
      });
      expect(created.body.signInLink.emailError).toBeUndefined();

      await wait(50);
      expect(sesRequests).toHaveLength(1);
      expect(sesRequests[0].path).toBe("/v2/email/outbound-emails");
      const emailBody = JSON.stringify(sesRequests[0].body);
      expect(emailBody).toContain("Aviary <no-reply@aviary.example.com>");
      expect(emailBody).toContain("luna@example.com");
      expect(emailBody).toContain("Sign in to Aviary");
      expect(emailBody).toContain("/api/auth/magic-link/verify");
      expect(emailBody).toContain("/downloads.html");
    } finally {
      await stopBridge(bridge.child);
      await new Promise<void>((resolve) => ses.close(() => resolve()));
    }
  }, 25_000);

  it("emails a six-digit sign-in code that signs an invited person in", async () => {
    const sesRequests: Array<{ path: string; body: any }> = [];
    const ses = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const raw = Buffer.concat(chunks).toString("utf8");
      sesRequests.push({ path: req.url ?? "", body: raw ? JSON.parse(raw) : {} });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ MessageId: "fake-ses-otp" }));
    });
    await new Promise<void>((resolve) => ses.listen(0, "127.0.0.1", () => resolve()));
    const sesPort = (ses.address() as import("node:net").AddressInfo).port;
    const root = mkdtempSync(join(tmpdir(), "aviary-signin-code-"));
    const port = await freePort();
    const bridge = await startBridge(root, port, {
      AVIARY_EMAIL_BACKEND: "ses",
      AVIARY_EMAIL_FROM: "Aviary <no-reply@aviary.example.com>",
      AVIARY_EMAIL_REGION: "ap-northeast-1",
      AVIARY_EMAIL_ENDPOINT: `http://127.0.0.1:${sesPort}`,
      AWS_ACCESS_KEY_ID: "test",
      AWS_SECRET_ACCESS_KEY: "test",
      AWS_EC2_METADATA_DISABLED: "true",
    });
    const post = (path: string, body: unknown) =>
      fetch(`${bridge.base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: bridge.base },
        body: JSON.stringify(body),
      });
    try {
      const config = await apiCall(bridge.base, "GET", "/api/auth-config");
      expect(config.body.email).toBe(true);

      const adminCookie = await signInAdmin(bridge.env);
      const created = await apiCall(bridge.base, "POST", "/api/admin/people", adminCookie, {
        id: "luna",
        name: "Luna",
        email: "luna@example.com",
        role: "member",
      });
      expect(created.status, JSON.stringify(created.body)).toBe(201);

      const sent = await post("/api/auth/email-otp/send-verification-otp", {
        email: "luna@example.com",
        type: "sign-in",
      });
      expect(sent.status, bridge.logs()).toBe(200);
      expect(await sent.json()).toMatchObject({ success: true });
      for (let attempt = 0; attempt < 40 && sesRequests.length === 0; attempt += 1) await wait(50);
      expect(sesRequests).toHaveLength(1);
      expect(sesRequests[0].path).toBe("/v2/email/outbound-emails");
      const text = String(sesRequests[0].body?.Content?.Simple?.Body?.Text?.Data ?? "");
      expect(sesRequests[0].body?.Content?.Simple?.Subject?.Data).toBe("Your Aviary sign-in code");
      const code = /code is (\d{6})/.exec(text)?.[1];
      expect(code, text).toBeTruthy();

      // A wrong code is refused and does not sign anyone in.
      const wrong = code === "000000" ? "000001" : "000000";
      const refused = await post("/api/auth/sign-in/email-otp", { email: "luna@example.com", otp: wrong });
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(cookiesOf(refused)).toBe("");

      // The right code creates the Better Auth user and signs Luna in, binding her Aviary principal.
      const accepted = await post("/api/auth/sign-in/email-otp", { email: "luna@example.com", otp: code });
      expect(accepted.status, bridge.logs()).toBe(200);
      const lunaCookie = cookiesOf(accepted);
      expect(lunaCookie).not.toBe("");
      const me = await apiCall(bridge.base, "GET", "/api/me", lunaCookie);
      expect(me.status, bridge.logs()).toBe(200);
      expect(me.body.user).toMatchObject({ id: "luna", name: "Luna", email: "luna@example.com" });

      // A stranger gets the same generic answer and no email.
      const before = sesRequests.length;
      const ghost = await post("/api/auth/email-otp/send-verification-otp", {
        email: "ghost@example.com",
        type: "sign-in",
      });
      expect(ghost.status).toBe(200);
      expect(await ghost.json()).toMatchObject({ success: true });
      await wait(150);
      expect(sesRequests.length).toBe(before);

      const people = await apiCall(bridge.base, "GET", "/api/admin/people", adminCookie);
      expect(people.body.people.find((person: any) => person.id === "luna")).toMatchObject({ bound: true });
    } finally {
      await stopBridge(bridge.child);
      await new Promise<void>((resolve) => ses.close(() => resolve()));
    }
  }, 25_000);

  it("reports a person online while their event stream is open, and offline once it closes", async () => {
    const root = mkdtempSync(join(tmpdir(), "aviary-presence-bridge-"));
    const port = await freePort();
    const bridge = await startBridge(root, port);
    const controllers: AbortController[] = [];
    try {
      const adminCookie = await signInAdmin(bridge.env);
      const created = await apiCall(bridge.base, "POST", "/api/admin/people", adminCookie, {
        id: "luna",
        name: "Luna",
        email: "luna@example.com",
        role: "member",
        sendSignInLink: true,
      });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      const lunaSignIn = await fetch(created.body.signInLink.link, { redirect: "manual" });
      const lunaCookie = cookiesOf(lunaSignIn);
      expect(lunaCookie).not.toBe("");

      const onlineOf = async (id: string) => {
        const list = await apiCall(bridge.base, "GET", "/api/admin/people", adminCookie);
        expect(list.status, bridge.logs()).toBe(200);
        return list.body.people.find((person: any) => person.id === id)?.online;
      };
      const waitOnline = async (id: string, expected: boolean) => {
        for (let attempt = 0; attempt < 60; attempt += 1) {
          if ((await onlineOf(id)) === expected) return true;
          await wait(50);
        }
        return false;
      };
      const openStream = async () => {
        const controller = new AbortController();
        controllers.push(controller);
        const response = await fetch(`${bridge.base}/api/events`, {
          headers: { cookie: lunaCookie },
          signal: controller.signal,
        });
        expect(response.status, bridge.logs()).toBe(200);
        const first = await response.body!.getReader().read();
        expect(first.done).toBe(false);
        return controller;
      };

      expect(await onlineOf("luna")).toBe(false);
      const first = await openStream();
      const second = await openStream();
      expect(await waitOnline("luna", true)).toBe(true);
      // The admin viewing the Users page counts as connected too, without an event stream.
      expect(await onlineOf("avery")).toBe(true);

      first.abort();
      await wait(150);
      expect(await onlineOf("luna")).toBe(true); // the second stream keeps her online
      second.abort();
      expect(await waitOnline("luna", false)).toBe(true);
    } finally {
      for (const controller of controllers) controller.abort();
      await stopBridge(bridge.child);
    }
  }, 25_000);
});

// @vitest-environment node
// Self sessions through the real bridge: a note is a session whose sender and recipient are both the
// signed-in human. They use the session contract (/api/self/sessions*), stay strictly per-principal
// (no admin override, no grant access, 404 for anyone else), never appear in the agents roster, and
// keep the notes metadata/blob routes for rename, tags, delete and attachments.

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

const call = async (base: string, method: string, path: string, cookie?: string, body?: unknown) => {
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
    headers: response.headers,
    body: (type.includes("json") ? await response.json() : await response.text()) as any,
  };
};

describe("notes as self-addressed sessions through the bridge", () => {
  it("uses the session contract, stamps sender=recipient=owner, and keeps notes private", async () => {
    const root = mkdtempSync(join(tmpdir(), "aviary-self-sessions-"));
    const port = await freePort();
    const bridge = await startBridge(root, port);
    try {
      const admin = await signIn(bridge.env, "admin@example.com");
      const agent = await call(bridge.base, "POST", "/api/admin/agents", admin, { id: "scout", name: "Scout" });
      expect(agent.status, JSON.stringify(agent.body)).toBe(201);
      const lunaCreated = await call(bridge.base, "POST", "/api/admin/people", admin, {
        id: "luna",
        name: "Luna",
        email: "luna@example.com",
        role: "member",
      });
      expect(lunaCreated.status, JSON.stringify(lunaCreated.body)).toBe(201);
      const luna = await signIn(bridge.env, "luna@example.com");

      // Initially both people have an empty shelf; the fleet roster has only the agent.
      expect((await call(bridge.base, "GET", "/api/self/sessions", luna)).body).toEqual({ sessions: [] });
      expect((await call(bridge.base, "GET", "/api/self/sessions", admin)).body).toEqual({ sessions: [] });
      const roster = await call(bridge.base, "GET", "/api/agents", admin);
      expect(Array.isArray(roster.body)).toBe(true);
      expect(roster.body.some((row: any) => row.id === "luna")).toBe(false);

      // Create: a session whose sender and recipient are both Luna.
      const created = await call(bridge.base, "POST", "/api/self/sessions", luna, {});
      expect(created.status, bridge.logs()).toBe(201);
      const id = created.body.id as string;
      expect(id).toMatch(/^note_/);
      expect(created.body).toMatchObject({
        id,
        title: "",
        primary: false,
        acceptsTurns: true,
        surface: "aviary",
        origin: "session",
        sender: { kind: "human", id: "luna", name: "Luna" },
        recipient: { kind: "human", id: "luna", name: "Luna" },
        items: [],
        artifacts: [],
        approvals: [],
      });

      // Send text + a voice note + an HTML file through the session message shape.
      const html = Buffer.from("<h1>hi</h1>").toString("base64");
      const audio = Buffer.from("OggS").toString("base64");
      const sent = await call(bridge.base, "POST", `/api/self/sessions/${id}/messages`, luna, {
        text: "note to self",
        audio: { mime: "audio/webm", data: audio, durationMs: 900 },
        files: [{ name: "report.html", mime: "text/html", data: html }],
      });
      expect(sent.status, JSON.stringify(sent.body)).toBe(200);
      expect(sent.body.title).toBe("note to self");
      expect(sent.body.entryCount).toBe(1);
      expect(sent.body.items).toHaveLength(1);
      const item = sent.body.items[0];
      expect(item).toMatchObject({
        role: "user",
        text: "note to self",
        sender: { kind: "human", id: "luna", name: "Luna" },
      });
      expect(item.attachments).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "audio", mime: "audio/webm", durationMs: 900 }),
          expect.objectContaining({ kind: "file", title: "report.html", mime: "text/html" }),
        ]),
      );
      const fileAttachment = item.attachments.find((entry: any) => entry.title === "report.html");
      expect(sent.body.artifacts).toEqual([
        expect.objectContaining({ id: fileAttachment.artifact, kind: "html", title: "report.html" }),
      ]);

      // The detail and list return the same session, with the shelf preview/entry count on rows.
      const detail = await call(bridge.base, "GET", `/api/self/sessions/${id}`, luna);
      expect(detail.status).toBe(200);
      expect(detail.body).toMatchObject({
        id,
        title: "note to self",
        preview: "note to self",
        entryCount: 1,
        sender: { kind: "human", id: "luna" },
        recipient: { kind: "human", id: "luna" },
      });
      const list = await call(bridge.base, "GET", "/api/self/sessions", luna);
      expect(list.body.sessions).toEqual([
        expect.objectContaining({
          id,
          title: "note to self",
          preview: "note to self",
          entryCount: 1,
          items: [],
          sender: { kind: "human", id: "luna", name: "Luna" },
          recipient: { kind: "human", id: "luna", name: "Luna" },
        }),
      ]);
      expect((await call(bridge.base, "GET", `/api/self/sessions?since=${encodeURIComponent(sent.body.updatedAt)}`, luna)).body).toEqual({ sessions: [] });

      // Artifact HTML and attachment bytes stay owner-checked through the bridge.
      const artifacts = await call(bridge.base, "GET", `/api/self/sessions/${id}/artifacts`, luna);
      expect(artifacts.status).toBe(200);
      expect(artifacts.body.artifacts[0]).toMatchObject({ id: fileAttachment.artifact, html: "<h1>hi</h1>" });
      const artifactBytes = await fetch(`${bridge.base}/api/self/sessions/${id}/artifacts/${fileAttachment.artifact}`, {
        headers: { cookie: luna },
      });
      expect(artifactBytes.status).toBe(200);
      expect(await artifactBytes.text()).toBe("<h1>hi</h1>");
      expect(artifactBytes.headers.get("content-type")).toContain("text/plain");

      // Strictly per-principal: admin (even a bootstrap admin) sees nothing of Luna's note, and
      // foreign ids are 404 on every self-session route and the notes metadata routes.
      expect((await call(bridge.base, "GET", `/api/self/sessions/${id}`, admin)).status).toBe(404);
      expect((await call(bridge.base, "GET", `/api/self/sessions/${id}/artifacts`, admin)).status).toBe(404);
      expect((await call(bridge.base, "POST", `/api/self/sessions/${id}/messages`, admin, { text: "peek" })).status).toBe(404);
      expect((await call(bridge.base, "PATCH", `/api/notes/${id}`, admin, { title: "mine" })).status).toBe(404);
      expect((await call(bridge.base, "DELETE", `/api/notes/${id}`, admin)).status).toBe(404);
      expect((await call(bridge.base, "GET", "/api/self/sessions/note_missing", luna)).status).toBe(404);
      // The self routes do not exist for an agent/service principal (no human self).
      const runtime = await call(bridge.base, "GET", "/api/self/sessions", undefined);
      expect(runtime.status).toBe(401);

      // Rename/tags stay on the notes metadata route and show up in the self session projection.
      const patched = await call(bridge.base, "PATCH", `/api/notes/${id}`, luna, { title: "Renamed", tags: ["home"] });
      expect(patched.status, JSON.stringify(patched.body)).toBe(200);
      const afterPatch = await call(bridge.base, "GET", `/api/self/sessions/${id}`, luna);
      expect(afterPatch.body).toMatchObject({ title: "Renamed", tags: ["home"], entryCount: 1 });

      // Closing is the same visibility flag a chat has: persisted by the bridge, reversible, and
      // visible in both the detail and the shelf row.
      const closedResponse = await call(bridge.base, "POST", `/api/self/sessions/${id}/close`, luna);
      expect(closedResponse.status).toBe(200);
      expect(closedResponse.body).toMatchObject({ id, closed: true });
      expect((await call(bridge.base, "GET", `/api/self/sessions/${id}`, luna)).body.closed).toBe(true);
      expect(
        (await call(bridge.base, "GET", "/api/self/sessions", luna)).body.sessions.find((row: any) => row.id === id).closed,
      ).toBe(true);
      expect((await call(bridge.base, "POST", `/api/self/sessions/${id}/close`, admin)).status).toBe(404);
      expect((await call(bridge.base, "GET", `/api/self/sessions/${id}/close`, luna)).status).toBe(405);
      const reopened = await call(bridge.base, "POST", `/api/self/sessions/${id}/unclose`, luna);
      expect(reopened.status).toBe(200);
      expect(reopened.body).not.toHaveProperty("closed");
      expect((await call(bridge.base, "GET", `/api/self/sessions/${id}`, luna)).body).not.toHaveProperty("closed");
      expect(
        (await call(bridge.base, "GET", "/api/self/sessions", luna)).body.sessions.find((row: any) => row.id === id),
      ).not.toHaveProperty("closed");

      // The notes routes remain for old clients and share the same store.
      const legacy = await call(bridge.base, "POST", "/api/notes", luna, {});
      expect(legacy.status).toBe(201);
      expect((await call(bridge.base, "GET", "/api/notes", luna)).body.notes).toHaveLength(2);
      expect((await call(bridge.base, "GET", "/api/self/sessions", luna)).body.sessions).toHaveLength(2);

      // Deleting through the metadata route removes the session from the self source too.
      expect((await call(bridge.base, "DELETE", `/api/notes/${id}`, luna)).status).toBe(200);
      expect((await call(bridge.base, "GET", `/api/self/sessions/${id}`, luna)).status).toBe(404);

      // Notes never leak into the agents roster or another person's shelf.
      const rosterAfter = await call(bridge.base, "GET", "/api/agents", admin);
      expect(Array.isArray(rosterAfter.body)).toBe(true);
      expect(JSON.stringify(rosterAfter.body)).not.toContain(id);
      expect((await call(bridge.base, "GET", "/api/self/sessions", admin)).body).toEqual({ sessions: [] });
    } finally {
      await stopBridge(bridge.child);
    }
  }, 30_000);
});

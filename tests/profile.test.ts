// @vitest-environment node
// The signed-in person editing their own display name through the real bridge: PATCH /api/me updates
// the principal (never a role or another person), validates the name, persists it and audits only the
// field changed. Spawns the bridge the way production does, with the development door on.

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

describe("the signed-in person's display name through the bridge", () => {
  it("updates only the principal's display name, validates it and audits the field", async () => {
    const root = mkdtempSync(join(tmpdir(), "aviary-profile-"));
    const port = await freePort();
    const fleetPath = join(root, "fleet.json");
    writeFileSync(fleetPath, JSON.stringify({ dsh: [], other: [] }));
    const controlPlanePath = join(root, "control-plane.json");
    const auditPath = join(root, "audit.jsonl");
    const child = spawn(process.execPath, [join(process.cwd(), "server/app.mjs"), String(port)], {
      cwd: root,
      env: {
        ...process.env,
        NODE_ENV: "test",
        AVIARY_FLEET: fleetPath,
        AVIARY_AUTH: "off",
        AVIARY_HOST: "127.0.0.1",
        AVIARY_PUBLIC_URL: `http://127.0.0.1:${port}`,
        AVIARY_BOOTSTRAP_ADMIN_ID: "avery",
        AVIARY_BOOTSTRAP_ADMIN_NAME: "Avery Quinn",
        AVIARY_BOOTSTRAP_ADMIN_EMAIL: "avery@example.com",
        AVIARY_ROSTER: join(root, "roster.json"),
        AVIARY_CONTROL_PLANE: controlPlanePath,
        AVIARY_AUDIT: auditPath,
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
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let logs = "";
    child.stdout.on("data", (chunk) => (logs += chunk));
    child.stderr.on("data", (chunk) => (logs += chunk));
    const api = async (method: string, path: string, body?: unknown) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: body !== undefined ? { "content-type": "application/json" } : {},
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const type = response.headers.get("content-type") ?? "";
      return { status: response.status, body: type.includes("json") ? await response.json() : await response.text() };
    };
    try {
      for (let attempt = 0; attempt < 80; attempt += 1) {
        try {
          if ((await fetch(`http://127.0.0.1:${port}/healthz`)).ok) break;
        } catch {
          /* bridge is still booting */
        }
        await wait(50);
      }

      const before = await api("GET", "/api/me");
      expect(before.status, logs).toBe(200);
      expect(before.body.user).toMatchObject({
        id: "avery",
        name: "Avery Quinn",
        role: "admin",
        email: "avery@example.com",
      });

      const changed = await api("PATCH", "/api/me", { name: "  Avery Quinn  " });
      expect(changed.status).toBe(200);
      expect(changed.body.user).toMatchObject({
        id: "avery",
        name: "Avery Quinn",
        role: "admin",
        email: "avery@example.com",
      });

      const after = await api("GET", "/api/me");
      expect(after.status).toBe(200);
      expect(after.body.user.name).toBe("Avery Quinn");
      expect(after.body.preferences).toEqual({});

      // the durable control plane carries the new name
      const stored = JSON.parse(readFileSync(controlPlanePath, "utf8")) as {
        principals: Array<{ id: string; displayName: string; role: string }>;
      };
      expect(stored.principals.find((entry) => entry.id === "avery")).toMatchObject({
        displayName: "Avery Quinn",
        role: "admin",
      });

      // the audit records who changed their own name and the field, never the name's value
      const audit = readFileSync(auditPath, "utf8");
      const entry = audit
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { action: string; actor: string; target: string; meta: { fields?: string[] } })
        .find((row) => row.action === "profile.update");
      expect(entry).toMatchObject({
        action: "profile.update",
        actor: "avery",
        target: "avery",
        meta: { fields: ["displayName"] },
      });
      expect(audit).not.toContain("Avery Quinn");

      // validation: empty, non-string and overlong names are refusals, and role cannot ride along
      expect((await api("PATCH", "/api/me", { name: "   " })).status).toBe(400);
      expect((await api("PATCH", "/api/me", { name: 42 })).status).toBe(400);
      const long = await api("PATCH", "/api/me", { name: "x".repeat(201) });
      expect(long.status).toBe(400);
      expect(long.body.error).toContain("at most 200");
      expect((await api("PATCH", "/api/me", { role: "member" })).status).toBe(400);
      const mixed = await api("PATCH", "/api/me", { name: "Still Admin", role: "member", status: "disabled" });
      expect(mixed.status).toBe(200);
      expect(mixed.body.user).toMatchObject({ name: "Still Admin", role: "admin" });
      expect((await api("GET", "/api/me")).body.user.role).toBe("admin");
    } finally {
      child.kill("SIGTERM");
      await wait(100);
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);
});

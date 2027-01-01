// @vitest-environment node
// The real bridge: an external operator credential is created by the human owner, claimed once,
// accepted only on the admin surface with its scopes, audited with its home identity, and revoked
// immediately. Also pins the escalation blocks and the pending-runtime rule.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

describe("external operators through the bridge", () => {
  it("creates, claims, scopes, hardens and revokes an external operator", async () => {
    const root = mkdtempSync(join(tmpdir(), "aviary-operators-bridge-"));
    const port = await freePort();
    const fleetPath = join(root, "fleet.json");
    writeFileSync(fleetPath, JSON.stringify({ dsh: [], other: [] }));
    const operatorsPath = join(root, "operators.json");
    const opsToken = `avr_${randomBytes(24).toString("base64url")}`;
    const child = spawn(process.execPath, [join(process.cwd(), "server/app.mjs"), String(port)], {
      env: {
        ...process.env,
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
        AVIARY_A2A_POLICY: join(root, "policy.json"),
        AVIARY_RUNTIME_TOKENS: join(root, "tokens.json"),
        AVIARY_ADMIN_TOKENS: `ops=${sha256(opsToken)}`,
        AVIARY_OPERATORS: operatorsPath,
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
    child.stdout.on("data", (chunk) => (logs += chunk));
    child.stderr.on("data", (chunk) => (logs += chunk));
    const api = async (method: string, path: string, body?: unknown, token?: string) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: {
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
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

      // A human admin lists operators and creates an invitation; no token exists yet.
      const initial = await api("GET", "/api/admin/operators");
      expect(initial.status, logs).toBe(200);
      expect(initial.body).toMatchObject({ operators: [], scopes: ["bridge.read", "agents.manage", "fleet.manage", "access.manage"] });

      const invited = await api("POST", "/api/admin/operators/invite", {
        displayName: "Fennel (lab)",
        homeBridge: "https://aviary.example.com",
        homeAgent: "fennel",
        scopes: ["bridge.read", "agents.manage", "fleet.manage", "access.manage"],
        expiresInDays: 30,
      });
      expect(invited.status, logs).toBe(201);
      expect(invited.body.operator).toMatchObject({
        displayName: "Fennel (lab)",
        homeBridge: "https://aviary.example.com",
        homeAgent: "fennel",
        status: "invited",
      });
      expect(invited.body.operator).not.toHaveProperty("tokenHash");
      expect(invited.body).not.toHaveProperty("token");
      expect(invited.body.claimUrl).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${port}/api/operators/claim#avoi_`));
      const claimToken = String(invited.body.claimUrl).split("#")[1];
      const beforeClaim = readFileSync(operatorsPath, "utf8");
      expect(beforeClaim).not.toContain(claimToken);
      expect(beforeClaim).not.toContain("avo_");

      // The claim link is one-time; the returned credential is shown once and stored hashed.
      const guide = await api("GET", "/api/operators/claim");
      expect(guide.status, logs).toBe(200);
      expect(guide.body.kind).toBe("aviary-operator-claim");
      const claimed = await api("POST", "/api/operators/claim", { claimToken });
      expect(claimed.status, logs).toBe(200);
      expect(claimed.body.operator).toMatchObject({ status: "active", homeAgent: "fennel" });
      const operatorToken = claimed.body.token;
      expect(operatorToken.startsWith("avo_")).toBe(true);
      const afterClaim = readFileSync(operatorsPath, "utf8");
      expect(afterClaim).not.toContain(operatorToken);
      expect(afterClaim).not.toContain(claimToken);
      expect((await api("POST", "/api/operators/claim", { claimToken })).status, logs).toBe(409);

      // Operator tokens are accepted on the admin surface with their scopes...
      const me = await api("GET", "/api/admin", undefined, operatorToken);
      expect(me.status, logs).toBe(200);
      expect(me.body.principal).toMatchObject({
        kind: "operator",
        id: invited.body.operator.id,
        role: "operator",
        homeBridge: "https://aviary.example.com",
        homeAgent: "fennel",
      });
      expect((await api("GET", "/api/admin/health", undefined, operatorToken)).status, logs).toBe(503);
      expect((await api("GET", "/api/admin/agents", undefined, operatorToken)).status, logs).toBe(200);

      const created = await api("POST", "/api/admin/agents", { id: "scout", name: "Scout" }, operatorToken);
      expect(created.status, logs).toBe(201);
      const renamed = await api("PATCH", "/api/admin/agents/scout", { name: "Scout Prime" }, operatorToken);
      expect(renamed.status, logs).toBe(200);
      expect(renamed.body.agent.name).toBe("Scout Prime");
      const listed = await api("GET", "/api/admin/agents", undefined, operatorToken);
      expect(listed.body.agents.find((agent: any) => agent.id === "scout")?.name).toBe("Scout Prime");

      // ...and never on member routes, even though AUTH_MODE=off would otherwise serve the dev admin.
      for (const path of ["/api/me", "/api/agents", "/api/health", "/api/events"]) {
        expect((await api("GET", path, undefined, operatorToken)).status, `${path} ${logs}`).toBe(403);
      }
      // Invalid operator credentials fail closed rather than borrowing the dev/session door.
      expect((await api("GET", "/api/admin", undefined, "avo_not-a-real-token")).status).toBe(401);
      expect((await api("GET", "/api/admin", undefined, "avoi_claim-token-as-bearer")).status).toBe(401);

      // Escalation blocks: no admin flag, no agent removal, no people writes, no sessions/threads,
      // no operator management, no sign-in links.
      expect((await api("PATCH", "/api/admin/agents/scout", { admin: true }, operatorToken)).status).toBe(403);
      expect((await api("PATCH", "/api/admin/agents/scout", { admin: false }, operatorToken)).status).toBe(403);
      expect((await api("DELETE", "/api/admin/agents/scout", undefined, operatorToken)).status).toBe(403);
      expect(
        (await api("POST", "/api/admin/people", { id: "blair", name: "Blair", email: "blair@example.com" }, operatorToken))
          .status,
      ).toBe(403);
      expect((await api("GET", "/api/admin/people", undefined, operatorToken)).status, logs).toBe(200);
      expect((await api("GET", "/api/admin/a2a/agents/scout/threads", undefined, operatorToken)).status).toBe(403);
      expect((await api("GET", "/api/admin/operators", undefined, operatorToken)).status).toBe(403);
      expect((await api("PATCH", `/api/admin/operators/${invited.body.operator.id}`, { displayName: "X" }, operatorToken)).status).toBe(403);
      expect((await api("POST", `/api/admin/operators/${invited.body.operator.id}/rotate`, undefined, operatorToken)).status).toBe(403);
      expect((await api("DELETE", `/api/admin/operators/${invited.body.operator.id}`, undefined, operatorToken)).status).toBe(403);
      expect((await api("POST", "/api/admin/people/avery/passkey-link", undefined, operatorToken)).status).toBe(403);
      // A protected admin agent cannot be disabled by an operator.
      expect((await api("PATCH", "/api/admin/agents/scout", { admin: true })).status).toBe(200);
      expect((await api("PATCH", "/api/admin/agents/scout", { status: "disabled" }, operatorToken)).status).toBe(403);
      expect((await api("PATCH", "/api/admin/agents/scout", { admin: false })).status).toBe(200);

      // A local agent admin (deployment token) cannot create or list external operators either.
      expect((await api("GET", "/api/admin/operators", undefined, opsToken)).status, logs).toBe(403);
      expect(
        (
          await api(
            "POST",
            "/api/admin/operators/invite",
            { displayName: "Nope", scopes: ["bridge.read"], createdBy: "ops" },
            opsToken,
          )
        ).status,
      ).toBe(403);

      // Operator-created enrollment links land pending; the operator cannot accept its own runtime.
      const enrollment = await api("POST", "/api/admin/agents/scout/enrollments", undefined, operatorToken);
      expect(enrollment.status, logs).toBe(201);
      expect(enrollment.body.requiresApproval).toBe(true);
      const enrollToken = String(enrollment.body.link).split("#")[1];
      const onboarded = await api("POST", "/api/onboard", { token: enrollToken, runtimeId: "dsh-scout" });
      expect(onboarded.status, logs).toBe(200);
      expect(onboarded.body.requiresApproval).toBe(true);
      expect(onboarded.body.runtime.status).toBe("pending");
      const pendingRuntimeToken = onboarded.body.runtime.token;
      // A pending runtime's token is refused on the runtime API.
      expect((await api("GET", "/api/a2a/runtime/agents", undefined, pendingRuntimeToken)).status).toBe(401);
      expect(
        (await api("POST", "/api/admin/runtimes/dsh-scout/accept", undefined, operatorToken)).status,
      ).toBe(403);
      // The human owner can accept it.
      expect((await api("POST", "/api/admin/runtimes/dsh-scout/accept")).status, logs).toBe(200);
      // Operator fleet.manage can still disable an active runtime.
      expect((await api("POST", "/api/admin/runtimes/dsh-scout/disable", undefined, operatorToken)).status, logs).toBe(200);

      // A narrower operator is denied outside its scopes.
      const narrowInvite = await api("POST", "/api/admin/operators/invite", {
        displayName: "Reader",
        homeBridge: "https://other.example.com",
        homeAgent: "reader",
        scopes: ["bridge.read"],
      });
      expect(narrowInvite.status, logs).toBe(201);
      const narrowClaim = await api("POST", "/api/operators/claim", {
        claimToken: String(narrowInvite.body.claimUrl).split("#")[1],
      });
      expect(narrowClaim.status, logs).toBe(200);
      const narrowToken = narrowClaim.body.token;
      expect((await api("GET", "/api/admin/agents", undefined, narrowToken)).status, logs).toBe(200);
      expect((await api("POST", "/api/admin/agents", { id: "other", name: "Other" }, narrowToken)).status).toBe(403);
      expect((await api("GET", "/api/admin/people", undefined, narrowToken)).status).toBe(403);

      // Revocation by the human owner is immediate and audited.
      const revoked = await api("DELETE", `/api/admin/operators/${invited.body.operator.id}`);
      expect(revoked.status, logs).toBe(200);
      expect(revoked.body.operator.status).toBe("revoked");
      expect((await api("GET", "/api/admin", undefined, operatorToken)).status).toBe(401);
      expect((await api("GET", "/api/admin/agents", undefined, operatorToken)).status).toBe(401);
      expect((await api("DELETE", `/api/admin/operators/${narrowClaim.body.operator.id}`)).status).toBe(200);
      expect((await api("GET", "/api/admin", undefined, narrowToken)).status).toBe(401);

      const listedAfter = await api("GET", "/api/admin/operators");
      expect(listedAfter.body.operators.find((entry: any) => entry.id === invited.body.operator.id)).toMatchObject({
        status: "revoked",
      });

      // Audit attribution: structured operator fields, denied attempts, and never a token.
      const auditText = readFileSync(join(root, "audit.jsonl"), "utf8");
      expect(auditText).not.toContain(operatorToken);
      expect(auditText).not.toContain(claimToken);
      expect(auditText).not.toContain(narrowToken);
      const audit = auditText
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(
        audit.some(
          (entry) =>
            entry.actorType === "operator" &&
            entry.actorId === invited.body.operator.id &&
            entry.homeBridge === "https://aviary.example.com" &&
            entry.homeAgent === "fennel" &&
            entry.action === "agent.rename",
        ),
      ).toBe(true);
      expect(
        audit.some(
          (entry) =>
            entry.action === "operator.denied" &&
            entry.actorType === "operator" &&
            entry.actorId === invited.body.operator.id,
        ),
      ).toBe(true);
      expect(audit.some((entry) => entry.action === "operator.invite" && entry.actor === "avery")).toBe(true);
      expect(audit.some((entry) => entry.action === "operator.revoke" && entry.actor === "avery")).toBe(true);
      expect(audit.some((entry) => entry.action === "operator.claim" && entry.actorType === "operator")).toBe(true);
    } finally {
      child.kill("SIGTERM");
    }
  });
});

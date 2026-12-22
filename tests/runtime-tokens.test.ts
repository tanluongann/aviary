// Runtime tokens are the only credential a plugin holds. The store keeps a hash, the plaintext exists
// once, and revocation is a state the channel reads on its lease.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  authenticateToken,
  hashToken,
  issueToken,
  listTokens,
  readDeploymentAdmins,
  revokeTokens,
  verifyToken,
} from "../server/runtime-tokens.mjs";

let dir: string | undefined;
const temp = () => {
  dir = mkdtempSync(join(tmpdir(), "runtime-tokens-"));
  return join(dir, "tokens.json");
};

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
  vi.unstubAllEnvs();
});

describe("the runtime token store", () => {
  it("returns the plaintext once and stores only its hash", () => {
    const path = temp();
    const { token, record } = issueToken({ agent: "fennel", runtime: "dsh-fennel", path });
    expect(token.startsWith("avr_")).toBe(true);
    expect(record.hash).toBe(hashToken(token));
    const raw = readFileSync(path, "utf8");
    expect(raw).not.toContain(token);
    expect(raw).toContain(record.hash);
    expect(verifyToken(token, path)).toMatchObject({ agent: "fennel", runtime: "dsh-fennel" });
    expect(verifyToken(`${token}x`, path)).toBeUndefined();
  });

  it("never exposes a hash through the list", () => {
    const path = temp();
    issueToken({ agent: "fennel", runtime: "dsh-fennel", path });
    const [listed] = listTokens(path);
    expect(listed).toMatchObject({ agent: "fennel", runtime: "dsh-fennel", revokedAt: null });
    expect(listed).not.toHaveProperty("hash");
  });

  it("refuses an unsafe identity", () => {
    const path = temp();
    expect(() => issueToken({ agent: "../../etc", runtime: "dsh-x", path })).toThrow(/unsafe agent id/);
    expect(() => issueToken({ agent: "fennel", runtime: "..", path })).toThrow(/unsafe runtime id/);
  });

  it("revokes every live token for an agent", () => {
    const path = temp();
    const first = issueToken({ agent: "fennel", runtime: "dsh-fennel", path });
    const second = issueToken({ agent: "fennel", runtime: "dsh-fennel", path });
    issueToken({ agent: "willow", runtime: "dsh-willow", path });
    expect(revokeTokens("fennel", path)).toBe(2);
    expect(verifyToken(first.token, path)).toBeUndefined();
    expect(verifyToken(second.token, path)).toBeUndefined();
    expect(listTokens(path).filter((record) => record.agent === "fennel").every((record) => record.revokedAt)).toBe(true);
    // a second revoke has nothing to do
    expect(revokeTokens("fennel", path)).toBe(0);
  });

  it("treats a missing store as no tokens and can still mint into it", () => {
    const root = mkdtempSync(join(tmpdir(), "runtime-tokens-"));
    dir = root;
    const path = join(root, "nested", "tokens.json");
    expect(verifyToken("avr_none", path)).toBeUndefined();
    const { token } = issueToken({ agent: "fennel", runtime: "dsh-fennel", path });
    expect(verifyToken(token, path)).toBeDefined();
  });
});

describe("deployment admin tokens", () => {
  it("reads <id>=<sha256> pairs and keeps only the hash, never a usable secret", () => {
    const token = `avr_${"a".repeat(43)}`;
    const hash = hashToken(token);
    const accounts = readDeploymentAdmins(`ops=${hash}, tests=${hashToken("avr_other")}`);
    expect(accounts).toEqual([
      { agent: "ops", runtime: "admin", hash, admin: true },
      expect.objectContaining({ agent: "tests", runtime: "admin", admin: true }),
    ]);
    expect(JSON.stringify(accounts)).not.toContain(token);
    expect(readDeploymentAdmins("")).toEqual([]);
    // the environment names deployment admins; the test machine's own list must not decide this
    vi.stubEnv("AVIARY_ADMIN_TOKENS", "");
    vi.stubEnv("AVIARY_SERVICE_ACCOUNTS", "");
    expect(readDeploymentAdmins()).toEqual([]);
    vi.stubEnv("AVIARY_ADMIN_TOKENS", `ops=${hash}`);
    expect(readDeploymentAdmins()).toEqual([{ agent: "ops", runtime: "admin", hash, admin: true }]);
    // the legacy env name still works
    vi.stubEnv("AVIARY_ADMIN_TOKENS", "");
    vi.stubEnv("AVIARY_SERVICE_ACCOUNTS", `ops=${hash}`);
    expect(readDeploymentAdmins()).toEqual([{ agent: "ops", runtime: "admin", hash, admin: true }]);
  });

  it("fails closed: one malformed entry names no account, and it says so", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const hash = hashToken("avr_x");
      expect(readDeploymentAdmins(`ops=${hash},Broken Entry`)).toEqual([]);
      expect(readDeploymentAdmins(hash)).toEqual([]);
      expect(readDeploymentAdmins(`ops=${hash.slice(0, 40)}`)).toEqual([]);
      expect(readDeploymentAdmins("ops")).toEqual([]);
      expect(readDeploymentAdmins(`__proto__=${hash}`)).toEqual([]);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("authenticates a runtime token or a deployment admin token by hash, and nothing else", () => {
    const path = temp();
    const { token } = issueToken({ agent: "fennel", runtime: "dsh-fennel", path });
    const ops = `avr_${"b".repeat(43)}`;
    const admins = readDeploymentAdmins(`ops=${hashToken(ops)}`);
    expect(authenticateToken(token, { path, admins })).toMatchObject({ agent: "fennel" });
    expect(authenticateToken(ops, { path, admins })).toMatchObject({ agent: "ops", admin: true });
    expect(authenticateToken(`${ops}x`, { path, admins })).toBeUndefined();
    expect(authenticateToken("not-a-token", { path, admins })).toBeUndefined();
    expect(authenticateToken(undefined, { path, admins })).toBeUndefined();
    // a revoked runtime token is not revived by the store, and no admin token is either
    revokeTokens("fennel", path);
    expect(authenticateToken(token, { path, admins })).toBeUndefined();
  });
});


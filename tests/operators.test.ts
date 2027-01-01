// External operators are target-issued scoped service accounts: hashed at rest, expiring, revocable
// and never stored as a member or agent. These tests pin the store's failure modes.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  MAX_EXPIRY_DAYS,
  authenticateOperatorToken,
  claimOperatorInvite,
  issueOperatorInvite,
  listOperators,
  readOperators,
  revokeOperator,
  rotateOperatorToken,
  updateOperator,
} from "../server/operators.mjs";

let dir: string | undefined;
const temp = () => {
  dir = mkdtempSync(join(tmpdir(), "aviary-operators-"));
  return join(dir, "operators.json");
};

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

const invite = (path: string, over: Record<string, unknown> = {}) =>
  issueOperatorInvite({
    displayName: "Fennel (lab)",
    homeBridge: "https://aviary.example.com/",
    homeAgent: "fennel",
    scopes: ["bridge.read", "agents.manage"],
    expiresInDays: 30,
    createdBy: "avery",
    path,
    ...over,
  });

describe("the external operator store", () => {
  it("returns the claim token once and stores only hashes; claiming mints one bearer", () => {
    const path = temp();
    const issued = invite(path);
    expect(issued.operator).toMatchObject({
      displayName: "Fennel (lab)",
      homeBridge: "https://aviary.example.com",
      homeAgent: "fennel",
      scopes: ["bridge.read", "agents.manage"],
      status: "invited",
      createdBy: "avery",
    });
    expect(issued.operator).not.toHaveProperty("tokenHash");
    expect(issued.claimToken.startsWith("avoi_")).toBe(true);

    const rawInvite = readFileSync(path, "utf8");
    expect(rawInvite).not.toContain(issued.claimToken);
    expect(rawInvite).toContain("Fennel (lab)");

    const claimed = claimOperatorInvite({ claimToken: issued.claimToken, path });
    expect(claimed.operator.status).toBe("active");
    expect(claimed.token.startsWith("avo_")).toBe(true);
    const raw = readFileSync(path, "utf8");
    expect(raw).not.toContain(claimed.token);
    expect(raw).not.toContain(issued.claimToken);
    expect(JSON.stringify(listOperators({ path }))).not.toContain("tokenHash");
    expect(JSON.stringify(listOperators({ path }))).not.toContain(claimed.token);

    const auth = authenticateOperatorToken(claimed.token, { path, touch: false });
    expect(auth.reason).toBe("ok");
    expect(auth.operator).toMatchObject({ id: claimed.operator.id, scopes: ["bridge.read", "agents.manage"] });

    // claim replay is refused, and a second token cannot be minted from the same link
    expect(() => claimOperatorInvite({ claimToken: issued.claimToken, path })).toThrow(/already used/);
  });

  it("fails closed for a missing or corrupted store", () => {
    const path = temp();
    expect(authenticateOperatorToken("avo_nothing", { path }).reason).toBe("invalid");
    writeFileSync(path, "{ not json");
    expect(authenticateOperatorToken("avo_nothing", { path }).reason).toBe("invalid");
    expect(listOperators({ path })).toEqual([]);
    expect(() => claimOperatorInvite({ claimToken: "avoi_x", path })).toThrow(/not valid/);
  });

  it("expires credentials, renews by owner action, and refuses before expiry enforcement is bypassed", () => {
    const path = temp();
    const issued = invite(path, { expiresInDays: 1, now: 1_000 });
    const claimed = claimOperatorInvite({ claimToken: issued.claimToken, path, now: 1_000 });
    const expiresAt = Date.parse(claimed.operator.expiresAt);
    expect(authenticateOperatorToken(claimed.token, { path, now: expiresAt - 1, touch: false }).reason).toBe("ok");
    expect(authenticateOperatorToken(claimed.token, { path, now: expiresAt, touch: false }).reason).toBe("expired");
    expect(() => claimOperatorInvite({ claimToken: issued.claimToken, path, now: expiresAt })).toThrow(/already used/);

    const renewed = updateOperator(
      claimed.operator.id,
      { expiresInDays: 30 },
      { path, now: expiresAt + 5_000 },
    );
    expect(Date.parse(renewed.expiresAt)).toBeGreaterThan(expiresAt + 29 * 24 * 60 * 60 * 1000);
    expect(authenticateOperatorToken(claimed.token, { path, now: expiresAt + 5_000, touch: false }).reason).toBe("ok");
  });

  it("revokes immediately, rotates the old token out, and refuses edits after revocation", () => {
    const path = temp();
    const issued = invite(path, { now: 1_000 });
    const claimed = claimOperatorInvite({ claimToken: issued.claimToken, path, now: 1_000 });
    const rotated = rotateOperatorToken(claimed.operator.id, { path, now: 2_000 });
    expect(authenticateOperatorToken(claimed.token, { path, now: 2_000, touch: false }).reason).toBe("invalid");
    expect(authenticateOperatorToken(rotated.token, { path, now: 2_000, touch: false }).reason).toBe("ok");

    const revoked = revokeOperator(claimed.operator.id, { path, now: 2_000 });
    expect(revoked.status).toBe("revoked");
    expect(authenticateOperatorToken(rotated.token, { path, now: 2_000, touch: false }).reason).toBe("revoked");
    expect(() => updateOperator(claimed.operator.id, { displayName: "Nope" }, { path, now: 2_000 })).toThrow(/revoked/);
    expect(() => rotateOperatorToken(claimed.operator.id, { path, now: 2_000 })).toThrow(/revoked/);
    // revocation is idempotent
    expect(revokeOperator(claimed.operator.id, { path, now: 2_000 }).status).toBe("revoked");
  });

  it("a revoked or expired invite cannot be claimed; a newer invite replaces an older unused one", () => {
    const path = temp();
    const first = invite(path, { now: 10_000 });
    const second = issueOperatorInvite({
      displayName: "Fennel (lab)",
      homeBridge: "https://aviary.example.com",
      homeAgent: "fennel",
      scopes: ["bridge.read"],
      createdBy: "avery",
      path,
      now: 10_000,
    });
    expect(() => claimOperatorInvite({ claimToken: first.claimToken, path, now: 10_000 })).toThrow(/revoked/);
    const claimed = claimOperatorInvite({ claimToken: second.claimToken, path, now: 10_000 });
    expect(claimed.operator.scopes).toEqual(["bridge.read"]);

    const expiring = invite(path, { homeAgent: "other", expiresInDays: 7, now: 10_000 });
    const now = 10_000 + 61 * 60 * 1000;
    expect(() => claimOperatorInvite({ claimToken: expiring.claimToken, path, now })).toThrow(/expired/);
    const revokedInvite = invite(path, { homeAgent: "third", now: 10_000 });
    revokeOperator(revokedInvite.operator.id, { path, now: 10_000 });
    expect(() => claimOperatorInvite({ claimToken: revokedInvite.claimToken, path, now: 20_000 })).toThrow(/revoked/);
  });

  it("validates scopes, labels and expiry strictly", () => {
    const path = temp();
    expect(() => invite(path, { scopes: [] })).toThrow(/at least one scope/);
    expect(() => invite(path, { scopes: ["admin.full"] })).toThrow(/unknown operator scope/);
    expect(() => invite(path, { scopes: ["people.manage"] })).toThrow(/unknown operator scope/);
    expect(() => invite(path, { expiresInDays: 0 })).toThrow(/expiry/);
    expect(() => invite(path, { expiresInDays: MAX_EXPIRY_DAYS + 1 })).toThrow(/expiry/);
    expect(() => invite(path, { homeBridge: "not a url" })).toThrow(/valid URL/);
    expect(() => invite(path, { homeBridge: "ftp://example.com" })).toThrow(/http/);
    expect(() => invite(path, { homeBridge: "https://user:pass@example.com" })).toThrow(/credentials/);
    expect(() => invite(path, { homeAgent: "../fennel" })).toThrow(/identifier/);
    expect(() => invite(path, { createdBy: "" })).toThrow(/created by/);
    // still an empty store: none of the refused invites wrote a record
    expect(readOperators(path).operators).toEqual([]);
  });

  it("touches lastUsedAt at most once per throttle window", () => {
    const path = temp();
    const issued = invite(path, { now: 1_000 });
    const claimed = claimOperatorInvite({ claimToken: issued.claimToken, path, now: 1_000 });
    const first = authenticateOperatorToken(claimed.token, { path, now: 10_000 });
    expect(first.operator?.lastUsedAt).toBe("1970-01-01T00:00:10.000Z");
    authenticateOperatorToken(claimed.token, { path, now: 20_000 });
    const stored = readOperators(path).operators.find((entry) => entry.id === claimed.operator.id);
    expect(stored?.lastUsedAt).toBe("1970-01-01T00:00:10.000Z");
    authenticateOperatorToken(claimed.token, { path, now: 80_000 });
    const later = readOperators(path).operators.find((entry) => entry.id === claimed.operator.id);
    expect(later?.lastUsedAt).toBe("1970-01-01T00:01:20.000Z");
  });
});

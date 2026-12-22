// Runtime identity: one token per agent runtime, minted by an admin and kept by the plugin. The bridge
// stores only a SHA-256 of the token, so a copied store cannot be replayed onto the channel. Minting is
// a CLI action (server/admin-cli.mjs), never an HTTP one — the same rule as the control plane.
//
// A deployment token account is the second kind of bearer: automation (a test harness, an ops agent)
// holds the plaintext token and the deployment names only its hash, so it has no runtime and no
// harness. The hash is never minted over HTTP; an administrator manages the account's admin role in
// the console like any other agent's.

import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export const tokensPath = () =>
  process.env.AVIARY_RUNTIME_TOKENS ?? join(process.cwd(), "data", "runtime-tokens.json");

export const hashToken = (token) => createHash("sha256").update(String(token)).digest("hex");

/** A missing or unreadable store is an empty store: no token can pass, and the CLI can create one. */
export function readTokens(path = tokensPath()) {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(value?.tokens) ? value : { version: 1, tokens: [] };
  } catch {
    return { version: 1, tokens: [] };
  }
}

function writeTokens(store, path) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
  renameSync(tmp, path);
}

/**
 * Mint one token. The plaintext is returned once and never stored; the record keeps the hash, the
 * agent and the runtime the token was issued for.
 */
export function issueToken({ agent, runtime, path = tokensPath(), now = new Date() }) {
  if (!SAFE_ID.test(String(agent ?? ""))) throw new Error(`unsafe agent id: ${agent}`);
  if (!SAFE_ID.test(String(runtime ?? ""))) throw new Error(`unsafe runtime id: ${runtime}`);
  const token = `avr_${randomBytes(32).toString("base64url")}`;
  const record = {
    agent,
    runtime,
    hash: hashToken(token),
    createdAt: now.toISOString(),
    revokedAt: null,
  };
  const store = readTokens(path);
  store.tokens.push(record);
  writeTokens(store, path);
  return { token, record };
}

/** A revoked record is not a token. The lookup is by hash, so the store never holds the secret. */
export function verifyToken(token, path = tokensPath()) {
  if (typeof token !== "string" || !token.startsWith("avr_")) return undefined;
  const hash = hashToken(token);
  return readTokens(path).tokens.find((record) => record?.hash === hash && !record.revokedAt);
}

/** Revoke every live token for an agent; a runtime that reconnects needs a newly minted one. */
export function revokeTokens(agent, path = tokensPath(), now = new Date()) {
  const store = readTokens(path);
  let count = 0;
  for (const record of store.tokens) {
    if (record?.agent === agent && !record.revokedAt) {
      record.revokedAt = now.toISOString();
      count += 1;
    }
  }
  writeTokens(store, path);
  return count;
}

const SAFE_ADMIN_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/**
 * Deployment admin tokens from `AVIARY_ADMIN_TOKENS` (or the legacy `AVIARY_SERVICE_ACCOUNTS`):
 * a comma-separated list of `<id>=<sha256 hex of the token>`. They are agent principals with the
 * admin role and no runtime — an agent can instead be made an admin in the console. Nothing in the
 * environment can authenticate anyone without the token whose hash is listed. A malformed entry
 * names no account at all and is reported loudly: a broken edit must fail closed, never open the gate.
 */
export function readDeploymentAdmins(
  raw = process.env.AVIARY_ADMIN_TOKENS || process.env.AVIARY_SERVICE_ACCOUNTS,
) {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return [];
  const accounts = [];
  for (const item of text.split(",")) {
    const entry = item.trim();
    if (!entry) continue;
    const separator = entry.indexOf("=");
    const agent = entry.slice(0, separator).trim();
    const hash = entry.slice(separator + 1).trim().toLowerCase();
    if (separator < 1 || !SAFE_ADMIN_ID.test(agent) || !/^[0-9a-f]{64}$/.test(hash)) {
      console.warn("aviary: AVIARY_ADMIN_TOKENS must be <id>=<sha256>,... — ignoring the whole list");
      return [];
    }
    accounts.push({ agent, runtime: "admin", hash, admin: true });
  }
  return accounts;
}

/**
 * The agent behind a bearer: a live runtime token, or a deployment admin token. Both are matched
 * by hash, so neither the store nor the environment ever holds a usable secret.
 */
export function authenticateToken(token, { path = tokensPath(), admins = [] } = {}) {
  const record = verifyToken(token, path);
  if (record) return record;
  if (typeof token !== "string" || !token.startsWith("avr_")) return undefined;
  const hash = hashToken(token);
  return admins.find((account) => account.hash === hash);
}

/** The CLI's list: identity and lifecycle, never the hash or the plaintext. */
export function listTokens(path = tokensPath()) {
  return readTokens(path).tokens.map(({ agent, runtime, createdAt, revokedAt }) => ({
    agent,
    runtime,
    createdAt,
    revokedAt: revokedAt ?? null,
  }));
}

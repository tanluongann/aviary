// External operators: target-issued, scoped service-account identities for administration from
// another bridge. They are machines, not people and not agents: no sign-in, no runtime, no grants,
// no session store. The credential is a bearer shown once; only its SHA-256 is stored, and a
// corrupted or missing store is an empty store (no credential can pass).
//
// One operator record carries the identity (display name, home bridge/agent labels), the scopes the
// owner granted, mandatory expiry and one token hash. Invites are separate one-time records: the
// claim is the only moment the plaintext token exists, and only its hash remains afterwards.

import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The capabilities an owner may delegate to an external operator. No admin.full, no sessions.admin. */
export const OPERATOR_SCOPES = ["bridge.read", "agents.manage", "fleet.manage", "access.manage"];
export const DEFAULT_EXPIRY_DAYS = 30;
export const MAX_EXPIRY_DAYS = 90;
export const INVITE_TTL_MS = 60 * 60 * 1000;
const LAST_USED_WRITE_MS = 60 * 1000;

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export const operatorsPath = () =>
  process.env.AVIARY_OPERATORS ?? join(process.cwd(), "data", "operators.json");

export const hashOperatorToken = (token) => createHash("sha256").update(String(token)).digest("hex");

const iso = (millis) => new Date(millis).toISOString();
const nowMs = (value) =>
  typeof value === "function"
    ? Number(value())
    : typeof value === "number"
      ? value
      : value instanceof Date
        ? value.getTime()
        : Date.now();
const emptyState = () => ({ version: 1, operators: [], invites: [] });

/** A missing or unreadable store is an empty store: fail closed, never open the gate. */
export function readOperators(path = operatorsPath()) {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) return emptyState();
    return {
      version: 1,
      operators: Array.isArray(value.operators)
        ? value.operators.filter((entry) => entry && typeof entry === "object" && !Array.isArray(entry))
        : [],
      invites: Array.isArray(value.invites)
        ? value.invites.filter((entry) => entry && typeof entry === "object" && !Array.isArray(entry))
        : [],
    };
  } catch {
    return emptyState();
  }
}

function writeOperators(store, path) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
  renameSync(tmp, path);
}

function httpError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function cleanText(value, { label, max = 200, required = false }) {
  if (value === undefined || value === null || value === "") {
    if (required) throw httpError(`${label} is required`);
    return undefined;
  }
  if (typeof value !== "string") throw httpError(`${label} must be text`);
  const text = value.trim();
  if (!text) {
    if (required) throw httpError(`${label} is required`);
    return undefined;
  }
  if (text.length > max) throw httpError(`${label} is too long`);
  return text;
}

function cleanHomeBridge(value) {
  const text = cleanText(value, { label: "home bridge", max: 300 });
  if (!text) return undefined;
  let url;
  try {
    url = new URL(text);
  } catch {
    throw httpError("home bridge must be a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw httpError("home bridge must be an http(s) URL");
  }
  if (url.username || url.password) throw httpError("home bridge must not carry credentials");
  // A label only: the target never calls it. Store the origin so stray paths/queries do not spread.
  return url.origin;
}

function cleanHomeAgent(value) {
  const text = cleanText(value, { label: "home agent", max: 128 });
  if (!text) return undefined;
  if (!SAFE_ID.test(text)) throw httpError("home agent must be a short identifier");
  return text;
}

export function cleanScopes(scopes) {
  if (!Array.isArray(scopes)) throw httpError("scopes must be an array");
  const clean = [];
  for (const scope of scopes) {
    if (typeof scope !== "string" || !OPERATOR_SCOPES.includes(scope)) {
      throw httpError(`unknown operator scope: ${String(scope)}`);
    }
    if (!clean.includes(scope)) clean.push(scope);
  }
  if (clean.length === 0) throw httpError("at least one scope is required");
  return clean;
}

export function cleanExpiryDays(days, fallback = DEFAULT_EXPIRY_DAYS) {
  const value = days === undefined || days === null || days === "" ? fallback : Number(days);
  if (!Number.isInteger(value) || value < 1 || value > MAX_EXPIRY_DAYS) {
    throw httpError(`expiry must be a whole number of days from 1 to ${MAX_EXPIRY_DAYS}`);
  }
  return value;
}

const activeInviteFor = (state, operatorId, now) =>
  state.invites
    .filter((invite) => invite.operatorId === operatorId && !invite.usedAt && !invite.revokedAt && Number(invite.expiresAt) > now)
    .sort((a, b) => Number(b.createdAt) - Number(a.createdAt))[0];

export function publicOperator(record, now = Date.now()) {
  const at = nowMs(now);
  const status = record.revokedAt
    ? "revoked"
    : !record.tokenHash
      ? record.claimExpiresAt && Number(record.claimExpiresAt) <= at
        ? "expired"
        : "invited"
      : Number(record.expiresAt) <= at
        ? "expired"
        : "active";
  return {
    id: record.id,
    displayName: record.displayName,
    ...(record.homeBridge ? { homeBridge: record.homeBridge } : {}),
    ...(record.homeAgent ? { homeAgent: record.homeAgent } : {}),
    scopes: Array.isArray(record.scopes) ? [...record.scopes] : [],
    status,
    createdAt: record.createdAt,
    createdBy: record.createdBy,
    expiresAt: record.expiresAt,
    revokedAt: record.revokedAt ?? null,
    lastUsedAt: record.lastUsedAt ?? null,
    ...(record.claimedAt ? { claimedAt: record.claimedAt } : {}),
    ...(!record.tokenHash && record.claimExpiresAt ? { claimExpiresAt: record.claimExpiresAt } : {}),
  };
}

export function listOperators({ path = operatorsPath(), now = Date.now() } = {}) {
  return readOperators(path)
    .operators.slice()
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
    .map((record) => publicOperator(record, now));
}

export function getOperator(operatorId, { path = operatorsPath(), now = Date.now() } = {}) {
  const record = readOperators(path).operators.find((entry) => entry.id === operatorId);
  return record ? publicOperator(record, now) : undefined;
}

/**
 * Create an owner-delegated external operator in the invited state and mint its one-time claim
 * token. The plaintext claim token exists only in this return value; the store keeps its hash.
 */
export function issueOperatorInvite({
  displayName,
  homeBridge,
  homeAgent,
  scopes,
  expiresInDays,
  createdBy,
  path = operatorsPath(),
  now = Date.now(),
} = {}) {
  const at = nowMs(now);
  const name = cleanText(displayName, { label: "display name", required: true });
  const bridge = cleanHomeBridge(homeBridge);
  const agent = cleanHomeAgent(homeAgent);
  const clean = cleanScopes(scopes);
  const days = cleanExpiryDays(expiresInDays);
  const creator = cleanText(createdBy, { label: "created by", required: true, max: 128 });
  const store = readOperators(path);
  const inviteToken = `avoi_${randomBytes(32).toString("base64url")}`;
  const operator = {
    id: `op_${randomBytes(9).toString("base64url")}`,
    displayName: name,
    ...(bridge ? { homeBridge: bridge } : {}),
    ...(agent ? { homeAgent: agent } : {}),
    scopes: clean,
    tokenHash: null,
    createdAt: iso(at),
    createdBy: creator,
    expiresInDays: days,
    expiresAt: iso(at + days * 24 * 60 * 60 * 1000),
    claimExpiresAt: at + INVITE_TTL_MS,
    claimedAt: null,
    revokedAt: null,
    lastUsedAt: null,
  };
  // A newer invite for the same external identity replaces an older unused one.
  if (bridge && agent) {
    const atIso = iso(at);
    for (const invite of store.invites) {
      if (invite.usedAt || invite.revokedAt) continue;
      const other = store.operators.find((entry) => entry.id === invite.operatorId);
      if (!other) continue;
      if (other.homeBridge === bridge && other.homeAgent === agent) {
        invite.revokedAt = atIso;
        if (!other.tokenHash && !other.revokedAt) other.revokedAt = atIso;
      }
    }
  }
  store.operators.push(operator);
  store.invites.push({
    id: `opi_${randomBytes(9).toString("base64url")}`,
    operatorId: operator.id,
    tokenHash: hashOperatorToken(inviteToken),
    createdAt: at,
    expiresAt: at + INVITE_TTL_MS,
    usedAt: null,
    revokedAt: null,
  });
  writeOperators(store, path);
  return { operator: publicOperator(operator, at), claimToken: inviteToken, claimExpiresAt: operator.claimExpiresAt, expiresAt: operator.expiresAt };
}

/** Consume a one-time claim token and return the operator's bearer credential exactly once. */
export function claimOperatorInvite({ claimToken, path = operatorsPath(), now = Date.now() } = {}) {
  const at = nowMs(now);
  if (typeof claimToken !== "string" || !claimToken.startsWith("avoi_")) {
    throw httpError("this claim link is not valid", 400);
  }
  const hash = hashOperatorToken(claimToken);
  const store = readOperators(path);
  const invite = store.invites.find((entry) => entry.tokenHash === hash);
  if (!invite) throw httpError("this claim link is not valid", 400);
  if (invite.usedAt) throw httpError("this claim link was already used", 409);
  if (invite.revokedAt) throw httpError("this claim link was revoked", 409);
  if (Number(invite.expiresAt) <= at) throw httpError("this claim link expired", 410);
  const operator = store.operators.find((entry) => entry.id === invite.operatorId);
  if (!operator) throw httpError("this claim link is not valid", 400);
  if (operator.revokedAt) throw httpError("this operator was revoked", 409);
  if (operator.tokenHash) throw httpError("this claim link was already used", 409);
  const token = `avo_${randomBytes(32).toString("base64url")}`;
  operator.tokenHash = hashOperatorToken(token);
  operator.claimedAt = iso(at);
  const days = Number.isInteger(operator.expiresInDays) ? operator.expiresInDays : DEFAULT_EXPIRY_DAYS;
  operator.expiresAt = iso(at + days * 24 * 60 * 60 * 1000);
  invite.usedAt = iso(at);
  writeOperators(store, path);
  return { operator: publicOperator(operator, at), token };
}

/**
 * Authenticate an operator bearer. Verification reads the store every time so revocation and expiry
 * are effective on the next request. The result distinguishes failure reasons for the audit log.
 */
export function authenticateOperatorToken(token, { path = operatorsPath(), now = Date.now(), touch = true } = {}) {
  if (typeof token !== "string" || !token.startsWith("avo_")) return { reason: "invalid" };
  const hash = hashOperatorToken(token);
  const store = readOperators(path);
  const operator = store.operators.find((entry) => entry.tokenHash === hash);
  if (!operator) return { reason: "invalid" };
  const at = nowMs(now);
  if (operator.revokedAt) return { reason: "revoked", operator: publicOperator(operator, at) };
  if (!operator.expiresAt || Number.isNaN(Date.parse(operator.expiresAt)) || Date.parse(operator.expiresAt) <= at) {
    return { reason: "expired", operator: publicOperator(operator, at) };
  }
  if (touch) {
    const last = operator.lastUsedAt ? Date.parse(operator.lastUsedAt) : 0;
    if (!last || at - last >= LAST_USED_WRITE_MS) {
      try {
        operator.lastUsedAt = iso(at);
        writeOperators(store, path);
      } catch {
        /* last-used tracking is best effort; a read-only data dir must not reject a valid token */
      }
    }
  }
  return { reason: "ok", operator: publicOperator(operator, at) };
}

/** Owner-only: change labels, scopes or expiry. Never touches the credential or a revocation. */
export function updateOperator(operatorId, patch = {}, { path = operatorsPath(), now = Date.now() } = {}) {
  const at = nowMs(now);
  const store = readOperators(path);
  const operator = store.operators.find((entry) => entry.id === operatorId);
  if (!operator) throw httpError("no such operator", 404);
  if (operator.revokedAt) throw httpError("this operator was revoked", 409);
  let changed = false;
  if (patch.displayName !== undefined) {
    operator.displayName = cleanText(patch.displayName, { label: "display name", required: true });
    changed = true;
  }
  if (patch.homeBridge !== undefined) {
    const bridge = cleanHomeBridge(patch.homeBridge);
    if (bridge) operator.homeBridge = bridge;
    else delete operator.homeBridge;
    changed = true;
  }
  if (patch.homeAgent !== undefined) {
    const agent = cleanHomeAgent(patch.homeAgent);
    if (agent) operator.homeAgent = agent;
    else delete operator.homeAgent;
    changed = true;
  }
  if (patch.scopes !== undefined) {
    operator.scopes = cleanScopes(patch.scopes);
    changed = true;
  }
  if (patch.expiresInDays !== undefined) {
    const days = cleanExpiryDays(patch.expiresInDays);
    operator.expiresInDays = days;
    operator.expiresAt = iso(at + days * 24 * 60 * 60 * 1000);
    changed = true;
  }
  if (!changed) throw httpError("nothing to update");
  writeOperators(store, path);
  return publicOperator(operator, at);
}

/** Owner-only rotation: a fresh bearer, and the previous one stops working in the same write. */
export function rotateOperatorToken(operatorId, { path = operatorsPath(), now = Date.now() } = {}) {
  const at = nowMs(now);
  const store = readOperators(path);
  const operator = store.operators.find((entry) => entry.id === operatorId);
  if (!operator) throw httpError("no such operator", 404);
  if (operator.revokedAt) throw httpError("this operator was revoked", 409);
  if (!operator.tokenHash) throw httpError("this operator has not claimed its invitation yet", 409);
  const token = `avo_${randomBytes(32).toString("base64url")}`;
  operator.tokenHash = hashOperatorToken(token);
  operator.rotatedAt = iso(at);
  writeOperators(store, path);
  return { operator: publicOperator(operator, at), token };
}

/** Immediate revocation; the record stays as a tombstone and no invite can be claimed afterwards. */
export function revokeOperator(operatorId, { path = operatorsPath(), now = Date.now() } = {}) {
  const at = nowMs(now);
  const store = readOperators(path);
  const operator = store.operators.find((entry) => entry.id === operatorId);
  if (!operator) throw httpError("no such operator", 404);
  if (!operator.revokedAt) {
    operator.revokedAt = iso(at);
    const stamp = iso(at);
    for (const invite of store.invites) {
      if (invite.operatorId === operatorId && !invite.usedAt && !invite.revokedAt) invite.revokedAt = stamp;
    }
    writeOperators(store, path);
  }
  return publicOperator(operator, at);
}

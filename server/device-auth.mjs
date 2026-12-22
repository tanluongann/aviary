// Native client sign-in: a browser-approved device code becomes a long-lived, revocable bearer.
//
// The native app has no browser cookie jar. It asks for a short code, opens the bridge's approval
// page in a Custom Tab / ASWebAuthenticationSession, and polls until a signed-in person approves.
// The token is `avd_<32 random bytes>`; only its SHA-256 is persisted in AVIARY_DEVICES, so a copied
// data volume cannot replay a device onto the bridge. Pending codes live in memory only.
//
// The approval page and the token exchange are intentionally separate: a code that has been approved
// still needs the polling app to prove it holds the device secret, and a delivered device code is
// consumed. Revocation is immediate for API requests and (through subscribe) for open SSE streams.

import { createHash, randomBytes, randomInt } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const devicesPath = () =>
  process.env.AVIARY_DEVICES ?? join(process.cwd(), "data", "devices.json");

export const hashDeviceToken = (token) => createHash("sha256").update(String(token)).digest("hex");
const codeDigest = (code) => createHash("sha256").update(String(code)).digest("hex");

// No 0/O/1/I so a person reading the code across devices cannot confuse characters.
const USER_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const USER_CODE_LENGTH = 8;
const normalizeUserCode = (value) =>
  String(value ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
const displayUserCode = (raw) => {
  const code = normalizeUserCode(raw);
  return code.length === USER_CODE_LENGTH ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
};
function generateUserCode() {
  let raw = "";
  for (let index = 0; index < USER_CODE_LENGTH; index += 1) {
    raw += USER_CODE_ALPHABET[randomInt(USER_CODE_ALPHABET.length)];
  }
  return raw;
}

const SAFE_PLATFORM = /^[a-z0-9][a-z0-9._-]{0,23}$/;
function normalisePlatform(value) {
  const platform = String(value ?? "").trim().toLowerCase();
  return SAFE_PLATFORM.test(platform) ? platform : "other";
}

/** A display name is a label, never HTML: strip control characters and bound its length. */
function normaliseName(value, platform) {
  const fallback = platform === "android" ? "Android device" : platform === "ios" ? "iOS device" : "Device";
  const cleaned = String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || fallback;
}

function readStore(path) {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (Array.isArray(value?.devices)) return { version: 1, devices: value.devices };
  } catch {
    /* a missing or damaged store grants nothing */
  }
  return { version: 1, devices: [] };
}

function writeStore(store, path) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

export function createDeviceAuth({
  path = devicesPath(),
  ttlMs = 10 * 60 * 1000,
  maxDevices = 10,
  interval = 2,
  publicUrl = "",
  now = () => Date.now(),
} = {}) {
  /** @type {Map<string, any>} device code hash → request */
  const byCode = new Map();
  /** @type {Map<string, any>} normalised user code → request */
  const byUserCode = new Map();
  /** @type {Set<(change: { type: "revoked", deviceId: string, ownerId: string }) => void>} */
  const listeners = new Set();

  const iso = (at) => new Date(at).toISOString();

  const prune = () => {
    const at = now();
    for (const [key, request] of byCode) {
      // Keep a just-expired request around briefly so a poller (or approval page) gets "expired"
      // rather than "unknown"; the memory is bounded and never persisted.
      if (request.expiresAt + 5 * 60_000 <= at) {
        byCode.delete(key);
        if (byUserCode.get(request.userCode) === request) byUserCode.delete(request.userCode);
      }
    }
  };

  const publicRequest = (request) => ({
    code: displayUserCode(request.userCode),
    name: request.name,
    platform: request.platform,
    status: request.status === "pending" && request.expiresAt <= now() ? "expired" : request.status,
    requestedAt: iso(request.createdAt),
    expiresAt: iso(request.expiresAt),
  });

  const statusOf = (request) => {
    if (request.status === "pending" && request.expiresAt <= now()) return "expired";
    return request.status;
  };

  const activeFor = (ownerId) => readStore(path).devices.filter((device) => device?.ownerId === ownerId && !device.revokedAt);

  const publicDevice = (device) => ({
    id: device.id,
    name: device.name,
    platform: device.platform,
    createdAt: device.createdAt,
    lastSeenAt: device.lastSeenAt ?? null,
  });

  const findPending = (userCode) => {
    prune();
    const raw = normalizeUserCode(userCode);
    if (!raw) return undefined;
    return byUserCode.get(raw);
  };

  const begin = ({ name, platform } = {}) => {
    prune();
    const cleanPlatform = normalisePlatform(platform);
    let rawCode = generateUserCode();
    while (byUserCode.has(rawCode)) rawCode = generateUserCode();
    const deviceCode = randomBytes(32).toString("base64url");
    const digest = codeDigest(deviceCode);
    const createdAt = now();
    const request = {
      id: `req_${randomBytes(9).toString("base64url")}`,
      userCode: rawCode,
      codeHash: digest,
      name: normaliseName(name, cleanPlatform),
      platform: cleanPlatform,
      createdAt,
      expiresAt: createdAt + ttlMs,
      status: "pending",
      ownerId: null,
      deviceId: null,
      delivered: false,
    };
    byCode.set(digest, request);
    byUserCode.set(rawCode, request);
    return {
      deviceCode,
      userCode: displayUserCode(rawCode),
      verificationUrl: `${String(publicUrl).replace(/\/$/, "")}/?device=${encodeURIComponent(displayUserCode(rawCode))}`,
      expiresAt: iso(request.expiresAt),
      interval,
    };
  };

  const lookup = (userCode) => {
    const request = findPending(userCode);
    if (!request) return { found: false };
    return { found: true, request: publicRequest(request) };
  };

  const approve = (userCode, principal) => {
    if (!principal || principal.kind !== "user" || principal.status !== "active" || typeof principal.id !== "string" || !principal.id) {
      return { ok: false, code: "invalid_principal" };
    }
    const request = findPending(userCode);
    if (!request) return { ok: false, code: "not_found" };
    const status = statusOf(request);
    if (status === "expired") return { ok: false, code: "expired" };
    if (status !== "pending") return { ok: false, code: "handled" };
    if (activeFor(principal.id).length >= maxDevices) return { ok: false, code: "limit" };
    request.status = "approved";
    request.ownerId = principal.id;
    request.approvedAt = now();
    return { ok: true, requestId: request.id, request: publicRequest(request) };
  };

  const deny = (userCode, principal) => {
    if (!principal || principal.kind !== "user" || principal.status !== "active") {
      return { ok: false, code: "invalid_principal" };
    }
    const request = findPending(userCode);
    if (!request) return { ok: false, code: "not_found" };
    const status = statusOf(request);
    if (status === "expired") return { ok: false, code: "expired" };
    if (status !== "pending") return { ok: false, code: "handled" };
    request.status = "denied";
    request.deniedAt = now();
    return { ok: true, requestId: request.id, request: publicRequest(request) };
  };

  const poll = (deviceCode) => {
    if (typeof deviceCode !== "string" || !deviceCode) return { status: "unknown" };
    prune();
    const request = byCode.get(codeDigest(deviceCode));
    if (!request) return { status: "unknown" };
    const status = statusOf(request);
    if (status === "expired") return { status: "expired" };
    if (status === "denied") return { status: "denied" };
    if (status === "pending") return { status: "pending" };
    if (status === "approved") {
      if (request.delivered) return { status: "consumed" };
      const owner = activeFor(request.ownerId);
      if (owner.length >= maxDevices) return { status: "limit" };
      const token = `avd_${randomBytes(32).toString("base64url")}`;
      const createdAt = now();
      const device = {
        id: `dev_${randomBytes(12).toString("base64url")}`,
        ownerId: request.ownerId,
        name: request.name,
        platform: request.platform,
        hash: hashDeviceToken(token),
        createdAt: iso(createdAt),
        lastSeenAt: null,
        revokedAt: null,
      };
      const store = readStore(path);
      store.devices.push(device);
      // Drop long-revoked records opportunistically; active records and audit history stay.
      const cutoff = createdAt - 30 * 24 * 60 * 60 * 1000;
      store.devices = store.devices.filter(
        (row) => !row.revokedAt || Date.parse(row.revokedAt) > cutoff,
      );
      writeStore(store, path);
      request.delivered = true;
      request.deviceId = device.id;
      return {
        status: "approved",
        token,
        deviceId: device.id,
        device: publicDevice(device),
      };
    }
    return { status: "unknown" };
  };

  const authenticate = (token) => {
    if (typeof token !== "string" || !token.startsWith("avd_") || token.length < 40) return undefined;
    const hash = hashDeviceToken(token);
    const device = readStore(path).devices.find((row) => row?.hash === hash);
    if (!device || device.revokedAt) return undefined;
    touch(device.id);
    return {
      id: device.id,
      ownerId: device.ownerId,
      name: device.name,
      platform: device.platform,
      createdAt: device.createdAt,
      lastSeenAt: device.lastSeenAt ?? null,
    };
  };

  const touch = (deviceId) => {
    const store = readStore(path);
    const device = store.devices.find((row) => row?.id === deviceId);
    if (!device || device.revokedAt) return;
    const at = now();
    const last = device.lastSeenAt ? Date.parse(device.lastSeenAt) : 0;
    if (Number.isFinite(last) && at - last < 5 * 60 * 1000) return;
    device.lastSeenAt = iso(at);
    writeStore(store, path);
  };

  const isActive = (deviceId, ownerId) => {
    const device = readStore(path).devices.find((row) => row?.id === deviceId);
    if (!device || device.revokedAt) return false;
    return ownerId === undefined || device.ownerId === ownerId;
  };

  const list = (ownerId) =>
    activeFor(ownerId)
      .map(publicDevice)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

  const emit = (change) => {
    for (const listener of listeners) {
      try {
        listener(change);
      } catch {
        /* a subscriber must not break revocation */
      }
    }
  };

  const revoke = (ownerId, deviceId) => {
    const store = readStore(path);
    const device = store.devices.find((row) => row?.id === deviceId && row.ownerId === ownerId);
    if (!device || device.revokedAt) return false;
    device.revokedAt = iso(now());
    writeStore(store, path);
    emit({ type: "revoked", deviceId: device.id, ownerId });
    return true;
  };

  const subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  return {
    path,
    begin,
    lookup,
    approve,
    deny,
    poll,
    authenticate,
    isActive,
    list,
    revoke,
    subscribe,
    /** Test/debug helper: never exposes hashes or pending secrets. */
    summary: () => ({
      pending: [...byUserCode.values()].map(publicRequest),
      devices: readStore(path).devices.map(publicDevice),
    }),
  };
}

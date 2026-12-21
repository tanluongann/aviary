// The harness's own session metadata, read from inside the agent process. The bridge used to own this
// grant (§3.6); now the plugin—running where DSH runs—mints it from the profile's credentials and asks
// `session/list`, which is how a restarted plugin still knows every persisted session's title/status.
//
// This is not a second store: it is the harness's API, called on the harness's own host.

import { readFileSync } from "node:fs";
import { createHash, createHmac } from "node:crypto";

const GRANT = /client-connection\/browser-session:\s*\n\s*kind: grant\s*\n\s*payload:\s*\n\s*version: 1\s*\n\s*secret: "?([A-Za-z0-9_-]{43})"?/;

// 2026-12-18: the cookie MUST be stable across calls. DSH 0.3.0's host-authentication-token keeps a
// login ledger keyed by a fingerprint of (authority, nonce); a legacy cookie without a nonce gets
// its nonce derived from the cookie signature, and the signature covers issuedAt. Minting a fresh
// issuedAt per call therefore meant a NEW device credential on every RPC: measured on a canary agent, 15 087 rows in 15 h, a 3 MB .credentials.yaml reparsed and rewritten per call, the agent
// process pinned at ~100% CPU and its /theme + /avatar answers timing out (the avatar disappearing).
// Reuse one cookie until it expires.
const cookieCache = new Map();

export function cookieFor(port, credentialsFile, { fresh = false } = {}) {
  const cacheKey = `${port}\0${credentialsFile}`;
  if (fresh) cookieCache.delete(cacheKey);
  const cached = cookieCache.get(cacheKey);
  const now = Date.now();
  if (cached && cached.expiresAt > now + 60_000) return cached.cookie;
  const match = GRANT.exec(readFileSync(credentialsFile, "utf8"));
  if (!match) throw new Error("browser-session grant secret not found in .credentials.yaml");
  const key = Buffer.from(match[1].replaceAll("-", "+").replaceAll("_", "/") + "=", "base64");
  const b64u = (buf) => buf.toString("base64").replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  const authority = `127.0.0.1:${port}`;
  const expiresAt = now + 29 * 86400 * 1000;
  const body = b64u(
    Buffer.from(JSON.stringify({ version: 1, authority, issuedAt: now, expiresAt })),
  );
  const sig = b64u(createHmac("sha256", key).update(body).digest());
  const name = b64u(createHash("sha256").update(authority).digest());
  const cookie = `dsh-auth-${name}=v1.${body}.${sig}`;
  cookieCache.set(cacheKey, { cookie, expiresAt });
  return cookie;
}

export async function rpc(port, method, args, credentialsFile, timeoutMs = 2500) {
  const payload = { type: "client-request", rpcId: `aviary-${Date.now()}-${Math.random().toString(36).slice(2)}`, method, payload: { args } };
  // A race rather than `AbortSignal.timeout`: the test runner's jsdom AbortSignal is not the one the
  // platform fetch accepts, while the production runtime is plain node. The call is small and local;
  // a late answer after the timeout is ignored.
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${method}: timed out`)), timeoutMs);
  });
  const send = (cookie) =>
    Promise.race([
      fetch(`http://127.0.0.1:${port}/api/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify(payload),
      }),
      timeout,
    ]);
  try {
    let response = await send(cookieFor(port, credentialsFile));
    if (response.status === 401) {
      // The grant secret can rotate before the cookie expires: drop the cached cookie, read the
      // credentials file again, and try once more. A second 401 is reported below.
      response = await send(cookieFor(port, credentialsFile, { fresh: true }));
    }
    if (!response.ok) throw new Error(`${method}: HTTP ${response.status}`);
    const body = await response.json();
    const result = body?.result;
    if (!result?.ok) throw new Error(`${method}: ${result?.error?.message ?? "failed"}`);
    return result.value;
  } finally {
    clearTimeout(timer);
  }
}

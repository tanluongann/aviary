// @vitest-environment node
// The plugin's browser-session grant cookie: one cookie across calls (DSH 0.3's login ledger counts
// a fresh issuedAt as a new device credential), re-minted near expiry, and re-read once when a
// cached cookie's grant secret has rotated (401). Willow's 19 Dec review found the uncommitted
// cookie cache and the rotation risk; this covers both.

import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cookieFor, rpc } from "../harness-plugin/lib/rpc.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0)) {
    try {
      cleanup();
    } catch {
      /* already closed */
    }
  }
});

const newSecret = () => randomBytes(32).toString("base64url").slice(0, 43);
const writeCredentials = (file: string, secret: string) =>
  writeFileSync(
    file,
    `client-connection/browser-session:\n  kind: grant\n  payload:\n    version: 1\n    secret: "${secret}"\n`,
  );
const credentialsFile = (secret: string) => {
  const dir = mkdtempSync(join(tmpdir(), "aviary-rpc-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, ".credentials.yaml");
  writeCredentials(file, secret);
  return file;
};

const decode = (cookie: string) => {
  const [prefix, rest] = cookie.split("=");
  const [, body, sig] = rest.split(".");
  return { prefix, body, sig, payload: JSON.parse(Buffer.from(body, "base64url").toString("utf8")) };
};
const sign = (secret: string, body: string) =>
  createHmac("sha256", Buffer.from(secret.replaceAll("-", "+").replaceAll("_", "/") + "=", "base64"))
    .update(body)
    .digest("base64url");
const valid = (cookie: string, secret: string) => {
  const { body, sig } = decode(cookie);
  return sig === sign(secret, body);
};

describe("the plugin's browser-session cookie", () => {
  it("reuses one cookie across calls until it is close to expiry, and keys it by port", () => {
    const secret = newSecret();
    const file = credentialsFile(secret);
    const port = 18123;
    const t0 = Date.parse("2026-12-19T10:00:00Z");
    const now = vi.spyOn(Date, "now").mockReturnValue(t0);

    const first = cookieFor(port, file);
    const parsed = decode(first);
    expect(parsed.prefix).toBe(`dsh-auth-${createHash("sha256").update(`127.0.0.1:${port}`).digest("base64url")}`);
    expect(parsed.payload).toEqual({
      version: 1,
      authority: `127.0.0.1:${port}`,
      issuedAt: t0,
      expiresAt: t0 + 29 * 86400 * 1000,
    });
    expect(valid(first, secret)).toBe(true);

    // A second call a moment later is the same cookie: a new issuedAt per call is a new DSH device
    // credential, which is what filled the login ledger and pinned the canary's CPU.
    now.mockReturnValue(t0 + 1000);
    expect(cookieFor(port, file)).toBe(first);
    // Another port is another authority with its own cookie.
    expect(cookieFor(port + 1, file)).not.toBe(first);

    // Inside the last minute the cookie is re-minted with a fresh issuedAt.
    const late = t0 + 29 * 86400 * 1000 - 30_000;
    now.mockReturnValue(late);
    const refreshed = cookieFor(port, file);
    expect(refreshed).not.toBe(first);
    expect(decode(refreshed).payload.issuedAt).toBe(late);
  });

  it("reuses the cached cookie for RPCs, and re-reads the grant once when a 401 says the secret rotated", async () => {
    let secret = newSecret();
    let rejectAll = false;
    const file = credentialsFile(secret);
    const seen: string[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      req.on("end", () => {
        const cookie = String(req.headers.cookie ?? "");
        seen.push(cookie);
        if (rejectAll || !valid(cookie, secret)) {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "unauthorized" }));
          return;
        }
        const request = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ result: { ok: true, value: { items: [], method: request.method } } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    cleanups.push(() => server.close());
    const port = (server.address() as AddressInfo).port;

    expect(await rpc(port, "session/list", { _request: {} }, file)).toMatchObject({ items: [], method: "session/list" });
    await rpc(port, "session/list", { _request: {} }, file);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBe(seen[0]);

    // The grant secret rotates while the cookie is cached: the first call is refused, the helper
    // reads the credentials file again, signs a cookie for the new secret and retries once.
    secret = newSecret();
    writeCredentials(file, secret);
    await rpc(port, "session/list", { _request: {} }, file);
    expect(seen).toHaveLength(4);
    expect(seen[2]).toBe(seen[0]);
    expect(seen[3]).not.toBe(seen[0]);
    expect(valid(seen[3], secret)).toBe(true);

    // A second 401 is an error, never an endless retry loop.
    rejectAll = true;
    seen.length = 0;
    await expect(rpc(port, "session/list", { _request: {} }, file)).rejects.toThrow(/HTTP 401/);
    expect(seen).toHaveLength(2);
  });
});

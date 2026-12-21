import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync, sign as signBytes } from "node:crypto";
import { CAPABILITIES, createControlPlane, type Principal } from "../server/control-plane.mjs";
import { createOidc, parseCookies, safeReturnTo, serializeCookie, verifyIdToken } from "../server/oidc.mjs";

const AGENTS = ["fennel", "willow"];
const ADMIN = { id: "avery", name: "Avery Quinn", email: "avery@example.com", role: "admin" as const };

function freshPlane(start = Date.parse("2026-12-10T00:00:00Z")) {
  const dir = mkdtempSync(join(tmpdir(), "aviary-auth-"));
  let clock = start;
  const plane = createControlPlane({
    storePath: join(dir, "control-plane.json"),
    auditPath: join(dir, "audit.jsonl"),
    now: () => clock,
  });
  return {
    plane,
    dir,
    advance: (milliseconds: number) => {
      clock += milliseconds;
    },
  };
}

function bootstrap(plane: ReturnType<typeof createControlPlane>) {
  return plane.bootstrap({ agents: AGENTS, admin: ADMIN });
}

describe("control plane", () => {
  it("bootstraps one admin with an explicit grant for every agent, once", () => {
    const { plane } = freshPlane();
    const first = bootstrap(plane);
    expect(first.created).toBe(true);
    expect(first.admin.displayName).toBe("Avery Quinn");
    expect(first.admin.role).toBe("admin");
    expect(plane.snapshot().grants.map((grant) => grant.agentId).sort()).toEqual([...AGENTS].sort());
    expect(plane.can(plane.adminPrincipal(), "fennel", "send")).toBe(true);
    expect(plane.can(plane.adminPrincipal(), "willow", "decide")).toBe(true);

    const again = bootstrap(plane);
    expect(again.created).toBe(false);
    expect(plane.snapshot().grants).toHaveLength(AGENTS.length);
    expect(plane.snapshot().principals).toHaveLength(1);
  });

  it("seeds additional people with no grants on first boot", () => {
    const { plane } = freshPlane();
    const result = plane.bootstrap({
      agents: AGENTS,
      admin: ADMIN,
      users: [
        { id: "blair", name: "Blair Quinn" },
        { id: "richard", name: "Richard LAROCHE", role: "member" },
      ],
    });
    expect(result.users.map((user) => user.id)).toEqual(["blair", "richard"]);
    const blair = plane.findById("blair") as Principal;
    expect(blair.displayName).toBe("Blair Quinn");
    expect(blair.role).toBe("member");
    expect(plane.can(blair, "fennel", "read")).toBe(false);
    expect(plane.snapshot().grants).toHaveLength(AGENTS.length);

    const again = bootstrap(plane);
    expect(again.created).toBe(false);
    expect(plane.snapshot().principals).toHaveLength(3);
  });

  it("updates people and replaces or removes grants", () => {
    const { plane } = freshPlane();
    bootstrap(plane);
    plane.addPrincipal({ id: "blair", displayName: "Blair Quinn" });

    const updated = plane.updatePrincipal("blair", {
      email: "blair@example.com",
      emailVerified: true,
    });
    expect(updated?.emailVerified).toBe(true);
    expect(plane.findByEmail("BLAIR@example.com")?.id).toBe("blair");

    expect(plane.setGrant({ agentId: "fennel", principalId: "blair", caps: ["read"], grantedBy: "avery" })?.caps).toEqual([
      "read",
    ]);
    expect(plane.setGrant({ agentId: "fennel", principalId: "blair", caps: ["read", "send"] })?.caps).toEqual([
      "read",
      "send",
    ]);
    plane.setGrant({ agentId: "fennel", principalId: "blair", caps: [] });
    expect(plane.snapshot().grants.some((grant) => grant.principalId === "blair")).toBe(false);

    plane.setGrant({ agentId: "fennel", principalId: "blair", caps: ["decide"] });
    expect(plane.removeGrant({ agentId: "fennel", principalId: "blair" })).toBe(true);
    expect(plane.removeGrant({ agentId: "fennel", principalId: "blair" })).toBe(false);

    // a changed address is not verified until an admin flags it again
    plane.updatePrincipal("blair", { email: "other@example.com" });
    expect(plane.findById("blair")?.emailVerified).toBe(false);
  });

  it("filters agents and capabilities by grant, while an admin sees everything", () => {
    const { plane } = freshPlane();
    bootstrap(plane);
    plane.addPrincipal({ id: "robin", displayName: "Robin", email: "robin@example.com", role: "member" });
    plane.addGrant({ agentId: "fennel", principalId: "robin", caps: ["read"] });

    const robin = plane.findById("robin") as Principal;
    expect(plane.can(robin, "fennel", "read")).toBe(true);
    expect(plane.can(robin, "fennel", "send")).toBe(false);
    expect(plane.can(robin, "willow", "read")).toBe(false);
    expect(plane.visibleAgentIds(robin, AGENTS)).toEqual(["fennel"]);
    expect(plane.visibleAgentIds(plane.adminPrincipal() as Principal, AGENTS)).toEqual(AGENTS);
    expect(CAPABILITIES).toEqual(["read", "send", "decide", "admin"]);
  });

  it("keeps sessions server-side, revoked or expired", () => {
    const { plane, advance } = freshPlane();
    bootstrap(plane);

    const session = plane.createSession("avery");
    expect(plane.principalBySession(session.secret)?.id).toBe("avery");
    plane.destroySession(session.secret);
    expect(plane.principalBySession(session.secret)).toBeUndefined();

    const short = plane.createSession("avery", { ttlMs: 1000 });
    advance(2000);
    expect(plane.principalBySession(short.secret)).toBeUndefined();
    expect(plane.principalBySession("not-a-session")).toBeUndefined();
  });

  it("binds a provider subject once, by verified email, without renaming the bootstrap admin", () => {
    const { plane } = freshPlane();
    bootstrap(plane);
    const bound = plane.bindSubject("avery", {
      issuer: "https://id.example",
      subject: "sub-1",
      displayName: "J. TAN",
      avatar: "https://example/avatar.png",
    }) as Principal;
    expect(bound.issuer).toBe("https://id.example");
    expect(bound.subject).toBe("sub-1");
    expect(bound.displayName).toBe("Avery Quinn");
    expect(bound.avatar).toBe("https://example/avatar.png");
    expect(plane.findBySubject("https://id.example", "sub-1")?.id).toBe("avery");
    expect(plane.findByEmail("AVERY@example.com")?.id).toBe("avery");

    plane.addPrincipal({ id: "robin", displayName: "Robin", email: "robin@example.com" });
    expect(() =>
      plane.bindSubject("robin", { issuer: "https://id.example", subject: "sub-1" }),
    ).toThrow(/already bound/);
  });

  it("writes an append-only hash chain", () => {
    const { plane, dir } = freshPlane();
    bootstrap(plane);
    plane.addGrant({ agentId: "fennel", principalId: "avery", caps: ["read"], grantedBy: "test" });

    const lines = readFileSync(join(dir, "audit.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { prev?: string; hash?: string; action?: string });
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines[0].action).toBe("bootstrap.admin");
    expect(lines[1].prev).toBe(lines[0].hash);
    for (const line of lines) expect(line.hash).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe("OIDC helpers", () => {
  it("only returns to a path on this origin", () => {
    expect(safeReturnTo("/agents?x=1")).toBe("/agents?x=1");
    expect(safeReturnTo("https://evil.example")).toBe("/");
    expect(safeReturnTo("//evil.example")).toBe("/");
    expect(safeReturnTo("/\\evil")).toBe("/");
    expect(safeReturnTo("/ok\r\nSet-Cookie: x")).toBe("/");
    expect(safeReturnTo(null)).toBe("/");
  });

  it("parses and serialises cookies", () => {
    expect(parseCookies("a=1; b=two%20words")).toEqual({ a: "1", b: "two words" });
    const cookie = serializeCookie("__Host-aviary_session", "abc", { maxAge: 60, secure: true });
    expect(cookie).toContain("__Host-aviary_session=abc");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Max-Age=60");
  });
});

function keys() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" }) as Record<string, unknown>;
  const kid = "test-key";
  const signToken = (claims: Record<string, unknown>, header: Record<string, unknown> = { alg: "RS256", kid }) => {
    const encodedHeader = Buffer.from(JSON.stringify(header)).toString("base64url");
    const encodedClaims = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const signature = signBytes("RSA-SHA256", Buffer.from(`${encodedHeader}.${encodedClaims}`), privateKey).toString(
      "base64url",
    );
    return `${encodedHeader}.${encodedClaims}.${signature}`;
  };
  return { jwks: { keys: [{ ...jwk, kid, use: "sig" }] }, signToken };
}

describe("ID token verification", () => {
  const now = Date.parse("2026-12-10T00:00:00Z");
  const base = {
    iss: "https://id.example",
    aud: "client-1",
    sub: "sub-1",
    exp: now / 1000 + 300,
    iat: now / 1000,
    nonce: "n-1",
    email: "robin@example.com",
    email_verified: true,
    name: "Robin",
  };

  it("accepts a correctly signed token", () => {
    const { jwks, signToken } = keys();
    const claims = verifyIdToken({
      idToken: signToken(base),
      jwks,
      issuer: "https://id.example",
      clientId: "client-1",
      nonce: "n-1",
      now,
    });
    expect(claims.sub).toBe("sub-1");
    expect(claims.email_verified).toBe(true);
  });

  it("rejects a wrong nonce, audience, issuer, expiry, algorithm or signature", () => {
    const { jwks, signToken } = keys();
    const verify = (idToken: string, overrides: Partial<{ issuer: string; nonce: string }> = {}) =>
      verifyIdToken({
        idToken,
        jwks,
        issuer: overrides.issuer ?? "https://id.example",
        clientId: "client-1",
        nonce: overrides.nonce ?? "n-1",
        now,
      });

    expect(() => verify(signToken({ ...base, nonce: "other" }))).toThrow(/nonce/);
    expect(() => verify(signToken({ ...base, aud: "other" }))).toThrow(/another client/);
    expect(() => verify(signToken(base), { issuer: "https://other.example" })).toThrow(/another provider/);
    expect(() => verify(signToken({ ...base, exp: now / 1000 - 3600 }))).toThrow(/expired/);
    expect(() => verify(signToken(base, { alg: "none", kid: "test-key" }))).toThrow(/RS256/);
    expect(() => verify(signToken(base, { alg: "RS256", kid: "unknown" }))).toThrow(/does not publish/);

    const [header, , signature] = signToken(base).split(".");
    const changedClaims = Buffer.from(JSON.stringify({ ...base, sub: "other" })).toString("base64url");
    expect(() => verify(`${header}.${changedClaims}.${signature}`)).toThrow(/signature/);
  });
});

describe("authorization code flow", () => {
  it("builds a PKCE URL and exchanges the code for a verified ID token", async () => {
    const { jwks, signToken } = keys();
    const now = Date.parse("2026-12-10T00:00:00Z");
    let nonce = "";
    let tokenRequest = "";

    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/.well-known/openid-configuration")) {
        return new Response(
          JSON.stringify({
            issuer: "https://id.example",
            authorization_endpoint: "https://id.example/authorize",
            token_endpoint: "https://id.example/token",
            jwks_uri: "https://id.example/keys",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/token")) {
        tokenRequest = String(init?.body ?? "");
        return new Response(
          JSON.stringify({
            id_token: signToken({
              iss: "https://id.example",
              aud: "client-1",
              sub: "sub-1",
              exp: now / 1000 + 300,
              iat: now / 1000,
              nonce,
              email: "robin@example.com",
              email_verified: true,
            }),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/keys")) {
        return new Response(JSON.stringify(jwks), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`unexpected request ${url}`);
    }) as typeof fetch;

    const oidc = createOidc({
      issuer: "https://id.example",
      clientId: "client-1",
      clientSecret: "secret",
      publicUrl: "https://aviary.example",
      fetchImpl,
      now: () => now,
    });

    const login = await oidc.begin({ returnTo: "/agents?x=1" });
    const authorize = new URL(login.url);
    expect(authorize.searchParams.get("response_type")).toBe("code");
    expect(authorize.searchParams.get("client_id")).toBe("client-1");
    expect(authorize.searchParams.get("redirect_uri")).toBe("https://aviary.example/api/auth/callback");
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorize.searchParams.get("state")).toBe(login.state);
    nonce = authorize.searchParams.get("nonce") ?? "";
    expect(nonce).not.toBe("");

    const result = await oidc.complete({ code: "code-1", state: login.state });
    expect(result.claims.sub).toBe("sub-1");
    expect(result.returnTo).toBe("/agents?x=1");
    const tokenBody = new URLSearchParams(tokenRequest);
    expect(tokenBody.get("grant_type")).toBe("authorization_code");
    expect(tokenBody.get("code")).toBe("code-1");
    expect(tokenBody.get("redirect_uri")).toBe("https://aviary.example/api/auth/callback");
    expect(tokenBody.get("code_verifier")).toBeTruthy();
  });

  it("fills missing profile claims from the userinfo endpoint", async () => {
    const { jwks, signToken } = keys();
    const now = Date.parse("2026-12-10T00:00:00Z");
    let nonce = "";
    let userinfoCalled = false;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/.well-known/openid-configuration")) {
        return new Response(
          JSON.stringify({
            issuer: "https://id.example",
            authorization_endpoint: "https://id.example/authorize",
            token_endpoint: "https://id.example/token",
            jwks_uri: "https://id.example/keys",
            userinfo_endpoint: "https://id.example/userinfo",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/token")) {
        return new Response(
          JSON.stringify({
            id_token: signToken({
              iss: "https://id.example",
              aud: "client-1",
              sub: "sub-1",
              exp: now / 1000 + 300,
              iat: now / 1000,
              nonce,
            }),
            access_token: "access-1",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/keys")) {
        return new Response(JSON.stringify(jwks), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/userinfo")) {
        userinfoCalled = true;
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer access-1");
        return new Response(
          JSON.stringify({ sub: "sub-1", email: "robin@example.com", email_verified: true, name: "Robin" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`unexpected request ${url}`);
    }) as typeof fetch;

    const oidc = createOidc({
      issuer: "https://id.example",
      clientId: "client-1",
      clientSecret: "secret",
      publicUrl: "https://aviary.example",
      fetchImpl,
      now: () => now,
    });
    const login = await oidc.begin({ returnTo: "/" });
    nonce = new URL(login.url).searchParams.get("nonce") ?? "";
    const result = await oidc.complete({ code: "code-1", state: login.state });
    expect(userinfoCalled).toBe(true);
    expect(result.claims.email).toBe("robin@example.com");
    expect(result.claims.email_verified).toBe(true);
  });
});

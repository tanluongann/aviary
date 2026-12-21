// The OIDC client: authorization code + PKCE, token exchange, and ID-token verification.
//
// Aviary is a confidential client: the secret never leaves the server and the browser only receives a
// session cookie. The provider owns passwords, passkeys and OTP; this module owns none of them.
// No dependency: discovery, JWKS and RS256 verification are small enough with node:crypto.

import { createHash, createPublicKey, randomBytes, verify as verifySignature } from "node:crypto";

const base64url = (value) => Buffer.from(value).toString("base64url");

const decodePart = (part) => {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    throw new Error("the identity provider returned a malformed token");
  }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The IdP sits behind a multi-IP edge that occasionally blackholes one address; a cold JWKS fetch was
 * failing about one time in eight. A short per-attempt timeout plus a few retries turns that into a
 * normal login. The last error is thrown when every attempt fails.
 */
async function request(fetchImpl, url, init = {}, { attempts = 4, timeoutMs = 6000 } = {}) {
  let last;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      last = error;
      const code = error?.cause?.code;
      const transient =
        error?.name === "TimeoutError" ||
        error?.name === "AbortError" ||
        error?.message === "fetch failed" ||
        ["UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT"].includes(
          code,
        );
      if (!transient || attempt === attempts) throw error;
      console.warn(`aviary: identity provider request retried (${code ?? error.message})`);
      await sleep(250 * attempt);
    }
  }
  throw last;
}

/** Only a path on this origin is a return target; an absolute URL is an open redirect. */
export function safeReturnTo(value) {
  if (typeof value !== "string" || !value) return "/";
  if (!value.startsWith("/") || value.startsWith("//")) return "/";
  if (value.includes("\\") || /[\r\n]/.test(value)) return "/";
  return value;
}

export function parseCookies(header = "") {
  const out = {};
  for (const part of String(header).split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    const raw = part.slice(index + 1).trim();
    try {
      out[name] = decodeURIComponent(raw);
    } catch {
      out[name] = raw;
    }
  }
  return out;
}

export function serializeCookie(
  name,
  value,
  { maxAge, secure = false, httpOnly = true, sameSite = "Lax", path = "/" } = {},
) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`, `SameSite=${sameSite}`];
  if (httpOnly) parts.push("HttpOnly");
  if (secure) parts.push("Secure");
  if (maxAge !== undefined) parts.push(`Max-Age=${Math.max(0, Math.floor(maxAge))}`);
  return parts.join("; ");
}

/**
 * Verify an ID token against the provider's JWKS. Returns the claims or throws; the caller never sees a
 * token it has not checked. `skewSeconds` tolerates a small clock difference between hosts.
 */
export function verifyIdToken({
  idToken,
  jwks,
  issuer,
  clientId,
  nonce,
  now = Date.now(),
  skewSeconds = 60,
}) {
  if (typeof idToken !== "string") throw new Error("no ID token");
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new Error("the ID token is not a JWT");
  const [encodedHeader, encodedClaims, encodedSignature] = parts;
  const header = decodePart(encodedHeader);
  const claims = decodePart(encodedClaims);

  if (header.alg !== "RS256") throw new Error("the ID token is not signed with RS256");

  const keys = Array.isArray(jwks?.keys) ? jwks.keys : [];
  const candidates = keys.filter((key) => !key.use || key.use === "sig");
  let jwk = header.kid ? candidates.find((key) => key.kid === header.kid) : undefined;
  if (!jwk && !header.kid) jwk = candidates.find((key) => key.kty === "RSA");
  if (!jwk) {
    const error = new Error("the ID token names a key this provider does not publish");
    error.code = "NO_KEY";
    throw error;
  }
  if (jwk.kty !== "RSA") throw new Error("the ID token key is not RSA");

  let publicKey;
  try {
    publicKey = createPublicKey({ key: jwk, format: "jwk" });
  } catch {
    throw new Error("the identity provider published an unusable signing key");
  }
  const signed = Buffer.from(`${encodedHeader}.${encodedClaims}`);
  const signature = Buffer.from(encodedSignature, "base64url");
  if (!verifySignature("RSA-SHA256", signed, publicKey, signature)) {
    throw new Error("the ID token signature is not valid");
  }

  const nowMs = Number(now);
  const skewMs = Number(skewSeconds) * 1000;
  if (String(claims.iss ?? "").replace(/\/$/, "") !== String(issuer).replace(/\/$/, "")) {
    throw new Error("the ID token was issued by another provider");
  }
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(clientId)) throw new Error("the ID token is for another client");
  if (!Number.isFinite(Number(claims.exp)) || Number(claims.exp) * 1000 <= nowMs - skewMs) {
    throw new Error("the ID token has expired");
  }
  if (Number.isFinite(Number(claims.iat)) && Number(claims.iat) * 1000 > nowMs + skewMs) {
    throw new Error("the ID token was issued in the future");
  }
  if (nonce !== undefined && claims.nonce !== nonce) throw new Error("the ID token nonce does not match");
  if (typeof claims.sub !== "string" || !claims.sub) throw new Error("the ID token has no subject");
  return claims;
}

/**
 * One configured provider. Pending sign-ins live in memory for ten minutes; a bridge restart simply
 * asks the human to start again. The state cookie in the route binds the callback to this browser.
 */
export function createOidc({
  issuer,
  clientId,
  clientSecret,
  publicUrl,
  fetchImpl = fetch,
  now = () => Date.now(),
  stateTtlMs = 10 * 60 * 1000,
  jwksTtlMs = 5 * 60 * 1000,
} = {}) {
  const issuerBase = String(issuer ?? "").replace(/\/$/, "");
  const baseUrl = String(publicUrl ?? "").replace(/\/$/, "");
  if (!issuerBase) throw new Error("AVIARY_OIDC_ISSUER is required");
  if (!clientId) throw new Error("AVIARY_OIDC_CLIENT_ID is required");
  if (!clientSecret) throw new Error("the OIDC client secret is required");
  if (!baseUrl) throw new Error("AVIARY_PUBLIC_URL is required");

  const redirectUri = `${baseUrl}/api/auth/callback`;
  const pending = new Map();
  let discoveryCache;
  let jwksCache;
  let jwksFetchedAt = 0;

  const discover = async () => {
    if (discoveryCache) return discoveryCache;
    const response = await request(
      fetchImpl,
      `${issuerBase}/.well-known/openid-configuration`,
      { headers: { accept: "application/json" } },
      { attempts: 4, timeoutMs: 6000 },
    );
    if (!response.ok) {
      throw new Error(`the identity provider did not answer its discovery document (${response.status})`);
    }
    const document = await response.json();
    if (String(document.issuer ?? "").replace(/\/$/, "") !== issuerBase) {
      throw new Error("the identity provider's issuer does not match AVIARY_OIDC_ISSUER");
    }
    for (const field of ["authorization_endpoint", "token_endpoint", "jwks_uri"]) {
      if (typeof document[field] !== "string" || !document[field]) {
        throw new Error(`the discovery document has no ${field}`);
      }
    }
    discoveryCache = document;
    return document;
  };

  const fetchJwks = async (force = false) => {
    if (!force && jwksCache && now() - jwksFetchedAt < jwksTtlMs) return jwksCache;
    const document = await discover();
    const response = await request(
      fetchImpl,
      document.jwks_uri,
      { headers: { accept: "application/json" } },
      { attempts: 4, timeoutMs: 5000 },
    );
    if (!response.ok) throw new Error(`the identity provider did not publish its keys (${response.status})`);
    jwksCache = await response.json();
    jwksFetchedAt = now();
    return jwksCache;
  };

  const prunePending = () => {
    const at = now();
    for (const [state, entry] of pending) {
      if (entry.expiresAt <= at) pending.delete(state);
    }
  };

  const begin = async ({ returnTo } = {}) => {
    const document = await discover();
    prunePending();
    const state = randomBytes(24).toString("base64url");
    const nonce = randomBytes(24).toString("base64url");
    const verifier = randomBytes(48).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    pending.set(state, {
      verifier,
      nonce,
      returnTo: safeReturnTo(returnTo),
      expiresAt: now() + stateTtlMs,
    });
    const url = new URL(document.authorization_endpoint);
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", "openid profile email");
    url.searchParams.set("state", state);
    url.searchParams.set("nonce", nonce);
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    return { url: url.toString(), state };
  };

  const complete = async ({ code, state }) => {
    const entry = pending.get(state);
    if (!entry || entry.expiresAt <= now()) {
      pending.delete(state);
      throw new Error("the sign-in request expired; start again");
    }
    pending.delete(state);
    if (!code) throw new Error("the identity provider returned no code");

    const document = await discover();
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
    const response = await request(
      fetchImpl,
      document.token_endpoint,
      {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: `Basic ${basic}`,
          accept: "application/json",
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          code_verifier: entry.verifier,
        }),
      },
      { attempts: 2, timeoutMs: 10000 },
    );
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`the identity provider refused the code (${response.status})${text ? ` — ${text.slice(0, 200)}` : ""}`);
    }
    let tokens;
    try {
      tokens = JSON.parse(text);
    } catch {
      throw new Error("the token response was not JSON");
    }
    if (typeof tokens.id_token !== "string" || !tokens.id_token) {
      throw new Error("the identity provider returned no ID token");
    }

    const verify = (keys) =>
      verifyIdToken({
        idToken: tokens.id_token,
        jwks: keys,
        issuer: issuerBase,
        clientId,
        nonce: entry.nonce,
        now: now(),
      });
    let claims;
    try {
      claims = verify(await fetchJwks());
    } catch (error) {
      // a provider that rotated its signing key is not a failed login; refresh once
      if (error.code !== "NO_KEY") throw error;
      claims = verify(await fetchJwks(true));
    }

    // ZITADEL's ID token can omit profile claims even with `email` in scope; its userinfo endpoint
    // has them. Only call it when something the app needs is missing, and only trust a response for
    // the same subject. A userinfo outage must not turn a valid login into a failure.
    const wanted = ["email", "email_verified", "name", "preferred_username", "picture"];
    if (
      typeof document.userinfo_endpoint === "string" &&
      typeof tokens.access_token === "string" &&
      tokens.access_token &&
      wanted.some((key) => claims[key] === undefined)
    ) {
      try {
        const infoResponse = await request(
          fetchImpl,
          document.userinfo_endpoint,
          {
            headers: { authorization: `Bearer ${tokens.access_token}`, accept: "application/json" },
          },
          { attempts: 3, timeoutMs: 5000 },
        );
        if (infoResponse.ok) {
          const info = await infoResponse.json();
          if (typeof info.sub === "string" && info.sub === claims.sub) {
            for (const key of wanted) {
              if (claims[key] === undefined && info[key] !== undefined) claims[key] = info[key];
            }
          }
        }
      } catch {
        /* the verified ID token stands */
      }
    }

    return { claims, returnTo: entry.returnTo };
  };

  const logoutUrl = async () => {
    const document = await discover();
    if (!document.end_session_endpoint) return undefined;
    const url = new URL(document.end_session_endpoint);
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("post_logout_redirect_uri", baseUrl);
    return url.toString();
  };

  // Warm the key cache; the first callback should not pay a cold, occasionally flaky fetch.
  void fetchJwks().catch(() => undefined);

  return { begin, complete, discover, fetchJwks, logoutUrl, redirectUri, issuer: issuerBase, baseUrl };
}

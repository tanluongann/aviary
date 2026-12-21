// ZITADEL's user-management API, used only to mint one-time passkey registration links.
//
// Aviary is not the WebAuthn relying party: this asks the IdP for a link and the browser finishes the
// ceremony on the IdP's page, where 1Password (or the platform) stores the passkey. The bridge keeps
// only a narrow service-account token for this call.

import { readFileSync } from "node:fs";

/**
 * A client over the ZITADEL Management API. `token` is a service-user PAT; `fetchImpl` is injectable
 * for tests. The token is never logged.
 */
export function createZitadel({ baseUrl, token, fetchImpl = fetch } = {}) {
  const base = String(baseUrl ?? "").replace(/\/$/, "");
  if (!base) throw new Error("AVIARY_ZITADEL_URL is required");
  if (!token) throw new Error("a ZITADEL service token is required");

  const headers = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    accept: "application/json",
  };

  const call = async (method, path, body) => {
    const response = await fetchImpl(base + path, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10_000),
    });
    const text = await response.text();
    let json;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = {};
    }
    if (!response.ok) {
      throw Object.assign(new Error(json.message || `${response.status} ${response.statusText}`), {
        status: response.status,
      });
    }
    return json;
  };

  /** Find the IdP user whose email (or login name) matches; the Aviary principal stores only the email. */
  const findUserByEmail = async (email) => {
    const wanted = String(email ?? "").trim().toLowerCase();
    if (!wanted) return undefined;
    const body = await call("POST", "/management/v1/users/_search", {});
    const users = Array.isArray(body.result) ? body.result : [];
    return users.find((user) => {
      const humanEmail = String(user.human?.email?.email ?? "").toLowerCase();
      return humanEmail === wanted || String(user.userName ?? "").toLowerCase() === wanted;
    });
  };

  /**
   * Create the one-time link the login UI consumes. The response is `{link, expiration}`; the caller
   * returns the link to the browser and never stores it.
   */
  const createPasskeyLink = async (email) => {
    const user = await findUserByEmail(email);
    if (!user) throw Object.assign(new Error("no identity-provider user has that email"), { status: 404 });
    const body = await call(
      "POST",
      `/management/v1/users/${encodeURIComponent(user.id)}/passwordless/_link`,
      {},
    );
    if (typeof body.link !== "string" || !body.link) {
      throw new Error("the identity provider returned no passkey link");
    }
    return { link: body.link, expiresIn: body.expiration ?? "3600s", userId: user.id };
  };

  return { findUserByEmail, createPasskeyLink, baseUrl: base };
}

/** The configured client, or undefined when passkey links are not set up on this bridge. */
export function zitadelFromEnv(env = process.env) {
  const baseUrl = env.AVIARY_ZITADEL_URL;
  let token = env.AVIARY_ZITADEL_TOKEN;
  if (!token && env.AVIARY_ZITADEL_TOKEN_FILE) {
    try {
      token = readFileSync(env.AVIARY_ZITADEL_TOKEN_FILE, "utf8").trim();
    } catch (error) {
      console.warn(`aviary: cannot read the passkey-link token — ${error.message}`);
      return undefined;
    }
  }
  if (!baseUrl || !token) return undefined;
  try {
    return createZitadel({ baseUrl, token });
  } catch (error) {
    console.warn(`aviary: passkey links are disabled — ${error.message}`);
    return undefined;
  }
}

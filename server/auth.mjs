// Aviary's own identity provider: Better Auth over SQLite, with passkeys, emailed six-digit sign-in
// codes and (when configured) GitHub/Google. The admin console mints one-time magic links for invited
// people; the browser then registers a passkey on Aviary's own origin, where 1Password can save it.
// The email code is the door that works inside the desktop shell, where the OS passkey sheet is not
// available to an unsigned build. No external IdP.

import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { magicLink } from "better-auth/plugins/magic-link";
import { emailOTP } from "better-auth/plugins/email-otp";
import { passkey } from "@better-auth/passkey";
import {
  DEFAULT_SIGNIN_CODE_TTL_MINUTES,
  DEFAULT_SIGNIN_TTL_MINUTES,
  MAX_SIGNIN_CODE_TTL_MINUTES,
  minutesSetting,
  signInCodeTtlMinutes as envSignInCodeTtlMinutes,
  signInTtlMinutes,
} from "./mail.mjs";

const links = new Map();

function readSecret(env = process.env) {
  if (env.BETTER_AUTH_SECRET) return env.BETTER_AUTH_SECRET.trim();
  const file = env.BETTER_AUTH_SECRET_FILE;
  if (!file) return "";
  return readFileSync(file, "utf8").trim();
}

/**
 * Build the auth runtime. `migrate()` is idempotent and must settle before the first auth request.
 * The magic-link callback stores the URL in-process so the admin API/CLI can retrieve it (and send
 * it with SES, or hand it over); only someone with host/admin access sees it.
 */
export function createAuth({
  baseUrl,
  dbPath = process.env.AVIARY_AUTH_DB ?? join(process.cwd(), "data", "auth.db"),
  secret = readSecret(),
  magicLinkTtlMinutes = signInTtlMinutes(),
  signInCodeTtlMinutes = envSignInCodeTtlMinutes(),
  sendSignInCode,
  github = {
    clientId: process.env.AVIARY_GITHUB_CLIENT_ID ?? process.env.GITHUB_CLIENT_ID,
    clientSecret: process.env.AVIARY_GITHUB_CLIENT_SECRET ?? process.env.GITHUB_CLIENT_SECRET,
  },
  google = {
    clientId: process.env.AVIARY_GOOGLE_CLIENT_ID ?? process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.AVIARY_GOOGLE_CLIENT_SECRET ?? process.env.GOOGLE_CLIENT_SECRET,
  },
  now = () => Date.now(),
} = {}) {
  if (!baseUrl) throw new Error("AVIARY_PUBLIC_URL is required for the local identity provider");
  if (!secret) {
    throw new Error("BETTER_AUTH_SECRET or BETTER_AUTH_SECRET_FILE is required for the local identity provider");
  }
  mkdirSync(dirname(dbPath), { recursive: true });
  const existed = existsSync(dbPath);
  const db = new Database(dbPath);
  if (!existed) chmodSync(dbPath, 0o600);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  // A link must survive the mail round-trip; 30 minutes by default, configurable through the env.
  const ttlMinutes = minutesSetting(magicLinkTtlMinutes, DEFAULT_SIGNIN_TTL_MINUTES, 5, 24 * 60);
  // A typed code is shorter-lived: ten minutes by default.
  const codeTtlMinutes = minutesSetting(
    signInCodeTtlMinutes,
    DEFAULT_SIGNIN_CODE_TTL_MINUTES,
    5,
    MAX_SIGNIN_CODE_TTL_MINUTES,
  );
  const socialProviders = {};
  if (github.clientId && github.clientSecret) {
    socialProviders.github = { clientId: github.clientId, clientSecret: github.clientSecret };
  }
  if (google.clientId && google.clientSecret) {
    socialProviders.google = { clientId: google.clientId, clientSecret: google.clientSecret };
  }

  const config = {
    database: db,
    baseURL: baseUrl,
    secret,
    trustedOrigins: [baseUrl],
    emailAndPassword: { enabled: false },
    // Behind CloudFront/ALB (or Caddy with proxy headers) the real viewer address is in
    // X-Forwarded-For; without this Better Auth rate-limits every request in one shared bucket.
    ...(process.env.AVIARY_TRUST_PROXY === "1"
      ? { advanced: { ipAddress: { ipAddressHeaders: ["x-forwarded-for"] } } }
      : {}),
    ...(Object.keys(socialProviders).length ? { socialProviders } : {}),
    plugins: [
      passkey({
        rpID: new URL(baseUrl).hostname,
        rpName: "Aviary",
        origin: baseUrl,
        // Sign-in has no username field, so every new passkey must be discoverable. The plugin default
        // is "preferred", which lets an authenticator create a credential the sign-in sheet cannot find.
        authenticatorSelection: {
          residentKey: "required",
          requireResidentKey: true,
          userVerification: "preferred",
        },
      }),
      magicLink({
        expiresIn: ttlMinutes * 60,
        disableSignUp: false,
        sendMagicLink: async ({ email, url }) => {
          links.set(String(email).toLowerCase(), { url, at: now() });
        },
      }),
      emailOTP({
        otpLength: 6,
        expiresIn: codeTtlMinutes * 60,
        allowedAttempts: 5,
        storeOTP: "hashed",
        // An admin-created person has no Better Auth user row until first sign-in, so the sign-in code
        // flow has to be allowed to create it. The send hook only mails active Aviary people, so a
        // stranger never receives a code and cannot complete a sign-up.
        disableSignUp: false,
        resendStrategy: "rotate",
        rateLimit: { window: 60, max: 3 },
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (type !== "sign-in") return;
          if (!sendSignInCode) throw new Error("sign-in codes are not configured on this bridge");
          await sendSignInCode({ email, otp, minutes: codeTtlMinutes });
        },
      }),
    ],
  };

  const auth = betterAuth(config);
  let migrated;
  const migrate = async () => {
    if (!migrated) {
      migrated = (async () => {
        const { runMigrations } = await getMigrations(config);
        await runMigrations();
      })();
    }
    return migrated;
  };

  const takeMagicLink = (email) => {
    const key = String(email ?? "").toLowerCase();
    const value = links.get(key);
    links.delete(key);
    if (!value || now() - value.at > (ttlMinutes + 5) * 60 * 1000) return undefined;
    return value.url;
  };

  return {
    auth,
    db,
    social: { github: Boolean(socialProviders.github), google: Boolean(socialProviders.google) },
    baseUrl,
    magicLinkTtlMinutes: ttlMinutes,
    signInCodeTtlMinutes: codeTtlMinutes,
    migrate,
    takeMagicLink,
  };
}

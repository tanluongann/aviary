#!/usr/bin/env node
// Mint a one-time sign-in link for an invited person without sending email (a break-glass path). Run it
// on the Aviary host with the service's env (AVIARY_PUBLIC_URL, BETTER_AUTH_SECRET_FILE, AVIARY_AUTH_DB);
// the link is printed to stdout, valid for AVIARY_SIGNIN_TTL_MINUTES (30 by default), and becomes a
// session when opened.
//
//   node server/auth-cli.mjs avery@example.com
import { createAuth } from "./auth.mjs";

const email = String(process.argv[2] ?? "").trim().toLowerCase();
if (!email || email === "--help" || email === "-h") {
  console.error("usage: node server/auth-cli.mjs <email>");
  process.exit(email ? 0 : 1);
}

const baseUrl = String(process.env.AVIARY_PUBLIC_URL ?? "http://127.0.0.1:4173").replace(/\/$/, "");
const auth = createAuth({ baseUrl });
try {
  await auth.migrate();
  await auth.auth.api.signInMagicLink({
    body: { email, callbackURL: `${baseUrl}/` },
    headers: new Headers({ origin: baseUrl }),
  });
  const link = auth.takeMagicLink(email);
  if (!link) {
    console.error("no sign-in link was generated");
    process.exitCode = 1;
  } else {
    console.log(link);
  }
} finally {
  auth.db.close();
}

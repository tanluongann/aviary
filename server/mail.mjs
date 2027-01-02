// Sign-in email: the bridge mints a one-time link and sends it with SES from a verified identity.
// Nothing here stores a message or a credential; configuration is environment-driven so the sender,
// region and link lifetime can change without a code change.
//
//   AVIARY_EMAIL_BACKEND=ses            enable email delivery (unset: links are only returned to the admin)
//   AVIARY_EMAIL_FROM=Aviary <no-reply@…>  a verified SES identity (a verified domain covers subdomains)
//   AVIARY_EMAIL_REGION=ap-northeast-1  the SES region (defaults to AWS_REGION, then ap-southeast-1)
//   AVIARY_EMAIL_ENDPOINT=...           optional SES endpoint override (local emulators and tests)
//   AVIARY_SIGNIN_TTL_MINUTES=30        how long a sign-in link stays valid
//   AVIARY_SIGNIN_CODE_TTL_MINUTES=10   how long an emailed six-digit sign-in code stays valid

import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";

export const DEFAULT_SIGNIN_TTL_MINUTES = 30;
export const MIN_SIGNIN_TTL_MINUTES = 5;
export const MAX_SIGNIN_TTL_MINUTES = 24 * 60;
export const DEFAULT_SIGNIN_CODE_TTL_MINUTES = 10;
export const MAX_SIGNIN_CODE_TTL_MINUTES = 60;

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

/** Parse a positive minute setting; anything unusable falls back to the default. */
export function minutesSetting(raw, fallback = DEFAULT_SIGNIN_TTL_MINUTES, min = MIN_SIGNIN_TTL_MINUTES, max = MAX_SIGNIN_TTL_MINUTES) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.round(value), min), max);
}

export function signInTtlMinutes(env = process.env) {
  return minutesSetting(env.AVIARY_SIGNIN_TTL_MINUTES, DEFAULT_SIGNIN_TTL_MINUTES);
}

export function signInCodeTtlMinutes(env = process.env) {
  return minutesSetting(
    env.AVIARY_SIGNIN_CODE_TTL_MINUTES,
    DEFAULT_SIGNIN_CODE_TTL_MINUTES,
    MIN_SIGNIN_TTL_MINUTES,
    MAX_SIGNIN_CODE_TTL_MINUTES,
  );
}

export function formatExpiry(minutes) {
  return `${minutes}m`;
}

/** The plain-text and HTML bodies for one sign-in link. Kept small; the link does the work. */
export function signInEmail({ link, minutes = DEFAULT_SIGNIN_TTL_MINUTES }) {
  const href = String(link);
  const expiry = minutes === 1 ? "1 minute" : `${minutes} minutes`;
  const subject = "Sign in to Aviary";
  // The public downloads page lives on the same origin as the deployment's sign-in link.
  let downloadsUrl = null;
  try {
    downloadsUrl = `${new URL(href).origin}/downloads.html`;
  } catch {
    downloadsUrl = null;
  }
  const text = [
    "Use this one-time link to sign in to Aviary:",
    "",
    href,
    "",
    `The link works once and expires in ${expiry}.`,
    ...(downloadsUrl ? ["", "Need the app? Download Aviary for your device:", downloadsUrl] : []),
    "If you were not expecting this email, you can ignore it.",
  ].join("\n");
  const html = `<!doctype html>
<html lang="en"><body style="margin:0;padding:24px;background:#161616;color:#e8e8e8;font-family:Inter,system-ui,-apple-system,'Segoe UI',sans-serif;">
  <table role="presentation" style="max-width:32rem;margin:0 auto;border-collapse:collapse;">
    <tr><td style="padding:0 0 16px;font-size:1.1rem;font-weight:600;">Aviary</td></tr>
    <tr><td style="padding:0 0 16px;font-size:.95rem;line-height:1.55;color:#b1b1b1;">
      Use this one-time link to sign in to Aviary:
    </td></tr>
    <tr><td style="padding:0 0 16px;">
      <a href="${escapeHtml(href)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#e8e8e8;color:#161616;text-decoration:none;font-weight:600;">Sign in</a>
    </td></tr>
    <tr><td style="padding:0 0 8px;font-size:.85rem;line-height:1.55;color:#8f8f8f;">
      Or paste this link into your browser:<br>
      <span style="word-break:break-all;color:#c9c9c9;">${escapeHtml(href)}</span>
    </td></tr>
    ${
      downloadsUrl
        ? `<tr><td style="padding:0 0 8px;font-size:.85rem;line-height:1.55;color:#8f8f8f;">
      Need the app? <a href="${escapeHtml(downloadsUrl)}" style="color:#c9c9c9;text-decoration:underline;">Download Aviary for your device</a>.
    </td></tr>`
        : ""
    }
    <tr><td style="font-size:.8rem;line-height:1.5;color:#8f8f8f;">
      The link works once and expires in ${escapeHtml(expiry)}. If you were not expecting this email, you can ignore it.
    </td></tr>
  </table>
</body></html>`;
  return { subject, text, html };
}

/** The plain-text and HTML bodies for a one-time six-digit sign-in code (entered in the app). */
export function signInCodeEmail({ code, minutes = DEFAULT_SIGNIN_CODE_TTL_MINUTES }) {
  const value = String(code);
  const expiry = minutes === 1 ? "1 minute" : `${minutes} minutes`;
  const subject = "Your Aviary sign-in code";
  const text = [
    `Your Aviary sign-in code is ${value}`,
    "",
    `Enter it in Aviary to sign in. The code works once and expires in ${expiry}.`,
    "If you were not expecting this email, you can ignore it.",
  ].join("\n");
  const html = `<!doctype html>
<html lang="en"><body style="margin:0;padding:24px;background:#161616;color:#e8e8e8;font-family:Inter,system-ui,-apple-system,'Segoe UI',sans-serif;">
  <table role="presentation" style="max-width:32rem;margin:0 auto;border-collapse:collapse;">
    <tr><td style="padding:0 0 16px;font-size:1.1rem;font-weight:600;">Aviary</td></tr>
    <tr><td style="padding:0 0 16px;font-size:.95rem;line-height:1.55;color:#b1b1b1;">
      Enter this code in Aviary to sign in:
    </td></tr>
    <tr><td style="padding:0 0 16px;">
      <span style="display:inline-block;padding:10px 18px;border-radius:8px;background:#e8e8e8;color:#161616;font-family:'SF Mono',ui-monospace,Menlo,monospace;font-size:1.6rem;font-weight:600;letter-spacing:.25em;">${escapeHtml(value)}</span>
    </td></tr>
    <tr><td style="font-size:.8rem;line-height:1.5;color:#8f8f8f;">
      The code works once and expires in ${escapeHtml(expiry)}. If you were not expecting this email, you can ignore it.
    </td></tr>
  </table>
</body></html>`;
  return { subject, text, html };
}

/**
 * The deployment's mailer. Disabled unless `AVIARY_EMAIL_BACKEND=ses` and `AVIARY_EMAIL_FROM` are set;
 * a disabled mailer reports why instead of pretending an email left the building.
 */
export function createMailer({
  env = process.env,
  client,
  backend = String(env.AVIARY_EMAIL_BACKEND ?? "").trim().toLowerCase(),
  from = String(env.AVIARY_EMAIL_FROM ?? "").trim(),
  region = String(env.AVIARY_EMAIL_REGION ?? env.AWS_REGION ?? "ap-southeast-1").trim(),
  endpoint = String(env.AVIARY_EMAIL_ENDPOINT ?? "").trim(),
} = {}) {
  let reason = "";
  if (backend !== "ses") {
    reason = backend ? `email backend "${backend}" is not supported` : "AVIARY_EMAIL_BACKEND is not set";
  } else if (!from) {
    reason = "AVIARY_EMAIL_FROM is not set";
  }
  if (reason) {
    return {
      enabled: false,
      from,
      region,
      reason,
      async sendSignIn() {
        throw new Error(`email is not configured (${reason})`);
      },
      async sendSignInCode() {
        throw new Error(`email is not configured (${reason})`);
      },
    };
  }

  const ses = client ?? new SESv2Client({ region, ...(endpoint ? { endpoint } : {}) });
  const send = async (to, message) => {
    try {
      const result = await ses.send(
        new SendEmailCommand({
          FromEmailAddress: from,
          Destination: { ToAddresses: [to] },
          Content: {
            Simple: {
              Subject: { Data: message.subject, Charset: "UTF-8" },
              Body: {
                Text: { Data: message.text, Charset: "UTF-8" },
                Html: { Data: message.html, Charset: "UTF-8" },
              },
            },
          },
        }),
      );
      return { messageId: result?.MessageId, to, subject: message.subject };
    } catch (error) {
      const detail = error?.message ?? String(error);
      throw new Error(`SES could not send the sign-in email: ${detail}`);
    }
  };
  return {
    enabled: true,
    from,
    region,
    async sendSignIn({ to, link, minutes = DEFAULT_SIGNIN_TTL_MINUTES }) {
      return send(to, signInEmail({ link, minutes }));
    },
    async sendSignInCode({ to, code, minutes = DEFAULT_SIGNIN_CODE_TTL_MINUTES }) {
      return send(to, signInCodeEmail({ code, minutes }));
    },
  };
}

// A failed turn stays in the harness's session detail until a newer turn clears it, so the alert
// would otherwise stay up forever. Acknowledging is per person: the signatures of the failed turns
// they dismissed, kept per session scope in this browser (`aviary.user.<id>.acks`) and merged by the
// bridge so another window or device agrees. A new failure has a new signature and alerts again;
// acknowledging never rewrites the harness's transcript or the error itself.

import type { ErrorAcks, SessionError } from "../types";
import { readKey, writeKey } from "./localStore";

const ACKS = "acks";
const MAX_SESSIONS = 500;
const MAX_PER_SESSION = 12;
const MAX_SIGNATURE = 800;
const MAX_MESSAGE = 500;
const scopedKey = (userId: string) => `aviary.user.${userId}.${ACKS}`;

/**
 * The identity of one failed turn. `at` is the failure's own stamp; a harness that omits it uses the
 * session row's time, so a second identical failure at a different time is not mistaken for the first.
 */
export function errorSignature(error: SessionError | undefined, fallbackAt?: string): string | undefined {
  if (!error) return undefined;
  const message = String(error.message ?? "").slice(0, MAX_MESSAGE);
  return JSON.stringify([error.at ?? fallbackAt ?? "", error.code ?? "", error.turn ?? "", message]);
}

export function isErrorAcknowledged(
  acks: ErrorAcks,
  scope: string,
  error: SessionError | undefined,
  fallbackAt?: string,
): boolean {
  const signature = errorSignature(error, fallbackAt);
  return Boolean(signature && acks[scope]?.includes(signature));
}

/** Add one error's signature to a person's acknowledgements; the same signature is a no-op. */
export function acknowledgeError(
  acks: ErrorAcks,
  scope: string,
  error: SessionError,
  fallbackAt?: string,
): ErrorAcks {
  const signature = errorSignature(error, fallbackAt);
  if (!signature) return acks;
  const existing = acks[scope] ?? [];
  if (existing.includes(signature)) return acks;
  const next: ErrorAcks = { ...acks, [scope]: [...existing, signature].slice(-MAX_PER_SESSION) };
  const scopes = Object.keys(next);
  for (const key of scopes.slice(0, Math.max(0, scopes.length - MAX_SESSIONS))) delete next[key];
  return next;
}

/** Keep only well-formed signatures; a cached or received value is untrusted input. */
export function cleanAcks(input: unknown): ErrorAcks {
  const out: ErrorAcks = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return out;
  let sessions = 0;
  for (const [scope, value] of Object.entries(input as Record<string, unknown>)) {
    if (!scope || scope.length > 300 || !Array.isArray(value)) continue;
    if (sessions >= MAX_SESSIONS) break;
    const signatures: string[] = [];
    for (const entry of value) {
      if (typeof entry !== "string" || !entry || entry.length > MAX_SIGNATURE || signatures.includes(entry)) continue;
      signatures.push(entry);
      if (signatures.length >= MAX_PER_SESSION) break;
    }
    if (signatures.length) {
      out[scope] = signatures;
      sessions += 1;
    }
  }
  return out;
}

/** The union of two windows' acknowledgements: dismissing an alert is monotonic, like a read mark. */
export function mergeAcks(local: ErrorAcks, incoming: ErrorAcks): ErrorAcks {
  const out: ErrorAcks = { ...local };
  for (const [scope, signatures] of Object.entries(incoming)) {
    const merged = [...(out[scope] ?? [])];
    for (const signature of signatures) if (!merged.includes(signature)) merged.push(signature);
    out[scope] = merged.slice(-MAX_PER_SESSION);
  }
  return out;
}

export function sameAcks(a: ErrorAcks, b: ErrorAcks): boolean {
  const keys = Object.keys(a).filter((key) => (a[key]?.length ?? 0) > 0);
  const other = Object.keys(b).filter((key) => (b[key]?.length ?? 0) > 0);
  if (keys.length !== other.length) return false;
  return keys.every((key) => {
    const left = a[key] ?? [];
    const right = b[key];
    return Boolean(right) && left.length === right.length && left.every((signature) => right.includes(signature));
  });
}

/** This user's cached acknowledgements; signed out, or in a browser that refuses storage, there are none. */
export function readAcks(userId?: string): ErrorAcks {
  try {
    if (typeof window === "undefined" || !userId) return {};
    const raw = readKey(scopedKey(userId));
    return raw ? cleanAcks(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

export function writeAcks(acks: ErrorAcks, userId?: string): void {
  try {
    if (typeof window === "undefined" || !userId) return;
    writeKey(scopedKey(userId), JSON.stringify(cleanAcks(acks)));
  } catch {
    /* a storage that refuses to remember is not an error the UI should report */
  }
}

/** Fold the bridge's copy into this browser's cache before the app mounts; the union is the truth. */
export function hydrateAcks(userId: string, incoming: unknown): ErrorAcks {
  const merged = mergeAcks(readAcks(userId), cleanAcks(incoming));
  writeAcks(merged, userId);
  return merged;
}

// Which build the origin is running. Deploy configuration records the ref — `AVIARY_BUILD_REF` (a
// commit sha or tag) and `AVIARY_BUILT_AT` in the service environment, or a `build.json` beside the
// app — and the bridge reports it on the health surfaces so a probe can tell which commit answered
// without guessing. A missing or malformed value is omitted, never invented.

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const REF_RE = /^[A-Za-z0-9._-]{1,80}$/;
const VERSION_RE = /^[A-Za-z0-9._+-]{1,40}$/;

function text(value) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function isoTime(value) {
  const raw = text(value);
  if (!raw) return undefined;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

/**
 * @param {{ env?: Record<string, string | undefined>, file?: string }} [options]
 * @returns {{ ref?: string, builtAt?: string, version?: string }}
 */
export function buildInfo({ env = process.env, file = fileURLToPath(new URL("../build.json", import.meta.url)) } = {}) {
  let fromFile = {};
  try {
    if (file && existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) fromFile = parsed;
    }
  } catch {
    fromFile = {};
  }
  const rawRef = text(env.AVIARY_BUILD_REF) ?? text(fromFile.ref);
  const ref = rawRef && REF_RE.test(rawRef) ? rawRef : undefined;
  const builtAt = isoTime(env.AVIARY_BUILT_AT) ?? isoTime(fromFile.builtAt);
  const rawVersion = text(env.AVIARY_VERSION) ?? text(fromFile.version);
  const version = rawVersion && VERSION_RE.test(rawVersion) ? rawVersion : undefined;
  return {
    ...(ref ? { ref } : {}),
    ...(builtAt ? { builtAt } : {}),
    ...(version ? { version } : {}),
  };
}

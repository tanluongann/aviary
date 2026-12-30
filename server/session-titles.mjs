// A human's title for a session: Aviary's own display label, stored by the bridge, over whatever the
// harness derives (the first prompt, a peer's purpose, a subagent's label). A plugin does not expose a
// rename today, so the bridge keeps the override beside its other Aviary state instead of writing the
// harness. An entry with an empty title is a cleared override (a tombstone that remembers when it was
// cleared); the harness's own title is what remains.
//
// The store is a small JSON document (`data/session-titles.json`, 0600), written atomically via
// tmp + rename and keyed `{ [agentId]: { [sessionId]: { title, at } } }`. Reads tolerate a missing or
// malformed file as empty. A write that fails throws: a rename is content, not a cache.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// import.meta.url is a file URL in the bridge; under a test transform it can be a served URL, so the
// default data directory falls back to the working tree rather than failing at import.
const DATA = (() => {
  try {
    return fileURLToPath(new URL("../data/", import.meta.url));
  } catch {
    return join(process.cwd(), "data");
  }
})();
const STORE = process.env.AVIARY_SESSION_TITLES ?? join(DATA, "session-titles.json");

export const SESSION_TITLE_MAX = 120;
const MAX_ENTRIES = 5000;
const MAX_ID = 240;

/** An error with a status the route can hand back as-is. */
const fail = (status, message) => Object.assign(new Error(message), { status });

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isId = (value) => typeof value === "string" && value.length > 0 && value.length <= MAX_ID;

const isoOf = (value) => {
  if (typeof value !== "string" || value.length > 64) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
};

const readStore = () => {
  try {
    const value = JSON.parse(readFileSync(STORE, "utf8"));
    return isObject(value) ? value : {};
  } catch {
    return {};
  }
};

const persist = (all) => {
  mkdirSync(dirname(STORE), { recursive: true });
  const tmp = `${STORE}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
  renameSync(tmp, STORE);
};

/**
 * One agent's session title overrides: `{ [sessionId]: { title, at } }`. A malformed row is dropped
 * rather than guessed at; `title` may be empty (a cleared override) and `at` is the rename's clock.
 */
export function readSessionTitles(agentId) {
  if (!isId(agentId)) return {};
  const bucket = readStore()[agentId];
  if (!isObject(bucket)) return {};
  const out = {};
  for (const [sessionId, entry] of Object.entries(bucket)) {
    if (!isId(sessionId) || !isObject(entry)) continue;
    const at = isoOf(entry.at);
    if (!at) continue;
    const title = typeof entry.title === "string" ? entry.title.slice(0, SESSION_TITLE_MAX) : "";
    out[sessionId] = { title, at };
  }
  return out;
}

/** The explicit title for one session, or undefined when none is in force (never renamed / cleared). */
export function sessionTitleOf(agentId, sessionId) {
  if (!isId(sessionId)) return undefined;
  const title = readSessionTitles(agentId)[sessionId]?.title;
  return title || undefined;
}

/**
 * Set (or clear, with an empty title) the human's title for one session. Whitespace is collapsed to
 * one line; a title over the cap is refused, never silently cut. Returns the stored entry.
 */
export function setSessionTitle(agentId, sessionId, rawTitle, now = Date.now()) {
  if (!isId(agentId)) throw fail(400, "bad agent id");
  if (!isId(sessionId)) throw fail(400, "bad session id");
  if (typeof rawTitle !== "string") throw fail(400, "a title is required");
  const title = rawTitle.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (title.length > SESSION_TITLE_MAX) {
    throw fail(400, `a session title can be at most ${SESSION_TITLE_MAX} characters`);
  }
  const all = readStore();
  const bucket = isObject(all[agentId]) ? { ...all[agentId] } : {};
  if (!(sessionId in bucket)) {
    let count = 0;
    for (const value of Object.values(all)) if (isObject(value)) count += Object.keys(value).length;
    if (count >= MAX_ENTRIES) throw fail(413, "too many renamed sessions");
  }
  const entry = { title, at: new Date(now).toISOString() };
  bucket[sessionId] = entry;
  all[agentId] = bucket;
  persist(all);
  return entry;
}

// The interim identity layer: the deployment's one human, and the preferences they own.
//
// This is deliberately not authentication. There is one assumed principal (AVIARY_USER_*), and the
// bridge serves their preferences from its own data directory. It is the shape /api/me will keep when
// OIDC replaces the assumption; until then every request on the bridge is that person.
//
// The store is a small JSON document keyed by user id, so a later multi-user control plane can move it
// without changing the API. Writes are atomic (tmp + rename) and 0600; a malformed file reads as empty.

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
const STORE = process.env.AVIARY_PREFS ?? join(DATA, "preferences.json");

export const CURRENT_USER = {
  id: process.env.AVIARY_USER_ID || "avery",
  name: process.env.AVIARY_USER_NAME || "Avery Quinn",
  avatar: process.env.AVIARY_USER_AVATAR || "https://id.example/avery.png",
  role: process.env.AVIARY_USER_ROLE === "member" ? "member" : "admin",
};

/** The control plane is a deployment link, not a repo URL: absent means no link is rendered. */
export const CONTROL_PLANE_URL = String(process.env.AVIARY_CONTROL_PLANE_URL ?? "").trim();

const isNumber = (value, min, max) =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;

const isString = (value, max = 200) => typeof value === "string" && value.length > 0 && value.length <= max;

const readStore = () => {
  try {
    const value = JSON.parse(readFileSync(STORE, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
};

/**
 * Keep only the known preference keys, coerced to the shape the UI promises. Unknown keys are ignored:
 * preferences are a cache of UI choices, never a place to smuggle data through the bridge.
 */
export function sanitizePreferences(input) {
  const out = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return out;

  if (input.scheme === "dark" || input.scheme === "light" || input.scheme === null) out.scheme = input.scheme;
  if (input.typeScale === "sm" || input.typeScale === "md" || input.typeScale === "lg") out.typeScale = input.typeScale;
  if (isNumber(input.accentHue, 0, 359)) out.accentHue = Math.round(input.accentHue);
  if (isNumber(input.railWidth, 240, 560)) out.railWidth = Math.round(input.railWidth);
  if (input.railCollapsed === true) out.railCollapsed = true;
  if (isNumber(input.panelWidth, 320, 1600)) out.panelWidth = Math.round(input.panelWidth);
  if (input.voiceMode === "voice" || input.voiceMode === "transcript" || input.voiceMode === "both") {
    out.voiceMode = input.voiceMode;
  }
  // The read-aloud voice: a provider voice id or "system" (the device's own voices); absent means
  // automatic — the provider default when configured, otherwise the device voices.
  if (typeof input.speechVoiceId === "string") {
    const voice = input.speechVoiceId.trim();
    if (voice === "system" || /^[A-Za-z0-9_-]{1,80}$/.test(voice)) out.speechVoiceId = voice;
  }
  if (typeof input.speechLanguage === "string") {
    const language = input.speechLanguage.trim();
    if (/^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8}){0,3}$/.test(language) && language.length <= 35) {
      out.speechLanguage = language;
    }
  }

  const selection = input.selection;
  if (selection && typeof selection === "object" && isString(selection.agentId) && isString(selection.runtimeId)) {
    out.selection = {
      agentId: selection.agentId,
      runtimeId: selection.runtimeId,
      ...(isString(selection.sessionId) ? { sessionId: selection.sessionId } : {}),
    };
  }

  if (Array.isArray(input.hiddenAgents)) {
    const ids = input.hiddenAgents.filter((id) => isString(id)).slice(0, 200);
    out.hiddenAgents = [...new Set(ids)];
  }

  // Sessions pinned to the top of the rail; keyed like reads (`agent/runtime|session`).
  if (Array.isArray(input.pinnedSessions)) {
    const scopes = input.pinnedSessions.filter((scope) => isString(scope, 240)).slice(0, 50);
    out.pinnedSessions = [...new Set(scopes)];
  }

  if (input.privacyMode === "private" || input.privacyMode === "public") out.privacyMode = input.privacyMode;

  // The notes-to-self rail group: whether it is open and the last note this person opened. The notes
  // themselves are content and live in their own store, never in a preference snapshot.
  if (input.notes && typeof input.notes === "object" && !Array.isArray(input.notes)) {
    const notes = {};
    if (input.notes.expanded === true) notes.expanded = true;
    if (isString(input.notes.selected, 120)) notes.selected = input.notes.selected;
    if (Object.keys(notes).length) out.notes = notes;
  }
  if (input.sessionSensitivity && typeof input.sessionSensitivity === "object" && !Array.isArray(input.sessionSensitivity)) {
    const overrides = {};
    for (const [scope, flag] of Object.entries(input.sessionSensitivity).slice(0, 2000)) {
      if (isString(scope, 240) && typeof flag === "boolean") overrides[scope] = flag;
    }
    if (Object.keys(overrides).length) out.sessionSensitivity = overrides;
  }

  if (input.chatHues && typeof input.chatHues === "object" && !Array.isArray(input.chatHues)) {
    const hues = {};
    for (const [sessionId, hue] of Object.entries(input.chatHues).slice(0, 1000)) {
      if (isString(sessionId, 240) && isNumber(hue, 0, 359)) hues[sessionId] = Math.round(hue);
    }
    out.chatHues = hues;
  }

  return out;
}

// How far each person has read each chat (SPEC §5.2). A mark is three short strings of the harness's
// own stamps; the store holds them beside the preferences, under the same user.
const READS_MAX_AGE_MS = 45 * 24 * 60 * 60 * 1000;
const READS_MAX = 500;

const stampOf = (value) => {
  if (typeof value !== "string" || value.length > 64) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
};
const laterOf = (a, b) => (a === undefined ? b : b === undefined ? a : a > b ? a : b);

const touchedAt = (mark) => {
  const last = laterOf(stampOf(mark.u), stampOf(mark.at));
  return last === undefined ? Number.NaN : Date.parse(last);
};

const pruneReads = (marks, now) =>
  Object.fromEntries(
    Object.entries(marks)
      .map(([key, mark]) => [key, mark, touchedAt(mark)])
      // a mark with no time cannot be compared and is not a mark; nobody waits 45 days on a chat
      .filter(([, , at]) => Number.isFinite(at) && now - at <= READS_MAX_AGE_MS)
      .sort((a, b) => b[2] - a[2])
      .slice(0, READS_MAX)
      .map(([key, mark]) => [key, mark]),
  );

/** Keep only well-formed marks. A client wrote them, so an unknown shape is dropped, not trusted. */
export function sanitizeReads(input, now = Date.now()) {
  const out = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return out;
  for (const [key, value] of Object.entries(input)) {
    if (key.length === 0 || key.length > 300) continue;
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const mark = {};
    if (isString(value.id, 200)) mark.id = value.id;
    const at = stampOf(value.at);
    const u = stampOf(value.u);
    if (at) mark.at = at;
    if (u) mark.u = u;
    if (mark.id || mark.at || mark.u) out[key] = mark;
  }
  return pruneReads(out, now);
}

/** The later of two marks: the newer line, then the later row time. A mark never moves back. */
const forwardMark = (prev, next) => {
  if (!prev) return next;
  const prevAt = stampOf(prev.at);
  const nextAt = stampOf(next.at);
  const line =
    nextAt !== undefined && (prevAt === undefined || nextAt >= prevAt)
      ? { ...(next.id ? { id: next.id } : {}), at: nextAt }
      : prevAt !== undefined
        ? { ...(prev.id ? { id: prev.id } : {}), at: prevAt }
        : {};
  const u = laterOf(stampOf(prev.u), stampOf(next.u));
  return { ...line, ...(u ? { u } : {}) };
};

/** This person's read marks; a missing or broken store is the same as nothing read. */
export function readReads(userId = CURRENT_USER.id) {
  const value = readStore()[userId]?.reads;
  return sanitizeReads(value);
}

/**
 * Merge marks into what the person has already read and return the result. Two windows (a desktop
 * and a phone) write the same store, and neither may undo the other: each key only moves forward.
 */
export function mergeReads(userId, incoming, now = Date.now()) {
  const all = readStore();
  const current = all[userId] && typeof all[userId] === "object" && !Array.isArray(all[userId]) ? all[userId] : {};
  const reads = sanitizeReads(current.reads, now);
  for (const [key, mark] of Object.entries(sanitizeReads(incoming, now))) reads[key] = forwardMark(reads[key], mark);
  all[userId] = { ...current, reads };
  persistStore(all);
  return reads;
}

// Failed turns each person has acknowledged, per session scope. A signature is an opaque string the
// window derives from the error (time, code, turn, message); a new failure has a new signature. Unlike
// reads there is no clock to merge on, so the store keeps the signatures per chat and unions them.
const ACKS_MAX = 500;
const ACKS_PER_SESSION = 12;
const ACK_SIGNATURE_MAX = 800;

/** Keep only well-formed signatures. A client wrote them, so anything else is dropped. */
export function sanitizeAcks(input) {
  const out = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return out;
  let sessions = 0;
  for (const [scope, value] of Object.entries(input)) {
    if (scope.length === 0 || scope.length > 300 || !Array.isArray(value)) continue;
    if (sessions >= ACKS_MAX) break;
    const signatures = [];
    for (const entry of value) {
      if (typeof entry !== "string" || entry.length === 0 || entry.length > ACK_SIGNATURE_MAX) continue;
      if (signatures.includes(entry)) continue;
      signatures.push(entry);
      if (signatures.length >= ACKS_PER_SESSION) break;
    }
    if (signatures.length) {
      out[scope] = signatures;
      sessions += 1;
    }
  }
  return out;
}

/** This person's acknowledged failed turns; missing or broken reads as nothing acknowledged. */
export function readAcks(userId = CURRENT_USER.id) {
  return sanitizeAcks(readStore()[userId]?.acks);
}

/** Union acknowledgements per chat and return what is stored; dismissing an alert never goes back. */
export function mergeAcks(userId, incoming) {
  const all = readStore();
  const current = all[userId] && typeof all[userId] === "object" && !Array.isArray(all[userId]) ? all[userId] : {};
  const acks = sanitizeAcks(current.acks);
  for (const [scope, signatures] of Object.entries(sanitizeAcks(incoming))) {
    const merged = [...(acks[scope] ?? [])];
    for (const signature of signatures) if (!merged.includes(signature)) merged.push(signature);
    acks[scope] = merged.slice(-ACKS_PER_SESSION);
  }
  all[userId] = { ...current, acks };
  persistStore(all);
  return acks;
}

/** The current user's preferences; a missing or broken store is the same as no choices yet. */
export function readPreferences(userId = CURRENT_USER.id) {
  const all = readStore();
  const value = all[userId];
  return value && typeof value === "object" && !Array.isArray(value) ? sanitizePreferences(value) : {};
}

const persistStore = (all) => {
  try {
    mkdirSync(dirname(STORE), { recursive: true });
    const tmp = `${STORE}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
    renameSync(tmp, STORE);
  } catch {
    // a read-only data directory must not make the UI unusable; the same choices are still in the
    // browser's cache, and the next successful write will land
  }
};

/**
 * Replace the current user's preferences atomically. Returns what was stored. The read marks and
 * acknowledged failed turns are merged in by their own routes, so a preference snapshot carries them
 * over instead of wiping them.
 */
export function writePreferences(userId, preferences) {
  const clean = sanitizePreferences(preferences);
  const all = readStore();
  const reads = sanitizeReads(all[userId]?.reads);
  const acks = sanitizeAcks(all[userId]?.acks);
  all[userId] = {
    ...clean,
    ...(Object.keys(reads).length ? { reads } : {}),
    ...(Object.keys(acks).length ? { acks } : {}),
  };
  persistStore(all);
  return clean;
}

// UI preferences only — the app stores nothing authoritative (SPEC §6): losing these costs a colour
// choice and a click. They are now the user's, not the browser's: the bridge stores the durable copy
// (/api/me/preferences), this browser keeps a cache under `aviary.user.<id>.*`, and the old unscoped
// `aviary.*` keys are read once as the migration source. Reads are defensive because localStorage
// throws in private mode and in jsdom before a document exists.

import type { UserPreferences } from "../types";
import { deleteKey, listKeys, readKey, writeKey } from "./localStore";

const SCHEME = "scheme";
const SELECTION = "selection";
const VOICE_MODE = "voiceMode";
const SPEECH_VOICE = "speechVoiceId";
const SPEECH_LANGUAGE = "speechLanguage";
const TYPE_SCALE = "typeScale";
const ACCENT_HUE = "accentHue";
const RAIL_WIDTH = "railWidth";
const RAIL_COLLAPSED = "railCollapsed";
const PANEL_WIDTH = "panelWidth";
const HIDDEN_AGENTS = "hiddenAgents";
const PINNED_SESSIONS = "pinnedSessions";
const PRIVACY_MODE = "privacyMode";
const SESSION_SENSITIVITY = "sessionSensitivity";
const NOTES = "notes";
const NOTE_ID_MAX = 120;
const chatRel = (sessionId: string) => `chat.s.${sessionId}`;

const scopedKey = (userId: string, key: string) => `aviary.user.${userId}.${key}`;
const legacyKey = (key: string) => `aviary.${key}`;
const userPrefix = (userId: string) => `aviary.user.${userId}.`;

/** A write that should reach the bridge: the App installs this while it is mounted. */
type PreferenceSink = (userId: string) => void;
let sink: PreferenceSink | undefined;

export function setPreferenceSink(next: PreferenceSink | undefined): void {
  sink = next;
}

function notify(userId: string | undefined): void {
  if (userId && sink) sink(userId);
}

function rawRead(key: string): string | null {
  return readKey(key);
}

function rawWrite(key: string, value: string | null): void {
  if (value === null) deleteKey(key);
  else writeKey(key, value);
}

function rawKeys(): string[] {
  return listKeys();
}

/** The user's copy first, then the one-time unscoped key it replaced. */
function readValue(userId: string | undefined, key: string): string | null {
  if (userId) {
    const value = rawRead(scopedKey(userId, key));
    if (value !== null) return value;
  }
  return rawRead(legacyKey(key));
}

/**
 * Write the user's key. A cleared value removes the old unscoped key too: otherwise the migration
 * fallback would resurrect a choice the human just reset.
 */
function writeValue(userId: string | undefined, key: string, value: string | null): void {
  if (userId) {
    rawWrite(scopedKey(userId, key), value);
    if (value === null) rawWrite(legacyKey(key), null);
  } else {
    rawWrite(legacyKey(key), value);
  }
  notify(userId);
}

export type SchemeChoice = "dark" | "light" | null;

export function readScheme(userId?: string): SchemeChoice {
  const value = readValue(userId, SCHEME);
  return value === "dark" || value === "light" ? value : null;
}

export function writeScheme(scheme: "dark" | "light" | null, userId?: string): void {
  writeValue(userId, SCHEME, scheme);
}

export function readChatHue(sessionId: string, userId?: string): number | undefined {
  const read = (id: string) => {
    const value = readValue(userId, chatRel(id));
    const hue = value === null ? NaN : Number(value);
    return Number.isFinite(hue) && hue >= 0 && hue < 360 ? hue : undefined;
  };
  const current = read(sessionId);
  if (current !== undefined) return current;
  // Legacy colours were keyed by the bare session id; a scoped key (agent/runtime|id) falls back to
  // that entry until the human picks a colour for this scope.
  const bar = sessionId.indexOf("|");
  return bar >= 0 ? read(sessionId.slice(bar + 1)) : undefined;
}

export function writeChatHue(sessionId: string, hue: number | undefined, userId?: string): void {
  writeValue(userId, chatRel(sessionId), hue === undefined ? null : String(hue));
}

/** How the mic delivers a message: the note, its words, or both. Remembered per user. */
export function readVoiceMode(userId?: string): "voice" | "transcript" | "both" {
  const value = readValue(userId, VOICE_MODE);
  return value === "voice" || value === "transcript" ? value : "both";
}

export function writeVoiceMode(mode: "voice" | "transcript" | "both", userId?: string): void {
  writeValue(userId, VOICE_MODE, mode);
}

/** The read-aloud voice: a provider voice id, "system", or undefined for automatic. */
export function readSpeechVoiceId(userId?: string): string | undefined {
  const value = readValue(userId, SPEECH_VOICE);
  if (!value) return undefined;
  return value === "system" || /^[A-Za-z0-9_-]{1,80}$/.test(value) ? value : undefined;
}

export function writeSpeechVoiceId(voiceId: string | undefined, userId?: string): void {
  writeValue(userId, SPEECH_VOICE, voiceId ?? null);
}

/** The language the speech recogniser expects; undefined follows the system language. */
export function readSpeechLanguage(userId?: string): string | undefined {
  const value = readValue(userId, SPEECH_LANGUAGE);
  if (!value) return undefined;
  return /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8}){0,3}$/.test(value) && value.length <= 35 ? value : undefined;
}

export function writeSpeechLanguage(language: string | undefined, userId?: string): void {
  writeValue(userId, SPEECH_LANGUAGE, language ?? null);
}

export type TypeScale = "sm" | "md" | "lg";

export function readTypeScale(userId?: string): TypeScale {
  const value = readValue(userId, TYPE_SCALE);
  return value === "sm" || value === "lg" ? value : "md";
}

export function writeTypeScale(scale: TypeScale, userId?: string): void {
  writeValue(userId, TYPE_SCALE, scale);
}

export function readAccentHue(userId?: string): number | undefined {
  const value = readValue(userId, ACCENT_HUE);
  const hue = value === null ? NaN : Number(value);
  return Number.isFinite(hue) && hue >= 0 && hue < 360 ? hue : undefined;
}

export function writeAccentHue(hue: number | undefined, userId?: string): void {
  writeValue(userId, ACCENT_HUE, hue === undefined ? null : String(hue));
}

export function readRailWidth(userId?: string): number | undefined {
  const value = readValue(userId, RAIL_WIDTH);
  const width = value === null ? NaN : Number(value);
  return Number.isFinite(width) && width >= 240 && width <= 560 ? width : undefined;
}

export function writeRailWidth(width: number, userId?: string): void {
  writeValue(userId, RAIL_WIDTH, String(width));
}

/** Whether the left rail is collapsed to its avatar-only strip. Absent/false means expanded. */
export function readRailCollapsed(userId?: string): boolean {
  return readValue(userId, RAIL_COLLAPSED) === "1";
}

export function writeRailCollapsed(collapsed: boolean, userId?: string): void {
  writeValue(userId, RAIL_COLLAPSED, collapsed ? "1" : null);
}

/** The content panel's width; the same rule as the rail, with its own range. */
export function readPanelWidth(userId?: string): number | undefined {
  const value = readValue(userId, PANEL_WIDTH);
  const width = value === null ? NaN : Number(value);
  return Number.isFinite(width) && width >= 320 && width <= 1600 ? width : undefined;
}

export function writePanelWidth(width: number, userId?: string): void {
  writeValue(userId, PANEL_WIDTH, String(width));
}

/** The agent/runtime/session the window is showing; restored on load if it still exists. */
export interface Selection {
  agentId: string;
  runtimeId: string;
  sessionId?: string;
}

export function readSelection(userId?: string): Selection | undefined {
  const raw = readValue(userId, SELECTION);
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<Selection>;
    if (!value || typeof value !== "object") return undefined;
    if (typeof value.agentId !== "string" || !value.agentId) return undefined;
    if (typeof value.runtimeId !== "string" || !value.runtimeId) return undefined;
    return {
      agentId: value.agentId,
      runtimeId: value.runtimeId,
      ...(typeof value.sessionId === "string" && value.sessionId ? { sessionId: value.sessionId } : {}),
    };
  } catch {
    return undefined;
  }
}

export function writeSelection(selection: Selection | undefined, userId?: string): void {
  writeValue(userId, SELECTION, selection ? JSON.stringify(selection) : null);
}

/** Agents the human has hidden from the left rail. They stay reachable by command and agent page. */
/** The mode this person's Aviary opens in; absent means private (nothing hidden). */
export function readPrivacyMode(userId?: string): "private" | "public" {
  return readValue(userId, PRIVACY_MODE) === "public" ? "public" : "private";
}

export function writePrivacyMode(mode: "private" | "public", userId?: string): void {
  writeValue(userId, PRIVACY_MODE, mode === "public" ? "public" : null);
}

/** This person's own sensitivity overrides, keyed like read marks (`agent/runtime|session`). */
export function readSessionSensitivity(userId?: string): Record<string, boolean> {
  const raw = readValue(userId, SESSION_SENSITIVITY);
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const out: Record<string, boolean> = {};
    for (const [scope, flag] of Object.entries(value as Record<string, unknown>).slice(0, 2000)) {
      if (scope.length > 240 || typeof flag !== "boolean") continue;
      out[scope] = flag;
    }
    return out;
  } catch {
    return {};
  }
}

export function writeSessionSensitivity(overrides: Record<string, boolean>, userId?: string): void {
  const clean: Record<string, boolean> = {};
  for (const [scope, flag] of Object.entries(overrides).slice(0, 2000)) {
    if (scope.length > 240 || typeof flag !== "boolean") continue;
    clean[scope] = flag;
  }
  writeValue(userId, SESSION_SENSITIVITY, Object.keys(clean).length ? JSON.stringify(clean) : null);
}

/** The rail's notes-to-self disclosure: whether it is open, and the last note this person opened. */
export interface NotesPreference {
  expanded?: boolean;
  selected?: string;
}

export function readNotesPreference(userId?: string): NotesPreference {
  const raw = readValue(userId, NOTES);
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as Partial<NotesPreference>;
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const out: NotesPreference = {};
    if (value.expanded === true) out.expanded = true;
    if (typeof value.selected === "string" && value.selected && value.selected.length <= NOTE_ID_MAX) {
      out.selected = value.selected;
    }
    return out;
  } catch {
    return {};
  }
}

export function writeNotesPreference(value: NotesPreference, userId?: string): void {
  const clean: NotesPreference = {};
  if (value.expanded === true) clean.expanded = true;
  if (typeof value.selected === "string" && value.selected && value.selected.length <= NOTE_ID_MAX) {
    clean.selected = value.selected;
  }
  writeValue(userId, NOTES, Object.keys(clean).length ? JSON.stringify(clean) : null);
}

export function readHiddenAgents(userId?: string): string[] {
  const raw = readValue(userId, HIDDEN_AGENTS);
  if (!raw) return [];
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value)
      ? [...new Set(value.filter((id): id is string => typeof id === "string" && id.length > 0))]
      : [];
  } catch {
    return [];
  }
}

export function writeHiddenAgents(ids: string[], userId?: string): void {
  const unique = [...new Set(ids.filter(Boolean))];
  writeValue(userId, HIDDEN_AGENTS, unique.length ? JSON.stringify(unique) : null);
}

/** The pinned shelf is a shortcut, not a second list: keep it bounded and ordered newest first. */
export const PINNED_SESSIONS_MAX = 50;
const PINNED_SCOPE_MAX = 240;

function cleanPinnedScopes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !item || item.length > PINNED_SCOPE_MAX || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= PINNED_SESSIONS_MAX) break;
  }
  return out;
}

export function readPinnedSessions(userId?: string): string[] {
  const raw = readValue(userId, PINNED_SESSIONS);
  if (!raw) return [];
  try {
    return cleanPinnedScopes(JSON.parse(raw) as unknown);
  } catch {
    return [];
  }
}

export function writePinnedSessions(scopes: string[], userId?: string): void {
  const clean = cleanPinnedScopes(scopes);
  writeValue(userId, PINNED_SESSIONS, clean.length ? JSON.stringify(clean) : null);
}

/** Every session colour under one prefix, as a map the bridge can store. */
function chatHuesFor(prefix: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of rawKeys()) {
    if (!key.startsWith(prefix)) continue;
    const sessionId = key.slice(prefix.length);
    if (!sessionId) continue;
    const value = rawRead(key);
    const hue = value === null ? NaN : Number(value);
    if (Number.isFinite(hue) && hue >= 0 && hue < 360) out[sessionId] = hue;
  }
  return out;
}

/** The full snapshot the bridge stores, built from this browser's cache. */
export function readAllPreferences(userId?: string): UserPreferences {
  const scheme = readScheme(userId);
  const typeScale = readTypeScale(userId);
  const accentHue = readAccentHue(userId);
  const railWidth = readRailWidth(userId);
  const railCollapsed = readRailCollapsed(userId);
  const panelWidth = readPanelWidth(userId);
  const voiceMode = readVoiceMode(userId);
  const speechVoiceId = readSpeechVoiceId(userId);
  const speechLanguage = readSpeechLanguage(userId);
  const selection = readSelection(userId);
  const hiddenAgents = readHiddenAgents(userId);
  const pinnedSessions = readPinnedSessions(userId);
  const privacyMode = readPrivacyMode(userId);
  const sensitivity = readSessionSensitivity(userId);
  const notes = readNotesPreference(userId);
  const hues = {
    ...chatHuesFor("aviary.chat.s."),
    ...(userId ? chatHuesFor(`${userPrefix(userId)}chat.s.`) : {}),
  };
  return {
    scheme,
    typeScale,
    ...(accentHue !== undefined ? { accentHue } : {}),
    ...(railWidth !== undefined ? { railWidth } : {}),
    ...(railCollapsed ? { railCollapsed: true } : {}),
    ...(panelWidth !== undefined ? { panelWidth } : {}),
    voiceMode,
    ...(speechVoiceId ? { speechVoiceId } : {}),
    ...(speechLanguage ? { speechLanguage } : {}),
    ...(selection ? { selection } : {}),
    ...(hiddenAgents.length ? { hiddenAgents } : {}),
    ...(pinnedSessions.length ? { pinnedSessions } : {}),
    ...(privacyMode === "public" ? { privacyMode } : {}),
    ...(Object.keys(sensitivity).length ? { sessionSensitivity: sensitivity } : {}),
    ...(Object.keys(notes).length ? { notes } : {}),
    ...(Object.keys(hues).length ? { chatHues: hues } : {}),
  };
}

/** The pre-user keys, read once at boot so an existing browser keeps its choices. */
export function readLegacyPreferences(): UserPreferences {
  return readAllPreferences(undefined);
}

function removeLegacy(): void {
  for (const key of rawKeys()) {
    if (key.startsWith("aviary.user.")) continue;
    if (
      key === "aviary.scheme" ||
      key === "aviary.selection" ||
      key === "aviary.voiceMode" ||
      key === "aviary.typeScale" ||
      key === "aviary.accentHue" ||
      key === "aviary.railWidth" ||
      key === "aviary.railCollapsed" ||
      key === "aviary.panelWidth" ||
      key === "aviary.hiddenAgents" ||
      key === "aviary.pinnedSessions" ||
      key.startsWith("aviary.chat.s.")
    ) {
      rawWrite(key, null);
    }
  }
}

/** Every key under the user's prefix that is a preference, and only those: the same prefix also holds
 * the content panel's tabs, the cached fleet and transcripts, read marks, acknowledgements, the event
 * cursor and per-chat drafts, which a preference hydration must never touch. */
const PREFERENCE_KEYS = new Set([
  SCHEME,
  SELECTION,
  VOICE_MODE,
  SPEECH_VOICE,
  SPEECH_LANGUAGE,
  TYPE_SCALE,
  ACCENT_HUE,
  RAIL_WIDTH,
  RAIL_COLLAPSED,
  PANEL_WIDTH,
  HIDDEN_AGENTS,
  PINNED_SESSIONS,
  PRIVACY_MODE,
  SESSION_SENSITIVITY,
  NOTES,
]);
function isPreferenceKey(userId: string, key: string): boolean {
  const prefix = userPrefix(userId);
  if (!key.startsWith(prefix)) return false;
  const rest = key.slice(prefix.length);
  return PREFERENCE_KEYS.has(rest) || rest.startsWith("chat.s.");
}

/**
 * Replace this user's preference cache with the bridge's copy. Called once at boot, before the app
 * mounts, so every hook's initial read sees the user's choices. Only preference keys are cleared and
 * rewritten — the other per-user caches (panel tabs, transcripts, drafts, reads…) stay untouched. The
 * old unscoped keys were merged into the payload by the caller and are removed here.
 */
export function hydratePreferences(userId: string, preferences: UserPreferences): void {
  for (const key of rawKeys()) if (isPreferenceKey(userId, key)) rawWrite(key, null);

  const { scheme, typeScale, accentHue, railWidth, railCollapsed, panelWidth, voiceMode, speechVoiceId, speechLanguage, selection, hiddenAgents, pinnedSessions, chatHues, privacyMode, sessionSensitivity, notes } = preferences;
  if (scheme === "dark" || scheme === "light") rawWrite(scopedKey(userId, SCHEME), scheme);
  if (typeScale) rawWrite(scopedKey(userId, TYPE_SCALE), typeScale);
  if (accentHue !== undefined) rawWrite(scopedKey(userId, ACCENT_HUE), String(accentHue));
  if (railWidth !== undefined) rawWrite(scopedKey(userId, RAIL_WIDTH), String(railWidth));
  if (railCollapsed) rawWrite(scopedKey(userId, RAIL_COLLAPSED), "1");
  if (panelWidth !== undefined) rawWrite(scopedKey(userId, PANEL_WIDTH), String(panelWidth));
  if (voiceMode) rawWrite(scopedKey(userId, VOICE_MODE), voiceMode);
  if (speechVoiceId && (speechVoiceId === "system" || /^[A-Za-z0-9_-]{1,80}$/.test(speechVoiceId))) {
    rawWrite(scopedKey(userId, SPEECH_VOICE), speechVoiceId);
  }
  if (speechLanguage && /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8}){0,3}$/.test(speechLanguage) && speechLanguage.length <= 35) {
    rawWrite(scopedKey(userId, SPEECH_LANGUAGE), speechLanguage);
  }
  if (selection) rawWrite(scopedKey(userId, SELECTION), JSON.stringify(selection));
  if (hiddenAgents?.length) rawWrite(scopedKey(userId, HIDDEN_AGENTS), JSON.stringify(hiddenAgents));
  const pinned = cleanPinnedScopes(pinnedSessions);
  if (pinned.length) rawWrite(scopedKey(userId, PINNED_SESSIONS), JSON.stringify(pinned));
  if (privacyMode === "public") rawWrite(scopedKey(userId, PRIVACY_MODE), "public");
  if (sessionSensitivity && Object.keys(sessionSensitivity).length) {
    rawWrite(scopedKey(userId, SESSION_SENSITIVITY), JSON.stringify(sessionSensitivity));
  }
  if (notes && (notes.expanded === true || notes.selected)) {
    const clean: NotesPreference = {};
    if (notes.expanded === true) clean.expanded = true;
    if (typeof notes.selected === "string" && notes.selected && notes.selected.length <= NOTE_ID_MAX) {
      clean.selected = notes.selected;
    }
    if (Object.keys(clean).length) rawWrite(scopedKey(userId, NOTES), JSON.stringify(clean));
  }
  for (const [sessionId, hue] of Object.entries(chatHues ?? {})) {
    if (Number.isFinite(hue) && hue >= 0 && hue < 360) rawWrite(scopedKey(userId, chatRel(sessionId)), String(hue));
  }
  removeLegacy();
}

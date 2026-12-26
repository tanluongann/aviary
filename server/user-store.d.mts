export interface StoredUser {
  id: string;
  name: string;
  avatar: string;
  role: "admin" | "member";
}

export interface StoredPreferences {
  scheme?: "dark" | "light" | null;
  typeScale?: "sm" | "md" | "lg";
  accentHue?: number;
  railWidth?: number;
  railCollapsed?: boolean;
  panelWidth?: number;
  voiceMode?: "voice" | "transcript" | "both";
  speechVoiceId?: string;
  speechLanguage?: string;
  selection?: { agentId: string; runtimeId: string; sessionId?: string };
  hiddenAgents?: string[];
  pinnedSessions?: string[];
  chatHues?: Record<string, number>;
  privacyMode?: "private" | "public";
  sessionSensitivity?: Record<string, boolean>;
  notes?: { expanded?: boolean; selected?: string };
}

export interface StoredMarks {
  [key: string]: { id?: string; at?: string; u?: string };
}

export interface StoredErrorAcks {
  [scope: string]: string[];
}

export const CURRENT_USER: StoredUser;
export const CONTROL_PLANE_URL: string;
export function sanitizePreferences(input: unknown): StoredPreferences;
export function readPreferences(userId?: string): StoredPreferences;
export function writePreferences(userId: string, preferences: unknown): StoredPreferences;
export function sanitizeReads(input: unknown, now?: number): StoredMarks;
export function readReads(userId?: string): StoredMarks;
export function mergeReads(userId: string, incoming: unknown, now?: number): StoredMarks;
export function sanitizeAcks(input: unknown): StoredErrorAcks;
export function readAcks(userId?: string): StoredErrorAcks;
export function mergeAcks(userId: string, incoming: unknown): StoredErrorAcks;

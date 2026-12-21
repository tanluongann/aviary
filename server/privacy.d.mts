export const SENSITIVE_SESSION_TAGS: Set<string>;
export function sessionIsSensitive(tags: unknown): boolean;
export function pushHiddenFor(
  preferences: { privacyMode?: "private" | "public"; sessionSensitivity?: Record<string, boolean> } | undefined,
  scope: string,
  sessionSensitive: boolean,
): boolean;

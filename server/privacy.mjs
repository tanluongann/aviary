// Session sensitivity helpers shared by the bridge (public-mode push suppression). The window has
// the same rule in src/lib/privacy.ts; this copy is for the server-side notice path.

import { normaliseTags } from "./tags.mjs";

/** Session tags that make a session sensitive to public mode. Case-insensitive. */
export const SENSITIVE_SESSION_TAGS = new Set(["nsfw", "intimate"]);

export function sessionIsSensitive(tags) {
  return normaliseTags(tags).some((tag) => SENSITIVE_SESSION_TAGS.has(tag.toLowerCase()));
}

/**
 * Whether a notice about this session is suppressed for one recipient. Public mode suppresses it
 * when the session is sensitive; an explicit per-user override wins over the agent's own tag.
 */
export function pushHiddenFor(preferences, scope, sessionSensitive) {
  if (preferences?.privacyMode !== "public") return false;
  const override = preferences?.sessionSensitivity?.[scope];
  return override !== undefined ? override : Boolean(sessionSensitive);
}

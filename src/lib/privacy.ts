// Private/public mode and session sensitivity. A session can be marked NSFW / intimate by its own
// agent (a tag on the session row from the harness plugin) or by this person's override; in public
// mode the tagged sessions disappear from Aviary's surfaces. This is a UI boundary only — the
// harness still owns the session and the bridge still serves it to the people with access.

import type { Session } from "../types";

export type PrivacyMode = "private" | "public";

/** Session tags that make a session sensitive. Case-insensitive; the agent writes one of these. */
export const SENSITIVE_SESSION_TAGS = ["nsfw", "intimate"] as const;
const SENSITIVE = new Set<string>(SENSITIVE_SESSION_TAGS);

/** The first sensitive tag on this session, lower-cased, or nothing. */
export function sensitiveTag(tags?: string[]): string | undefined {
  if (!Array.isArray(tags)) return undefined;
  for (const tag of tags) {
    if (typeof tag !== "string") continue;
    const clean = tag.trim().toLowerCase();
    if (SENSITIVE.has(clean)) return clean;
  }
  return undefined;
}

export function hasSensitiveTag(tags?: string[]): boolean {
  return sensitiveTag(tags) !== undefined;
}

/**
 * Whether a session counts as sensitive for this person: an explicit per-user override (`true` force
 * sensitive, `false` force normal) wins over the agent's own tag; without one the agent tag decides.
 */
export function isSensitiveSession(
  scope: string,
  tags: string[] | undefined,
  overrides?: Record<string, boolean>,
): boolean {
  const override = overrides?.[scope];
  if (override !== undefined) return override;
  return hasSensitiveTag(tags);
}

/** The word Aviary shows on a sensitive session in private mode; nothing when it is normal. */
export function sensitiveLabel(
  scope: string,
  tags: string[] | undefined,
  overrides?: Record<string, boolean>,
): string | undefined {
  if (!isSensitiveSession(scope, tags, overrides)) return undefined;
  return sensitiveTag(tags) ?? "nsfw";
}

/** Hidden from every Aviary surface while public mode is on. */
export function hiddenInPublic(
  mode: PrivacyMode,
  scope: string,
  tags: string[] | undefined,
  overrides?: Record<string, boolean>,
): boolean {
  return mode === "public" && isSensitiveSession(scope, tags, overrides);
}

/** The tags carried by a session row, defensively (an older plugin sends none). */
export function sessionTags(session?: Pick<Session, "tags">): string[] | undefined {
  return Array.isArray(session?.tags) ? session.tags : undefined;
}

/** Whether one row from a runtime's list (`runtimeKey` = `agent/runtime`) is hidden right now. */
export function hiddenForSession(
  mode: PrivacyMode,
  overrides: Record<string, boolean> | undefined,
  runtimeKey: string,
  session: Pick<Session, "id" | "tags">,
): boolean {
  return hiddenInPublic(mode, `${runtimeKey}|${session.id}`, session.tags, overrides);
}

/** The same per-runtime map with the sessions public mode hides removed. */
export function visibleSessionMap(
  mode: PrivacyMode,
  overrides: Record<string, boolean> | undefined,
  sessions: Record<string, Session[]>,
): Record<string, Session[]> {
  return Object.fromEntries(
    Object.entries(sessions).map(([runtimeKey, list]) => [
      runtimeKey,
      list.filter((session) => !hiddenForSession(mode, overrides, runtimeKey, session)),
    ]),
  );
}

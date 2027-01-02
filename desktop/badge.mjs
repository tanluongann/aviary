// What the renderer's badge payload means to the shell's two surfaces: the macOS dock badge and
// the menu-bar tray title. Pure so the wording and precedence are testable without Electron.

/** A non-negative whole count, capped so a runaway total cannot fill the badge. */
const count = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(999, Math.floor(number))) : 0;
};

export const ZERO_BADGE = Object.freeze({ working: 0, attention: 0, unread: 0, unreadFresh: false });

/** Normalise the payload a renderer sends; `unreadFresh` covers unread activity with no message count. */
export function cleanBadge(value) {
  return {
    working: count(value?.working),
    attention: count(value?.attention),
    unread: count(value?.unread),
    unreadFresh: Boolean(value?.unreadFresh),
  };
}

/** Whether two payloads say the same thing, so an unchanged report does not repaint the badge. */
export function sameBadge(a, b) {
  return (
    a.working === b.working &&
    a.attention === b.attention &&
    a.unread === b.unread &&
    a.unreadFresh === b.unreadFresh
  );
}

/**
 * The dock badge and the tray title are unread only: the number of waiting messages, or a bullet when
 * something is unread without a message count (the rail's unread dot). Decisions waiting and work in
 * flight stay in the tray tooltip — they are not message counts and must not masquerade as one.
 */
const unreadMark = (badge) => {
  if (badge.unread > 0) return String(badge.unread);
  if (badge.unreadFresh) return "•";
  return "";
};

/** The dock badge: the unread count, or the bullet, else empty. */
export function dockBadge(badge) {
  return unreadMark(badge);
}

/** The tray title: the same unread count or bullet, never the working count. */
export function trayTitle(badge) {
  return unreadMark(badge);
}

/** The tray tooltip: the full words behind the badge and title. */
export function trayTooltip(badge) {
  const parts = [];
  if (badge.unread > 0) parts.push(`${badge.unread} unread`);
  else if (badge.unreadFresh) parts.push("new activity");
  if (badge.working > 0) parts.push(`${badge.working} working`);
  if (badge.attention > 0) parts.push(`${badge.attention} need you`);
  return parts.length > 0 ? `Aviary — ${parts.join(" · ")}` : "Aviary";
}

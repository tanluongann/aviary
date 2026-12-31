// The shell's badge wording: the dock badge and the tray title/ tooltip read the same unread state
// the rail does — a message count when there is one, a bullet for unread activity without one.

import { describe, expect, it } from "vitest";
import { ZERO_BADGE, cleanBadge, dockBadge, sameBadge, trayTitle, trayTooltip } from "../desktop/badge.mjs";

describe("the shell badge", () => {
  it("normalises the renderer payload", () => {
    expect(cleanBadge({ working: "2", attention: 1.9, unread: 3, unreadFresh: true })).toEqual({
      working: 2,
      attention: 1,
      unread: 3,
      unreadFresh: true,
    });
    expect(cleanBadge(undefined)).toEqual(ZERO_BADGE);
    expect(cleanBadge({ working: -4, attention: NaN, unread: 1500 })).toEqual({
      working: 0,
      attention: 0,
      unread: 999,
      unreadFresh: false,
    });
    expect(sameBadge(cleanBadge({ unread: 1 }), cleanBadge({ unread: 1, working: 0 }))).toBe(true);
    expect(sameBadge(cleanBadge({ unread: 1 }), cleanBadge({ unread: 1, unreadFresh: true }))).toBe(false);
  });

  it("puts the unread count or bullet first on the dock badge", () => {
    expect(dockBadge(cleanBadge({ unread: 3, unreadFresh: true, attention: 2, working: 1 }))).toBe("3");
    expect(dockBadge(cleanBadge({ unread: 0, unreadFresh: true, attention: 2, working: 1 }))).toBe("•");
    expect(dockBadge(cleanBadge({ unread: 0, unreadFresh: false, attention: 2, working: 1 }))).toBe("2");
    expect(dockBadge(cleanBadge({ unread: 0, unreadFresh: false, attention: 0, working: 1 }))).toBe("1");
    expect(dockBadge(ZERO_BADGE)).toBe("");
  });

  it("shows the unread bullet and the working count in the tray title, and the full words in its tooltip", () => {
    expect(trayTitle(cleanBadge({ unread: 3, unreadFresh: true, working: 2 }))).toBe("• 2");
    expect(trayTitle(cleanBadge({ unread: 0, unreadFresh: true }))).toBe("•");
    expect(trayTitle(cleanBadge({ working: 2 }))).toBe("2");
    expect(trayTitle(ZERO_BADGE)).toBe("");
    expect(trayTooltip(cleanBadge({ unread: 3, attention: 1, working: 2 }))).toBe(
      "Aviary — 3 unread · 2 working · 1 need you",
    );
    expect(trayTooltip(cleanBadge({ unread: 0, unreadFresh: true }))).toBe("Aviary — new activity");
    expect(trayTooltip(ZERO_BADGE)).toBe("Aviary");
  });
});

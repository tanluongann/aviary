import { useEffect } from "react";
import { unreadLabel } from "./unread";

/** The name on the tab; the count goes in front of it. */
export const APP_TITLE = "Aviary";

/** The tab's title as it should read for a number of unread messages. */
export const titleWith = (count: number): string => (count > 0 ? `(${unreadLabel(count)}) ${APP_TITLE}` : APP_TITLE);

/**
 * The places outside the rail that say how many messages wait: the tab's title, and the icon of the
 * installed app (the phone's home screen, the Mac's dock through the shell). A browser without the
 * Badging API keeps its plain icon and says nothing about it.
 */
export function useUnreadBadge(count: number): void {
  useEffect(() => {
    document.title = titleWith(count);
    const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    try {
      if (count > 0) void nav.setAppBadge?.(count)?.catch(() => undefined);
      else void nav.clearAppBadge?.()?.catch(() => undefined);
    } catch {
      /* no Badging API here */
    }
  }, [count]);
}

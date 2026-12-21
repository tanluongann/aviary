import { unreadLabel, type Unread } from "../lib/unread";

/**
 * The mark a chat or an agent carries when something happened in it since the human looked: the
 * number of new messages, or a point when the chat changed without a new message (a failed turn, work
 * in progress). The words are for a screen reader and a hover; the mark itself is a count or a point.
 */
export function UnreadMark({ unread, testId }: { unread: Unread | undefined; testId?: string }) {
  if (!unread?.fresh) return null;
  const counted = unread.count > 0;
  // the pill is capped to stay three characters wide; a screen reader and a hover hear the number itself
  const words = counted ? `${unread.count} unread` : "new activity";
  return (
    <span className={`unread ${counted ? "unread-count" : "unread-dot"}`} data-testid={testId} title={words}>
      {counted && <span aria-hidden="true">{unreadLabel(unread.count)}</span>}
      <span className="sr-only">, {words}</span>
    </span>
  );
}

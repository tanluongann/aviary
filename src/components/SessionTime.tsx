// One clock for the rail and the agent page's cards: a session's age, from the same instant. The rail
// used to print the hour out of the ISO string while the card said "5m ago"; the two faces of one
// session should not disagree about when it last moved.

import type { Session } from "../types";
import { formatAge } from "../lib/derive";

export function SessionTime({
  session,
  now,
  className,
}: {
  session: Pick<Session, "updatedAt" | "createdAt">;
  now: Date;
  className?: string;
}) {
  const at = session.updatedAt ?? session.createdAt;
  return (
    <time className={className} dateTime={at}>
      {formatAge(at, now)}
    </time>
  );
}

// The session's source, after its status. One word: who owns the conversation. The colour says whether
// this window can write into it. A read-only source is a fact, not a warning: it stays faint, and the
// accent only marks the sessions this window started. No dot — main and status are words too.

import type { Session } from "../types";

export function SourceTag({ session }: { session: Session }) {
  const surface = session.surface;
  if (!surface) return null;
  const writable = session.acceptsTurns && surface === "aviary";
  // A conversation between agents is named for the other side, a peer; the surface value stays `a2a`.
  const label = surface === "a2a" ? "peer" : surface;
  const title = writable
    ? "started in Aviary — writable from here"
    : surface === "dreaming"
      ? "the nightly dream lane — read-only here"
      : surface === "a2a"
        ? "a conversation with another agent — read-only here"
        : surface === "feishu"
          ? "bound to a Feishu chat — read-only in Aviary"
          : "not started in Aviary — read-only here";
  return (
    <span
      className={`tag source-tag ${writable ? "is-writable" : "is-readonly"}`}
      title={title}
      aria-label={`source ${label}, ${writable ? "writable" : "read-only"}`}
      data-testid={`source-${surface}`}
    >
      {label}
    </span>
  );
}

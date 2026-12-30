// A note to self projected as a session: the signed-in human is both sender and recipient, so notes
// can travel through the same session contract and client pipeline as conversations while staying
// owner-private and bridge-owned (no agent, runtime, grant, event, push, unread or attention).

import { summaryOf } from "./notes-store.mjs";

/** The human principal as a session party, matching the hub's `{kind, id, name?}` vocabulary. */
export function selfParty(principal) {
  const owner = {
    kind: "human",
    id: String(principal?.id ?? ""),
    name: String(principal?.displayName ?? principal?.id ?? ""),
  };
  if (principal?.avatar) owner.avatar = { image: principal.avatar };
  return owner;
}

/** One note as a full session (items carry the owner as their sender). */
export function selfSession(note, principal) {
  const owner = selfParty(principal);
  const summary = summaryOf(note);
  return {
    id: note.id,
    title: note.title,
    primary: false,
    acceptsTurns: true,
    surface: "aviary",
    origin: "session",
    sender: owner,
    recipient: owner,
    ...(note.tags?.length ? { tags: note.tags } : {}),
    ...(note.closed === true ? { closed: true } : {}),
    items: note.items.map((item) => ({ ...item, sender: owner })),
    artifacts: (note.artifacts ?? []).map((artifact) => ({ ...artifact })),
    approvals: [],
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    asOf: note.updatedAt,
    ...(summary.preview ? { preview: summary.preview } : {}),
    entryCount: summary.entryCount,
  };
}

/** One note list row as a session projection (no items). */
export function selfSessionSummary(summary, principal) {
  const owner = selfParty(principal);
  return {
    id: summary.id,
    title: summary.title,
    primary: false,
    acceptsTurns: true,
    surface: "aviary",
    origin: "session",
    sender: owner,
    recipient: owner,
    ...(summary.tags?.length ? { tags: summary.tags } : {}),
    ...(summary.closed === true ? { closed: true } : {}),
    items: [],
    artifacts: [],
    approvals: [],
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    asOf: summary.updatedAt,
    ...(summary.preview ? { preview: summary.preview } : {}),
    entryCount: summary.entryCount,
  };
}

// A half-written message is not chat data: it never goes to the harness. Keep it per person and per
// session scope in the local store (`aviary.user.<id>.draft.<scope>`) so switching chats or reloading
// the window finds the words still in the field; sending or emptying the field clears it.

import { deleteKey, readKey, writeKey } from "./localStore";

/** Past this a draft is not a message anyone is still writing; keep storage bounded. */
const MAX_DRAFT_CHARS = 200_000;
const draftKey = (userId: string, scope: string) => `aviary.user.${userId}.draft.${scope}`;

export function readDraft(scope: string | undefined, userId?: string): string {
  try {
    if (typeof window === "undefined" || !scope || !userId) return "";
    return readKey(draftKey(userId, scope)) ?? "";
  } catch {
    return "";
  }
}

export function writeDraft(scope: string | undefined, text: string, userId?: string): void {
  try {
    if (typeof window === "undefined" || !scope || !userId) return;
    const key = draftKey(userId, scope);
    if (!text) deleteKey(key);
    else writeKey(key, text.length > MAX_DRAFT_CHARS ? text.slice(0, MAX_DRAFT_CHARS) : text);
  } catch {
    /* a browser that refuses storage still has the field for this visit */
  }
}

export function clearDraft(scope: string | undefined, userId?: string): void {
  writeDraft(scope, "", userId);
}

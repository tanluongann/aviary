// How far the human has read each chat. The same split as prefs.ts: this browser keeps a cache under
// `aviary.user.<id>.reads` so the rail paints at once, and the bridge holds the copy every window
// shares. Unlike a preference, a mark is merged rather than replaced: the bridge moves a mark forward
// only, so a window that was behind (a phone in a pocket) learns how far the others have read and
// never undoes them.

import type { ReadMarks } from "../types";
import { cleanMarks, mergeMarks, pruneMarks } from "./unread";
import { readKey, writeKey } from "./localStore";

const READS = "reads";
const scopedKey = (userId: string) => `aviary.user.${userId}.${READS}`;

/** A write the bridge should merge: the App installs this while it is mounted. */
type ReadsSink = (userId: string, marks: ReadMarks) => void;
let sink: ReadsSink | undefined;

export function setReadsSink(next: ReadsSink | undefined): void {
  sink = next;
}

function rawWrite(userId: string, marks: ReadMarks): void {
  writeKey(scopedKey(userId), JSON.stringify(marks));
}

/** This user's cached marks. Signed out, or in a browser that will not store, there are none. */
export function readReads(userId?: string): ReadMarks {
  try {
    if (typeof window === "undefined" || !userId) return {};
    const raw = readKey(scopedKey(userId));
    return raw ? pruneMarks(cleanMarks(JSON.parse(raw))) : {};
  } catch {
    return {};
  }
}

/**
 * Cache the marks and hand them to the bridge. `sync` is false for marks that came *from* the
 * bridge (its answer, merged in): those are cached here, not sent back.
 */
export function writeReads(marks: ReadMarks, userId?: string, sync = true): void {
  if (!userId) return;
  rawWrite(userId, marks);
  if (sync) sink?.(userId, marks);
}

/**
 * The bridge's copy folded into this browser's cache, before the app mounts. Marks made here and not
 * yet merged (a window closed offline) are kept; the result is the union of what every window read.
 */
export function hydrateReads(userId: string, incoming: unknown): ReadMarks {
  const merged = pruneMarks(mergeMarks(readReads(userId), cleanMarks(incoming)));
  rawWrite(userId, merged);
  return merged;
}
